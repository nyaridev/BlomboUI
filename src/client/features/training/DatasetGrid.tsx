/**
 * A dataset's images as a virtualized grid, each with its caption under it (edited in place,
 * saved when the box loses focus: captions.ts), a corner button that moves an image and its
 * caption to the trash, and a mark on images the duplicate check found.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { useElementWidth } from "@client/lib/hooks";
import { TextArea } from "@client/ui";
import type { DatasetImage } from "@shared/training";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import { draftKey, saveCaption, setDraft, useDrafts } from "./captions";

const GAP = 12;
const MIN_CELL = 180;
/** The caption box under each image (h-16) and the gap above it. */
const CAPTION_H = 64 + 6;

export function DatasetGrid({
  dataset,
  images,
  duplicates,
  onOpen,
  onRemove,
}: {
  dataset: string;
  images: DatasetImage[];
  /** Files the duplicate check found, and with what. */
  duplicates: Map<string, string>;
  onOpen: (index: number) => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const width = useElementWidth(scroller);
  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CELL + GAP)));
  const cell = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : MIN_CELL;
  const rowHeight = cell + CAPTION_H + GAP;
  const virtual = useVirtualizer({
    count: Math.ceil(images.length / columns),
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 2,
  });
  // Row height follows the column width; re-measure when it changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rowHeight is the trigger, not an input
  useEffect(() => {
    virtual.measure();
  }, [rowHeight, virtual]);

  return (
    <div ref={scroller} className="scroll-quiet min-h-0 flex-1 overflow-auto pr-1">
      <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
        {virtual.getVirtualItems().map((row) => (
          <div
            key={`${row.key}-${columns}`}
            className="absolute inset-x-0 grid"
            style={{
              top: row.start,
              gridTemplateColumns: `repeat(${columns}, ${cell}px)`,
              gap: GAP,
            }}
          >
            {images.slice(row.index * columns, (row.index + 1) * columns).map((image, i) => (
              <Cell
                key={image.file}
                dataset={dataset}
                image={image}
                duplicate={duplicates.get(image.file)}
                onOpen={() => onOpen(row.index * columns + i)}
                onRemove={() => onRemove(image)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function Cell({
  dataset,
  image,
  duplicate,
  onOpen,
  onRemove,
}: {
  dataset: string;
  image: DatasetImage;
  duplicate: string | undefined;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const key = draftKey(dataset, image.file);
  const draft = useDrafts((s) => s.drafts[key]);
  const saved = image.caption ?? "";

  return (
    <div className="group flex flex-col gap-1.5">
      <div className="relative aspect-square overflow-hidden rounded-md bg-sunken [content-visibility:auto]">
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open ${image.file}`}
          className="block size-full focus-ring"
        >
          <img
            src={image.thumb}
            alt=""
            loading="lazy"
            draggable={false}
            className="size-full object-cover"
          />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Move ${image.file} and its caption to the trash`}
          title="Move to trash"
          className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/55 text-white/85 opacity-0 focus-ring group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          <Icon name="trash" size={13} />
        </button>
        {duplicate ? (
          <span
            title={duplicate}
            className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-2xs text-white/90"
          >
            <Icon name="duplicate" size={11} />
            Duplicate
          </span>
        ) : null}
        {!saved.trim() && draft === undefined ? (
          <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-2xs text-white/90">
            No caption
          </span>
        ) : null}
      </div>
      <TextArea
        autoGrow={false}
        value={draft ?? saved}
        onChange={(e) => setDraft(key, e.target.value)}
        onBlur={() => void saveCaption(dataset, image)}
        placeholder="No caption yet"
        aria-label={`Caption of ${image.file}`}
        className={cn(
          "h-16 text-xs",
          draft !== undefined && draft !== saved && "border-accent-ink/50",
        )}
      />
    </div>
  );
}
