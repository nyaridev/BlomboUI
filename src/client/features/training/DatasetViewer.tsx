/**
 * A dataset one image at a time: the picture as large as it fits (its thumbnail first, then the
 * file), ← / → or the side buttons to go through them, its caption to edit (captions.ts), and
 * what matters about it for training (imageFacts.ts). Full screen opens the gallery's viewer.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { IconButton, TextArea } from "@client/ui";
import type { DatasetImage } from "@shared/training";
import { useEffect, useRef } from "react";
import { draftKey, saveCaption, setDraft, useDrafts } from "./captions";
import { imageFacts } from "./imageFacts";

/** Arrow keys belong to a field being typed in. */
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");

export function DatasetViewer({
  dataset,
  images,
  index,
  onIndex,
  duplicateOf,
  onFullScreen,
  onRemove,
}: {
  dataset: string;
  images: DatasetImage[];
  index: number;
  onIndex: (index: number) => void;
  /** Each image's duplicate note (duplicateGroups.ts). */
  duplicateOf: Map<string, string>;
  onFullScreen: () => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const at = Math.min(index, images.length - 1);
  const image = images[at] as DatasetImage;
  const key = draftKey(dataset, image.file);
  const draft = useDrafts((s) => s.drafts[key]);
  const saved = image.caption ?? "";
  const go = (step: number) => {
    const next = at + step;
    if (next >= 0 && next < images.length) onIndex(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return;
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
  }, [at, images.length, onIndex]);

  // Focus comes along when it opens, so ← / → work right after picking this view (the view switch
  // would take them otherwise).
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  const facts = imageFacts(image, duplicateOf.get(image.file) ?? null);

  return (
    // In a short window the picture keeps 16 rem and the view scrolls.
    <div
      ref={root}
      tabIndex={-1}
      className="scroll-quiet flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto outline-none"
    >
      <div className="group relative min-h-64 flex-1 overflow-hidden rounded-lg bg-sunken">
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
        <span className="absolute top-2 left-2 rounded-md bg-black/60 px-2 py-0.5 text-xs text-white/90 tabular">
          {at + 1} / {images.length}
        </span>
        <div className="absolute top-2 right-2 flex gap-1">
          <IconButton
            icon="maximize"
            size="sm"
            variant="secondary"
            label="Full screen"
            onClick={onFullScreen}
          />
          <IconButton
            icon="trash"
            size="sm"
            variant="secondary"
            label={`Move ${image.file} and its caption to the trash`}
            onClick={() => onRemove(image)}
          />
        </div>
        <NavButton side="left" disabled={at === 0} onClick={() => go(-1)} />
        <NavButton side="right" disabled={at === images.length - 1} onClick={() => go(1)} />
      </div>
      {/* Side by side while there's room for both, else the facts under the caption. */}
      <div className="flex flex-wrap gap-x-5 gap-y-3">
        <div className="flex min-w-0 flex-[2_1_16rem] flex-col gap-1.5">
          <span className="truncate font-mono text-xs text-fg-2" title={image.file}>
            {image.file}
          </span>
          <TextArea
            autoGrow={false}
            value={draft ?? saved}
            onChange={(e) => setDraft(key, e.target.value)}
            onBlur={() => void saveCaption(dataset, image)}
            placeholder="No caption yet"
            aria-label={`Caption of ${image.file}`}
            className={cn(
              "h-24 text-sm",
              draft !== undefined && draft !== saved && "border-accent-ink/50",
            )}
          />
        </div>
        <dl className="grid min-w-0 flex-[1_1_15rem] grid-cols-[auto_1fr] content-start gap-x-3 gap-y-1.5 text-xs">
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
        "absolute top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-md bg-black/55 text-white/90 transition-opacity focus-ring hover:bg-black/70 disabled:opacity-0",
        side === "left" ? "left-2" : "right-2",
      )}
    >
      <Icon name={side === "left" ? "chevron-left" : "chevron-right"} size={18} />
    </button>
  );
}
