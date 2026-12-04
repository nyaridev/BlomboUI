/**
 * The math behind the dataset duplicate check (services/training/duplicates.ts): pure functions on
 * a small grayscale copy of each image (128 px on the long side), so comparing hundreds of
 * pictures takes a moment and nothing here touches the disk.
 *
 * - **The whole picture:** a 64-bit DCT hash (pHash) of it and of its mirror image. It stays the
 *   same through resizing, re-saving and small edits; a close hash is confirmed by correlating the
 *   two pictures on a 16×16 grid.
 * - **A part of another picture:** to ask "is A cut out of B", B is cut into windows shaped like A,
 *   at sizes from 35 % to 100 % of what fits and a twelfth of a window apart, each with a 64-bit
 *   hash of its 8×8 grid. A window whose hash is close to A's (or its mirror's) is nudged into
 *   place pixel by pixel and confirmed on the 16×16 grid. A crop smaller than about a third of the
 *   other picture's side isn't looked for.
 *
 * Pictures with too little contrast (a blank background) are never matched: on them every
 * hash and correlation is noise.
 *
 * These only find candidates: the correlations here ignore brightness, color and fine detail, so
 * two shots framed alike pass them. likeness.ts judges each candidate on the colors themselves.
 */

/** The long side of the gray copy everything works on. */
export const GRAY_SIDE = 128;

export interface Gray {
  w: number;
  h: number;
  /** 0–255, row by row. */
  px: Float32Array | Uint8Array;
}

export interface Fingerprint {
  /** width / height of the picture as training sees it. */
  aspect: number;
  w: number;
  h: number;
  /** Sums of the gray copy, (w + 1) × (h + 1), for any box's mean in four reads (128² × 255 fits
   * a float's 24 exact bits). */
  integral: Float32Array;
  phash: Hash;
  phashMirror: Hash;
  /** The 8×8 average hash of the whole picture, and of its mirror (for finding it in another). */
  hash8: Hash;
  hash8Mirror: Hash;
  /** The 8×8 grid, zero mean and unit length, and its mirror: a window's cheap first look. */
  grid8: Float32Array;
  grid8Mirror: Float32Array;
  /** The 16×16 grid, zero mean and unit length, and its mirror: their dot product correlates. */
  grid: Float32Array;
  gridMirror: Float32Array;
  /** Too little contrast to judge. */
  flat: boolean;
}

/** 64 bits as two 32-bit halves. */
export type Hash = [number, number];

const GRID = 16;
/** Gray levels of spread below which a picture or window is "flat". */
const FLAT_STD = 6;
/** pHash bits that may differ for the same picture, and the correlation that confirms it. */
export const WHOLE_BITS = 12;
const WHOLE_NCC = 0.9;
/** The same for a window of another picture; the 8×8 correlation a window needs to be looked at. */
export const CROP_BITS = 12;
const CROP_NCC = 0.92;
const CROP_FIRST_LOOK = 0.8;
/** A match this good ends the search: nothing better changes the answer. */
const CROP_SURE = 0.97;
/** Window sizes, as a share of the largest window of that shape that fits (about 10 % apart). */
const SCALES = [1, 0.9, 0.81, 0.73, 0.66, 0.59, 0.53, 0.48, 0.43, 0.39, 0.35];
/** A window narrower or shorter than this (in gray pixels) is too small to judge. */
const MIN_WINDOW = 14;

export function integralOf({ w, h, px }: Gray): Float32Array {
  const out = new Float32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += px[y * w + x] as number;
      out[(y + 1) * (w + 1) + x + 1] = (out[y * (w + 1) + x + 1] as number) + row;
    }
  }
  return out;
}

/** The mean of the box [x0, x1) × [y0, y1), rounded to whole pixels and at least one wide. */
function boxMean(
  fp: Pick<Fingerprint, "w" | "integral">,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const W = fp.w + 1;
  const a = Math.round(x0);
  const b = Math.max(a + 1, Math.round(x1));
  const c = Math.round(y0);
  const d = Math.max(c + 1, Math.round(y1));
  const I = fp.integral;
  const sum =
    (I[d * W + b] as number) -
    (I[c * W + b] as number) -
    (I[d * W + a] as number) +
    (I[c * W + a] as number);
  return sum / ((b - a) * (d - c));
}

