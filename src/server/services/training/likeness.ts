/**
 * The last word on a pair the duplicate check's gray fingerprints flagged
 * (services/training/duplicates.ts). fingerprint.ts finds candidates by shape alone: its
 * correlations ignore brightness, color and fine detail, so two shots framed alike pass it. Here
 * the colors themselves have to agree, in two steps:
 *
 * - **A quick look** (`roughlySame`) on the small color copy every image keeps (SMALL_SIDE): the
 *   box's mean colors on a 16×16 grid (coarser for a small box), barely lined up. Pictures with
 *   other light, colors or details stop here, which is most of a dataset of shots framed alike.
 * - **The judgment** (`judge`) on a color copy read for the pair (COLOR_SIDE): the box is fitted
 *   in size and position, coarse then fine, and the colors are compared cell by cell. Both the
 *   mean difference and the cells that differ most must stay within what resizing and re-saving
 *   change: a floor for compression noise plus a share of the picture's own spread (so two dark
 *   pictures don't pass for being dark). Copies differ a little everywhere; two shots alike in
 *   most places differ a lot in a few (an eye, a strand of hair).
 *
 * Pure: pictures in, numbers out.
 */

/** The long side of the small color copy kept for every image, and of the one read for a pair. */
export const SMALL_SIDE = 64;
export const COLOR_SIDE = 256;
/**
 * The quick look's grid, and the share of the judgment's limit it may use: whole copies land under
 * 0.13 of it, pictures framed alike mostly far above (measured on 150 alike portraits: 2 pairs in
 * 11,000 under 0.25). A part's box, found on the gray copies, is first nudged a pixel and a few
 * percent in size (ROUGH_NUDGE) to line it up, and gets more room: a copy trimmed and resized to
 * another scale samples fine detail differently on these small copies, landing near 0.5.
 */
const ROUGH = 16;
const ROUGH_SHARE = 0.3;
const ROUGH_SHARE_PART = 0.6;
const ROUGH_NUDGE = { size: [1, 0.975, 1.025, 0.95, 1.05] };
/**
 * The grids the fitting works on, coarse then fine, and the finest the peak is judged on. A
 * picture with fewer pixels of its own (a small copy, a small cut-out) is judged on a coarser one,
 * at least PEAK_PIXELS of the smaller one's own pixels a cell: finer, a sharp copy and a blurry
 * one differ at every edge.
 */
const COARSE = 12;
const FINE = 48;
const PEAK_GRID = 96;
const PEAK_PIXELS = 3;
/**
 * How far each round of fitting looks (a share of the box: size and place), its step, and whether
 * width and height move apart (every copy rounds its sides, so a box carried between them, or found
 * in a window of a rounded shape, is a little off in shape too; on the first, coarsest grid that
 * freedom fits the wrong box).
 */
const ROUNDS = [
  { grid: COARSE, span: 0.06, step: 0.03, shape: false },
  { grid: COARSE, span: 0.015, step: 0.015, shape: true },
  { grid: 24, span: 0.0075, step: 0.0075, shape: true },
  { grid: FINE, span: 0.003, step: 0.003, shape: true },
] as const;
/** The mean difference per cell and channel (0–255) copies may have: floor + share of spread. */
const FLOOR = 2.5;
const SHARE = 0.1;
/** The same for the cells that differ most (this percentile, on the peak grid). */
const PEAK = 0.98;
const PEAK_FLOOR = 4;
const PEAK_SHARE = 0.15;

/** A picture's color sums, (w + 1) × (h + 1) × 3, for any box's mean color in a few reads. */
export interface Picture {
  w: number;
  h: number;
  sums: Float32Array | Float64Array;
  /** The file's pixels per pixel of this copy. */
  scale: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A picture's sums. Float32 is exact while w × h × 255 stays under 2²⁴ (both copies here: 256 ×
 * 256 × 255 is just under); larger pictures get Float64.
 */
export function pictureOf(
  w: number,
  h: number,
  px: ArrayLike<number>,
  channels = 3,
  scale = 1,
): Picture {
  const W = w + 1;
  const size = W * (h + 1) * 3;
  const sums = w * h * 255 < 2 ** 24 ? new Float32Array(size) : new Float64Array(size);
  const row = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    row.fill(0);
    for (let x = 0; x < w; x++)
      for (let k = 0; k < 3; k++) {
        row[k] = (row[k] as number) + (px[(y * w + x) * channels + k] as number);
        sums[((y + 1) * W + x + 1) * 3 + k] =
          (sums[(y * W + x + 1) * 3 + k] as number) + (row[k] as number);
      }
  }
  return { w, h, sums, scale };
}

/**
 * The n × n grid of a box's mean colors (n·n·3 values), or its left-right mirror. The sums are
 * read bilinearly between pixels: exact for a picture whose pixels are flat squares, so boxes of
 * any fractional size and place get their true mean.
 */
