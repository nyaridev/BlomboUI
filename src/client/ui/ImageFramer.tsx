/**
 * Frame a picture on a canvas of another size (the first pass's Image to image and Inpaint): the
 * canvas at its aspect ratio with a rule-of-thirds grid, the picture placed as the frame says
 * (`framePlacement`, the same maths the graph runs). Drag or the arrow keys move it within the
 * room it has; + and − zoom; 0 centers it. A drag shows on screen and is committed on release,
 * so one drag is one change. The page keeps the mouse wheel for scrolling.
 */
import { cn } from "@client/lib/cn";
import { framePlacement, frameRoom, type Size, type SourceFrame } from "@shared/workflow/frame";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const pct = (n: number, of: number) => `${(n / of) * 100}%`;

export const ZOOM_MAX = 4;

export function ImageFramer({
  src,
  alt,
  image,
  canvas,
  frame,
  onChange,
  overlay,
  fill,
  maxHeight = 300,
  className,
}: {
  src: string;
  alt: string;
  image: Size;
  canvas: Size;
  frame: SourceFrame;
  onChange: (frame: SourceFrame) => void;
  /** Drawn over the picture, placed with it (an inpaint mask). */
  overlay?: ReactNode;
  /** What shows where the picture doesn't cover the canvas (a CSS color, as the graph fills it). */
  fill?: string;
  maxHeight?: number;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: SourceFrame } | null>(null);
  const [draft, setDraft] = useState<SourceFrame | null>(null);
  const shown = draft ?? frame;
  const place = framePlacement(image, canvas, shown);
  const room = frameRoom(image, canvas, shown);
  const movable = shown.resize !== "stretch" && (room.width > 0.5 || room.height > 0.5);

  /** The frame moved by a distance in canvas pixels. */
  const moved = (from: SourceFrame, dx: number, dy: number): SourceFrame => {
    const r = frameRoom(image, canvas, from);
    return {
      ...from,
      x: r.width > 0.5 ? clamp(from.x + dx / r.width, -1, 1) : from.x,
      y: r.height > 0.5 ? clamp(from.y + dy / r.height, -1, 1) : from.y,
    };
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!movable || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, from: frame };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = box.current;
    if (!d || !el) return;
    const perPixel = canvas.width / el.clientWidth;
    setDraft(moved(d.from, (e.clientX - d.x) * perPixel, (e.clientY - d.y) * perPixel));
  };
  const onPointerUp = () => {
    if (draft) onChange(draft);
    drag.current = null;
    setDraft(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = (e.shiftKey ? 0.25 : 0.05) * Math.max(canvas.width, canvas.height);
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const arrow = arrows[e.key];
    if (arrow && movable) onChange(moved(frame, arrow[0], arrow[1]));
    else if ((e.key === "+" || e.key === "=") && frame.resize !== "stretch")
      onChange({ ...frame, zoom: clamp(frame.zoom + 0.1, 1, ZOOM_MAX) });
    else if (e.key === "-" && frame.resize !== "stretch")
      onChange({ ...frame, zoom: clamp(frame.zoom - 0.1, 1, ZOOM_MAX) });
    else if (e.key === "0") onChange({ ...frame, zoom: 1, x: 0, y: 0 });
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={box}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the canvas takes arrow keys while focused
      tabIndex={0}
      aria-label={`${alt} on the ${canvas.width}×${canvas.height} canvas. Arrow keys move it, plus and minus zoom, 0 centers it.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className={cn(
        "relative mx-auto overflow-hidden rounded-md border border-line bg-sunken select-none focus-ring",
        // Touch drags move the picture only when it can move; otherwise they scroll the page.
        movable && "cursor-grab touch-none active:cursor-grabbing",
        className,
      )}
      style={{
        aspectRatio: `${canvas.width} / ${canvas.height}`,
        background: fill,
        width: `min(100%, ${(maxHeight * canvas.width) / canvas.height}px)`,
      }}
    >
      <div
        className="absolute"
        style={{
          left: pct(place.left, canvas.width),
          top: pct(place.top, canvas.height),
          width: pct(place.width, canvas.width),
          height: pct(place.height, canvas.height),
        }}
      >
        <img src={src} alt={alt} draggable={false} className="absolute inset-0 h-full w-full" />
        {overlay}
      </div>
      {/* Rule of thirds. */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        {[1, 2].map((n) => (
          <span
            key={`v${n}`}
            className="absolute inset-y-0 w-px bg-fg/25"
            style={{ left: `${(n * 100) / 3}%` }}
          />
        ))}
        {[1, 2].map((n) => (
          <span
            key={`h${n}`}
            className="absolute inset-x-0 h-px bg-fg/25"
            style={{ top: `${(n * 100) / 3}%` }}
          />
        ))}
      </div>
    </div>
  );
}