/** The n×n grid of means over a box. */
export function gridMeans(
  fp: Pick<Fingerprint, "w" | "integral">,
  x: number,
  y: number,
  w: number,
  h: number,
  n: number,
): Float32Array {
  const out = new Float32Array(n * n);
  const cw = w / n;
  const ch = h / n;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      out[j * n + i] = boxMean(fp, x + i * cw, y + j * ch, x + (i + 1) * cw, y + (j + 1) * ch);
  return out;
}

/** Zero mean, unit length (for correlation by dot product), and the spread before it. */
export function normalize(v: Float32Array): { v: Float32Array; std: number } {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let ss = 0;
  for (const x of v) ss += (x - mean) ** 2;
  const norm = Math.sqrt(ss) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = ((v[i] as number) - mean) / norm;
  return { v: out, std: Math.sqrt(ss / v.length) };
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
}

/** A grid's left-right mirror. */
function mirrorGrid(v: Float32Array, n: number): Float32Array {
  const out = new Float32Array(v.length);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) out[y * n + x] = v[y * n + (n - 1 - x)] as number;
  return out;
}

/** 64 bits: each value above the threshold. */
function bitsAbove(v: ArrayLike<number>, threshold: number): Hash {
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < 32; i++) if ((v[i] as number) > threshold) lo |= 1 << i;
  for (let i = 0; i < 32; i++) if ((v[i + 32] as number) > threshold) hi |= 1 << i;
  return [lo >>> 0, hi >>> 0];
}

