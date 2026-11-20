/**
 * How the first pass's picture meets the workflow's size (Image to image and Inpaint): cropped to
 * fill it, fitted inside it (the rest filled), or stretched to it, with a zoom and a position.
 * The frame is kept as fractions, never pixels, so it still holds when the size changes.
 *
 * `framePlacement` is where the scaled picture sits on the canvas (the preview draws it);
 * `frameSteps` is what the source stage's graph does to get there with ComfyUI's core nodes:
 * crop the picture (image pixels), scale the crop, and paste it on a filled canvas when it
 * doesn't cover it. Both sides use these, so the preview is what runs.
 */
import { z } from "zod";

export const SOURCE_RESIZE = ["crop", "fit", "stretch"] as const;

/** What a Fit leaves around the picture is filled with this (the source stage's canvas color). */
export const CANVAS_FILL = 0x808080;
/** The same, for a preview (image data, not a UI color). */
export const CANVAS_FILL_CSS = `#${CANVAS_FILL.toString(16).padStart(6, "0")}`;
export type SourceResize = (typeof SOURCE_RESIZE)[number];

export const SourceFrame = z.object({
  resize: z.enum(SOURCE_RESIZE).default("crop"),
  /** On top of the scale that fills (crop) or fits (fit) the canvas; stretch ignores it. */
  zoom: z.number().min(1).max(8).default(1),
  /** Where the picture sits in the room it has to move: -1 is one edge, 0 centered, 1 the other. */
  x: z.number().min(-1).max(1).default(0),
  y: z.number().min(-1).max(1).default(0),
});
export type SourceFrame = z.infer<typeof SourceFrame>;

export interface Size {
  width: number;
  height: number;
}

export interface Placement {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The scaled picture on the canvas, in canvas pixels (it may reach past the edges). */
export function framePlacement(image: Size, canvas: Size, frame: SourceFrame): Placement {
  if (frame.resize === "stretch") return { left: 0, top: 0, ...canvas };
  const pick = frame.resize === "fit" ? Math.min : Math.max;
  const scale = pick(canvas.width / image.width, canvas.height / image.height) * frame.zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  return {
    left: (canvas.width - width) / 2 + (frame.x * Math.abs(canvas.width - width)) / 2,
    top: (canvas.height - height) / 2 + (frame.y * Math.abs(canvas.height - height)) / 2,
    width,
    height,
  };
}

/** The room the picture has to move, in canvas pixels per axis (0: it can't move that way). */
export function frameRoom(image: Size, canvas: Size, frame: SourceFrame): Size {
  const p = framePlacement(image, canvas, frame);
  return {
    width: Math.abs(canvas.width - p.width) / 2,
    height: Math.abs(canvas.height - p.height) / 2,
  };
}

export interface FrameSteps {
  /** The part of the picture to keep, in image pixels. */
  crop: { x: number; y: number; width: number; height: number };
  /** What the crop is scaled to. */
  size: Size;
  /** Where it's pasted on the canvas. */
  at: { x: number; y: number };
  /** The crop is smaller than the picture (an ImageCrop is needed). */
  cut: boolean;
  /** The pasted crop covers the whole canvas (no canvas or paste needed). */
  covered: boolean;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function frameSteps(image: Size, canvas: Size, frame: SourceFrame): FrameSteps {
  const p = framePlacement(image, canvas, frame);
  const sx = p.width / image.width;
  const sy = p.height / image.height;
  // The canvas area the picture covers, whole pixels, at least one.
  const x0 = clamp(Math.round(p.left), 0, canvas.width - 1);
  const y0 = clamp(Math.round(p.top), 0, canvas.height - 1);
  const x1 = clamp(Math.round(p.left + p.width), x0 + 1, canvas.width);
  const y1 = clamp(Math.round(p.top + p.height), y0 + 1, canvas.height);
  // The same area in the picture.
  const cx = clamp(Math.round((x0 - p.left) / sx), 0, image.width - 1);
  const cy = clamp(Math.round((y0 - p.top) / sy), 0, image.height - 1);
  const cx1 = clamp(Math.round((x1 - p.left) / sx), cx + 1, image.width);
  const cy1 = clamp(Math.round((y1 - p.top) / sy), cy + 1, image.height);
  const crop = { x: cx, y: cy, width: cx1 - cx, height: cy1 - cy };
  return {
    crop,
    size: { width: x1 - x0, height: y1 - y0 },
    at: { x: x0, y: y0 },
    cut: crop.width < image.width || crop.height < image.height,
    covered: x0 === 0 && y0 === 0 && x1 === canvas.width && y1 === canvas.height,
  };
}
