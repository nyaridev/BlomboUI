/**
 * The math of the dataset duplicate check (services/training/duplicates.ts): a picture's
 * distinctive points, which points of two pictures match, how the pictures line up, and how much of
 * them agrees once lined up. Pure: gray pixels in, numbers out.
 *
 * - **Points:** Harris corners on a gray copy (SIDE on the long side) and five smaller ones, each
 *   2^⅓ smaller (a part of another picture is matched at its own size), the strongest few in each
 *   of 4 × 4 cells (so plain parts of a picture get points too). Each is described by 256
 *   brightness comparisons around it (upright BRIEF: copies aren't turned). A mirror image's points
 *   are those of the mirrored copy.
 * - **Matching** (PointIndex): descriptors filed under 8 keys of 20 of their bits each (locality-
 *   sensitive hashing); two that share a key and differ in at most MATCH_BITS bits match. The work
 *   grows with the points, never with the pairs of pictures.
 * - **Lining up** (align): the one scale and shift most matches agree on (RANSAC on two matches at a
 *   time), then fitted to them by least squares.
 * - **Agreement:** within the lined-up area the matched points cover, the share of cells textured
 *   in both pictures whose detail correlates. A copy agrees nearly everywhere, an edited copy where
 *   it wasn't edited (a new hairdo: about two thirds), another shot of the same scene only where
 *   nothing moved (a turned head: under half). Brightness and color don't count: a regraded copy
 *   is a copy.
 */

export const SIDE = 256;
const LEVELS = 6;
const LEVEL_STEP = 2 ** (1 / 3);
const CELLS = 4;
const PER_CELL = 10;
/** A point's patch reaches this far; its tests compare 5 × 5 box sums. */
const PATCH = 15;
const WORDS = 8;
const MIN_RESPONSE = 1000;
/** Descriptor bits two matching points may differ in (of 256): copies differ in about 16–30. */
const MATCH_BITS = 34;
const KEY_BITS = 20;
const TABLES = 8;
/** How far (in pixels of the gray copy) a matched point may land from where the scale and shift put it. */
const TOLERANCE = 3;

export interface Gray {
  w: number;
  h: number;
  px: Uint8Array;
}

/** A picture's points: place in its gray copy's pixels, the size it was found at, 8 words each. */
export interface Points {
  n: number;
  x: Float32Array;
  y: Float32Array;
  level: Uint8Array;
  d: Uint32Array;
}

/** B ≈ s · A + (tx, ty), with how many matches agree and the box they cover in each picture. */
export interface Alignment {
  s: number;
  tx: number;
  ty: number;
  inliers: number;
  boxA: [number, number, number, number];
  boxB: [number, number, number, number];
}

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The tests: two offsets each, scattered around the point (more of them near it). */
const TESTS = (() => {
  const rand = seeded(1);
  const near = () => {
    const g = Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
    return Math.max(-PATCH + 2, Math.min(PATCH - 2, Math.round((g * PATCH) / 2.5)));
  };
  return Int8Array.from({ length: 4 * 32 * WORDS }, near);
})();

/** Each table's key: KEY_BITS different descriptor bits. */
const KEYS = (() => {
  const rand = seeded(2);
  return Array.from({ length: TABLES }, () => {
    const bits = new Set<number>();
    while (bits.size < KEY_BITS) bits.add(Math.floor(rand() * 32 * WORDS));
    return Uint8Array.from(bits);
  });
})();

export function flipped({ w, h, px }: Gray): Gray {
  const out = new Uint8Array(px.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[y * w + x] = px[y * w + (w - 1 - x)] as number;
  return { w, h, px: out };
}

function integral(px: ArrayLike<number>, w: number, h: number): Float64Array {
  const W = w + 1;
  const out = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += px[y * w + x] as number;
      out[(y + 1) * W + x + 1] = (out[y * W + x + 1] as number) + row;
    }
  }
  return out;
}

/** The sum of the box [x0, x1) × [y0, y1) in whole pixels. */
const box = (I: Float64Array, W: number, x0: number, y0: number, x1: number, y1: number) =>
  (I[y1 * W + x1] as number) -
  (I[y0 * W + x1] as number) -
  (I[y1 * W + x0] as number) +
  (I[y0 * W + x0] as number);