function popcount(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hamming(a: Hash, b: Hash): number {
  return popcount((a[0] ^ b[0]) >>> 0) + popcount((a[1] ^ b[1]) >>> 0);
}

function averageHash(grid8: Float32Array): Hash {
  let mean = 0;
  for (const x of grid8) mean += x;
  return bitsAbove(grid8, mean / grid8.length);
}

/** cos(π(2x + 1)k / 64) for the 8 lowest frequencies of a 32-point DCT. */
const COS = Array.from({ length: 8 }, (_, k) =>
  Float64Array.from({ length: 32 }, (_, x) => Math.cos((Math.PI * (2 * x + 1) * k) / 64)),
);

/**
 * The pHash of a 32×32 grid and of its mirror: the 8×8 lowest DCT frequencies, each above their
 * median. Mirroring flips the sign of the odd horizontal frequencies, so it needs no second DCT.
 */
function phashes(grid32: Float32Array): [Hash, Hash] {
  const rows = new Float64Array(32 * 8);
  for (let y = 0; y < 32; y++)
    for (let k = 0; k < 8; k++) {
      let s = 0;
      const c = COS[k] as Float64Array;
      for (let x = 0; x < 32; x++) s += (grid32[y * 32 + x] as number) * (c[x] as number);
      rows[y * 8 + k] = s;
    }
  const coef = new Float64Array(64);
  const mirrored = new Float64Array(64);
  for (let v = 0; v < 8; v++)
    for (let u = 0; u < 8; u++) {
      let s = 0;
      const c = COS[v] as Float64Array;
      for (let y = 0; y < 32; y++) s += (rows[y * 8 + u] as number) * (c[y] as number);
      coef[v * 8 + u] = s;
      mirrored[v * 8 + u] = u % 2 ? -s : s;
    }
  const median = (c: Float64Array) => {
    const sorted = Array.from(c.subarray(1)).sort((a, b) => a - b);
    return sorted[31] as number;
  };
  return [bitsAbove(coef, median(coef)), bitsAbove(mirrored, median(mirrored))];
}

export function fingerprint(gray: Gray, aspect = gray.w / gray.h): Fingerprint {
  const integral = integralOf(gray);
  const base = { w: gray.w, integral };
  const grid32 = gridMeans(base, 0, 0, gray.w, gray.h, 32);
  const [phash, phashMirror] = phashes(grid32);
  const grid8 = gridMeans(base, 0, 0, gray.w, gray.h, 8);
  const { v: grid, std } = normalize(gridMeans(base, 0, 0, gray.w, gray.h, GRID));
  return {
    aspect,
    w: gray.w,
    h: gray.h,
    integral,
    phash,
    phashMirror,
    hash8: averageHash(grid8),
    hash8Mirror: averageHash(mirrorGrid(grid8, 8)),
    grid8: normalize(grid8).v,
    grid8Mirror: normalize(mirrorGrid(grid8, 8)).v,
    grid,
    gridMirror: mirrorGrid(grid, GRID),
    flat: std < FLAT_STD,
  };
}

const closeAspect = (a: number, b: number, within: number) => Math.abs(Math.log(a / b)) <= within;

/** Two whole pictures: the same one (resized, re-saved, a little edited), mirrored, or neither. */
export function compareWhole(
  a: Fingerprint,
  b: Fingerprint,
): { kind: "same-picture" | "mirrored"; score: number } | null {
  if (a.flat || b.flat || !closeAspect(a.aspect, b.aspect, 0.08)) return null;
  if (hamming(a.phash, b.phash) <= WHOLE_BITS) {
    const score = dot(a.grid, b.grid);
    if (score >= WHOLE_NCC) return { kind: "same-picture", score };
  }
  if (hamming(a.phash, b.phashMirror) <= WHOLE_BITS) {
    const score = dot(a.gridMirror, b.grid);
    if (score >= WHOLE_NCC) return { kind: "mirrored", score };
  }
  return null;
}

/** A picture's windows of one shape: their 8×8 hashes and boxes (x, y, w, h in gray pixels). */
export interface Windows {
  hashes: Uint32Array;
  boxes: Float32Array;
  count: number;
}

/** Shapes are bucketed 4 % apart, so pictures of about the same shape share one set of windows. */
export const aspectBucket = (aspect: number) => Math.round(Math.log(aspect) / Math.log(1.04));

/** Scratch for windowsFor: one window's 8 × 8 means and its cell edges. */
const cell8 = new Float32Array(64);
const rowA = new Int32Array(8);
const rowB = new Int32Array(8);
const colA = new Int32Array(8);
const colB = new Int32Array(8);

/**
 * B's windows shaped like bucket `bucket`. The largest can be all of B: a copy with an edge
 * trimmed off is found that way, and the duplicate check calls such a part a copy.
 */
export function windowsFor(b: Fingerprint, bucket: number): Windows {
  const aspect = 1.04 ** bucket;
  const hashes: number[] = [];
  const boxes: number[] = [];
  const fit = Math.min(b.w, b.h * aspect);
  for (const r of SCALES) {
    const w = fit * r;
    const h = w / aspect;
    if (w < MIN_WINDOW || h < MIN_WINDOW) continue;
    const stepX = w / 12;
    const stepY = h / 12;
    const xs = positions(b.w - w, stepX);
    const ys = positions(b.h - h, stepY);
    // The 8 × 8 means read straight from the sums, cell edges rounded as boxMean rounds them:
    // gridMeans' numbers without its allocations (this runs for every window of every picture).
    const W = b.w + 1;
    const I = b.integral;
    for (const y of ys) {
      for (let j = 0; j < 8; j++) {
        rowA[j] = Math.round(y + (j * h) / 8);
        rowB[j] = Math.max((rowA[j] as number) + 1, Math.round(y + ((j + 1) * h) / 8));
      }
      for (const x of xs) {
        for (let i = 0; i < 8; i++) {
          colA[i] = Math.round(x + (i * w) / 8);
          colB[i] = Math.max((colA[i] as number) + 1, Math.round(x + ((i + 1) * w) / 8));
        }
        let sum = 0;
        let sq = 0;
        for (let j = 0; j < 8; j++) {
          const c = rowA[j] as number;
          const d = rowB[j] as number;
          for (let i = 0; i < 8; i++) {
            const a = colA[i] as number;
            const e = colB[i] as number;
            const m =
              ((I[d * W + e] as number) -
                (I[c * W + e] as number) -
                (I[d * W + a] as number) +
                (I[c * W + a] as number)) /
              ((e - a) * (d - c));
            cell8[j * 8 + i] = m;
            sum += m;
            sq += m * m;
          }
        }
        // A flat window never matches (scoreAt): not worth filing.
        if (Math.sqrt(Math.max(0, sq / 64 - (sum / 64) ** 2)) < FLAT_STD) continue;
        const [lo, hi] = averageHash(cell8);
        hashes.push(lo, hi);
        boxes.push(x, y, w, h);
      }
    }
  }
  return {
    hashes: Uint32Array.from(hashes),
    boxes: Float32Array.from(boxes),
    count: hashes.length / 2,
  };
}

/**
 * From 0 to `room`, evenly, at most `step` apart: a window is nudged half a step each way
 * (settle), so a wider gap could hide a match.
 */
function positions(room: number, step: number): number[] {
  if (room <= 0.5) return [0];
  const n = Math.ceil(room / step);
  return Array.from({ length: n + 1 }, (_, i) => (i * room) / n);
}

/**
 * The 16×16 correlation of `grid` with B's box at (x, y); -1 where it's flat or off the edge.
 * `grid` is zero mean and unit length, so the box's mean drops out of the dot product. Called
 * for every nudge of every window, so it allocates nothing.
 */
function scoreAt(b: Fingerprint, x: number, y: number, w: number, h: number, grid: Float32Array) {
  if (x < 0 || y < 0 || x + w > b.w + 0.5 || y + h > b.h + 0.5) return -1;
  const cw = w / GRID;
  const ch = h / GRID;
  let sum = 0;
  let sq = 0;
  let d = 0;
  for (let j = 0; j < GRID; j++)
    for (let i = 0; i < GRID; i++) {
      const m = boxMean(b, x + i * cw, y + j * ch, x + (i + 1) * cw, y + (j + 1) * ch);
      sum += m;
      sq += m * m;
      d += (grid[j * GRID + i] as number) * m;
    }
  const cells = GRID * GRID;
  const ss = sq - (sum * sum) / cells;
  if (Math.sqrt(Math.max(ss, 0) / cells) < FLAT_STD) return -1;
  return d / Math.sqrt(ss);
}

/**
 * A window nudged to where it correlates best with `grid`: within half a step (a 24th of the
 * window) each way, every other pixel first, then the pixels around the best of those.
 */
function settle(
  b: Fingerprint,
  box: ArrayLike<number>,
  grid: Float32Array,
): { score: number; x: number; y: number } {
  const [x0, y0, w, h] = Array.from(box) as [number, number, number, number];
  const reachX = Math.ceil(w / 24);
  const reachY = Math.ceil(h / 24);
  let best = { score: -1, x: x0, y: y0 };
  for (let dy = -reachY; dy <= reachY; dy += 2)
    for (let dx = -reachX; dx <= reachX; dx += 2) {
      const score = scoreAt(b, x0 + dx, y0 + dy, w, h, grid);
      if (score > best.score) best = { score, x: x0 + dx, y: y0 + dy };
    }
  const { x: bx, y: by } = best;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const score = scoreAt(b, bx + dx, by + dy, w, h, grid);
      if (score > best.score) best = { score, x: bx + dx, y: by + dy };
    }
  return best;
}

