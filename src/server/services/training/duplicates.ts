/**
 * A dataset's duplicate check (ADR-0023 §6, Update 2026-11-27): the same file twice, the same
 * picture resized, re-saved or mirrored, and a picture that's a part of another
 * (services/training/fingerprint.ts has the math). The dataset panel asks for it when it opens and
 * again after images are added or removed.
 *
 * It's cheap and never stalls the server: each image is read once through sharp (128 px gray,
 * EXIF rotation applied, transparency on white) and its fingerprint kept by path, size and time;
 * the comparing gives the event loop back every few milliseconds; and every pair compared is
 * remembered, so adding one image only compares it with the others. Byte-for-byte copies are only
 * hashed when two files are the same size.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { DatasetDuplicate, DatasetDuplicates } from "../../../shared/training.ts";
import {
  aspectBucket,
  compareWhole,
  type Fingerprint,
  findCrop,
  fingerprint,
  GRAY_SIDE,
  type Windows,
  windowsFor,
} from "./fingerprint.ts";

interface Entry {
  /** Fingerprints are compared by this, so a changed file starts its pairs over. */
  id: number;
  size: number;
  mtimeMs: number;
  fp: Fingerprint | null;
  sha?: Promise<string>;
  /** Windows by shape bucket, made when first needed. */
  windows: Map<number, Windows>;
}

const ORDER: DatasetDuplicate["kind"][] = ["same-file", "same-picture", "mirrored", "crop"];
/** How long one slice of comparing may run before the event loop gets a turn. */
const SLICE_MS = 8;
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

async function readGray(file: string): Promise<{ fp: Fingerprint } | null> {
  try {
    const meta = await sharp(file, { failOn: "none" }).metadata();
    const turned = (meta.orientation ?? 1) >= 5;
    const w = (turned ? meta.height : meta.width) ?? 1;
    const h = (turned ? meta.width : meta.height) ?? 1;
    const { data, info } = await sharp(file, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .greyscale()
      .resize(GRAY_SIDE, GRAY_SIDE, { fit: "inside" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const px = new Uint8Array(info.width * info.height);
    for (let i = 0; i < px.length; i++) px[i] = data[i * info.channels] as number;
    return { fp: fingerprint({ w: info.width, h: info.height, px }, w / h) };
  } catch {
    // Not an image sharp can read: it's never anyone's duplicate.
    return null;
  }
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

export class DuplicateCheck {
  private readonly entries = new Map<string, Entry>();
  private readonly reading = new Map<string, Promise<Entry | null>>();
  /**
   * Pairs already compared ("<id>:<id>", lower id first) and what they turned out to be.
   * shortcut: pairs of changed or removed files stay until the server restarts (a few bytes
   * each); prune by id if datasets of thousands of images get edited a lot.
   */
  private readonly pairs = new Map<
    string,
    (Omit<DatasetDuplicate, "a" | "b"> & { swap: boolean }) | null
  >();
  private nextId = 1;

  private async entry(file: string): Promise<Entry | null> {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) return null;
    const known = this.entries.get(file);
    if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return known;
    const pending = this.reading.get(file);
    if (pending) return pending;
    const read = readGray(file)
      .then((g) => {
        const entry: Entry = {
          id: this.nextId++,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          fp: g?.fp ?? null,
          windows: new Map(),
        };
        this.entries.set(file, entry);
        return entry;
      })
      .finally(() => this.reading.delete(file));
    this.reading.set(file, read);
    return read;
  }

  private windows(entry: Entry, bucket: number): Windows | null {
    if (!entry.fp) return null;
    let w = entry.windows.get(bucket);
    if (!w) {
      w = windowsFor(entry.fp, bucket);
      entry.windows.set(bucket, w);
    }
    return w;
  }

  /** Compare one pair (a's id is the lower one); null when they're not duplicates. */
  private async compare(fileA: string, a: Entry, fileB: string, b: Entry) {
    if (a.size === b.size) {
      a.sha ??= sha256(fileA);
      b.sha ??= sha256(fileB);
      const [ha, hb] = await Promise.all([a.sha, b.sha]).catch(() => ["a", "b"]);
      if (ha === hb) return { kind: "same-file" as const, score: 1, swap: false };
    }
    if (!a.fp || !b.fp) return null;
    const whole = compareWhole(a.fp, b.fp);
    if (whole) return { ...whole, swap: false };
    const aInB = findCrop(a.fp, b.fp, this.windows(b, aspectBucket(a.fp.aspect)) as Windows);
    const bInA = findCrop(b.fp, a.fp, this.windows(a, aspectBucket(b.fp.aspect)) as Windows);
    const best =
      aInB && (!bInA || aInB.score >= bInA.score)
        ? { ...aInB, swap: false }
        : bInA
          ? { ...bInA, swap: true }
          : null;
    return best ? { kind: "crop" as const, score: best.score, swap: best.swap } : null;
  }

  /** The duplicates among `files` (names in `dir`). */
  async check(dir: string, files: string[]): Promise<DatasetDuplicates> {
    const read: { file: string; entry: Entry }[] = [];
    // A few at a time: sharp has its own threads, and this keeps memory flat.
    for (let i = 0; i < files.length; i += 4) {
      const batch = files.slice(i, i + 4);
      const entries = await Promise.all(batch.map((f) => this.entry(path.join(dir, f))));
      entries.forEach((entry, j) => {
        if (entry) read.push({ file: batch[j] as string, entry });
      });
    }
    // Files that are gone from this folder are forgotten (renamed, deleted or moved).
    const present = new Set(files.map((f) => path.join(dir, f)));
    for (const file of this.entries.keys())
      if (path.dirname(file) === dir && !present.has(file)) this.entries.delete(file);
    const found: DatasetDuplicate[] = [];
    let slice = performance.now();
    for (let i = 0; i < read.length; i++)
      for (let j = i + 1; j < read.length; j++) {
        let [x, y] = [read[i], read[j]] as [(typeof read)[number], (typeof read)[number]];
        if (x.entry.id > y.entry.id) [x, y] = [y, x];
        const key = `${x.entry.id}:${y.entry.id}`;
        let result = this.pairs.get(key);
        if (result === undefined) {
          result = await this.compare(
            path.join(dir, x.file),
            x.entry,
            path.join(dir, y.file),
            y.entry,
          );
          this.pairs.set(key, result);
        }
        if (result) {
          const [a, b] = result.swap ? [y.file, x.file] : [x.file, y.file];
          found.push({ kind: result.kind, score: Math.round(result.score * 1000) / 1000, a, b });
        }
        if (performance.now() - slice > SLICE_MS) {
          await breathe();
          slice = performance.now();
        }
      }
    found.sort(
      (p, q) =>
        ORDER.indexOf(p.kind) - ORDER.indexOf(q.kind) ||
        p.a.localeCompare(q.a, undefined, { numeric: true }),
    );
    return { checked: read.length, duplicates: found };
  }
}
