/**
 * What a job's list row and panel say about it: how many images an epoch goes through (repeats,
 * or a part's samples), the steps that comes to (OneTrainer trains epochs: a step is a batch),
 * when it was made, and the list's fixed groups.
 */
import {
  type EveryUnit,
  epochSteps,
  type JobStatus,
  jobEpochImages,
  type TrainingJob,
} from "@shared/training";

/** Images one epoch goes through. */
export const epochImages = (job: TrainingJob): number => jobEpochImages(job.parts);

/** About the steps the job trains: its epochs × the batches an epoch makes. */
export const jobSteps = (job: TrainingJob): number =>
  job.job.settings.epochs * epochSteps(job.job.settings, epochImages(job));

/**
 * How long a job trains, for its list row: "10 epochs · about 4,150 steps" ("10 epochs" without
 * images).
 */
export function lengthText(job: TrainingJob): string {
  const { epochs } = job.job.settings;
  const steps = jobSteps(job);
  const length = `${epochs} epoch${epochs === 1 ? "" : "s"}`;
  return steps ? `${length} · about ${steps.toLocaleString()} steps` : length;
}

const UNIT_WORDS: Record<EveryUnit, string> = {
  EPOCH: "epoch",
  STEP: "step",
  MINUTE: "minute",
  HOUR: "hour",
  NEVER: "",
};

/** "every 200 steps", "every epoch", "every 2 epochs", "never". */
export function everyText(n: number, unit: EveryUnit): string {
  const word = UNIT_WORDS[unit];
  if (!word) return "never";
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
  id: "running" | "queued" | "new" | "error" | "stopped" | "done";
  /** Null for the job training now, which heads the list without a header. */
  label: string | null;
  jobs: TrainingJob[];
}

/**
 * The list's groups, one per state, each newest first: the job training now on top without a
 * header, then Waiting, Not started, Failed, Stopped and Done. Only groups with jobs.
 */
export function jobGroups(jobs: TrainingJob[]): JobGroup[] {
  const groups: Record<JobStatus, JobGroup> = {
    running: { id: "running", label: null, jobs: [] },
    queued: { id: "queued", label: "Waiting", jobs: [] },
    draft: { id: "new", label: "Not started", jobs: [] },
    error: { id: "error", label: "Failed", jobs: [] },
    stopped: { id: "stopped", label: "Stopped", jobs: [] },
    done: { id: "done", label: "Done", jobs: [] },
  };
  for (const j of [...jobs].sort(newestFirst)) groups[j.job.status].jobs.push(j);
  return Object.values(groups).filter((g) => g.jobs.length);
}