/** Where A may be in B (in B's gray pixels), and whether mirrored. */
export interface CropMatch {
  score: number;
  mirrored: boolean;
  box: { x: number; y: number; w: number; h: number };
}

/**
 * Whether A may be a part of B, given B's windows shaped like A: the best match, or null. `only`
 * (ascending) limits it to the windows a hash index found near A's hashes.
 */
export function findCrop(
  a: Fingerprint,
  b: Fingerprint,
  windows: Windows,
  only?: ArrayLike<number>,
): CropMatch | null {
  if (a.flat || b.flat) return null;
  let best: CropMatch | null = null;
  const count = only ? only.length : windows.count;
  for (let n = 0; n < count; n++) {
    const i = only ? (only[n] as number) : n;
    const win: Hash = [windows.hashes[2 * i] as number, windows.hashes[2 * i + 1] as number];
    const box = windows.boxes.subarray(4 * i, 4 * i + 4);
    let look: Float32Array | null = null;
    for (const mirrored of [false, true]) {
      if (hamming(mirrored ? a.hash8Mirror : a.hash8, win) > CROP_BITS) continue;
      // A cheap first look on the 8×8 grid before nudging it into place.
      look ??= normalize(
        gridMeans(b, box[0] as number, box[1] as number, box[2] as number, box[3] as number, 8),
      ).v;
      if (dot(mirrored ? a.grid8Mirror : a.grid8, look) < CROP_FIRST_LOOK) continue;
      const { score, x, y } = settle(b, box, mirrored ? a.gridMirror : a.grid);
      if (score >= CROP_NCC && (!best || score > best.score))
        best = { score, mirrored, box: { x, y, w: box[2] as number, h: box[3] as number } };
      if (best && best.score >= CROP_SURE) return best;
    }
  }
  return best;
}
