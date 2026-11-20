import { describe, expect, it } from "vitest";
import { type FrameSteps, framePlacement, frameSteps, type Size, SourceFrame } from "./frame.ts";

const frame = (f: Partial<SourceFrame> = {}) => SourceFrame.parse(f);
const SQUARE = { width: 1000, height: 1000 };
const TALL = { width: 832, height: 1216 };

/** What the graph makes: always exactly the canvas, every crop inside the picture. */
function expectSound(s: FrameSteps, image: Size, canvas: Size) {
  expect(s.crop.x).toBeGreaterThanOrEqual(0);
  expect(s.crop.y).toBeGreaterThanOrEqual(0);
  expect(s.crop.width).toBeGreaterThanOrEqual(1);
  expect(s.crop.height).toBeGreaterThanOrEqual(1);
  expect(s.crop.x + s.crop.width).toBeLessThanOrEqual(image.width);
  expect(s.crop.y + s.crop.height).toBeLessThanOrEqual(image.height);
  expect(s.at.x + s.size.width).toBeLessThanOrEqual(canvas.width);
  expect(s.at.y + s.size.height).toBeLessThanOrEqual(canvas.height);
  if (s.covered) expect(s.size).toEqual(canvas);
}

describe("framing the first pass's picture", () => {
  it("crops to fill, centered, by default (the old center crop)", () => {
    const s = frameSteps(SQUARE, TALL, frame());
    expect(s.covered).toBe(true);
    expect(s.cut).toBe(true);
    expect(s.size).toEqual(TALL);
    expect(s.crop.height).toBe(1000);
    expect(s.crop.width).toBeCloseTo((1000 * 832) / 1216, -1);
    expect(s.crop.x).toBeCloseTo((1000 - s.crop.width) / 2, -1);
  });

  it("pans within the room it has and zooms in", () => {
    const left = frameSteps(SQUARE, TALL, frame({ x: -1 }));
    // x -1 moves the picture left: its right side shows.
    expect(left.crop.x + left.crop.width).toBe(1000);
    const right = frameSteps(SQUARE, TALL, frame({ x: 1 }));
    expect(right.crop.x).toBe(0);
    const zoomed = frameSteps(SQUARE, TALL, frame({ zoom: 2 }));
    expect(zoomed.crop.height).toBe(500);
    expect(zoomed.covered).toBe(true);
  });

  it("fits inside, leaving the rest to the canvas", () => {
    const s = frameSteps(SQUARE, TALL, frame({ resize: "fit" }));
    expect(s.cut).toBe(false);
    expect(s.covered).toBe(false);
    expect(s.size).toEqual({ width: 832, height: 832 });
    expect(s.at).toEqual({ x: 0, y: 192 });
    expect(frameSteps(SQUARE, TALL, frame({ resize: "fit", y: -1 })).at.y).toBe(0);
  });

  it("stretches to the canvas whatever the zoom and position", () => {
    const s = frameSteps(SQUARE, TALL, frame({ resize: "stretch", zoom: 3, x: 1 }));
    expect(s).toEqual({
      crop: { x: 0, y: 0, ...SQUARE },
      size: TALL,
      at: { x: 0, y: 0 },
      cut: false,
      covered: true,
    });
  });

  it("stays sound for odd sizes, zooms and positions", () => {
    const images = [SQUARE, { width: 37, height: 1999 }, { width: 4096, height: 3 }];
    const canvases = [TALL, { width: 64, height: 64 }, { width: 2048, height: 512 }];
    for (const image of images)
      for (const canvas of canvases)
        for (const resize of ["crop", "fit", "stretch"] as const)
          for (const zoom of [1, 1.37, 8])
            for (const x of [-1, -0.3, 0, 1])
              expectSound(
                frameSteps(image, canvas, frame({ resize, zoom, x, y: -x })),
                image,
                canvas,
              );
  });

  it("places the picture for the preview", () => {
    expect(framePlacement(SQUARE, TALL, frame())).toEqual({
      left: -192,
      top: 0,
      width: 1216,
      height: 1216,
    });
  });
});
