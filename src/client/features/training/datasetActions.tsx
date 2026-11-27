/**
 * What a library dataset can do, shared by its panel's buttons and the dataset list's right-click
 * menu: Auto caption and Dataset prep on Generate's batch screen (ADR-0023 M7), Open folder, and
 * Delete, which moves it to the profile's trash after asking.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, Dialog, toast } from "@client/ui";
import { prepDatasetName, type TrainingDataset } from "@shared/training";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { openBatch } from "../generate/batch/handoff";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The list's counts, the datasets, their groups (a deleted one leaves its group) and the jobs
 * that wait for them (their parts count images).
 */
export function refreshDatasets() {
  const profileId = useSession.getState().profileId;
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: qk.trainingDatasets(profileId) }),
    queryClient.invalidateQueries({ queryKey: qk.datasetGroups(profileId) }),
    queryClient.invalidateQueries({ queryKey: ["training"] }),
  ]);
}

export function revealDataset(name: string) {
  void api.revealTrainingDataset(name).catch((e: Error) => toast(e.message, "error"));
}

/**
 * Generate's batch screen, filled in (the user presses Run): Auto caption writes captions next to
 * the images, Dataset prep writes into a new `<name>_prep` dataset so the originals stay.
 */
export function useDatasetBatch() {
  const navigate = useNavigate();
  return async (name: string, preset: "caption" | "dataset-prep") => {
    const profileId = useSession.getState().profileId;
    if (!profileId) return;
    let folder: string;
    let taken: string[];
    try {
      const [detail, datasets] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: qk.trainingDataset(profileId, name),
          queryFn: () => api.trainingDataset(name),
        }),
        queryClient.fetchQuery({
          queryKey: qk.trainingDatasets(profileId),
          queryFn: api.trainingDatasets,
        }),
      ]);
      folder = detail.path;
      taken = datasets.map((d) => d.name);
    } catch (e) {
      toast((e as Error).message, "error");
      return;
    }
    const sep = folder.includes("\\") ? "\\" : "/";
    const output =
      preset === "caption"
        ? folder
        : `${folder.slice(0, folder.lastIndexOf(sep))}${sep}${prepDatasetName(name, taken)}`;
    if (await openBatch(preset, folder, output))
      void navigate({ to: "/p/$profileId/$view", params: { profileId, view: "generate" } });
  };
}

export function DeleteDatasetDialog({
  open,
  name,
  images,
  onClose,
  onDeleted,
}: {
  open: boolean;
  name: string;
  images: number;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteTrainingDataset(name);
    } catch (e) {
      toast((e as Error).message, "error");
      setBusy(false);
      return;
    }
    // Closed and out of the list at once; the rest refreshes behind it.
    const profileId = useSession.getState().profileId;
    queryClient.setQueryData<TrainingDataset[]>(qk.trainingDatasets(profileId), (list) =>
      list?.filter((d) => d.name !== name),
    );
    setBusy(false);
    onClose();
    onDeleted?.();
    void refreshDatasets();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${name}?`}
      width={460}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" icon="trash" loading={busy} onClick={() => void remove()}>
            Move to trash
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg-2">
        Its folder ({plural(images, "image")} and their captions) moves to the profile's trash. Jobs
        that have started keep their own copy; a job that hasn't started yet can't start without it.
      </p>
    </Dialog>
  );
}
