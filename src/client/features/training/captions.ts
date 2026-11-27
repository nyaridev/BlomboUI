/**
 * Captions being typed in a dataset, shared by the grid and the one-by-one view: they live in a
 * store outside both, so a cell that scrolls out (and unmounts) or a switch of view keeps the
 * unsaved text. A caption is saved when its box loses focus.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { toast } from "@client/ui";
import type { DatasetDetail, DatasetImage } from "@shared/training";
import { create } from "zustand";

/** Captions being typed, by "<dataset>/<file>". */
export const useDrafts = create<{ drafts: Record<string, string> }>(() => ({ drafts: {} }));

export const draftKey = (dataset: string, file: string) => `${dataset}/${file}`;

export const setDraft = (key: string, text: string | null) =>
  useDrafts.setState((s) => ({
    drafts:
      text === null
        ? Object.fromEntries(Object.entries(s.drafts).filter(([k]) => k !== key))
        : { ...s.drafts, [key]: text },
  }));

/** Save an image's draft caption, if it has one that changed. */
export async function saveCaption(dataset: string, image: DatasetImage): Promise<void> {
  const key = draftKey(dataset, image.file);
  const draft = useDrafts.getState().drafts[key];
  if (draft === undefined) return;
  if (draft === (image.caption ?? "")) return setDraft(key, null);
  const profileId = useSession.getState().profileId;
  try {
    await api.setDatasetCaption(dataset, image.file, draft);
    queryClient.setQueryData<DatasetDetail>(qk.trainingDataset(profileId, dataset), (d) =>
      d
        ? {
            ...d,
            images: d.images.map((i) => (i.file === image.file ? { ...i, caption: draft } : i)),
          }
        : d,
    );
    setDraft(key, null);
    // The list's captioned count.
    void queryClient.invalidateQueries({ queryKey: qk.trainingDatasets(profileId), exact: true });
  } catch (e) {
    toast((e as Error).message, "error");
  }
}
