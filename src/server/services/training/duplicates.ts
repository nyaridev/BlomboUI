/**
 * A dataset's duplicate check (ADR-0023 §6, Update 2026-11-27): the same file twice, the same
 * picture resized, re-saved or mirrored, and a picture that's a part of another. It runs when
 * the dataset panel's Find duplicates asks (services/training/datasets.ts keeps its progress).
 *
 * Two steps: gray fingerprints find candidates by shape (fingerprint.ts), and each candidate is
 * judged on a color copy, lined up and compared cell by cell (likeness.ts), so pictures that are
 * only framed alike don't count. Pairs are never compared one by one: candidates come from hash
 * indexes (hashindex.ts, as Scrappy finds its copies), so the work grows with the images, not with
 * their pairs: exact copies by file size, whole copies and mirrors by their DCT hashes, cut-outs by
 * the hashes of every other picture's windows shaped like them. It never stalls the server: each
 * image is read once (128 px,
 * EXIF rotation applied, transparency on white) into its gray fingerprint and a 64 px color copy,
 * kept by path, size and time; a candidate gets a quick look on the small copies first, and only
 * one that passes reads larger color copies, a few kept at a time; the comparing gives the event
 * loop back every few milliseconds; and every candidate judged is remembered, so a second check
 * only judges new ones. Byte-for-byte copies are only hashed when two files are the same size.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type {
  DatasetDuplicate,
  DatasetDuplicates,
  DuplicatePhase,
} from "../../../shared/training.ts";
import {
  aspectBucket,
  CROP_BITS,
  type CropMatch,
  compareWhole,
  type Fingerprint,
  findCrop,
  fingerprint,
  GRAY_SIDE,
  WHOLE_BITS,
  type Windows,
  windowsFor,
} from "./fingerprint.ts";
import { HashIndex } from "./hashindex.ts";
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
/** Images read at once (each decoded through sharp's own threads). */
const READ_AT_ONCE = 8;
/** How long one slice of comparing may run before the event loop gets a turn. */
const SLICE_MS = 8;
/** A part that covers this much of the other picture is a trimmed copy of it. */
const WHOLE_SHARE = 0.85;
/** Color copies kept at once (about 0.6 MB each in sums): alike pictures meet again and again. */
const COLOR_KEPT = 32;

/** A pair worth judging, by place in the images read (i < j), and the windows each was found in. */
interface Candidate {
  i: number;
  j: number;
  iInJ: number[];
  jInI: number[];
}

export interface CheckProgress {
  phase: DuplicatePhase;
  done: number;
  total: number;
}
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Every other pixel's 2 × 2 average; an odd last row or column is averaged with itself, so the
 * copy still covers the whole picture (boxes are carried onto it by its size).
 */
