/**
 * Dataset crops on the client. Images come from the server with the crop saved for them; the
 * panel turns them into `ShownImage`s with the crop they train with (`trainingCrop`: in width ×
 * height mode every image has one of that shape), which the grid, the strip, the marks and the
 * one-by-one view show, keeping the saved one beside it (`saved`).
 *
 * The one-by-one view edits the crop in place: every change is saved at once (the dataset's
 * cache first, then the server, one save after another), with an undo and redo history per image
 * for this session (`useCropEdit`). The file never changes: a job's first start copies the
 * image in cropped (services/training/datasets.ts).
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { toast } from "@client/ui";
import {
  type DatasetDetail,
  type DatasetImage,
  type ImageCrop,
  type TrainingSize,
  trainingCrop,
} from "@shared/training";
import type { CSSProperties } from "react";
import { create } from "zustand";

/** An image with the crop it trains with (`crop`) and the one saved for it (`saved`). */
export type ShownImage = DatasetImage & { saved: ImageCrop | null };

export const withTrainingCrops = (
  images: DatasetImage[],
  size: TrainingSize | null,
): ShownImage[] =>
  images.map((i) => ({ ...i, saved: i.crop, crop: trainingCrop(i, i.crop, size) }));

/** A thumbnail shown cropped (the picture is the same; only its view box changes). */
export function cropStyle(image: DatasetImage): CSSProperties | undefined {
  const { crop, width, height } = image;
  if (!crop || !width || !height) return undefined;
  const p = (n: number, of: number) => `${((n / of) * 100).toFixed(3)}%`;
  const inset = `inset(${p(crop.y, height)} ${p(width - crop.x - crop.w, width)} ${p(height - crop.y - crop.h, height)} ${p(crop.x, width)})`;
  return { objectViewBox: inset } as CSSProperties;
}

type Saved = ImageCrop | null;
const same = (a: Saved, b: Saved) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

interface History {
  past: Saved[];
  future: Saved[];
}
const NO_HISTORY: History = { past: [], future: [] };

/** Each image's undo and redo, by dataset and file; forgotten when the app reloads. */
const useHistory = create<{ by: Record<string, History> }>(() => ({ by: {} }));
const keyOf = (dataset: string, file: string) => `${dataset}\u0000${file}`;

/** Saves go out one after another, so the last change is the one that stays. */
let saving: Promise<unknown> = Promise.resolve();

function save(profileId: string | null, dataset: string, file: string, crop: Saved) {
  queryClient.setQueryData<DatasetDetail>(qk.trainingDataset(profileId, dataset), (d) =>
    d ? { ...d, images: d.images.map((i) => (i.file === file ? { ...i, crop } : i)) } : d,
  );
  saving = saving
    .catch(() => undefined)
    .then(() => api.setDatasetCrop(dataset, file, crop))
    .catch((e: Error) => {
      toast(e.message, "error");
      void queryClient.invalidateQueries({ queryKey: qk.trainingDataset(profileId, dataset) });
    });
}

/**
 * Change one image's crop: `change` saves a new one (null: none) as one step to undo; `undo` and
 * `redo` step through what it was. A crop equal to what it would train with anyway (the whole
 * picture, or the width × height default) is saved as none.
 */
export function useCropEdit(dataset: string, image: ShownImage, size: TrainingSize | null) {
  const profileId = useSession((s) => s.profileId);
  const key = keyOf(dataset, image.file);
  const history = useHistory((s) => s.by[key]) ?? NO_HISTORY;
  const fallback = trainingCrop(image, null, size);
  const plain = (crop: Saved): Saved => {
    if (!crop) return null;
    const whole = crop.x === 0 && crop.y === 0 && crop.w === image.width && crop.h === image.height;
    return whole || same(crop, fallback) ? null : crop;
  };
  const put = (crop: Saved, next: History) => {
    useHistory.setState((s) => ({ by: { ...s.by, [key]: next } }));
    save(profileId, dataset, image.file, crop);
  };
  return {
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    change: (crop: Saved) => {
      const next = plain(crop);
      if (same(next, image.saved)) return;
      put(next, { past: [...history.past, image.saved], future: [] });
    },
    undo: () => {
      const back = history.past.at(-1);
      if (back === undefined) return;
      put(back, { past: history.past.slice(0, -1), future: [image.saved, ...history.future] });
    },
    redo: () => {
      const [ahead, ...rest] = history.future;
      if (ahead === undefined) return;
      put(ahead, { past: [...history.past, image.saved], future: rest });
    },
  };
}
