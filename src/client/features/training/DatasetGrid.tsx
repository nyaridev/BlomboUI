/**
 * A dataset's images as a virtualized grid of square tiles `size` wide, each picture whole (not
 * cropped, so its framing shows as training sees it) with its pixel size, and its caption under it
 * (edited in place, saved when the box loses focus: captions.ts). A corner button moves an image
 * and its caption to Removed; marks show images the duplicate check found, and ones under the dataset's
 * training size get a red well and badge (an empty caption box says it has none). A click goes to `onClick` with its keys, which
 * opens or picks (Ctrl / Shift), and picked tiles get a ring and a check.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { useElementWidth } from "@client/lib/hooks";
import { TextArea } from "@client/ui";
import {
  type DatasetImage,
  type TrainingSize,
  trainedSize,
  trainingSizeText,
} from "@shared/training";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type MouseEvent, useEffect, useRef } from "react";
import { draftKey, saveCaption, setDraft, useDrafts } from "./captions";
import { CroppedThumb } from "./DatasetCrop";
import { sizeBadge, underSize } from "./imageFacts";

const GAP = 12;
/** Room around the grid for a picked tile's ring, which the scroller would clip. */
const PAD = 4;
/** The caption box under each image (h-16) and the gap above it. */
const CAPTION_H = 64 + 6;

export function DatasetGrid({
  dataset,
  images,
  duplicates,
  size,
  trainingSize,
  picked,
  onClick,
  onRemove,
}: {
  dataset: string;
  images: DatasetImage[];
  /** Files the duplicate check found, and with what. */
  duplicates: Map<string, string>;
  /** The smallest tile width; tiles stretch to fill the row. */
  size: number;
  /** The dataset's training size: images shorter than it on a side are marked. */
  trainingSize: TrainingSize | null;
  picked: ReadonlySet<string>;
  onClick: (index: number, e: MouseEvent) => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const width = useElementWidth(scroller) - 2 * PAD;
  const columns = Math.max(1, Math.floor((width + GAP) / (size + GAP)));
  const cell = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : size;
  const rowHeight = cell + CAPTION_H + GAP;
  const virtual = useVirtualizer({
    count: Math.ceil(images.length / columns),
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    paddingStart: PAD,
    paddingEnd: PAD,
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
            className="absolute grid"
            style={{
              top: row.start,
              left: PAD,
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
                picked={picked.has(image.file)}
                trainingSize={trainingSize}
                onClick={(e) => onClick(row.index * columns + i, e)}
                onRemove={() => onRemove(image)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const BADGE =
  "flex items-center gap-1 whitespace-nowrap rounded-md bg-black/65 px-1.5 py-0.5 text-2xs text-white/90";

function Cell({
  dataset,
  image,
  duplicate,
  picked,
  trainingSize,
  onClick,
  onRemove,
}: {
  dataset: string;
  image: DatasetImage;
  duplicate: string | undefined;
  picked: boolean;
  trainingSize: TrainingSize | null;
  onClick: (e: MouseEvent) => void;
  onRemove: () => void;
}) {
  const key = draftKey(dataset, image.file);
  const draft = useDrafts((s) => s.drafts[key]);
  const saved = image.caption ?? "";
  const { width: w, height: h } = trainedSize(image);
  const small = underSize(image, trainingSize);

  return (
    <div className="group flex flex-col gap-1.5">
      <div
        className={cn(
          "relative aspect-square overflow-hidden rounded-md [content-visibility:auto]",
          small ? "bg-danger/20" : "bg-sunken",
          picked && "ring-2 ring-accent ring-offset-2 ring-offset-bg",
        )}
      >
        <button
          type="button"
          onClick={onClick}
          aria-label={`Open ${image.file}`}
          aria-pressed={picked || undefined}
          className="block size-full focus-ring"
        >
          <CroppedThumb image={image} />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${image.file} and its caption`}
          title="Remove"
          className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/55 text-white/85 opacity-0 focus-ring group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          <Icon name="trash" size={13} />
        </button>
        {/* Over the picture, so one that fills the tile never covers it. */}
        {small ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-md shadow-[inset_0_0_0_2px_var(--color-danger)]"
          />
        ) : null}
        <div className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1">
          {picked ? (
            <span className="grid size-5 place-items-center rounded-full bg-accent text-on-accent shadow-pop">
              <Icon name="check" size={13} />
            </span>
          ) : null}
          {duplicate ? (
            <span title={duplicate} className={BADGE}>
              <Icon name="duplicate" size={11} />
              Duplicate
            </span>
          ) : null}
        </div>
        <div className="pointer-events-none absolute right-1.5 bottom-1.5 flex">
          {w && h ? (
            <span
              className={cn(BADGE, "font-mono tabular", small && "bg-danger text-white")}
              title={
                small && trainingSize
                  ? `Under the training size (${trainingSizeText(trainingSize)}): it trains at its own, smaller size`
                  : image.crop
                    ? "Cropped for training: this is the size it trains at"
                    : undefined
              }
            >
              {small ? <Icon name="info" size={11} /> : null}
              {image.crop && !small ? <Icon name="crop" size={11} /> : null}
              {w}×{h}
              {small && trainingSize ? ` < ${sizeBadge(trainingSize)}` : ""}
            </span>
          ) : null}
        </div>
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
