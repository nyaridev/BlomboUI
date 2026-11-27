import { describe, expect, it } from "vitest";
import { HashIndex } from "./hashindex.ts";

describe("the hash index", () => {
  it("finds exactly what comparing every pair finds, each once", () => {
    // Clusters of hashes a few to a dozen bits from a random center, from a fixed xorshift.
    let seed = 0x2545f491;
    const next = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    };
    const hashes: number[] = [];
    for (let c = 0; c < 60; c++) {
      const [lo, hi] = [next(), next()];
      for (let k = 0; k < 8; k++) {
        let [l, h] = [lo, hi];
        for (let f = next() % 16; f > 0; f--) {
          const bit = next() % 64;
          if (bit < 32) l = (l ^ (1 << bit)) >>> 0;
          else h = (h ^ (1 << (bit - 32))) >>> 0;
        }
        hashes.push(l, h);
      }
    }
    const all = Uint32Array.from(hashes);
    const index = new HashIndex(all);
    const bits = (x: number) => x.toString(2).replaceAll("0", "").length;
    for (const limit of [3, 6, 12]) {
      for (let i = 0; i < all.length / 2; i += 7) {
        const [lo, hi] = [all[2 * i] as number, all[2 * i + 1] as number];
        const expected: number[] = [];
        for (let j = 0; j < all.length / 2; j++)
          if (
            bits(((all[2 * j] as number) ^ lo) >>> 0) +
              bits(((all[2 * j + 1] as number) ^ hi) >>> 0) <=
            limit
          )
            expected.push(j);
        const found: number[] = [];
        index.query(lo, hi, limit, (id) => found.push(id));
        expect(found.sort((a, b) => a - b)).toEqual(expected);
      }
    }
  });
});
