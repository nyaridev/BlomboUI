import { describe, expect, it } from "vitest";
import {
  aspectBucket,
  compareWhole,
  findCrop,
  fingerprint,
  GRAY_SIDE,
  type Gray,
  windowsFor,
} from "./fingerprint.ts";

/** A seeded "photo": waves and blobs at many sizes, so any part of it looks like itself only. */
function photo(seed: number, w = 512, h = 384): Gray {
  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const waves = Array.from({ length: 14 }, () => ({
    fx: (rand() - 0.5) * 0.12,
    fy: (rand() - 0.5) * 0.12,
    phase: rand() * 6.28,
    amp: 8 + rand() * 18,
  }));
  const blobs = Array.from({ length: 30 }, () => ({
    x: rand() * w,
    y: rand() * h,
    r: 6 + rand() * 40,
    amp: (rand() - 0.5) * 160,
  }));
  const px = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 128;
      for (const k of waves) v += k.amp * Math.sin(k.fx * x + k.fy * y + k.phase);
      for (const b of blobs) v += b.amp * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / b.r ** 2);
      px[y * w + x] = Math.max(0, Math.min(255, v));
    }
  return { w, h, px };
}

/** Area-average down to `w` × `h`, as sharp's resize does. */
function resize(g: Gray, w: number, h: number): Gray {
  const px = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * g.w) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * g.w) / w));
      const y0 = Math.floor((y * g.h) / h);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * g.h) / h));
      let sum = 0;
      for (let j = y0; j < y1; j++)
        for (let i = x0; i < x1; i++) sum += g.px[j * g.w + i] as number;
      px[y * w + x] = sum / ((x1 - x0) * (y1 - y0));
    }
  return { w, h, px };
}

/** The gray copy the duplicate check works on: 128 px on the long side. */
const gray = (g: Gray) => {
  const k = GRAY_SIDE / Math.max(g.w, g.h);
  return resize(g, Math.round(g.w * k), Math.round(g.h * k));
};
const fp = (g: Gray) => fingerprint(gray(g), g.w / g.h);

const mirror = (g: Gray): Gray => {
  const px = new Float32Array(g.px.length);
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) px[y * g.w + x] = g.px[y * g.w + (g.w - 1 - x)] as number;
  return { ...g, px };
};
const crop = (g: Gray, x0: number, y0: number, w: number, h: number): Gray => {
  const px = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) px[y * w + x] = g.px[(y0 + y) * g.w + x0 + x] as number;
  return { w, h, px };
};
const noisy = (g: Gray, amount: number): Gray => {
  let s = 7;
  const px = g.px.map((v) => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return Math.max(0, Math.min(255, v + ((s / 2 ** 32) * 2 - 1) * amount));
  });
  return { ...g, px };
};

const original = photo(1);
const other = photo(2);
const base = fp(original);
const inside = (part: Gray, whole = base) => {
  const a = fp(part);
  return findCrop(a, whole, windowsFor(whole, aspectBucket(a.aspect)));
};

describe("duplicate fingerprints", () => {
  it("finds the same picture resized, re-saved or mirrored, and nothing in another", () => {
    expect(compareWhole(base, fp(resize(original, 256, 192)))?.kind).toBe("same-picture");
    expect(compareWhole(base, fp(noisy(original, 12)))?.kind).toBe("same-picture");
    expect(compareWhole(base, fp(mirror(original)))?.kind).toBe("mirrored");
    expect(compareWhole(base, fp(other))).toBeNull();
  });

  it("finds a part cut out of a picture, at its own size or resized, and mirrored", () => {
    const part = crop(original, 120, 60, 240, 240);
    expect(inside(part)).toMatchObject({ mirrored: false });
    expect(inside(resize(part, 512, 512))).toMatchObject({ mirrored: false });
    expect(inside(mirror(part))).toMatchObject({ mirrored: true });
    // A tall strip of it, a different shape from the whole.
    expect(inside(crop(original, 300, 0, 180, 384))).toMatchObject({ mirrored: false });
  });

  it("doesn't find a part of another picture; the whole picture is all of it", () => {
    expect(inside(crop(other, 120, 60, 240, 240))).toBeNull();
    expect(inside(original)?.box.w ?? 0).toBeGreaterThan(0.95 * GRAY_SIDE);
  });

  it("never matches pictures without contrast", () => {
    const blank: Gray = { w: 300, h: 200, px: new Float32Array(300 * 200).fill(240) };
    const a = fp(blank);
    expect(a.flat).toBe(true);
    expect(compareWhole(a, fp(blank))).toBeNull();
    expect(inside(crop(blank, 0, 0, 100, 100), a)).toBeNull();
  });
});
