/**
 * Restart training asks first: the job's earlier runs (LoRAs, samples, curves, log) move to the
 * profile's trash and it trains again from step 0. Offered beside Continue training, on a job
 * that has trained and isn't running, waiting or done.
 */
import { api } from "@client/lib/api";
import { queryClient } from "@client/lib/queries";
import { Button, Dialog, toast } from "@client/ui";
import type { TrainingJob } from "@shared/training";
import { useState } from "react";

/** Whether the job has a run to start over from (where Continue training shows). */
export const canRestart = (job: TrainingJob): boolean =>
  job.job.startedAt !== null && (job.job.status === "stopped" || job.job.status === "error");

export function RestartJobDialog({
  job,
  onClose,
}: {
  job: TrainingJob | null;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const restart = async (j: TrainingJob) => {
    setBusy(true);
    try {
      await api.restartTrainingJob(j.name);
      await queryClient.invalidateQueries({ queryKey: ["training"] });
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={job !== null}
      onOpenChange={(o) => !o && onClose()}
      title={`Restart ${job?.name ?? "job"}?`}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            icon="refresh"
            loading={busy}
            onClick={() => job && void restart(job)}
          >
            Restart training
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg-2">
        Everything the earlier run made (LoRAs, samples, curves and the log) moves to the profile's
        trash, and training starts again from step 0. The dataset and settings stay.
      </p>
    </Dialog>
  );
}
