/**
 * A dataset's duplicate check (ADR-0023 §6, Update 2026-11-27): the same file twice, the same
 * picture resized, re-saved or mirrored, and a picture that's a part of another. It runs when
 * the dataset panel's Find duplicates asks (services/training/datasets.ts keeps its progress).
 *
 * Two steps: gray fingerprints find candidates by shape (fingerprint.ts), and each candidate is
 * judged on a color copy, lined up and compared cell by cell (likeness.ts), so pictures that are
 * only framed alike don't count. It never stalls the server: each image is read once (128 px,
 * EXIF rotation applied, transparency on white) into its gray fingerprint and a 64 px color copy,
 * kept by path, size and time; a candidate gets a quick look on the small copies first, and only
 * one that passes reads larger color copies, a few kept at a time; the comparing gives the event
 * loop back every few milliseconds; and every pair compared is remembered, so a second check only
 * compares new images. Byte-for-byte copies are only hashed when two files are the same size.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { DatasetDuplicate, DatasetDuplicates } from "../../../shared/training.ts";
import {
  aspectBucket,
  type CropMatch,
  compareWhole,
  type Fingerprint,
  findCrop,
  fingerprint,
  GRAY_SIDE,
  type Windows,
  windowsFor,
} from "./fingerprint.ts";
import {
  COLOR_SIDE,
  fittedBox,
  judge,
  moveBox,
  type Picture,
  pictureOf,
  roughlySame,
} from "./likeness.ts";

interface Entry {
  /** Fingerprints are compared by this, so a changed file starts its pairs over. */
  id: number;
  size: number;
  mtimeMs: number;
  fp: Fingerprint | null;
  /** Its small color copy (likeness.ts), for a quick look before reading a larger one. */
  small: Picture | null;
  /** Its width as it's shown (EXIF rotation applied). */
  width: number;
  sha?: Promise<string>;
  /** Windows by shape bucket, made when first needed. */
  windows: Map<number, Windows>;
}

const ORDER: DatasetDuplicate["kind"][] = ["same-file", "same-picture", "mirrored", "crop"];
/** How long one slice of comparing may run before the event loop gets a turn. */
const SLICE_MS = 8;
/** A part that covers this much of the other picture is a trimmed copy of it. */
const WHOLE_SHARE = 0.85;
/** Color copies kept at once (about 0.6 MB each in sums): alike pictures meet again and again. */
const COLOR_KEPT = 32;

export interface CheckProgress {
  phase: "reading" | "comparing";
  done: number;
  total: number;
}
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Every other pixel's 2 × 2 average (an odd last row or column is left out). */
function half(w: number, h: number, rgb: ArrayLike<number>, channels: number): Picture {
  const hw = Math.max(1, Math.floor(w / 2));
  const hh = Math.max(1, Math.floor(h / 2));
  const out = new Uint8Array(hw * hh * 3);
  for (let y = 0; y < hh; y++)
    for (let x = 0; x < hw; x++)
      for (let k = 0; k < 3; k++) {
        const at = (dx: number, dy: number) =>
          rgb[
            (Math.min(2 * y + dy, h - 1) * w + Math.min(2 * x + dx, w - 1)) * channels + k
          ] as number;
        out[(y * hw + x) * 3 + k] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
      }
  return pictureOf(hw, hh, out);
}