export function cells(p: Picture, box: Box, n: number, mirrored = false): Float32Array {
  const W = p.w + 1;
  const s = p.sums;
  const x0 = new Int32Array(n + 1);
  const fx = new Float64Array(n + 1);
  const y0 = new Int32Array(n + 1);
  const fy = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const x = Math.min(Math.max(box.x + (box.w * i) / n, 0), p.w);
    const y = Math.min(Math.max(box.y + (box.h * i) / n, 0), p.h);
    x0[i] = Math.min(Math.floor(x), p.w - 1);
    fx[i] = x - (x0[i] as number);
    y0[i] = Math.min(Math.floor(y), p.h - 1);
    fy[i] = y - (y0[i] as number);
  }
  const corners = new Float64Array((n + 1) * (n + 1) * 3);
  for (let j = 0; j <= n; j++) {
    const top = (y0[j] as number) * W;
    const v = fy[j] as number;
    for (let i = 0; i <= n; i++) {
      const a = (top + (x0[i] as number)) * 3;
      const c = a + W * 3;
      const u = fx[i] as number;
      const o = (j * (n + 1) + i) * 3;
      for (let k = 0; k < 3; k++) {
        const sa = s[a + k] as number;
        const sb = s[a + 3 + k] as number;
        const sc = s[c + k] as number;
        const sd = s[c + 3 + k] as number;
        corners[o + k] = sa + (sb - sa) * u + (sc - sa) * v + (sa - sb - sc + sd) * u * v;
      }
    }
  }
  const area = (box.w / n) * (box.h / n);
  const out = new Float32Array(n * n * 3);
  const row = (n + 1) * 3;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const o = (j * (n + 1) + i) * 3;
      const to = (j * n + (mirrored ? n - 1 - i : i)) * 3;
      for (let k = 0; k < 3; k++)
        out[to + k] =
          ((corners[o + row + 3 + k] as number) -
            (corners[o + row + k] as number) -
            (corners[o + 3 + k] as number) +
            (corners[o + k] as number)) /
          area;
    }
  return out;
}

/** A whole picture's grids, kept per picture: one picture is compared with many. */
const ownCells = new WeakMap<Picture, Map<string, Float32Array>>();
function wholeCells(p: Picture, n: number, mirrored: boolean): Float32Array {
  let kept = ownCells.get(p);
  if (!kept) {
    kept = new Map();
    ownCells.set(p, kept);
  }
  const key = `${n}${mirrored ? "m" : ""}`;
  let v = kept.get(key);
  if (!v) {
    v = cells(p, whole(p), n, mirrored);
    kept.set(key, v);
  }
  return v;
}

const meanDiff = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs((a[i] as number) - (b[i] as number));
  return s / a.length;
};

/** The spread of a grid's values around each channel's mean. */
function spread(v: Float32Array): number {
  const mean = [0, 0, 0];
  for (let i = 0; i < v.length; i++) mean[i % 3] = (mean[i % 3] as number) + (v[i] as number);
  for (let k = 0; k < 3; k++) mean[k] = (mean[k] as number) / (v.length / 3);
  let ss = 0;
  for (let i = 0; i < v.length; i++) ss += ((v[i] as number) - (mean[i % 3] as number)) ** 2;
  return Math.sqrt(ss / v.length);
}

const whole = (p: Picture): Box => ({ x: 0, y: 0, w: p.w, h: p.h });
const scaled = (box: Box, sx: number, sy: number): Box => ({
  x: box.x * sx,
  y: box.y * sy,
  w: box.w * sx,
  h: box.h * sy,
});

/**
 * A quick look on the small copies: whether all of A could be B's `box` (in B's pixels), going
 * by the mean colors alone; `nudge` lines a roughly placed box up first, and `loose` gives a
 * small part more room. Meant never to be false
 * for a copy, and true for some pictures that aren't.
 */
export function roughlySame(
  a: Picture,
  b: Picture,
  box: Box,
  mirrored: boolean,
  nudge = false,
  loose = false,
): boolean {
  // A small box gets a coarser grid: about 2 of its pixels a cell.
  const n = Math.max(6, Math.min(ROUGH, Math.round(Math.min(box.w, box.h, a.w, a.h) / 2)));
  const mine = wholeCells(a, n, mirrored);
  const limit = (loose ? ROUGH_SHARE_PART : ROUGH_SHARE) * (FLOOR + SHARE * spread(mine));
  if (!nudge) return meanDiff(mine, cells(b, box, n)) <= limit;
  // Ranked on a 4 × 4 grid (cheap): every size at whole-pixel moves, then half-pixel moves around
  // the best; the best few are then looked at properly.
  const coarse = wholeCells(a, 4, mirrored);
  const ranked: { diff: number; box: Box; k: number; dx: number; dy: number }[] = [];
  const rank = (k: number, dx: number, dy: number) => {
    const w = box.w * k;
    const h = box.h * k;
    const moved = { x: box.x + (box.w - w) / 2 + dx, y: box.y + (box.h - h) / 2 + dy, w, h };
    ranked.push({ diff: meanDiff(coarse, cells(b, moved, 4)), box: moved, k, dx, dy });
  };
  for (const k of ROUGH_NUDGE.size)
    for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) rank(k, dx, dy);
  ranked.sort((p, q) => p.diff - q.diff);
  const top = ranked[0] as (typeof ranked)[number];
  for (const dy of [-0.5, 0, 0.5])
    for (const dx of [-0.5, 0, 0.5]) if (dx || dy) rank(top.k, top.dx + dx, top.dy + dy);
  ranked.sort((p, q) => p.diff - q.diff);
  return ranked.slice(0, 3).some((r) => meanDiff(mine, cells(b, r.box, n)) <= limit);
}

