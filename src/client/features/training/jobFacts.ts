/**
 * What a job's list row and panel say about it: how many images an epoch goes through (repeats
 * and mirrored copies counted; ai-toolkit counts steps, kohya epochs), its steps read as epochs,
 * and when it was made.
 */
import { epochRepeats, type TrainingJob } from "@shared/training";

/** Images one epoch goes through. `flipX`: the concept's mirroring, for parts without settings. */
export function epochImages(job: TrainingJob, flipX: boolean | undefined): number {
  const repeats = epochRepeats(job.parts);
  return job.parts.reduce(
    (n, part, i) =>
      n +
      part.images *
        (repeats[i] ?? part.repeats) *
        // A part without settings of its own (a folder made by hand) mirrors as the concept says.
        ((part.own || part.dataset ? part.settings.mirrorCopies : flipX) ? 2 : 1),
    0,
  );
}

/** The job's steps as epochs, or null without images. */
export function jobEpochs(job: TrainingJob, flipX: boolean | undefined): number | null {
  const seen = epochImages(job, flipX);
  const { steps, batchSize } = job.job.settings;
  return seen ? (steps * batchSize) / seen : null;
}

/** 3.3, 12 (a tenth under 10, whole above). */
export const roundEpochs = (n: number): number =>
  n >= 10 ? Math.round(n) : Math.round(n * 10) / 10;

/** "3.3 epochs", "1 epoch". */
export function epochsText(n: number): string {
  const shown = roundEpochs(n);
  return `${shown} ${shown === 1 ? "epoch" : "epochs"}`;
}

/** "about 3.3 epochs", "about 1 epoch". */
export const epochsLabel = (n: number): string => `about ${epochsText(n)}`;

/** "Nov 27, 14:05", with the year when it isn't this one. */
export function jobDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Newest made first. */
export const newestFirst = (a: TrainingJob, b: TrainingJob): number =>
  b.job.createdAt.localeCompare(a.job.createdAt) || a.name.localeCompare(b.name);
