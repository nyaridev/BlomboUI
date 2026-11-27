/**
 * The strip of small pictures under a picture: a previous and a next button on its sides as tall
 * as the strip, and every picture as a tile between them, the one on show framed in the accent.
 * Only the tiles in view are drawn, so it takes any number. It has no scrollbar: the mouse wheel
 * scrolls it sideways, and the picked tile scrolls into view. Tiles never take focus (a click
 * shows the picture and focus stays where it was), so no second frame is left on a tile and Enter
 * never jumps back to it. With `keys`, ← / → change the picture anywhere on the page while the strip is on screen,
 * except while typing or over a dialog or menu; without it the page's own keys do.
 */
import { cn } from "@client/lib/cn";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";
import { IconButton } from "./Button";

/** Keys belong to a field being typed in. */
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");

const GAP = 6;

export function ImageStrip({
  count,
  index,
  onIndex,
  renderTile,
  tileLabel,
  tileTitle,
  onTileAuxClick,
  tileClassName,
  tile = { width: 64, height: 64 },
  wrap = false,
  keys = false,
  prevLabel = "Previous image",
  nextLabel = "Next image",
  className,
}: {
  count: number;
  /** The picture on show. */
  index: number;
  onIndex: (index: number) => void;
  /** A tile's picture (it fills the tile; the strip draws the frame). */
  renderTile: (index: number, active: boolean) => ReactNode;
  tileLabel: (index: number) => string;
  tileTitle?: (index: number) => string | undefined;
  /** A middle click on a tile (open it elsewhere). */
  onTileAuxClick?: (index: number, e: MouseEvent) => void;
  /** More classes for a tile (a queued one dimmed). */
  tileClassName?: (index: number) => string | false | undefined;
  tile?: { width: number; height: number };
  /** Past the last picture comes the first, and the other way round. */
  wrap?: boolean;
  /** ← / → anywhere on the page while it's on screen. */
  keys?: boolean;
  prevLabel?: string;
  nextLabel?: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    horizontal: true,
    count,
    getScrollElement: () => ref.current,
    estimateSize: () => tile.width + GAP,
    overscan: 8,
  });
  useEffect(() => {
    if (index >= 0 && index < count) v.scrollToIndex(index, { align: "auto" });
  }, [index, count, v]);

  const step = (dir: 1 | -1) => {
    const next = index + dir;
    if (next >= 0 && next < count) onIndex(next);
    else if (wrap && count > 0) onIndex((next + count) % count);
  };
  const latest = useRef(step);
  latest.current = step;

  // The mouse wheel scrolls it sideways (native, so it can keep the page from scrolling too).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return;
      // A dialog or menu over the page has its own keys; a hidden view (kept mounted) has none.
      if (document.querySelector("[role=dialog], [role=menu], [role=listbox]")) return;
      if (!ref.current?.checkVisibility()) return;
      e.preventDefault();
      latest.current(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys]);

  return (
    <div className={cn("flex items-stretch gap-1.5", className)} style={{ height: tile.height }}>
      <IconButton
        icon="chevron-left"
        label={prevLabel}
        size="tall"
        variant="secondary"
        disabled={!wrap && index <= 0}
        onClick={() => step(-1)}
      />
      <div
        ref={ref}
        // No scrollbar: the side buttons and the wheel scroll it, and a bar would eat the tiles.
        className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* Centered while the tiles don't fill it. */}
        <div
          className="relative mx-auto"
          style={{ width: Math.max(0, v.getTotalSize() - GAP), height: tile.height }}
        >
          {v.getVirtualItems().map((col) => {
            const active = col.index === index;
            return (
              <button
                key={col.key}
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onIndex(col.index)}
                onAuxClick={onTileAuxClick ? (e) => onTileAuxClick(col.index, e) : undefined}
                aria-label={tileLabel(col.index)}
                aria-pressed={active}
                title={tileTitle?.(col.index)}
                className={cn(
                  "absolute top-0 overflow-hidden rounded-md border-2 bg-surface transition-[border-color,opacity]",
                  active ? "border-accent" : "border-transparent opacity-75 hover:opacity-100",
                  tileClassName?.(col.index),
                )}
                style={{ left: col.start, width: tile.width, height: tile.height }}
              >
                {renderTile(col.index, active)}
              </button>
            );
          })}
        </div>
      </div>
      <IconButton
        icon="chevron-right"
        label={nextLabel}
        size="tall"
        variant="secondary"
        disabled={!wrap && index >= count - 1}
        onClick={() => step(1)}
      />
    </div>
  );
}
