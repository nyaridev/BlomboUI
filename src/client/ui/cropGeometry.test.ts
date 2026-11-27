import { describe, expect, it } from "vitest";
import { fitRatio, moveRect, resizeRect, settle, spanRect, turnRect } from "./cropGeometry";

const B = { width: 1000, height: 600 };

describe("crop geometry", () => {
  it("moves the box only inside the picture", () => {
    expect(moveRect({ x: 100, y: 100, w: 200, h: 200 }, 900, -500, B)).toEqual({
      x: 800,
      y: 0,
      w: 200,
      h: 200,
    });
  });

  it("drags a corner either way round, free or at a ratio", () => {
    const r = { x: 100, y: 100, w: 200, h: 200 };
    expect(resizeRect(r, "se", 100, 50, B, null)).toEqual({ x: 100, y: 100, w: 300, h: 250 });
    // Past the fixed corner: the box flips over it.
    expect(resizeRect(r, "se", -300, 0, B, null)).toEqual({ x: 0, y: 100, w: 100, h: 200 });
    // 1:1 keeps the smaller span.
    expect(resizeRect(r, "se", 100, 50, B, 1)).toEqual({ x: 100, y: 100, w: 250, h: 250 });
    // Never past the picture: a 1:1 box from (100, 100) has at most 500 px down.
    expect(resizeRect(r, "se", 2000, 2000, B, 1)).toEqual({ x: 100, y: 100, w: 500, h: 500 });
  });

  it("keeps a smallest side", () => {
    const r = { x: 100, y: 100, w: 200, h: 200 };
    expect(resizeRect(r, "e", -500, 0, B, null, 16).w).toBe(16);
    const tiny = resizeRect(r, "se", -199, -199, B, 2, 16);
    expect(tiny.h).toBeCloseTo(16);
    expect(tiny.w).toBeCloseTo(32);
    // An edge at 16:9 stops where the other side is 16.
    const wide = resizeRect({ x: 0, y: 0, w: 320, h: 180 }, "e", -400, 0, B, 16 / 9, 16);
    expect(wide.h).toBeCloseTo(16);
  });

  it("drags an edge at a ratio, the other side centered and inside", () => {
    const r = { x: 400, y: 200, w: 200, h: 200 };
    const out = resizeRect(r, "e", 200, 0, B, 1);
    expect(out).toEqual({ x: 400, y: 100, w: 400, h: 400 });
    // Taller than the picture: it stops at its height.
    expect(resizeRect(r, "e", 2000, 0, B, 1)).toEqual({ x: 400, y: 0, w: 600, h: 600 });
  });

  it("draws a new box from a point", () => {
    expect(spanRect({ x: 500, y: 300 }, { x: 300, y: 100 }, B, null)).toEqual({
      x: 300,
      y: 100,
      w: 200,
      h: 200,
    });
    // A click without a drag is the smallest box.
    expect(spanRect({ x: 500, y: 300 }, { x: 500, y: 300 }, B, null)).toEqual({
      x: 500,
      y: 300,
      w: 16,
      h: 16,
    });
  });

  it("fits a ratio and turns the box", () => {
    expect(fitRatio({ x: 0, y: 0, w: 1000, h: 600 }, 1, B)).toEqual({
      x: 200,
      y: 0,
      w: 600,
      h: 600,
    });
    // 600 × 300 at (100, 100) turned is 300 × 600, which fits; it stays centered, then inside.
    expect(turnRect({ x: 100, y: 100, w: 600, h: 300 }, B)).toEqual({
      x: 250,
      y: 0,
      w: 300,
      h: 600,
    });
    // Too tall once turned: it shrinks to the picture's height.
    expect(turnRect({ x: 0, y: 0, w: 1000, h: 500 }, B)).toEqual({
      x: 350,
      y: 0,
      w: 300,
      h: 600,
    });
  });

  it("settles on whole pixels inside the picture", () => {
    expect(settle({ x: 899.6, y: -0.2, w: 100.4, h: 599.9 }, B)).toEqual({
      x: 900,
      y: 0,
      w: 100,
      h: 600,
    });
  });
});
