/**
 * Stopping a job that's training asks whether to save first: a checkpoint (and its optimizer
 * state) at the next step, so Continue training picks up there; else it stops at once and
 * Continue picks up from the last save. A waiting job, one still loading, or a stop already
 * under way stops without asking (`stopNeedsQuestion`). The choice is remembered for the session.
 */
import { api } from "@client/lib/api";
import { queryClient } from "@client/lib/queries";
import { Button, Checkbox, Dialog, toast } from "@client/ui";
import type { TrainingJob } from "@shared/training";
import { useState } from "react";
import { useTrainingUi } from "./state";

/** Only a run that's past its first step can save first. */
export const stopNeedsQuestion = (job: TrainingJob): boolean =>
  job.job.status === "running" && (job.progress?.step ?? 0) > 0 && !job.progress?.stopping;

/** Stop at once (no save first); errors go to a toast. */
export const stopJob = (job: TrainingJob, save = false) =>
  api
    .stopTrainingJob(job.name, save)
    .then(() => queryClient.invalidateQueries({ queryKey: ["training"] }))
    .catch((e: Error) => toast(e.message, "error"));

export function StopJobDialog({ job, onClose }: { job: TrainingJob | null; onClose: () => void }) {
  const save = useTrainingUi((s) => s.saveOnStop);
  const setSave = useTrainingUi((s) => s.setSaveOnStop);
  const [busy, setBusy] = useState(false);
  const stop = async (j: TrainingJob) => {
    setBusy(true);
    await stopJob(j, save);
    setBusy(false);
    onClose();
  };
  return (
    <Dialog
      open={job !== null}
      onOpenChange={(o) => !o && onClose()}
      title={`Stop ${job?.name ?? "job"}?`}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep training
          </Button>
          <Button icon="stop" loading={busy} onClick={() => job && void stop(job)}>
            {save ? "Save and stop" : "Stop"}
          </Button>
        </>
      }
    >
      <Checkbox
        checked={save}
        onCheckedChange={setSave}
        label="Save the training state first"
        description={
          save
            ? "It saves a LoRA and its optimizer state at the next step, then stops. Continue training picks up from there."
            : "It stops at once. Continue training picks up from the last save, and the steps after it are trained again."
        }
      />
    </Dialog>
  );
}
