/**
 * 64-bit hashes filed for finding close ones fast (multi-index hashing, as Scrappy's duplicate
 * removal does): each hash is filed under each of its four 16-bit quarters. Two hashes at most
 * `limit` bits apart have a quarter at most ⌊limit / 4⌋ bits apart, so a query looks only in the
 * buckets of quarters that near its own, instead of at every hash: the duplicate check's work
 * grows with the pictures, not with their pairs.
 *
 * Pure. Hashes are pairs of unsigned 32-bit halves, as fingerprint.ts makes them.
 */

const QUARTERS = 4;

function popcount(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

const quarter = (lo: number, hi: number, q: number) =>
  q < 2 ? (lo >>> (16 * q)) & 0xffff : (hi >>> (16 * (q - 2))) & 0xffff;

/** The 16-bit masks of at most `bits` set bits, per `bits` asked for. */
const flipsFor = new Map<number, Uint16Array>();
function flips(bits: number): Uint16Array {
  let f = flipsFor.get(bits);
  if (!f) {
    const out: number[] = [];
    for (let m = 0; m <= 0xffff; m++) if (popcount(m) <= bits) out.push(m);
    f = Uint16Array.from(out);
    flipsFor.set(bits, f);
  }
  return f;
}

export class HashIndex {
  private readonly hashes: Uint32Array;
  /** Per quarter: where each bucket starts in `ids` (65 537 entries), and the ids by bucket. */
  private readonly starts: Uint32Array[] = [];
  private readonly ids: Uint32Array[] = [];

  /** `hashes`: lo, hi, lo, hi… — hash `i` is at 2i and 2i + 1. */
  constructor(hashes: Uint32Array) {
    this.hashes = hashes;
    const count = hashes.length / 2;
    for (let q = 0; q < QUARTERS; q++) {
      const starts = new Uint32Array(0x10001);
      for (let i = 0; i < count; i++) {
        const b = quarter(hashes[2 * i] as number, hashes[2 * i + 1] as number, q) + 1;
        starts[b] = (starts[b] as number) + 1;
      }
      for (let b = 0; b < 0x10000; b++)
        starts[b + 1] = (starts[b + 1] as number) + (starts[b] as number);
      const fill = starts.slice(0, 0x10000);
      const ids = new Uint32Array(count);
      for (let i = 0; i < count; i++) {
        const b = quarter(hashes[2 * i] as number, hashes[2 * i + 1] as number, q);
        ids[fill[b] as number] = i;
        fill[b] = (fill[b] as number) + 1;
      }
      this.starts.push(starts);
      this.ids.push(ids);
    }
  }

  /** Calls `visit(id, distance)` once for every filed hash at most `limit` bits from (lo, hi). */
  query(lo: number, hi: number, limit: number, visit: (id: number, distance: number) => void) {
    const near = Math.floor(limit / QUARTERS);
    const masks = flips(near);
    const mine = [0, 1, 2, 3].map((q) => quarter(lo, hi, q));
    const h = this.hashes;
    for (let q = 0; q < QUARTERS; q++) {
      const starts = this.starts[q] as Uint32Array;
      const ids = this.ids[q] as Uint32Array;
      for (const m of masks) {
        const b = (mine[q] as number) ^ m;
        for (let k = starts[b] as number; k < (starts[b + 1] as number); k++) {
          const id = ids[k] as number;
          const hl = h[2 * id] as number;
          const hh = h[2 * id + 1] as number;
          const distance = popcount((hl ^ lo) >>> 0) + popcount((hh ^ hi) >>> 0);
          if (distance > limit) continue;
          // Visited once: from the first quarter that's near enough.
          let earlier = false;
          for (let p = 0; p < q && !earlier; p++)
            earlier = popcount(quarter(hl, hh, p) ^ (mine[p] as number)) <= near;
          if (!earlier) visit(id, distance);
        }
      }
    }
  }
}
