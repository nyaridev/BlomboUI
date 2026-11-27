/**
 * The maths behind CropBox, in image pixels: moving the box, dragging a handle or drawing a new
 * one (a ratio kept, the picture's edges and a smallest side respected), fitting a ratio, and
 * turning the box between landscape and portrait. Everything works from where a drag started, so
 * a long drag never drifts, and `settle` rounds the box to whole pixels inside the picture.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Bounds {
  width: number;
  height: number;
}
/** A handle: the edges it moves (n, s, e, w, or a corner). */
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The smallest side a crop can have. */
export const MIN_CROP = 16;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export const fullRect = (b: Bounds): Rect => ({ x: 0, y: 0, w: b.width, h: b.height });

/** The box moved by (dx, dy), kept inside the picture. */
export function moveRect(r: Rect, dx: number, dy: number, b: Bounds): Rect {
  return { ...r, x: clamp(r.x + dx, 0, b.width - r.w), y: clamp(r.y + dy, 0, b.height - r.h) };
}

/**
 * A box from a fixed corner `a` to the point `p` (clamped to the picture), either way round. With
 * a ratio (width / height) the box is the largest of that shape inside that span.
 */
export function spanRect(
  a: { x: number; y: number },
  p: { x: number; y: number },
  b: Bounds,
  ratio: number | null,
  min = MIN_CROP,
): Rect {
  const px = clamp(p.x, 0, b.width);
  const py = clamp(p.y, 0, b.height);
  // The side of the corner the point is on; a side with no room for a smallest box flips.
  const left = px < a.x ? a.x >= min || b.width - a.x < min : b.width - a.x < min && a.x >= min;
  const up = py < a.y ? a.y >= min || b.height - a.y < min : b.height - a.y < min && a.y >= min;
  const roomW = left ? a.x : b.width - a.x;
  const roomH = up ? a.y : b.height - a.y;
  let w = Math.abs(px - a.x);
  let h = Math.abs(py - a.y);
  if (ratio) {
    if (w / ratio > h) w = h * ratio;
    else h = w / ratio;
    // At least `min` on both sides, then at most the room there is.
    if (w < 1e-6) w = min * Math.max(1, ratio);
    w = Math.max(w, min, min * ratio);
    w = Math.min(w, roomW, roomH * ratio);
    h = w / ratio;
  } else {
    w = Math.min(Math.max(w, min), roomW);
    h = Math.min(Math.max(h, min), roomH);
  }
  return { x: left ? a.x - w : a.x, y: up ? a.y - h : a.y, w, h };
}

/** The box after dragging `handle` by (dx, dy) from where it was (`r`). */
export function resizeRect(
  r: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  b: Bounds,
  ratio: number | null,
  min = MIN_CROP,
): Rect {
  if (handle.length === 2) {
    const east = handle.includes("e");
    const south = handle.includes("s");
    const anchor = { x: east ? r.x : r.x + r.w, y: south ? r.y : r.y + r.h };
    const point = { x: (east ? r.x + r.w : r.x) + dx, y: (south ? r.y + r.h : r.y) + dy };
    return spanRect(anchor, point, b, ratio, min);
  }
  // An edge: it moves (never past the other one); with a ratio the other side follows, centered,
  // and slides to stay in the picture.
  const across = handle === "e" || handle === "w";
  let { x, y, w, h } = r;
  // With a ratio, the side that follows stays at least `min` too.
  const minW = ratio ? Math.max(min, min * ratio) : min;
  const minH = ratio ? Math.max(min, min / ratio) : min;
  if (handle === "e") w = clamp(w + dx, minW, b.width - x);
  if (handle === "w") {
    const left = clamp(x + dx, 0, x + w - minW);
    w += x - left;
    x = left;
  }
  if (handle === "s") h = clamp(h + dy, minH, b.height - y);
  if (handle === "n") {
    const top = clamp(y + dy, 0, y + h - minH);
    h += y - top;
    y = top;
  }
  if (!ratio) return { x, y, w, h };
  if (across) {
    let nh = w / ratio;
    if (nh > b.height) {
      nh = b.height;
      const nw = nh * ratio;
      if (handle === "w") x += w - nw;
      w = nw;
    }
    return { x, y: clamp(r.y + r.h / 2 - nh / 2, 0, b.height - nh), w, h: nh };
  }
  let nw = h * ratio;
  if (nw > b.width) {
    nw = b.width;
    const nh = nw / ratio;
    if (handle === "n") y += h - nh;
    h = nh;
  }
  return { x: clamp(r.x + r.w / 2 - nw / 2, 0, b.width - nw), y, w: nw, h };
}

/** The largest box of `ratio` in the picture, centered where `r` is centered (kept inside). */
export function fitRatio(r: Rect, ratio: number | null, b: Bounds): Rect {
  if (!ratio) return r;
  let w = b.width;
  let h = w / ratio;
  if (h > b.height) {
    h = b.height;
    w = h * ratio;
  }
  return {
    x: clamp(r.x + r.w / 2 - w / 2, 0, b.width - w),
    y: clamp(r.y + r.h / 2 - h / 2, 0, b.height - h),
    w,
    h,
  };
}

/** The box turned between landscape and portrait around its center, shrunk to fit if it must. */
export function turnRect(r: Rect, b: Bounds): Rect {
  const k = Math.min(1, b.width / r.h, b.height / r.w);
  const w = r.h * k;
  const h = r.w * k;
  return {
    x: clamp(r.x + r.w / 2 - w / 2, 0, b.width - w),
    y: clamp(r.y + r.h / 2 - h / 2, 0, b.height - h),
    w,
    h,
  };
}

/** Whole pixels, inside the picture. */
export function settle(r: Rect, b: Bounds): Rect {
  const w = clamp(Math.round(r.w), 1, b.width);
  const h = clamp(Math.round(r.h), 1, b.height);
  return {
    x: clamp(Math.round(r.x), 0, b.width - w),
    y: clamp(Math.round(r.y), 0, b.height - h),
    w,
    h,
  };
}
