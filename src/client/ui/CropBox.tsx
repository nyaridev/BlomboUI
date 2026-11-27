/**
 * A crop box over a picture, like an image editor's: drag inside it to move it, drag a handle to
 * resize it (at a ratio when one is set), drag outside it to draw a new one; the arrow keys move
 * it (Shift for bigger steps). The rest of the picture is dimmed, the box has a rule-of-thirds
 * grid and its size in pixels, and both turn red while it's narrower or shorter than `min`. A drag
 * shows on screen and is committed on release, so one drag is one change. The picture itself is
 * never changed: the box is in its pixels (cropGeometry.ts). `readOnly` only shows the box.
 */
import { cn } from "@client/lib/cn";
import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import {
  type Bounds,
  HANDLES,
  type Handle,
  moveRect,
  type Rect,
  resizeRect,
  settle,
  spanRect,
} from "./cropGeometry";

const CURSORS: Record<Handle, string> = {
  n: "cursor-ns-resize",
  s: "cursor-ns-resize",
  e: "cursor-ew-resize",
  w: "cursor-ew-resize",
  ne: "cursor-nesw-resize",
  sw: "cursor-nesw-resize",
  nw: "cursor-nwse-resize",
  se: "cursor-nwse-resize",
};

/** Where a handle sits on the box, in percent. */
const SPOT: Record<Handle, [number, number]> = {
  nw: [0, 0],
  n: [50, 0],
  ne: [100, 0],
  e: [100, 50],
  se: [100, 100],
  s: [50, 100],
  sw: [0, 100],
  w: [0, 50],
};

const pct = (n: number, of: number) => `${(n / of) * 100}%`;

type Drag =
  | { kind: "move"; x: number; y: number; from: Rect }
  | { kind: "handle"; handle: Handle; x: number; y: number; from: Rect }
  | { kind: "draw"; at: { x: number; y: number } };

export function CropBox({
  src,
  alt,
  size,
  value,
  onChange,
  ratio = null,
  min = null,
  readOnly = false,
  className,
}: {
  src: string;
  alt: string;
  /** The picture's size in pixels, upright. */
  size: Bounds;
  value: Rect;
  onChange?: (rect: Rect) => void;
  /** Width / height to keep, or free. */
  ratio?: number | null;
  /** The size the crop should have at least (the training size); under it, it's red. */
  min?: Bounds | null;
  readOnly?: boolean;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const shown = draft ?? value;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    // The room inside its padding.
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setRoom({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The picture as large as it fits, centered.
  const scale =
    room.width && room.height ? Math.min(room.width / size.width, room.height / size.height) : 0;
  const shownW = size.width * scale;
  const shownH = size.height * scale;

  /** A pointer's place on the picture, in its pixels. */
  const at = (e: PointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || !scale) return { x: 0, y: 0 };
    return { x: (e.clientX - box.left) / scale, y: (e.clientY - box.top) / scale };
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (readOnly || e.button !== 0 || !scale) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    const handle = (e.target as HTMLElement).dataset.handle as Handle | undefined;
    const p = at(e);
    if (handle) drag.current = { kind: "handle", handle, ...p, from: value };
    else if ((e.target as HTMLElement).dataset.crop)
      drag.current = { kind: "move", ...p, from: value };
    else drag.current = { kind: "draw", at: p };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = at(e);
    if (d.kind === "draw") setDraft(spanRect(d.at, p, size, ratio));
    else if (d.kind === "move") setDraft(moveRect(d.from, p.x - d.x, p.y - d.y, size));
    else setDraft(resizeRect(d.from, d.handle, p.x - d.x, p.y - d.y, size, ratio));
  };
  const onPointerUp = () => {
    if (draft) onChange?.(settle(draft, size));
    drag.current = null;
    setDraft(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      Math.max(1, Math.round(Math.max(size.width, size.height) / 200)) * (e.shiftKey ? 10 : 1);
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const arrow = arrows[e.key];
    if (!arrow || readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    onChange?.(settle(moveRect(value, arrow[0], arrow[1], size), size));
  };

  const w = Math.round(shown.w);
  const h = Math.round(shown.h);
  const under = !!min && (w < min.width || h < min.height);
  const minText = min ? `${min.width}×${min.height}` : "";
  // A small box has its size under it (over it at the picture's bottom), not inside.
  const tight = shown.w * scale < 120 || shown.h * scale < 44;
  const low = (shown.y + shown.h) * scale > shownH - 24;
  const side = shown.x * scale > shownW - 110 ? "right-0" : "left-0";

  return (
    <div
      ref={root}
      role="group"
      tabIndex={readOnly ? undefined : 0}
      aria-label={
        readOnly
          ? `Cropped to ${w} × ${h} px for training`
          : `Crop box, ${w} × ${h} px${under ? `, under ${minText} px` : ""}. Drag to move or resize it, or draw a new one; arrow keys move it.`
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className={cn(
        "grid place-items-center select-none focus-ring",
        !readOnly && "cursor-crosshair touch-none",
        className,
      )}
    >
      <div
        ref={frame}
        className="relative overflow-hidden"
        style={{ width: shownW, height: shownH }}
      >
        <img src={src} alt={alt} draggable={false} className="absolute inset-0 size-full" />
        <div
          data-crop="1"
          className={cn(
            "absolute border outline-[200vmax] outline-black/55 outline-solid",
            under ? "border-danger" : "border-white/90",
            !readOnly && "cursor-move",
          )}
          style={{
            left: pct(shown.x, size.width),
            top: pct(shown.y, size.height),
            width: pct(shown.w, size.width),
            height: pct(shown.h, size.height),
          }}
        >
          {readOnly ? null : (
            <>
              {[1, 2].map((n) => (
                <span
                  key={`v${n}`}
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute inset-y-0 w-px",
                    under ? "bg-danger/80" : "bg-white/45",
                  )}
                  style={{ left: `${(n * 100) / 3}%` }}
                />
              ))}
              {[1, 2].map((n) => (
                <span
                  key={`h${n}`}
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute inset-x-0 h-px",
                    under ? "bg-danger/80" : "bg-white/45",
                  )}
                  style={{ top: `${(n * 100) / 3}%` }}
                />
              ))}
              {HANDLES.map((handle) => (
                <span
                  key={handle}
                  data-handle={handle}
                  aria-hidden
                  className={cn(
                    "absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-xs border border-black/40 shadow-pop pointer-coarse:size-5",
                    under ? "bg-danger" : "bg-white",
                    CURSORS[handle],
                  )}
                  style={{ left: `${SPOT[handle][0]}%`, top: `${SPOT[handle][1]}%` }}
                />
              ))}
              <span
                className={cn(
                  "pointer-events-none absolute rounded-md px-1.5 py-0.5 font-mono text-2xs tabular whitespace-nowrap",
                  !tight
                    ? "bottom-1.5 left-1.5"
                    : low
                      ? `bottom-full mb-1.5 ${side}`
                      : `top-full mt-1.5 ${side}`,
                  under ? "bg-danger text-white" : "bg-black/65 text-white",
                )}
              >
                {w} × {h}
                {under ? ` < ${minText}` : ""}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
