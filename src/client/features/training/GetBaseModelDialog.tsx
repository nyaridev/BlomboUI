/**
 * Get base model (ADR-0023 §5): every part a model preset needs, how much of each is here, and
 * a Download per part through the Downloads list. Everything goes into the trainer's cache, model
 * files too (its own models folder, not the profile's); one already in a models folder counts as
 * here. A model file that's here can become the job's (Use it, from the job's Model card).
 * Finished downloads refresh the list.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { useLive } from "@client/lib/live";
import { formatBytes } from "@client/lib/number";
import { qk, queryClient, useTrainingParts } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, Dialog, ProgressBar, toast } from "@client/ui";
import type { Download } from "@shared/downloads";
import {
  type LocalFilePick,
  TRAINER_ROOT,
  type TrainingPartStatus,
  type TrainingPreset,
} from "@shared/training";
import { useEffect, useState } from "react";

type Role = NonNullable<TrainingPartStatus["role"]>;

/** A model file the profile already has in a models folder (the others are in the trainer's cache). */
const inModels = (part: TrainingPartStatus) => !!part.found && part.found.root !== TRAINER_ROOT;

/** The queue's downloads for a part: its file, or every file of its repo folder. */
const ofPart = (d: Download, part: TrainingPartStatus) =>
  part.to === "hub" ? d.dest.startsWith(`${part.dest}/`) : d.dest === part.dest;

export function GetBaseModelDialog({
  open,
  onClose,
  preset,
  onUse,
}: {
  open: boolean;
  onClose: () => void;
  preset: TrainingPreset;
  /** Use found model files, each for its role. Left out: nothing here can be used now. */
  onUse?: (files: Partial<Record<Role, LocalFilePick>>) => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const parts = useTrainingParts(preset.id, open);
  const downloads = useLive((s) => s.downloads);
  // Finished downloads of these parts: when that count moves, the list is read again.
  const finished = parts.data
    ? downloads.filter((d) => d.state === "done" && parts.data.some((p) => ofPart(d, p))).length
    : 0;
  useEffect(() => {
    if (!finished) return;
    void queryClient.invalidateQueries({ queryKey: qk.trainingParts(profileId, preset.id) });
    // A job's file that was gone may be back: the Model card's red comes from the overview.
    void queryClient.invalidateQueries({ queryKey: qk.training(profileId), exact: true });
  }, [finished, profileId, preset.id]);

  // A model's Use it also takes its text encoder and VAE when they're here: unpicked, the job
  // would read the base model's own.
  const use = (part: TrainingPartStatus) => {
    const also = part.role === "model" ? (parts.data ?? []).filter((p) => p.role !== "model") : [];
    const files: Partial<Record<Role, LocalFilePick>> = {};
    for (const p of [part, ...also]) if (p.role && p.found) files[p.role] = p.found;
    onUse?.(files);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Get base model: ${preset.label}`}
      description="What training this model needs. Each part downloads in the Downloads list; nothing here is needed again once it's in place."
      width={640}
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      {parts.isLoading ? (
        <p className="py-8 text-center text-sm text-fg-3">Asking Hugging Face what's in it…</p>
      ) : parts.error ? (
        <p className="py-8 text-center text-sm text-danger">{(parts.error as Error).message}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {(parts.data ?? []).map((part, index) => (
            <PartRow
              key={`${part.repo}|${part.dest}`}
              part={part}
              queue={downloads.filter((d) => ofPart(d, part))}
              onDownload={() => api.downloadTrainingPart(preset.id, index)}
              onUse={onUse && part.role && part.found ? () => use(part) : undefined}
            />
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function PartRow({
  part,
  queue,
  onDownload,
  onUse,
}: {
  part: TrainingPartStatus;
  queue: Download[];
  onDownload: () => Promise<{ queued: number }>;
  onUse?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Bytes come in progress ticks, kept apart from the list (lib/live.ts).
  const progress = useLive((s) => s.downloadProgress);
  const active = queue.filter((d) => d.state === "running" || d.state === "queued");
  const done = part.missing === 0;
  const failed = done ? undefined : queue.find((d) => d.state === "error");
  const received = active.reduce((n, d) => n + (progress[d.id]?.received ?? d.received), 0);
  const status = done
    ? inModels(part)
      ? "In your models folder"
      : "Downloaded"
    : active.length
      ? `Downloading · ${active.length} file${active.length === 1 ? "" : "s"} left`
      : part.have > 0
        ? `${formatBytes(part.have)} of ${part.size === null ? "?" : formatBytes(part.size)} here`
        : "Not downloaded";
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex items-start gap-3">
        <Icon
          name={done ? "check-circle" : "download"}
          size={16}
          className={done ? "mt-0.5 text-green" : "mt-0.5 text-fg-3"}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm text-fg">{part.label}</span>
            {part.size !== null ? (
              <span className="text-xs text-fg-3 tabular">{formatBytes(part.size)}</span>
            ) : null}
          </div>
          <div className="truncate font-mono text-2xs text-fg-3">
            {inModels(part) ? "Your models folder" : "Trainer cache"} ·{" "}
            {part.to === "hub" ? part.repo : part.dest}
          </div>
          <div className="text-xs text-fg-2">{status}</div>
          {part.error ? <div className="text-xs text-danger">{part.error}</div> : null}
          {failed && !active.length ? (
            <div className="text-xs text-danger">{failed.error}</div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onUse ? (
            <Button size="sm" variant="secondary" icon="check" onClick={onUse}>
              Use it
            </Button>
          ) : null}
          {!done ? (
            <Button
              size="sm"
              variant="primary"
              icon="download"
              loading={busy}
              disabled={active.length > 0 || part.error !== null}
              onClick={() => {
                setBusy(true);
                onDownload()
                  .then(({ queued }) => {
                    if (!queued)
                      toast("Everything in it is already here or in the Downloads list.");
                  })
                  .catch((e: Error) => toast(e.message, "error"))
                  .finally(() => setBusy(false));
              }}
            >
              {failed ? "Retry" : "Download"}
            </Button>
          ) : null}
        </div>
      </div>
      {active.length && part.size ? (
        <ProgressBar
          value={Math.min(1, (part.have + received) / part.size)}
          label={`Downloading ${part.label}`}
          size="sm"
          className="ml-7 w-auto"
        />
      ) : null}
    </li>
  );
}
