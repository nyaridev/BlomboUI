import { describe, expect, it } from "vitest";
import {
  agreement,
  align,
  flipped,
  type Gray,
  inverse,
  PointIndex,
  type Points,
  points,
} from "./keypoints.ts";

/** Seeded gray detail, w × h: random values a few pixels apart, blended. */
function texture(seed: number, w: number, h: number): Gray {
  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const cell = 6;
  const gw = Math.ceil(w / cell) + 2;
  const grid = Float32Array.from({ length: gw * (Math.ceil(h / cell) + 2) }, rand);
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [x0, y0] = [Math.floor(x / cell), Math.floor(y / cell)];
      const [u, v] = [x / cell - x0, y / cell - y0];
      const at = (i: number, j: number) => grid[(y0 + j) * gw + x0 + i] as number;
      const t = at(0, 0) * (1 - u) * (1 - v) + at(1, 0) * u * (1 - v);
      px[y * w + x] = 255 * (t + at(0, 1) * (1 - u) * v + at(1, 1) * u * v);
    }
  return { w, h, px };
}

/** `g` halved: each pixel the mean of four. */
function half(g: Gray): Gray {
  const [w, h] = [g.w >> 1, g.h >> 1];
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at = (i: number, j: number) => g.px[(2 * y + j) * g.w + 2 * x + i] as number;
      px[y * w + x] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
    }
  return { w, h, px };
}

/** The part of `g` from (x, y), w × h. */
function cut(g: Gray, x: number, y: number, w: number, h: number): Gray {
  const px = new Uint8Array(w * h);
  for (let j = 0; j < h; j++)
    px.set(g.px.subarray((y + j) * g.w + x, (y + j) * g.w + x + w), j * w);
  return { w, h, px };
}

/** Each of A's points with its best match in B: point in A, point in B, … */
function matched(A: Points, B: Points): number[] {
  const pairs: number[] = [];
  new PointIndex([B]).matches(A, Uint8Array.of(1), (_, i, j) => pairs.push(i, j));
  return pairs;
}

describe("the duplicate check's math", () => {
  const big = texture(1, 512, 384);
  const whole = half(big);
  // The middle of the big one at full size: half as big again in the whole one, from (64, 48).
  const part = cut(big, 128, 96, 256, 192);

  it("lines a cut-out up with the picture it came from, and it agrees", () => {
    const P = points(part);
    const W = points(whole);
    expect(P.n).toBeGreaterThan(100);
    const al = align(P, W, matched(P, W));
    expect(al).not.toBeNull();
    expect(al?.s).toBeCloseTo(0.5, 1);
    expect(Math.abs((al?.tx ?? 0) - 64)).toBeLessThan(2);
    expect(Math.abs((al?.ty ?? 0) - 48)).toBeLessThan(2);
    const agreed = agreement(part, whole, al as NonNullable<typeof al>);
    expect(agreed.cells).toBeGreaterThan(24);
    expect(agreed.share).toBeGreaterThan(0.9);
    // The same alignment the other way round.
    expect(inverse(al as NonNullable<typeof al>).s).toBeCloseTo(2, 1);
  });

  it("lines a mirror image up through the mirrored copy's points only", () => {
    const mirror = flipped(whole);
    const W = points(whole);
    expect(align(points(mirror), W, matched(points(mirror), W))).toBeNull();
    const M = points(flipped(mirror));
    const al = align(M, W, matched(M, W));
    expect(al?.s).toBeCloseTo(1, 2);
  });

  it("doesn't line up two other pictures", () => {
    const other = texture(2, 256, 192);
    const O = points(other);
    const W = points(whole);
    const al = align(O, W, matched(O, W));
    expect(al === null || agreement(other, whole, al).share < 0.2).toBe(true);
  });
});
