/**
 * A dataset one image at a time: a toolbar (← / →, where it is, its name, Full screen, Remove), the
 * picture as large as it fits (its thumbnail first, then the file; side buttons on hover), a strip
 * of every image to jump to, then its caption to edit (captions.ts) and what matters about it for
 * training (imageFacts.ts) as two cards. Full screen opens the gallery's viewer. Crop turns the
 * picture into a crop box (DatasetCrop.tsx): the file stays as it is, and a saved crop shows as
 * the picture dimmed around it.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { CropBox, IconButton, TextArea } from "@client/ui";
import type { DatasetImage, TrainingSize } from "@shared/training";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";
import { draftKey, saveCaption, setDraft, useDrafts } from "./captions";
import { CropBar, type CropDraft, cropStyle, ratioOf, startCrop } from "./DatasetCrop";
import { captionCounts, imageFacts, sizeText, underSize } from "./imageFacts";

/** Arrow keys belong to a field being typed in. */
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");

const TILE = 56;

export function DatasetViewer({
  dataset,
  images,
  index,
  onIndex,
  duplicateOf,
  trainingSize,
  onFullScreen,
  onRemove,
}: {
  dataset: string;
  images: DatasetImage[];
  index: number;
  onIndex: (index: number) => void;
  /** Each image's duplicate note (duplicateGroups.ts). */
  duplicateOf: Map<string, string>;
  /** The dataset's training size: images shorter than it on a side are marked. */
  trainingSize: TrainingSize | null;
  onFullScreen: () => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const at = Math.min(index, images.length - 1);
  const image = images[at] as DatasetImage;
  const key = draftKey(dataset, image.file);
  const draft = useDrafts((s) => s.drafts[key]);
  const saved = image.caption ?? "";
  const size = image.width && image.height ? { width: image.width, height: image.height } : null;
  const [crop, setCrop] = useState<CropDraft | null>(null);
  // Another image leaves crop mode.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the image changes
  useEffect(() => setCrop(null), [image.file]);
  const go = (step: number) => {
    const next = at + step;
    if (next >= 0 && next < images.length) onIndex(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (crop || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || typing(e.target))
        return;
      // A dialog or menu over the page has its own keys.
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const next = at + step;
      if (next >= 0 && next < images.length) onIndex(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, images.length, onIndex, crop]);

  // Focus comes along when it opens, so ← / → work right after picking this view (the view switch
  // would take them otherwise).
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  const duplicate = duplicateOf.get(image.file);
  // The caption's counts sit on its own card.
  const facts = imageFacts(image, duplicate ?? null, trainingSize).filter(
    (f) => f.label !== "Caption",
  );
  const small = underSize(image, trainingSize);
  const { tags, words } = captionCounts(draft ?? saved);

  return (
    // In a short window the picture keeps 16 rem and the view scrolls.
    <div
      ref={root}
      tabIndex={-1}
      className="scroll-quiet flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto outline-none"
    >
      {crop && size ? (
        <CropBar
          dataset={dataset}
          image={image}
          size={size}
          draft={crop}
          onDraft={setCrop}
          trainingSize={trainingSize}
          onDone={() => setCrop(null)}
        />
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          <IconButton
            icon="chevron-left"
            size="sm"
            variant="secondary"
            label="Previous image"
            disabled={at === 0}
            onClick={() => go(-1)}
          />
          <IconButton
            icon="chevron-right"
            size="sm"
            variant="secondary"
            label="Next image"
            disabled={at === images.length - 1}
            onClick={() => go(1)}
          />
          <span className="shrink-0 text-xs text-fg-3 tabular">
            {at + 1} / {images.length}
          </span>
          <span className="min-w-0 truncate font-mono text-xs text-fg" title={image.file}>
            {image.file}
          </span>
          {small && trainingSize ? (
            <span
              title={`Under the training size (${sizeText(trainingSize)} px): training scales it up`}
              className="flex shrink-0 items-center gap-1 rounded-md bg-danger/15 px-1.5 py-0.5 text-2xs text-danger"
            >
              <Icon name="info" size={11} />
              Under {sizeText(trainingSize)}
            </span>
          ) : null}
          {image.crop ? (
            <span
              title={`Trains cropped to ${image.crop.w} × ${image.crop.h} px; the file stays as it is`}
              className="flex shrink-0 items-center gap-1 rounded-md bg-accent/15 px-1.5 py-0.5 text-2xs text-accent-ink"
            >
              <Icon name="crop" size={11} />
              Cropped
            </span>
          ) : null}
          {duplicate ? (
            <span
              title={duplicate}
              className="flex shrink-0 items-center gap-1 rounded-md bg-warning/15 px-1.5 py-0.5 text-2xs text-warning"
            >
              <Icon name="duplicate" size={11} />
              Duplicate
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 gap-1">
            <IconButton
              icon="crop"
              size="sm"
              label={image.crop ? "Change the crop" : "Crop for training"}
              disabled={!size}
              onClick={() => size && setCrop(startCrop(image, size))}
            />
            <IconButton icon="maximize" size="sm" label="Full screen" onClick={onFullScreen} />
            <IconButton
              icon="trash"
              size="sm"
              label={`Remove ${image.file} and its caption`}
              onClick={() => onRemove(image)}
            />
          </span>
        </div>
      )}

      <div
        className={cn(
          "group relative min-h-64 flex-1 overflow-hidden rounded-lg",
          small && !crop
            ? "bg-danger/15 shadow-[inset_0_0_0_2px_var(--color-danger)]"
            : "bg-sunken",
        )}
      >
        {crop && size ? (
          <CropBox
            key={image.file}
            src={image.url}
            alt={image.caption || image.file}
            size={size}
            value={crop.rect}
            onChange={(rect) => setCrop({ ...crop, rect })}
            ratio={ratioOf(crop.ratio, size, crop.rect.w >= crop.rect.h)}
            min={trainingSize}
            className="absolute inset-3"
          />
        ) : image.crop && size ? (
          <CropBox
            key={image.file}
            readOnly
            src={image.url}
            alt={image.caption || image.file}
            size={size}
            value={image.crop}
            className="absolute inset-0"
          />
        ) : (
          <>
            <img
              key={`${image.file}-thumb`}
              src={image.thumb}
              alt=""
              draggable={false}
              className="absolute inset-0 size-full object-contain"
            />
            <img
              key={image.file}
              src={image.url}
              alt={image.caption || image.file}
              draggable={false}
              className="absolute inset-0 size-full object-contain"
            />
          </>
        )}
        {crop ? null : (
          <>
            <NavButton side="left" disabled={at === 0} onClick={() => go(-1)} />
            <NavButton side="right" disabled={at === images.length - 1} onClick={() => go(1)} />
          </>
        )}
      </div>

      <Strip
        images={images}
        index={at}
        trainingSize={trainingSize}
        onPick={onIndex}
        disabled={!!crop}
      />

      {/* Side by side while there's room for both, else the details under the caption. */}
      <div className="flex flex-wrap gap-3">
        <section className="flex min-w-0 flex-[2_1_18rem] flex-col gap-2 rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center gap-2">
            <h3 className="label-caps flex-1">Caption</h3>
            <span className="text-2xs text-fg-3 tabular">
              {tags ? `${tags} tag${tags === 1 ? "" : "s"} · ${words} words` : "Empty"}
            </span>
          </div>
          <TextArea
            autoGrow={false}
            value={draft ?? saved}
            onChange={(e) => setDraft(key, e.target.value)}
            onBlur={() => void saveCaption(dataset, image)}
            placeholder="No caption yet"
            aria-label={`Caption of ${image.file}`}
            className={cn(
              "h-28 text-sm",
              draft !== undefined && draft !== saved && "border-accent-ink/50",
            )}
          />
        </section>
        <section className="flex min-w-0 flex-[1_1_14rem] flex-col gap-2 rounded-lg border border-line bg-surface p-3">
          <h3 className="label-caps">Details</h3>
          <dl className="grid grid-cols-[auto_1fr] content-start gap-x-3 gap-y-1.5 text-xs">
            {facts.map((f) => (
              <div key={`${f.label}-${f.value}`} className="contents">
                <dt className="text-fg-3">{f.label}</dt>
                <dd
                  className={cn("min-w-0 break-words tabular", f.warn ? "text-warning" : "text-fg")}
                >
                  {f.warn ? (
                    <Icon name="info" size={12} className="mr-1 inline-block align-[-2px]" />
                  ) : null}
                  {f.value}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}

/** Every image as a small tile, the one on screen marked; only the tiles in view are drawn. */
function Strip({
  images,
  index,
  trainingSize,
  onPick,
  disabled,
}: {
  images: DatasetImage[];
  index: number;
  trainingSize: TrainingSize | null;
  onPick: (index: number) => void;
  /** While cropping: the image stays. */
  disabled: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    horizontal: true,
    count: images.length,
    getScrollElement: () => ref.current,
    estimateSize: () => TILE + 6,
    overscan: 8,
  });
  useEffect(() => {
    v.scrollToIndex(index, { align: "auto" });
  }, [index, v]);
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
  return (
    <div
      ref={ref}
      inert={disabled}
      className={cn("scroll-quiet shrink-0 overflow-x-auto pb-1.5", disabled && "opacity-40")}
    >
      <div className="relative" style={{ width: v.getTotalSize(), height: TILE }}>
        {v.getVirtualItems().map((col) => {
          const item = images[col.index] as DatasetImage;
          return (
            // The tiles never take focus: ← / → move through the images, and Enter or a focus
            // ring left on the tile first clicked would point back at it.
            <button
              key={col.key}
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(col.index)}
              aria-label={`Show ${item.file}`}
              aria-pressed={col.index === index}
              title={item.file}
              className={cn(
                "absolute top-0 overflow-hidden rounded-md border-2 bg-sunken transition-opacity",
                col.index === index
                  ? "border-accent"
                  : "border-transparent opacity-70 hover:opacity-100",
              )}
              style={{ left: col.start, width: TILE, height: TILE }}
            >
              <img
                src={item.thumb}
                alt=""
                loading="lazy"
                draggable={false}
                className="size-full object-contain"
                style={cropStyle(item)}
              />
              {underSize(item, trainingSize) ? (
                <span
                  role="img"
                  aria-label="Under the training size"
                  className="absolute inset-x-0 bottom-0 h-1 bg-danger"
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function NavButton({
  side,
  disabled,
  onClick,
}: {
  side: "left" | "right";
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={side === "left" ? "Previous image" : "Next image"}
      className={cn(
        // Shown on hover (always on touch), gone at either end.
        "absolute top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-md bg-black/55 text-white/90 opacity-0 transition-opacity focus-ring group-hover:opacity-100 hover:bg-black/70 focus-visible:opacity-100 disabled:invisible pointer-coarse:opacity-100",
        side === "left" ? "left-2" : "right-2",
      )}
    >
      <Icon name={side === "left" ? "chevron-left" : "chevron-right"} size={18} />
    </button>
  );
}
