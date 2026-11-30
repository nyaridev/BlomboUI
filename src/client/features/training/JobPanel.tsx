/**
 * One training job: its state and progress, Start / Stop / Restart / Save now / Sample now, Clone and
 * Delete, and tabs: Training (a dashboard, JobOverview: its numbers, its datasets as cards and its
 * settings; the picked part's settings for this job on the right: JobPartSettings), Results (how
 * samples are made, then the samples: ResultsTab),
 * Curves and Log. Progress comes over the live bus (`training.job`).
 */
import { api } from "@client/lib/api";
import { queryClient } from "@client/lib/queries";
import {
  Badge,
  Button,
  IconButton,
  Menu,
  Notice,
  Panel,
  ProgressBar,
  type TabItem,
  Tabs,
  toast,
} from "@client/ui";
import {
  type JobStatus,
  type RevealJobBody,
  sentSamples,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { useState } from "react";
import { CurvesTab } from "./CurvesTab";
import { JobOverview } from "./JobOverview";
import { JobPartSettings } from "./JobPartSettings";
import { LogTab } from "./LogTab";
import { canRestart, RestartJobDialog } from "./RestartJobDialog";
import { ResultsTab } from "./ResultsTab";
import { StopJobDialog, stopNeedsQuestion } from "./StopJobDialog";
import { type JobTab, useTrainingUi } from "./state";

const STATUS: Record<
  JobStatus,
  { label: string; tone: "neutral" | "accent" | "success" | "warning" | "danger" }
> = {
  draft: { label: "Not started", tone: "neutral" },
  queued: { label: "Waiting", tone: "warning" },
  running: { label: "Training", tone: "accent" },
  stopped: { label: "Stopped", tone: "neutral" },
  done: { label: "Done", tone: "success" },
  error: { label: "Failed", tone: "danger" },
};

export function StatusBadge({ status }: { status: JobStatus }) {
  const s = STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** The column on the right: the picked part's settings (Training). */
const ASIDE =
  "scroll-quiet w-72 shrink-0 overflow-y-auto border-l border-line pl-6 max-lg:w-full max-lg:overflow-visible max-lg:border-t max-lg:border-l-0 max-lg:pt-5 max-lg:pl-0";

const JOB_TABS: TabItem<JobTab>[] = [
  { value: "training", label: "Training", icon: "activity" },
  { value: "results", label: "Results", icon: "image" },
  { value: "curves", label: "Curves", icon: "chart" },
  { value: "log", label: "Log", icon: "terminal" },
];

const ORDINAL = new Intl.PluralRules("en", { type: "ordinal" });
const SUFFIX: Record<string, string> = { one: "st", two: "nd", few: "rd", other: "th" };
/** "2nd in line". */
export function queuePlace(place: number): string {
  return `${place}${SUFFIX[ORDINAL.select(place)] ?? "th"} in line`;
}

export const revealJob = (name: string, folder: RevealJobBody["folder"]) =>
  void api.revealTrainingJob(name, folder).catch((e: Error) => toast(e.message, "error"));

export function JobPanel({
  job,
  preset,
  concept,
  place,
  onClone,
  onDelete,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
  /** Its place in the training queue (1 = next), or null. */
  place: number | null;
  onClone: () => void;
  /** Asks before moving it to the trash (the view's dialog). */
  onDelete: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [stopping, setStopping] = useState<TrainingJob | null>(null);
  const [restarting, setRestarting] = useState<TrainingJob | null>(null);
  const tab = useTrainingUi((s) => s.jobTabs[job.name] ?? "training");
  const setJobTab = useTrainingUi((s) => s.setJobTab);
  const setTab = (t: JobTab) => setJobTab(job.name, t);
  const [pickedPart, setPickedPart] = useState<string | null>(null);
  const part = job.parts.find((p) => p.name === pickedPart) ?? job.parts[0];
  const { status } = job.job;
  const running = status === "running";
  const held = running || status === "queued";
  const p = job.progress;

  const act = async (what: string, run: () => Promise<unknown>): Promise<boolean> => {
    setBusy(what);
    try {
      await run();
      await queryClient.invalidateQueries({ queryKey: ["training"] });
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const images = job.parts.reduce((n, part) => n + part.images, 0);
  return (
    // Laid out like a dataset: the job scrolls on the left, the picked part's settings on the right.
    <div className="flex h-full min-h-0 gap-6 max-lg:h-auto max-lg:flex-col">
      {/* Room at the sides, so outlines and focus rings at the edges aren't cut off by the scroll. */}
      <div className="scroll-quiet -mx-2 flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-2 max-lg:overflow-visible">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-mono text-lg font-medium text-fg">{job.name}</h2>
          <StatusBadge status={status} />
          {status === "queued" && place ? (
            <span className="text-xs text-fg-3">{queuePlace(place)}</span>
          ) : null}
          <div className="ml-auto flex flex-wrap gap-2">
            {running ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="save"
                  loading={busy === "save"}
                  onClick={() => void act("save", () => api.trainingJobAction(job.name, "save"))}
                >
                  Save now
                </Button>
                <span
                  title={
                    sentSamples(job.job.settings).length
                      ? undefined
                      : "This job has no samples. Add some on the Results tab after stopping it."
                  }
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="image"
                    loading={busy === "sample"}
                    disabled={!sentSamples(job.job.settings).length}
                    onClick={() =>
                      void act("sample", () => api.trainingJobAction(job.name, "sample"))
                    }
                  >
                    Sample now
                  </Button>
                </span>
              </>
            ) : null}
            {running || status === "queued" ? (
              <Button
                size="sm"
                icon="stop"
                loading={busy === "stop" || p?.stopping === "now"}
                onClick={() =>
                  stopNeedsQuestion(job)
                    ? setStopping(job)
                    : void act("stop", () => api.stopTrainingJob(job.name, false))
                }
              >
                {/* While it saves before stopping, Stop again stops at once. */}
                {p?.stopping === "save" ? "Stop now" : "Stop"}
              </Button>
            ) : status !== "done" ? (
              // A stopped or failed run continues from its last checkpoint (ai-toolkit's resume),
              // or starts over (RestartJobDialog).
              <>
                <Button
                  size="sm"
                  variant="primary"
                  icon="play"
                  loading={busy === "start"}
                  disabled={images === 0}
                  onClick={() => void act("start", () => api.startTrainingJob(job.name))}
                >
                  {job.job.startedAt ? "Continue training" : "Start training"}
                </Button>
                {canRestart(job) ? (
                  <Button
                    size="sm"
                    icon="refresh"
                    disabled={images === 0}
                    onClick={() => setRestarting(job)}
                  >
                    Restart training
                  </Button>
                ) : null}
              </>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              icon="folder-open"
              onClick={() => revealJob(job.name, "job")}
            >
              Open folder
            </Button>
            <Menu
              trigger={<IconButton icon="more-horizontal" size="sm" label="More for this job" />}
              items={[
                {
                  id: "clone",
                  label: "Clone…",
                  icon: "duplicate",
                  onSelect: onClone,
                },
                { id: "sep", type: "separator" },
                {
                  id: "delete",
                  label: "Delete…",
                  icon: "trash",
                  tone: "danger",
                  disabled: held,
                  hint: held ? "Stop it first" : undefined,
                  onSelect: onDelete,
                },
              ]}
            />
          </div>
        </div>

        {job.job.error ? (
          <Notice tone="danger" title="The last run stopped with a problem">
            {job.job.error}
          </Notice>
        ) : null}

        {running || (p && status !== "draft") ? (
          <Panel className="flex flex-col gap-2 p-4">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-fg">
                {p?.stopping === "save"
                  ? "Saving, then stopping"
                  : p?.stopping === "now"
                    ? "Stopping"
                    : p?.info || "Starting"}
              </span>
              <span className="font-mono text-xs text-fg-3 tabular">
                {p ? `${p.step} / ${p.totalSteps}` : ""}
                {p?.speed ? ` · ${p.speed}` : ""}
              </span>
            </div>
            <ProgressBar
              value={p?.totalSteps ? p.step / p.totalSteps : null}
              label="Training progress"
            />
          </Panel>
        ) : null}

        <Tabs<JobTab>
          items={JOB_TABS}
          value={tab}
          onChange={setTab}
          variant="line"
          label="Job views"
        />

        {tab === "results" ? (
          <ResultsTab job={job} preset={preset} concept={concept} />
        ) : tab === "curves" ? (
          <CurvesTab job={job} />
        ) : tab === "log" ? (
          <LogTab job={job} />
        ) : (
          <JobOverview
            job={job}
            preset={preset}
            concept={concept}
            picked={part}
            onPick={setPickedPart}
          />
        )}
      </div>
      {tab === "training" && part ? (
        <aside className={ASIDE}>
          <JobPartSettings
            key={`${job.name}:${part.name}`}
            job={job.name}
            part={part}
            captionDropout={concept?.captionDropout}
            lock={
              held
                ? "Stop the job to change these."
                : status === "done"
                  ? "The job is done and keeps the settings it trained with."
                  : null
            }
          />
        </aside>
      ) : null}
      <StopJobDialog job={stopping} onClose={() => setStopping(null)} />
      <RestartJobDialog job={restarting} onClose={() => setRestarting(null)} />
    </div>
  );
}
