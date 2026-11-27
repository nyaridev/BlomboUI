/**
 * A dataset one image at a time: a toolbar (where it is, its name, undo, redo and reset of
 * its crop, Full screen, Remove), the picture with its crop for training always on it (CropBox:
 * move or resize the box, or draw a new one; each change saved at once, Ctrl+Z / Ctrl+Y step back
 * and forth, DatasetCrop.tsx; in width × height mode the box keeps that shape), a strip of every
 * image to jump to, then its caption to edit (captions.ts) and what matters about it for training
 * (imageFacts.ts) as two cards. Full screen opens the gallery's viewer. The file never changes.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { CropBox, fullRect, IconButton, ImageStrip, TextArea } from "@client/ui";
import { type DatasetImage, type TrainingSize, trainingSizeText } from "@shared/training";
import { useEffect, useRef } from "react";
import { draftKey, saveCaption, setDraft, useDrafts } from "./captions";
import { CroppedThumb, type ShownImage, useCropEdit } from "./DatasetCrop";
import { captionCounts, imageFacts, underSize } from "./imageFacts";

/** Keys belong to a field being typed in. */
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");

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
  /** With the crops they train with (DatasetCrop.tsx). */
  images: ShownImage[];
  index: number;
  onIndex: (index: number) => void;
  /** Each image's duplicate note (duplicateGroups.ts). */
  duplicateOf: Map<string, string>;
  /** The dataset's training size: images under it are marked, and width × height shapes crops. */
  trainingSize: TrainingSize | null;
  onFullScreen: () => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const at = Math.min(index, images.length - 1);
  const image = images[at] as ShownImage;
  const key = draftKey(dataset, image.file);
  const draft = useDrafts((s) => s.drafts[key]);
  const saved = image.caption ?? "";
  const size = image.width && image.height ? { width: image.width, height: image.height } : null;
  const exact = trainingSize?.mode === "exact" ? trainingSize : null;
  const edit = useCropEdit(dataset, image, trainingSize);
  const latest = useRef(edit);
  latest.current = edit;
  // Past the last image comes the first, as in the strip.
  const go = (step: number) => onIndex((at + step + images.length) % images.length);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || typing(e.target)) return;
      // A dialog or menu over the page has its own keys.
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === "z" && !e.shiftKey) latest.current.undo();
      else if (mod && (k === "y" || (k === "z" && e.shiftKey))) latest.current.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="shrink-0 text-xs text-fg-3 tabular">
          {at + 1} / {images.length}
        </span>
        <span className="min-w-0 truncate font-mono text-xs text-fg" title={image.file}>
          {image.file}
        </span>
        {small && trainingSize ? (
          <span
            title={`Too small for the training size (${trainingSizeText(trainingSize)}): this can lower the LoRA's quality`}
            className="flex shrink-0 items-center gap-1 rounded-md bg-danger/15 px-1.5 py-0.5 text-2xs text-danger"
          >
            <Icon name="info" size={11} />
            Under {trainingSizeText(trainingSize)}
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
            icon="undo"
            size="sm"
            label="Undo the crop (Ctrl+Z)"
            disabled={!edit.canUndo}
            onClick={edit.undo}
          />
          <IconButton
            icon="redo"
            size="sm"
            label="Redo the crop (Ctrl+Y)"
            disabled={!edit.canRedo}
            onClick={edit.redo}
          />
          <IconButton
            icon="restore"
            size="sm"
            label={exact ? "Reset the crop to fill the picture" : "Reset the crop"}
            disabled={!image.saved}
            onClick={() => edit.change(null)}
          />
          <span aria-hidden className="mx-1 h-5 w-px self-center bg-line" />
          <IconButton icon="maximize" size="sm" label="Full screen" onClick={onFullScreen} />
          <IconButton
            icon="trash"
            size="sm"
            label={`Remove ${image.file} and its caption`}
            onClick={() => onRemove(image)}
          />
        </span>
      </div>

      <div
        className={cn(
          "group relative min-h-64 flex-1 overflow-hidden rounded-lg",
          small ? "bg-danger/15 shadow-[inset_0_0_0_2px_var(--color-danger)]" : "bg-sunken",
        )}
      >
        {size ? (
          // Inset past the side buttons, so the box's side handles stay reachable.
          <CropBox
            key={image.file}
            src={image.url}
            placeholder={image.thumb}
            alt={image.caption || image.file}
            size={size}
            value={image.crop ?? fullRect(size)}
            onChange={edit.change}
            ratio={exact ? exact.width / exact.height : null}
            min={
              exact ? { width: exact.width, height: exact.height } : (trainingSize?.size ?? null)
            }
            className="absolute inset-x-12 inset-y-2"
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
        <NavButton side="left" disabled={images.length < 2} onClick={() => go(-1)} />
        <NavButton side="right" disabled={images.length < 2} onClick={() => go(1)} />
      </div>

      <Strip images={images} index={at} trainingSize={trainingSize} onPick={onIndex} />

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
            resizable={false}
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

/** Every image as a tile (as it trains), the ones under the training size with a red bar. */
function Strip({
  images,
  index,
  trainingSize,
  onPick,
}: {
  images: DatasetImage[];
  index: number;
  trainingSize: TrainingSize | null;
  onPick: (index: number) => void;
}) {
  return (
    <ImageStrip
      count={images.length}
      index={index}
      onIndex={onPick}
      keys
      className="shrink-0"
      tileLabel={(i) => `Show ${images[i]?.file ?? "this image"}`}
      tileTitle={(i) => images[i]?.file}
      renderTile={(i) => {
        const item = images[i] as DatasetImage;
        return (
          <>
            <span className="absolute inset-0 bg-sunken">
              <CroppedThumb image={item} />
            </span>
            {underSize(item, trainingSize) ? (
              <span
                role="img"
                aria-label="Under the training size"
                className="absolute inset-x-0 bottom-0 h-1 bg-danger"
              />
            ) : null}
          </>
        );
      }}
    />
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