async function readSmall(
  file: string,
): Promise<{ fp: Fingerprint; small: Picture; width: number } | null> {
  try {
    const meta = await sharp(file, { failOn: "none" }).metadata();
    const turned = (meta.orientation ?? 1) >= 5;
    const w = (turned ? meta.height : meta.width) ?? 1;
    const h = (turned ? meta.width : meta.height) ?? 1;
    const { data, info } = await sharp(file, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize(GRAY_SIDE, GRAY_SIDE, { fit: "inside" })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const c = info.channels;
    const px = new Uint8Array(info.width * info.height);
    for (let i = 0; i < px.length; i++)
      px[i] = Math.round(
        0.2126 * (data[i * c] as number) +
          0.7152 * (data[i * c + 1] as number) +
          0.0722 * (data[i * c + 2] as number),
      );
    return {
      fp: fingerprint({ w: info.width, h: info.height, px }, w / h),
      small: half(info.width, info.height, data, c),
      width: w,
    };
  } catch {
    // Not an image sharp can read: it's never anyone's duplicate.
    return null;
  }
}

/** The color copy a candidate pair is judged on; `width` is the file's, as it's shown. */
async function readColor(file: string, width: number): Promise<Picture | null> {
  try {
    const { data, info } = await sharp(file, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize(COLOR_SIDE, COLOR_SIDE, { fit: "inside", withoutEnlargement: true })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return pictureOf(info.width, info.height, data, info.channels, width / info.width);
  } catch {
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
  /** Color copies by entry id, least recently used first. */
  private readonly colors = new Map<number, Promise<Picture | null>>();

  private color(file: string, entry: Entry): Promise<Picture | null> {
    let picture = this.colors.get(entry.id);
    if (picture) this.colors.delete(entry.id);
    else picture = readColor(file, entry.width);
    this.colors.set(entry.id, picture);
    if (this.colors.size > COLOR_KEPT)
      this.colors.delete(this.colors.keys().next().value as number);
    return picture;
  }

  private async entry(file: string): Promise<Entry | null> {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) return null;
    const known = this.entries.get(file);
    if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return known;
    const pending = this.reading.get(file);
    if (pending) return pending;
    const read = readSmall(file)
      .then((g) => {
        const entry: Entry = {
          id: this.nextId++,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          fp: g?.fp ?? null,
          small: g?.small ?? null,
          width: g?.width ?? 1,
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
    const aInB = findCrop(a.fp, b.fp, this.windows(b, aspectBucket(a.fp.aspect)) as Windows);
    const bInA = findCrop(b.fp, a.fp, this.windows(a, aspectBucket(b.fp.aspect)) as Windows);
    if (!a.small || !b.small) return null;
    // Candidates by shape: now the colors decide, a quick look on the small copies first.
    const sa = a.small;
    const sb = b.small;
    // Both ways round: a picture alike left and right can look like its mirror image in shape
    // (or the other way), so the colors decide which it is.
    const turns = whole ? (whole.kind === "mirrored" ? [true, false] : [false, true]) : [];
    const wholeTurns = turns.filter((m) => roughlySame(sa, sb, fittedBox(sa, sb), m));
    const wholeLooks = wholeTurns.length > 0;
    /** A part worth a look: not nearly all of the other when the whole passed already. */
    const part = (m: CropMatch | null, part: Picture, of: Picture, ofFp: Fingerprint) => {
      if (!m) return false;
      const nearWhole = (m.box.w * m.box.h) / (ofFp.w * ofFp.h) >= WHOLE_SHARE;
      if (wholeLooks && nearWhole) return false;
      return roughlySame(part, of, moveBox(m.box, ofFp, of), m.mirrored, true, !nearWhole);
    };
    const tries = [
      part(aInB, sa, sb, b.fp) ? { m: aInB as CropMatch, swap: false } : null,
      part(bInA, sb, sa, a.fp) ? { m: bInA as CropMatch, swap: true } : null,
    ].filter((t) => t !== null);
    if (!wholeLooks && !tries.length) return null;
    const [pa, pb] = await Promise.all([this.color(fileA, a), this.color(fileB, b)]);
    if (!pa || !pb) return null;
    for (const mirrored of wholeTurns) {
      const r = judge(pa, pb, fittedBox(pa, pb), mirrored);
      if (r.same)
        return {
          kind: mirrored ? ("mirrored" as const) : ("same-picture" as const),
          score: r.alike,
          swap: false,
        };
    }
    /** A crop found on the gray copies, its box moved to the color copy's pixels. */
    const crop = (part: Picture, of: Picture, ofFp: Fingerprint, m: CropMatch) =>
      judge(part, of, moveBox(m.box, ofFp, of), m.mirrored);
    tries.sort((x, y) => y.m.score - x.m.score);
    for (const t of tries) {
      const of = t.swap ? pa : pb;
      const r = t.swap ? crop(pb, pa, a.fp, t.m) : crop(pa, pb, b.fp, t.m);
      if (!r.same) continue;
      // Nearly all of the other (an edge trimmed off): a copy, not a cut-out.
      const kind =
        (r.box.w * r.box.h) / (of.w * of.h) >= WHOLE_SHARE
          ? t.m.mirrored
            ? ("mirrored" as const)
            : ("same-picture" as const)
          : ("crop" as const);
      return { kind, score: r.alike, swap: t.swap };
    }
    return null;
  }

  /**
   * The duplicates among `files` (names in `dir`), or null once `stopped` says so. `progress`
   * hears about every few images read and every slice of pairs compared.
   */
  async check(
    dir: string,
    files: string[],
    opts: { progress?: (p: CheckProgress) => void; stopped?: () => boolean } = {},
  ): Promise<DatasetDuplicates | null> {
    const stopped = opts.stopped ?? (() => false);
    const read: { file: string; entry: Entry }[] = [];
    // A few at a time: sharp has its own threads, and this keeps memory flat.
    for (let i = 0; i < files.length; i += 4) {
      if (stopped()) return null;
      const batch = files.slice(i, i + 4);
      const entries = await Promise.all(batch.map((f) => this.entry(path.join(dir, f))));
      entries.forEach((entry, j) => {
        if (entry) read.push({ file: batch[j] as string, entry });
      });
      opts.progress?.({
        phase: "reading",
        done: Math.min(i + 4, files.length),
        total: files.length,
      });
    }
    // Files that are gone from this folder are forgotten (renamed, deleted or moved).
    const present = new Set(files.map((f) => path.join(dir, f)));
    for (const file of this.entries.keys())
      if (path.dirname(file) === dir && !present.has(file)) this.entries.delete(file);
    const found: DatasetDuplicate[] = [];
    const pairCount = (read.length * (read.length - 1)) / 2;
    let done = 0;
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
        done++;
        if (performance.now() - slice > SLICE_MS) {
          opts.progress?.({ phase: "comparing", done, total: pairCount });
          await breathe();
          if (stopped()) return null;
          slice = performance.now();
        }
      }
    opts.progress?.({ phase: "comparing", done, total: pairCount });
    found.sort(
      (p, q) =>
        ORDER.indexOf(p.kind) - ORDER.indexOf(q.kind) ||
        p.a.localeCompare(q.a, undefined, { numeric: true }),
    );
    return { files: read.map((r) => r.file), duplicates: found };
  }
}