/** Area-averaged down to nw × nh. */
function shrink(px: ArrayLike<number>, w: number, h: number, nw: number, nh: number) {
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor((y * h) / nh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / nh));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor((x * w) / nw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / nw));
      let s = 0;
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) s += px[j * w + i] as number;
      out[y * nw + x] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

export function points({ w, h, px }: Gray): Points {
  const xs: number[] = [];
  const ys: number[] = [];
  const ds: number[] = [];
  const levels: number[] = [];
  const edge = PATCH + 2;
  for (let level = 0; level < LEVELS; level++) {
    const scale = LEVEL_STEP ** -level;
    const lw = Math.round(w * scale);
    const lh = Math.round(h * scale);
    if (Math.min(lw, lh) < 2 * edge + 8) break;
    const lp = level ? shrink(px, w, h, lw, lh) : px;
    const n = lw * lh;
    const gxx = new Float32Array(n);
    const gyy = new Float32Array(n);
    const gxy = new Float32Array(n);
    for (let y = 1; y < lh - 1; y++)
      for (let x = 1; x < lw - 1; x++) {
        const i = y * lw + x;
        const gx = ((lp[i + 1] as number) - (lp[i - 1] as number)) / 2;
        const gy = ((lp[i + lw] as number) - (lp[i - lw] as number)) / 2;
        gxx[i] = gx * gx;
        gyy[i] = gy * gy;
        gxy[i] = gx * gy;
      }
    const W = lw + 1;
    const [Ixx, Iyy, Ixy] = [integral(gxx, lw, lh), integral(gyy, lw, lh), integral(gxy, lw, lh)];
    const response = new Float32Array(n);
    for (let y = edge; y < lh - edge; y++)
      for (let x = edge; x < lw - edge; x++) {
        const a = box(Ixx, W, x - 2, y - 2, x + 3, y + 3);
        const c = box(Iyy, W, x - 2, y - 2, x + 3, y + 3);
        const b = box(Ixy, W, x - 2, y - 2, x + 3, y + 3);
        response[y * lw + x] = a * c - b * b - 0.04 * (a + c) ** 2;
      }
    // The strongest local maxima of each cell.
    const cells: number[][] = Array.from({ length: CELLS * CELLS }, () => []);
    for (let y = edge; y < lh - edge; y++)
      for (let x = edge; x < lw - edge; x++) {
        const r = response[y * lw + x] as number;
        if (r <= MIN_RESPONSE) continue;
        let peak = true;
        for (let dy = -1; dy <= 1 && peak; dy++)
          for (let dx = -1; dx <= 1 && peak; dx++)
            if ((dx || dy) && (response[(y + dy) * lw + x + dx] as number) >= r) peak = false;
        if (peak)
          cells[Math.floor((y * CELLS) / lh) * CELLS + Math.floor((x * CELLS) / lw)]?.push(
            y * lw + x,
          );
      }
    const I = integral(lp, lw, lh);
    for (const cell of cells) {
      cell.sort((p, q) => (response[q] as number) - (response[p] as number));
      for (const at of cell.slice(0, PER_CELL)) {
        const x = at % lw;
        const y = (at - x) / lw;
        for (let k = 0; k < WORDS; k++) {
          let word = 0;
          for (let bit = 0; bit < 32; bit++) {
            const t = 4 * (k * 32 + bit);
            const x1 = x + (TESTS[t] as number);
            const y1 = y + (TESTS[t + 1] as number);
            const x2 = x + (TESTS[t + 2] as number);
            const y2 = y + (TESTS[t + 3] as number);
            if (
              box(I, W, x1 - 2, y1 - 2, x1 + 3, y1 + 3) < box(I, W, x2 - 2, y2 - 2, x2 + 3, y2 + 3)
            )
              word |= 1 << bit;
          }
          ds.push(word >>> 0);
        }
        levels.push(level);
        xs.push((x + 0.5) / scale);
        ys.push((y + 0.5) / scale);
      }
    }
  }
  return {
    n: xs.length,
    x: Float32Array.from(xs),
    y: Float32Array.from(ys),
    level: Uint8Array.from(levels),
    d: Uint32Array.from(ds),
  };
}

