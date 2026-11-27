/**
 * The one-by-one view's crop mode: what's being drawn (`CropDraft`: the box and its ratio) and the
 * bar over the picture while it's on (ratio, horizontal or vertical, the box's size against the
 * training size, Reset, Remove crop, Cancel, Apply). The file is never changed: the crop is saved
 * beside it, and a job's first start copies the image in cropped (services/training/datasets.ts).
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import {
  type Bounds,
  Button,
  fitRatio,
  fullRect,
  type Rect,
  Segmented,
  Select,
  toast,
  turnRect,
} from "@client/ui";
import type { DatasetImage, TrainingSize } from "@shared/training";
import { type CSSProperties, useEffect, useState } from "react";
import { refreshDatasets } from "./datasetActions";

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");

/** Ratios as landscape pairs; vertical turns them round. */
const RATIOS = {
  free: null,
  original: null,
  "1:1": [1, 1],
  "5:4": [5, 4],
  "4:3": [4, 3],
  "3:2": [3, 2],
  "16:9": [16, 9],
} as const satisfies Record<string, readonly [number, number] | null>;
export type RatioKey = keyof typeof RATIOS;

export interface CropDraft {
  rect: Rect;
  ratio: RatioKey;
}

const horizontal = (r: Rect) => r.w >= r.h;

/** The ratio (width / height) to keep for `key`, turned the way the box is. */
export function ratioOf(key: RatioKey, size: Bounds, across: boolean): number | null {
  if (key === "free") return null;
  const [a, b] =
    key === "original"
      ? [Math.max(size.width, size.height), Math.min(size.width, size.height)]
      : RATIOS[key];
  return across ? a / b : b / a;
}

/** Crop mode starts from the saved crop, else the whole picture. */
export const startCrop = (image: DatasetImage, size: Bounds): CropDraft => ({
  rect: image.crop ?? fullRect(size),
  ratio: "free",
});

export function CropBar({
  dataset,
  image,
  size,
  draft,
  onDraft,
  trainingSize,
  onDone,
}: {
  dataset: string;
  image: DatasetImage;
  size: Bounds;
  draft: CropDraft;
  onDraft: (draft: CropDraft) => void;
  trainingSize: TrainingSize | null;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<"apply" | "remove" | null>(null);
  const across = horizontal(draft.rect);
  const w = Math.round(draft.rect.w);
  const h = Math.round(draft.rect.h);
  const under = trainingSize !== null && (w < trainingSize.width || h < trainingSize.height);
  const whole = w === size.width && h === size.height;

  const save = async (crop: Rect | null, what: "apply" | "remove") => {
    setBusy(what);
    try {
      await api.setDatasetCrop(dataset, image.file, crop);
      await refreshDatasets();
      onDone();
    } catch (e) {
      toast((e as Error).message, "error");
    }
    setBusy(null);
  };
  // The whole picture is no crop at all.
  const apply = () => void save(whole ? null : draft.rect, "apply");

  // Enter applies, Esc leaves; the box has the arrow keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing (the caption, the training size) keeps its own Enter and Esc.
      if (
        e.defaultPrevented ||
        typing(e.target) ||
        document.querySelector("[role=dialog], [role=menu], [role=listbox]")
      )
        return;
      if (e.key === "Escape") onDone();
      else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) apply();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select<RatioKey>
        size="sm"
        label="Shape"
        className="w-32"
        value={draft.ratio}
        onChange={(ratio) =>
          onDraft({ ratio, rect: fitRatio(draft.rect, ratioOf(ratio, size, across), size) })
        }
        options={(Object.keys(RATIOS) as RatioKey[]).map((key) => ({
          value: key,
          label:
            key === "free"
              ? "Free"
              : key === "original"
                ? "Original"
                : across
                  ? key
                  : key.split(":").reverse().join(":"),
        }))}
      />
      <Segmented<"h" | "v">
        size="sm"
        value={across ? "h" : "v"}
        onChange={(v) => {
          if ((v === "h") !== across) onDraft({ ...draft, rect: turnRect(draft.rect, size) });
        }}
        options={[
          { value: "h", label: "Horizontal", title: "Wider than tall" },
          { value: "v", label: "Vertical", title: "Taller than wide" },
        ]}
      />
      <span className="font-mono text-xs text-fg-2 tabular">
        {w} × {h} px
      </span>
      {under && trainingSize ? (
        <span className="flex items-center gap-1 rounded-md bg-danger/15 px-1.5 py-0.5 text-2xs text-danger">
          <Icon name="info" size={11} />
          Under {trainingSize.width} × {trainingSize.height} px
        </span>
      ) : null}
      <span className="ml-auto flex gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null || whole}
          onClick={() => onDraft({ ratio: "free", rect: fullRect(size) })}
        >
          Reset
        </Button>
        {image.crop ? (
          <Button
            size="sm"
            variant="ghost"
            loading={busy === "remove"}
            disabled={busy !== null}
            onClick={() => void save(null, "remove")}
          >
            Remove crop
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy !== null} onClick={onDone}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon="check"
          loading={busy === "apply"}
          disabled={busy !== null}
          onClick={apply}
        >
          Apply
        </Button>
      </span>
    </div>
  );
}

/** A thumbnail shown cropped (the picture is the same; only its view box changes). */
export function cropStyle(image: DatasetImage): CSSProperties | undefined {
  const { crop, width, height } = image;
  if (!crop || !width || !height) return undefined;
  const p = (n: number, of: number) => `${((n / of) * 100).toFixed(3)}%`;
  const inset = `inset(${p(crop.y, height)} ${p(width - crop.x - crop.w, width)} ${p(height - crop.y - crop.h, height)} ${p(crop.x, width)})`;
  return { objectViewBox: inset } as CSSProperties;
}