function half(w: number, h: number, rgb: ArrayLike<number>, channels: number): Picture {
  const hw = Math.ceil(w / 2);
  const hh = Math.ceil(h / 2);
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
  /** Each folder's last candidates, by the images they were found among. */
  private readonly found = new Map<string, { key: string; candidates: Candidate[] }>();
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

  /**
   * Compare one candidate pair (a's id is the lower one); null when they're not duplicates. `aInB`
   * and `bInA`: the windows of the other picture the crop index found near each one's hashes.
   */
  private async compare(
    fileA: string,
    a: Entry,
    fileB: string,
    b: Entry,
    aInBAt: number[],
    bInAAt: number[],
  ) {
    if (a.size === b.size) {
      a.sha ??= sha256(fileA);
      b.sha ??= sha256(fileB);
      const [ha, hb] = await Promise.all([a.sha, b.sha]).catch(() => ["a", "b"]);
      if (ha === hb) return { kind: "same-file" as const, score: 1, swap: false };
    }
    if (!a.fp || !b.fp) return null;
    const whole = compareWhole(a.fp, b.fp);
    const aInB = aInBAt.length
      ? findCrop(a.fp, b.fp, this.windows(b, aspectBucket(a.fp.aspect)) as Windows, aInBAt)
      : null;
    const bInA = bInAAt.length
      ? findCrop(b.fp, a.fp, this.windows(a, aspectBucket(b.fp.aspect)) as Windows, bInAAt)
      : null;
    if (!a.small || !b.small) return null;
    // Candidates by shape: now the colors decide, a quick look on the small copies first.
    const sa = a.small;
    const sb = b.small;
    // Both ways round: a picture alike left and right can look like its mirror image in shape
    // (or the other way), so the colors decide which it is.
    const turns = whole ? (whole.kind === "mirrored" ? [true, false] : [false, true]) : [];
    // Of another shape, one may be the other with an edge trimmed off (either one): look both ways,
    // nudge the centered box, which is a little off, and allow a part's room.
    const trimmed = Math.abs(Math.log(a.fp.aspect / b.fp.aspect)) > 0.01;
    const wholeTries: { mirrored: boolean; swap: boolean }[] = [];
    for (const mirrored of turns)
      for (const swap of trimmed ? [false, true] : [false]) {
        const [p, o] = swap ? [sb, sa] : [sa, sb];
        if (roughlySame(p, o, fittedBox(p, o), mirrored, trimmed, trimmed))
          wholeTries.push({ mirrored, swap });
      }
    const wholeLooks = wholeTries.length > 0;
    /**
     * A part worth a look: not nearly all of the other when the whole pictures already passed
     * their quick look (the judgment lines that copy up itself). A copy trimmed evenly all round
     * keeps its shape, so the whole look didn't nudge it: the part's box has to. Every part gets
     * a part's room: its box comes from a window of a rounded shape, carried between copies.
     */
    const part = (m: CropMatch | null, part: Picture, of: Picture, ofFp: Fingerprint) => {
      if (!m) return false;
      const nearWhole = (m.box.w * m.box.h) / (ofFp.w * ofFp.h) >= WHOLE_SHARE;
      if (wholeLooks && nearWhole) return false;
      return roughlySame(part, of, moveBox(m.box, ofFp, of), m.mirrored, true, true);
    };
    const tries = [
      part(aInB, sa, sb, b.fp) ? { m: aInB as CropMatch, swap: false } : null,
      part(bInA, sb, sa, a.fp) ? { m: bInA as CropMatch, swap: true } : null,
    ].filter((t) => t !== null);
    if (!wholeLooks && !tries.length) return null;
    const [pa, pb] = await Promise.all([this.color(fileA, a), this.color(fileB, b)]);
    if (!pa || !pb) return null;
    for (const t of wholeTries) {
      const [p, o] = t.swap ? [pb, pa] : [pa, pb];
      const r = judge(p, o, fittedBox(p, o), t.mirrored);
      if (r.same)
        return {
          kind: t.mirrored ? ("mirrored" as const) : ("same-picture" as const),
          score: r.alike,
          swap: t.swap,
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
   * The pairs worth judging among `read` (by their place in it, i < j), found through indexes:
   * files of the same size (maybe the same bytes), whole pictures whose hashes (or mirror hashes)
   * are close, and pictures whose hash is close to a window of the other's (a cut-out), with the
   * windows each was found in. Null once `breather` says it was stopped. `tick` hears each step
   * (an image looked up, an image's windows filed).
   */
  private async candidates(
    read: { file: string; entry: Entry }[],
    breather: () => Promise<boolean>,
    tick: (done: number, total: number) => void,
  ): Promise<Candidate[] | null> {
    const pairs = new Map<number, Candidate>();
    const pair = (p: number, q: number) => {
      const [i, j] = p < q ? [p, q] : [q, p];
      const key = i * read.length + j;
      let c = pairs.get(key);
      if (!c) {
        c = { i, j, iInJ: [], jInI: [] };
        pairs.set(key, c);
      }
      return c;
    };
    // The same bytes: only files of the same size can be.
    const bySize = new Map<number, number[]>();
    for (const [i, r] of read.entries())
      bySize.set(r.entry.size, [...(bySize.get(r.entry.size) ?? []), i]);
    for (const same of bySize.values())
      for (let p = 0; p < same.length; p++)
        for (let q = p + 1; q < same.length; q++) pair(same[p] as number, same[q] as number);

    const withFp = read.flatMap((r, i) => (r.entry.fp ? [{ i, fp: r.entry.fp }] : []));
    const parts = withFp.filter((w) => !w.fp.flat);
    const buckets = new Set(parts.map((w) => aspectBucket(w.fp.aspect)));
    // Steps: each picture looked up whole, then per shape every picture's windows filed and the
    // pictures of that shape looked up.
    const total = withFp.length + buckets.size * parts.length + parts.length;
    let done = 0;
    const step = async () => {
      tick(++done, total);
      return breather();
    };
    // Whole pictures and mirror images: close DCT hashes.
    const whole = new HashIndex(Uint32Array.from(withFp.flatMap((w) => w.fp.phash)));
    for (const [k, w] of withFp.entries()) {
      for (const hash of [w.fp.phash, w.fp.phashMirror])
        whole.query(hash[0], hash[1], WHOLE_BITS, (id) => {
          if (id !== k) pair(w.i, (withFp[id] as (typeof withFp)[number]).i);
        });
      if (!(await step())) return null;
    }

    // Cut-outs: each shape's windows of every picture, filed by hash, looked up by the pictures
    // of that shape.
    for (const bucket of buckets) {
      const all: Windows[] = [];
      for (const w of parts) {
        all.push(this.windows((read[w.i] as (typeof read)[number]).entry, bucket) as Windows);
        if (!(await step())) return null;
      }
      const count = all.reduce((n, w) => n + w.count, 0);
      const hashes = new Uint32Array(2 * count);
      const owner = new Uint32Array(count);
      const at = new Uint32Array(count);
      let k = 0;
      for (const [p, windows] of all.entries()) {
        hashes.set(windows.hashes, 2 * k);
        owner.fill((parts[p] as (typeof parts)[number]).i, k, k + windows.count);
        for (let n = 0; n < windows.count; n++) at[k + n] = n;
        k += windows.count;
      }
      const index = new HashIndex(hashes);
      for (const w of parts) {
        if (aspectBucket(w.fp.aspect) !== bucket) continue;
        const near = new Map<number, Set<number>>();
        for (const hash of [w.fp.hash8, w.fp.hash8Mirror])
          index.query(hash[0], hash[1], CROP_BITS, (id) => {
            const of = owner[id] as number;
            if (of === w.i) return;
            let set = near.get(of);
            if (!set) {
              set = new Set();
              near.set(of, set);
            }
            set.add(at[id] as number);
          });
        for (const [of, windows] of near) {
          const c = pair(w.i, of);
          (w.i === c.i ? c.iInJ : c.jInI).push(...[...windows].sort((p, q) => p - q));
        }
        if (!(await step())) return null;
      }
    }
    return [...pairs.values()];
  }

  /**
   * The duplicates among `files` (names in `dir`), or null once `stopped` says so. `progress`
   * hears each stage: images read, images looked up for candidates, candidates judged.
   */
  async check(
    dir: string,
    files: string[],
    opts: { progress?: (p: CheckProgress) => void; stopped?: () => boolean } = {},
  ): Promise<DatasetDuplicates | null> {
    const started = performance.now();
    const stopped = opts.stopped ?? (() => false);
    const read: { file: string; entry: Entry }[] = [];
    // A few at a time: sharp has its own threads, and this keeps memory flat.
    for (let i = 0; i < files.length; i += READ_AT_ONCE) {
      if (stopped()) return null;
      const batch = files.slice(i, i + READ_AT_ONCE);
      const entries = await Promise.all(batch.map((f) => this.entry(path.join(dir, f))));
      entries.forEach((entry, j) => {
        if (entry) read.push({ file: batch[j] as string, entry });
      });
      opts.progress?.({
        phase: "reading",
        done: Math.min(i + READ_AT_ONCE, files.length),
        total: files.length,
      });
    }
    // Files that are gone from this folder are forgotten (renamed, deleted or moved).
    const present = new Set(files.map((f) => path.join(dir, f)));
    for (const file of this.entries.keys())
      if (path.dirname(file) === dir && !present.has(file)) this.entries.delete(file);
    let slice = performance.now();
    /** A turn for the event loop every few milliseconds; false once stopped. */
    const breather = async () => {
      if (performance.now() - slice <= SLICE_MS) return true;
      await breathe();
      slice = performance.now();
      return !stopped();
    };
    // The same images as last time (a check stopped, or run again): the same candidates.
    const key = read.map((r) => `${r.entry.id}`).join(",");
    let candidates = this.found.get(dir)?.key === key ? this.found.get(dir)?.candidates : null;
    if (!candidates) {
      opts.progress?.({ phase: "finding", done: 0, total: read.length });
      candidates = await this.candidates(read, breather, (done, total) =>
        opts.progress?.({ phase: "finding", done, total }),
      );
      if (!candidates) return null;
      this.found.set(dir, { key, candidates });
    }
    opts.progress?.({ phase: "comparing", done: 0, total: candidates.length });

    const found: DatasetDuplicate[] = [];
    let done = 0;
    for (const c of candidates) {
      let [x, y] = [read[c.i], read[c.j]] as [(typeof read)[number], (typeof read)[number]];
      let [xInY, yInX] = [c.iInJ, c.jInI];
      if (x.entry.id > y.entry.id) [x, y, xInY, yInX] = [y, x, yInX, xInY];
      const key = `${x.entry.id}:${y.entry.id}`;
      let result = this.pairs.get(key);
      if (result === undefined) {
        result = await this.compare(
          path.join(dir, x.file),
          x.entry,
          path.join(dir, y.file),
          y.entry,
          xInY,
          yInX,
        );
        this.pairs.set(key, result);
      }
      if (result) {
        const [a, b] = result.swap ? [y.file, x.file] : [x.file, y.file];
        found.push({ kind: result.kind, score: Math.round(result.score * 1000) / 1000, a, b });
      }
      done++;
      if (performance.now() - slice > SLICE_MS) {
        opts.progress?.({ phase: "comparing", done, total: candidates.length });
        if (!(await breather())) return null;
      }
    }
    opts.progress?.({ phase: "comparing", done, total: candidates.length });
    found.sort(
      (p, q) =>
        ORDER.indexOf(p.kind) - ORDER.indexOf(q.kind) ||
        p.a.localeCompare(q.a, undefined, { numeric: true }),
    );
    return {
      files: read.map((r) => r.file),
      duplicates: found,
      seconds: Math.round((performance.now() - started) / 100) / 10,
    };
  }
}
