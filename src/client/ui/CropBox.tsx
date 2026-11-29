/**
 * A crop box over a picture, like an image editor's: drag inside it to move it, drag a handle to
 * resize it (at a ratio when one is set), drag outside it to draw a new one; the arrow keys move
 * it while it has focus (Shift for bigger steps; a pointer never gives it focus). The rest of the
 * picture is dimmed; a rule-of-thirds grid shows while dragging, its size in pixels while dragging
 * or pointed at, and both turn red while it's under `min`. A drag
 * shows on screen and is committed on release, so one drag is one change; the box stays where it
 * was released until `value` follows (a parent that saves first answers a moment later). The
 * picture itself is never changed: the box is in its pixels (cropGeometry.ts). `readOnly` only
 * shows the box.
 */
import { cn } from "@client/lib/cn";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
/** How long a released box waits for `value` to follow before it goes back to it. */
const HOLD_MS = 1500;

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
  placeholder,
  className,
}: {
  src: string;
  alt: string;
  /** A small copy shown until `src` loads (a thumbnail). */
  placeholder?: string;
  /** The picture's size in pixels, upright. */
  size: Bounds;
  value: Rect;
  onChange?: (rect: Rect) => void;
  /** Width / height to keep, or free. */
  ratio?: number | null;
  /**
   * The size the crop should have at least (a dataset's minimum size); under it, it's red. A number is
   * a short side; a width × height counts each side.
   */
  min?: Bounds | number | null;
  readOnly?: boolean;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  /**
   * Where the last drag ended, and the value it was released over. Shown while `value` is still
   * that one: without it the box jumps back to the old crop until the parent's new value arrives.
   */
  const [held, setHeld] = useState<{ rect: Rect; over: Rect } | null>(null);
  const shown = draft ?? (held && sameRect(held.over, value) ? held.rect : value);

  // Let go once the value has moved on, or when the parent didn't take the change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the value's numbers, not its identity
  useEffect(() => {
    if (!held) return;
    if (!sameRect(held.over, value)) return setHeld(null);
    const timer = setTimeout(() => setHeld(null), HOLD_MS);
    return () => clearTimeout(timer);
  }, [held, value.x, value.y, value.w, value.h]);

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

  // The picture as large as it fits, centered, with room around it for the handles.
  const pad = readOnly ? 0 : 12;
  const scale =
    room.width > pad && room.height > pad
      ? Math.min((room.width - pad) / size.width, (room.height - pad) / size.height)
      : 0;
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
    // Focus stays where it was, so the view's ← / → keep changing images.
    e.currentTarget.setPointerCapture(e.pointerId);
    const handle = (e.target as HTMLElement).dataset.handle as Handle | undefined;
    const p = at(e);
    // From the box as it shows (one just released may still be ahead of `value`).
    if (handle) drag.current = { kind: "handle", handle, ...p, from: shown };
    else if ((e.target as HTMLElement).dataset.crop)
      drag.current = { kind: "move", ...p, from: shown };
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
    drag.current = null;
    if (!draft) return;
    const rect = settle(draft, size);
    onChange?.(rect);
    setHeld({ rect, over: value });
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
  const under =
    min !== null &&
    (typeof min === "number" ? Math.min(w, h) < min : w < min.width || h < min.height);
  const minText =
    min === null ? "" : typeof min === "number" ? `${min}` : `${min.width}×${min.height}`;
  const dragging = draft !== null;
  const box = {
    left: pct(shown.x, size.width),
    top: pct(shown.y, size.height),
    width: pct(shown.w, size.width),
    height: pct(shown.h, size.height),
  };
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
        "group/crop grid place-items-center select-none focus-ring",
        !readOnly && "cursor-crosshair touch-none",
        className,
      )}
    >
      <div ref={frame} className="relative" style={{ width: shownW, height: shownH }}>
        {placeholder ? (
          <img
            src={placeholder}
            alt=""
            draggable={false}
            className="pointer-events-none absolute inset-0 size-full"
          />
        ) : null}
        <img src={src} alt={alt} draggable={false} className="absolute inset-0 size-full" />
        {/* The dimmed rest of the picture, clipped to it. */}
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute outline-[200vmax] outline-black/55 outline-solid" style={box} />
        </div>
        <div
          data-crop="1"
          className={cn(
            "absolute border",
            under ? "border-danger" : "border-white/90",
            !readOnly && "cursor-move",
          )}
          style={box}
        >
          {readOnly ? null : (
            <>
              {dragging
                ? [1, 2].flatMap((n) => [
                    <span
                      key={`v${n}`}
                      aria-hidden
                      className={cn(
                        "pointer-events-none absolute inset-y-0 w-px",
                        under ? "bg-danger/80" : "bg-white/45",
                      )}
                      style={{ left: `${(n * 100) / 3}%` }}
                    />,
                    <span
                      key={`h${n}`}
                      aria-hidden
                      className={cn(
                        "pointer-events-none absolute inset-x-0 h-px",
                        under ? "bg-danger/80" : "bg-white/45",
                      )}
                      style={{ top: `${(n * 100) / 3}%` }}
                    />,
                  ])
                : null}
              {HANDLES.map((handle) => (
                <span
                  key={handle}
                  data-handle={handle}
                  aria-hidden
                  className={cn(
                    "absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-xs border border-black/40 pointer-coarse:size-5",
                    under ? "bg-danger" : "bg-white",
                    CURSORS[handle],
                  )}
                  style={{ left: `${SPOT[handle][0]}%`, top: `${SPOT[handle][1]}%` }}
                />
              ))}
              <span
                className={cn(
                  "pointer-events-none absolute rounded-md px-1.5 py-0.5 font-mono text-2xs tabular whitespace-nowrap transition-opacity",
                  !tight
                    ? "bottom-1.5 left-1.5"
                    : low
                      ? `bottom-full mb-1.5 ${side}`
                      : `top-full mt-1.5 ${side}`,
                  under ? "bg-danger text-white" : "bg-black/65 text-white",
                  // Quiet until it matters: while dragging, under the size, or pointed at.
                  !dragging && !under && "opacity-0 group-hover/crop:opacity-100",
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