function popcount(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function keyOf(d: Uint32Array, at: number, table: number): number {
  let key = 0;
  for (const bit of KEYS[table] as Uint8Array)
    key = (key << 1) | (((d[at + (bit >> 5)] as number) >>> (bit & 31)) & 1);
  return key;
}

/** Many pictures' points filed by their keys, for finding each point's matches in the others. */
export class PointIndex {
  private readonly sets: Points[];
  /** Per point filed (all pictures' in a row): its picture and its place in that picture's points. */
  private readonly owner: Uint32Array;
  private readonly local: Uint32Array;
  /** Per table: where each key's points start in `ids`, and the points by key. */
  private readonly starts: Uint32Array[] = [];
  private readonly ids: Uint32Array[] = [];
  private readonly seen: Uint32Array;
  private stamp = 0;
  /** Per picture, the best match of the point being looked up: its distance and point. */
  private readonly bestBits: Uint16Array;
  private readonly bestPoint: Uint32Array;

  constructor(sets: Points[]) {
    this.sets = sets;
    const total = sets.reduce((n, s) => n + s.n, 0);
    this.owner = new Uint32Array(total);
    this.local = new Uint32Array(total);
    this.seen = new Uint32Array(total);
    this.bestBits = new Uint16Array(sets.length).fill(0xffff);
    this.bestPoint = new Uint32Array(sets.length);
    let g = 0;
    for (const [p, s] of sets.entries())
      for (let i = 0; i < s.n; i++, g++) {
        this.owner[g] = p;
        this.local[g] = i;
      }
    for (let t = 0; t < TABLES; t++) {
      const keys = new Uint32Array(total);
      const starts = new Uint32Array(2 ** KEY_BITS + 1);
      for (let k = 0; k < total; k++) {
        const s = sets[this.owner[k] as number] as Points;
        keys[k] = keyOf(s.d, (this.local[k] as number) * WORDS, t);
        starts[(keys[k] as number) + 1] = (starts[(keys[k] as number) + 1] as number) + 1;
      }
      for (let b = 0; b < 2 ** KEY_BITS; b++)
        starts[b + 1] = (starts[b + 1] as number) + (starts[b] as number);
      const fill = starts.slice(0, 2 ** KEY_BITS);
      const ids = new Uint32Array(total);
      for (let k = 0; k < total; k++) {
        const key = keys[k] as number;
        ids[fill[key] as number] = k;
        fill[key] = (fill[key] as number) + 1;
      }
      this.starts.push(starts);
      this.ids.push(ids);
    }
  }

  /**
   * Each point of `q` (a picture's points, or its mirror image's) against the filed points of the
   * pictures `wanted` marks: `visit(picture, point in q, point in that picture)` with its best
   * match in each picture that has one.
   */
  matches(q: Points, wanted: Uint8Array, visit: (picture: number, i: number, j: number) => void) {
    const touched: number[] = [];
    for (let i = 0; i < q.n; i++) {
      const stamp = ++this.stamp;
      for (let t = 0; t < TABLES; t++) {
        const key = keyOf(q.d, i * WORDS, t);
        const ids = this.ids[t] as Uint32Array;
        const starts = this.starts[t] as Uint32Array;
        for (let k = starts[key] as number; k < (starts[key + 1] as number); k++) {
          const g = ids[k] as number;
          const picture = this.owner[g] as number;
          if (!wanted[picture] || this.seen[g] === stamp) continue;
          this.seen[g] = stamp;
          const j = this.local[g] as number;
          const d = (this.sets[picture] as Points).d;
          let bits = 0;
          for (let w = 0; w < WORDS && bits <= MATCH_BITS; w++)
            bits += popcount(((q.d[i * WORDS + w] as number) ^ (d[j * WORDS + w] as number)) >>> 0);
          if (bits > MATCH_BITS || bits >= (this.bestBits[picture] as number)) continue;
          if (this.bestBits[picture] === 0xffff) touched.push(picture);
          this.bestBits[picture] = bits;
          this.bestPoint[picture] = j;
        }
      }
      for (const picture of touched) {
        visit(picture, i, this.bestPoint[picture] as number);
        this.bestBits[picture] = 0xffff;
      }
      touched.length = 0;
    }
  }
}

/**
 * The most matches (`pairs`: point in A, point in B, …) that agree on one scale and shift, roughly:
 * the scale from the sizes the points were found at, the shift in bins of 24 pixels and their
 * neighbors. Cheap: it tells which pairs are worth lining up. Chance matches scatter.
 */
export function votes(A: Points, B: Points, pairs: ArrayLike<number>): number {
  const bins = new Map<number, number>();
  const key = (dl: number, bx: number, by: number) =>
    ((dl + 16) * 1024 + bx + 512) * 1024 + by + 512;
  for (let k = 0; k < pairs.length; k += 2) {
    const i = pairs[k] as number;
    const j = pairs[k + 1] as number;
    const dl = (B.level[j] as number) - (A.level[i] as number);
    const s = LEVEL_STEP ** dl;
    const at = key(
      dl,
      Math.floor(((B.x[j] as number) - s * (A.x[i] as number)) / 24),
      Math.floor(((B.y[j] as number) - s * (A.y[i] as number)) / 24),
    );
    bins.set(at, (bins.get(at) ?? 0) + 1);
  }
  let most = 0;
  for (const at of bins.keys()) {
    let n = 0;
    for (const dx of [-1024, 0, 1024])
      for (const dy of [-1, 0, 1]) n += bins.get(at + dx + dy) ?? 0;
    most = Math.max(most, n);
  }
  return most;
}

/**
 * The scale and shift that put most of A's matched points (`pairs`: point in A, point in B, …)
 * on their matches in B, or null when too few agree.
 */
export function align(A: Points, B: Points, pairs: ArrayLike<number>, minInliers = 12) {
  const m = pairs.length / 2;
  if (m < minInliers) return null;
  const ax = (k: number) => A.x[pairs[2 * k] as number] as number;
  const ay = (k: number) => A.y[pairs[2 * k] as number] as number;
  const bx = (k: number) => B.x[pairs[2 * k + 1] as number] as number;
  const by = (k: number) => B.y[pairs[2 * k + 1] as number] as number;
  const fits = (s: number, tx: number, ty: number, k: number) =>
    Math.hypot(s * ax(k) + tx - bx(k), s * ay(k) + ty - by(k)) < TOLERANCE;
  const rand = seeded(3);
  let best = { s: 1, tx: 0, ty: 0, inliers: 0 };
  for (let round = 0; round < 400; round++) {
    const p = Math.floor(rand() * m);
    const q = Math.floor(rand() * m);
    const dax = ax(q) - ax(p);
    const day = ay(q) - ay(p);
    const dbx = bx(q) - bx(p);
    const dby = by(q) - by(p);
    const la = Math.hypot(dax, day);
    const lb = Math.hypot(dbx, dby);
    // Two points apart, pointing the same way in both (a copy isn't turned).
    if (la < 8 || lb < 2 || (dax * dbx + day * dby) / (la * lb) < 0.995) continue;
    const s = lb / la;
    if (s < 0.2 || s > 5) continue;
    const tx = bx(p) - s * ax(p);
    const ty = by(p) - s * ay(p);
    let inliers = 0;
    for (let k = 0; k < m; k++) if (fits(s, tx, ty, k)) inliers++;
    if (inliers > best.inliers) best = { s, tx, ty, inliers };
  }
  if (best.inliers < minInliers) return null;
  // Least squares on the matches that agree, twice (the fit can take in a few more).
  let found: Alignment | null = null;
  for (let round = 0; round < 2; round++) {
    const ins: number[] = [];
    for (let k = 0; k < m; k++) if (fits(best.s, best.tx, best.ty, k)) ins.push(k);
    if (ins.length < minInliers) break;
    const mean = (f: (k: number) => number) => ins.reduce((t, k) => t + f(k), 0) / ins.length;
    const [max, may, mbx, mby] = [mean(ax), mean(ay), mean(bx), mean(by)];
    let num = 0;
    let den = 0;
    for (const k of ins) {
      num += (ax(k) - max) * (bx(k) - mbx) + (ay(k) - may) * (by(k) - mby);
      den += (ax(k) - max) ** 2 + (ay(k) - may) ** 2;
    }
    const s = num / den;
    best = { s, tx: mbx - s * max, ty: mby - s * may, inliers: ins.length };
    const lo = (f: (k: number) => number) => Math.min(...ins.map(f));
    const hi = (f: (k: number) => number) => Math.max(...ins.map(f));
    found = {
      ...best,
      boxA: [lo(ax), lo(ay), hi(ax), hi(ay)],
      boxB: [lo(bx), lo(by), hi(bx), hi(by)],
    };
  }
  return found;
}

/** The same alignment the other way round: A ≈ (B − t) / s. */
export const inverse = (al: Alignment): Alignment => ({
  s: 1 / al.s,
  tx: -al.tx / al.s,
  ty: -al.ty / al.s,
  inliers: al.inliers,
  boxA: al.boxB,
  boxB: al.boxA,
});

/** The mean of a box in fractional pixels (the sums read bilinearly: exact for square pixels). */
function meanAt(
  I: Float64Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const W = w + 1;
  const at = (x: number, y: number) => {
    const cx = Math.min(Math.max(x, 0), w);
    const cy = Math.min(Math.max(y, 0), h);
    const xi = Math.min(Math.floor(cx), w - 1);
    const yi = Math.min(Math.floor(cy), h - 1);
    const u = cx - xi;
    const v = cy - yi;
    const a = I[yi * W + xi] as number;
    const b = I[yi * W + xi + 1] as number;
    const c = I[(yi + 1) * W + xi] as number;
    const d = I[(yi + 1) * W + xi + 1] as number;
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  return (at(x1, y1) - at(x0, y1) - at(x1, y0) + at(x0, y0)) / ((x1 - x0) * (y1 - y0));
}

const GRID = 12;
const SUB = 6;
/** Gray levels of spread below which a cell is plain (nothing to compare). */
const PLAIN = 4;
/** The correlation a cell's detail needs to agree. */
const CELL_NCC = 0.85;

/**
 * Of A's cells (GRID × GRID) inside B and inside the box the matched points cover, those textured
 * in both: how many, and the share whose SUB × SUB means correlate once A is put on B.
 */
export function agreement(a: Gray, b: Gray, al: Alignment): { cells: number; share: number } {
  const IA = integral(a.px, a.w, a.h);
  const IB = integral(b.px, b.w, b.h);
  const [bx0, by0, bx1, by1] = al.boxA;
  const cw = a.w / GRID / SUB;
  const ch = a.h / GRID / SUB;
  const va = new Float64Array(SUB * SUB);
  const vb = new Float64Array(SUB * SUB);
  let cells = 0;
  let agree = 0;
  for (let gy = 0; gy < GRID; gy++)
    for (let gx = 0; gx < GRID; gx++) {
      const x0 = gx * SUB * cw;
      const y0 = gy * SUB * ch;
      const x1 = x0 + SUB * cw;
      const y1 = y0 + SUB * ch;
      if (x1 < bx0 || y1 < by0 || x0 > bx1 || y0 > by1) continue;
      const s = al.s;
      if (s * x0 + al.tx < -1 || s * y0 + al.ty < -1) continue;
      if (s * x1 + al.tx > b.w + 1 || s * y1 + al.ty > b.h + 1) continue;
      let ma = 0;
      let mb = 0;
      for (let j = 0; j < SUB; j++)
        for (let i = 0; i < SUB; i++) {
          const ax = x0 + i * cw;
          const ay = y0 + j * ch;
          const k = j * SUB + i;
          va[k] = meanAt(IA, a.w, a.h, ax, ay, ax + cw, ay + ch);
          vb[k] = meanAt(
            IB,
            b.w,
            b.h,
            s * ax + al.tx,
            s * ay + al.ty,
            s * (ax + cw) + al.tx,
            s * (ay + ch) + al.ty,
          );
          ma += va[k] as number;
          mb += vb[k] as number;
        }
      ma /= va.length;
      mb /= vb.length;
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let k = 0; k < va.length; k++) {
        const p = (va[k] as number) - ma;
        const q = (vb[k] as number) - mb;
        ab += p * q;
        aa += p * p;
        bb += q * q;
      }
      if (Math.sqrt(aa / va.length) < PLAIN || Math.sqrt(bb / vb.length) < PLAIN) continue;
      cells++;
      if (ab / Math.sqrt(aa * bb) >= CELL_NCC) agree++;
    }
  return { cells, share: cells ? agree / cells : 0 };
}
