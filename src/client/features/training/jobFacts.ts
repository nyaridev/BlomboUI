/**
 * What a job's list row and panel say about it: how many images an epoch goes through (repeats
 * and mirrored copies counted; ai-toolkit counts steps, kohya epochs), its steps read as epochs,
 * when it was made, and the list's fixed groups.
 */
import {
  type EveryUnit,
  epochImageCount,
  imagesPerStep,
  type JobStatus,
  type TrainingJob,
} from "@shared/training";

/** Images one epoch goes through. `flipX`: the concept's mirroring, for parts without settings. */
export function epochImages(job: TrainingJob, flipX: boolean | undefined): number {
  return epochImageCount(
    // A part without settings of its own (a folder made by hand) mirrors as the concept says.
    job.parts.map((p) => ({ ...p, settings: p.own || p.dataset ? p.settings : null })),
    flipX,
  );
}

/** The job's steps as epochs, or null without images. */
export function jobEpochs(job: TrainingJob, flipX: boolean | undefined): number | null {
  const seen = epochImages(job, flipX);
  return seen ? (job.job.settings.steps * imagesPerStep(job.job.settings)) / seen : null;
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

/** "every 200 steps", "every epoch", "every 2 epochs". */
export function everyText(n: number, unit: EveryUnit): string {
  const word = unit === "steps" ? "step" : "epoch";
  return n === 1 ? `every ${word}` : `every ${n.toLocaleString()} ${word}s`;
}

/** "Nov 27, 14:05" ("Nov 27" without the time), with the year when it isn't this one. */
export function jobDate(iso: string, { time = true, now = new Date() } = {}): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    ...(time ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

/** Newest made first. */
export const newestFirst = (a: TrainingJob, b: TrainingJob): number =>
  b.job.createdAt.localeCompare(a.job.createdAt) || a.name.localeCompare(b.name);

export interface JobGroup {
  id: "active" | "new" | "stopped" | "done";
  /** Null for the jobs being worked on, which head the list without a header. */
  label: string | null;
  jobs: TrainingJob[];
}

/**
 * The list's groups, each newest first: running, waiting and failed jobs on top, then Not started,
 * Stopped and Done. Only groups with jobs.
 */
export function jobGroups(jobs: TrainingJob[]): JobGroup[] {
  const groups: JobGroup[] = [
    { id: "active", label: null, jobs: [] },
    { id: "new", label: "Not started", jobs: [] },
    { id: "stopped", label: "Stopped", jobs: [] },
    { id: "done", label: "Done", jobs: [] },
  ];
  const at: Partial<Record<JobStatus, number>> = { draft: 1, stopped: 2, done: 3 };
  for (const j of [...jobs].sort(newestFirst)) groups[at[j.job.status] ?? 0]?.jobs.push(j);
  return groups.filter((g) => g.jobs.length);
}