/**
 * The box around `box`, `span` of its size each way in steps of `step`, that fits `a` best; with
 * `shape`, its width and height move apart.
 */
function fitBox(a: Float32Array, n: number, b: Picture, box: Box, round: (typeof ROUNDS)[number]) {
  let best = { diff: Number.POSITIVE_INFINITY, box };
  const { step } = round;
  const steps = Math.round(round.span / step);
  for (let hi = -steps; hi <= steps; hi++)
    for (let wi = round.shape ? -steps : hi; wi <= (round.shape ? steps : hi); wi++) {
      const w = box.w * (1 + wi * step);
      const h = box.h * (1 + hi * step);
      for (let yi = -steps; yi <= steps; yi++)
        for (let xi = -steps; xi <= steps; xi++) {
          const x = box.x + (box.w - w) / 2 + xi * step * box.w;
          const y = box.y + (box.h - h) / 2 + yi * step * box.h;
          // A box past B's edges (beyond a pixel) shows what isn't there.
          if (x < -1 || y < -1 || x + w > b.w + 1 || y + h > b.h + 1) continue;
          const candidate = { x, y, w, h };
          const diff = meanDiff(a, cells(b, candidate, n));
          if (diff < best.diff) best = { diff, box: candidate };
        }
    }
  return best;
}

/**
 * How all of A compares with B's `box` once it's fitted: the numbers `judge` decides on, or
 * null once a coarse round already differs past the limit (a finer grid never differs less, as
 * each coarse cell is the mean of finer ones).
 */
export function measure(a: Picture, b: Picture, box: Box, mirrored: boolean) {
  const fine = wholeCells(a, FINE, mirrored);
  const std = spread(fine);
  const limit = FLOOR + SHARE * std;
  let best = { diff: Number.POSITIVE_INFINITY, box };
  for (const round of ROUNDS) {
    best = fitBox(wholeCells(a, round.grid, mirrored), round.grid, b, best.box, round);
    // A little room: the next round still moves the box.
    if (best.diff > 1.2 * limit) return null;
  }
  // The file's pixels, and the copy's: a cell is never finer than either allows.
  const own = Math.min(a.w * a.scale, a.h * a.scale, best.box.w * b.scale, best.box.h * b.scale);
  const copy = Math.min(a.w, a.h, best.box.w, best.box.h);
  const n = Math.max(24, Math.min(PEAK_GRID, Math.round(own / PEAK_PIXELS), Math.round(copy / 2)));
  const mine = wholeCells(a, n, mirrored);
  const there = cells(b, best.box, n);
  const perCell = new Float32Array(n * n);
  for (let i = 0; i < perCell.length; i++)
    perCell[i] =
      (Math.abs((mine[3 * i] as number) - (there[3 * i] as number)) +
        Math.abs((mine[3 * i + 1] as number) - (there[3 * i + 1] as number)) +
        Math.abs((mine[3 * i + 2] as number) - (there[3 * i + 2] as number))) /
      3;
  perCell.sort();
  const peak = perCell[Math.floor(PEAK * (perCell.length - 1))] as number;
  return { diff: best.diff, peak, std, box: best.box };
}

/**
 * Whether all of A (mirrored or not) is B's `box` (in B's pixels; roughly placed), once the box is
 * fitted. `alike` is 1 for the same colors everywhere, falling as they differ against A's spread.
 */
export function judge(
  a: Picture,
  b: Picture,
  box: Box,
  mirrored: boolean,
): { same: boolean; alike: number; box: Box } {
  const m = measure(a, b, box, mirrored);
  if (!m) return { same: false, alike: 0, box };
  return {
    same: m.diff <= FLOOR + SHARE * m.std && m.peak <= PEAK_FLOOR + PEAK_SHARE * m.std,
    alike: Math.max(0, Math.min(1, 1 - m.diff / Math.max(m.std, 1))),
    box: m.box,
  };
}

/** The largest box shaped like A that fits in B, centered: where a resized copy of A would be. */
export function fittedBox(a: { w: number; h: number }, b: { w: number; h: number }): Box {
  const aspect = a.w / a.h;
  const w = Math.min(b.w, b.h * aspect);
  const h = w / aspect;
  return { x: (b.w - w) / 2, y: (b.h - h) / 2, w, h };
}

/** A box on one copy of a picture, moved to another copy of it (another size). */
export function moveBox(box: Box, from: { w: number; h: number }, to: { w: number; h: number }) {
  return scaled(box, to.w / from.w, to.h / from.h);
}
