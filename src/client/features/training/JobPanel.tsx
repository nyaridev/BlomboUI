/**
 * One training job: its state and progress, Start / Stop / Save now / Sample now, Clone and
 * Delete, and tabs for its dataset parts and settings (the picked part's settings for this job on
 * the right: JobPartSettings), Results, Curves and Log. Progress comes
 * over the live bus (`training.job`).
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { queryClient } from "@client/lib/queries";
import {
  Badge,
  Button,
  Dialog,
  IconButton,
  Menu,
  Notice,
  Panel,
  ProgressBar,
  PropertyList,
  type TabItem,
  Tabs,
  toast,
} from "@client/ui";
import {
  epochRepeats,
  type JobStatus,
  type RevealJobBody,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { useState } from "react";
import { CurvesTab } from "./CurvesTab";
import { JobPartSettings } from "./JobPartSettings";
import { LogTab } from "./LogTab";
import { ResultsTab } from "./ResultsTab";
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

const reveal = (name: string, folder: RevealJobBody["folder"]) =>
  void api.revealTrainingJob(name, folder).catch((e: Error) => toast(e.message, "error"));

export function JobPanel({
  job,
  preset,
  concept,
  place,
  onClone,
  onDeleted,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
  /** Its place in the training queue (1 = next), or null. */
  place: number | null;
  onClone: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const tab = useTrainingUi((s) => s.jobTabs[job.name] ?? "training");
  const setJobTab = useTrainingUi((s) => s.setJobTab);
  const setTab = (t: JobTab) => setJobTab(job.name, t);
  const [pickedPart, setPickedPart] = useState<string | null>(null);
  const part = job.parts.find((p) => p.name === pickedPart) ?? job.parts[0];
  const { status, settings } = job.job;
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
  // Images one epoch goes through, repeats and flipped copies counted (ai-toolkit counts
  // steps, kohya epochs).
  const repeats = epochRepeats(job.parts);
  const seen = job.parts.reduce(
    (n, part, i) =>
      n +
      part.images *
        (repeats[i] ?? part.repeats) *
        // A part without settings of its own (a folder made by hand) mirrors as the concept says.
        ((part.own || part.dataset ? part.settings.mirrorCopies : concept?.flipX) ? 2 : 1),
    0,
  );
  return (
    <div className="flex flex-col gap-5">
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
              <Button
                size="sm"
                variant="ghost"
                icon="image"
                loading={busy === "sample"}
                onClick={() => void act("sample", () => api.trainingJobAction(job.name, "sample"))}
              >
                Sample now
              </Button>
            </>
          ) : null}
          {running || status === "queued" ? (
            <Button
              size="sm"
              icon="stop"
              loading={busy === "stop"}
              onClick={() => void act("stop", () => api.trainingJobAction(job.name, "stop"))}
            >
              Stop
            </Button>
          ) : status !== "done" ? (
            // A stopped or failed run continues from its last checkpoint (ai-toolkit's resume).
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
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon="folder-open"
            onClick={() => reveal(job.name, "job")}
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
                onSelect: () => setDeleting(true),
              },
            ]}
          />
        </div>
      </div>
      <Dialog
        open={deleting}
        onOpenChange={(o) => !o && setDeleting(false)}
        title={`Delete ${job.name}?`}
        width={460}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon="trash"
              loading={busy === "delete"}
              onClick={() =>
                void act("delete", () => api.deleteTrainingJob(job.name)).then((ok) => {
                  if (!ok) return;
                  setDeleting(false);
                  onDeleted();
                })
              }
            >
              Move to trash
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">
          Its whole folder (LoRAs, samples, logs and its copy of the dataset) moves to the profile's
          trash. Empty the trash yourself to free the space.
        </p>
      </Dialog>

      {job.job.error ? (
        <Notice tone="danger" title="The last run stopped with a problem">
          {job.job.error}
        </Notice>
      ) : null}

      {running || (p && status !== "draft") ? (
        <Panel className="flex flex-col gap-2 p-4">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-fg">{p?.info || "Starting"}</span>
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
        <ResultsTab job={job} />
      ) : tab === "curves" ? (
        <CurvesTab job={job} />
      ) : tab === "log" ? (
        <LogTab job={job} />
      ) : (
        <div className="flex gap-6 max-lg:flex-col">
          <div className="flex min-w-0 flex-1 flex-col gap-6">
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="label-caps text-fg-3">Dataset</h3>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="folder-open"
                  onClick={() => reveal(job.name, "dataset")}
                >
                  Open dataset folder
                </Button>
              </div>
              {job.parts.length ? (
                <Panel className="divide-y divide-line">
                  {job.parts.map((p) => (
                    <button
                      type="button"
                      key={p.folder}
                      onClick={() => setPickedPart(p.name)}
                      aria-pressed={p === part}
                      className={cn(
                        "flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm focus-ring first:rounded-t-lg last:rounded-b-lg hover:bg-surface-2",
                        p === part && "bg-accent/10 hover:bg-accent/10",
                      )}
                    >
                      <Icon name={p.dataset ? "image" : "folder"} size={14} className="text-fg-3" />
                      <span className="font-mono text-fg">{p.folder}</span>
                      {p.dataset ? (
                        <span className="text-xs text-fg-3">
                          from the dataset <span className="font-mono">{p.dataset}</span>, copied in
                          when the job first starts
                        </span>
                      ) : null}
                      <span className="ml-auto text-xs text-fg-3 tabular">
                        {p.images} image{p.images === 1 ? "" : "s"} · {p.captioned} captioned ·{" "}
                        {p.repeats}× repeats{p.own && p.dataset ? " · own settings" : ""}
                      </span>
                    </button>
                  ))}
                </Panel>
              ) : null}
              {images === 0 ? (
                <p className="text-xs text-fg-3">
                  Put images, each with a same-named .txt caption, into the folders in dataset/
                  (Open folder), then start. A folder named name_100 repeats its images 100 times.
                </p>
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="label-caps text-fg-3">Settings</h3>
              <Panel className="p-4">
                <PropertyList
                  labelWidth={130}
                  items={[
                    { label: "Model", value: preset?.label ?? job.job.preset },
                    { label: "Concept", value: concept?.label ?? job.job.concept },
                    {
                      label: "Base model",
                      value:
                        job.job.baseModel.kind === "local"
                          ? job.job.baseModel.path
                          : job.job.baseModel.repo,
                    },
                    {
                      label: "Text encoder",
                      value:
                        job.job.baseModel.kind === "local" ? job.job.baseModel.textEncoder : null,
                    },
                    {
                      label: "VAE",
                      value: job.job.baseModel.kind === "local" ? job.job.baseModel.vae : null,
                    },
                    {
                      label: "GPU memory",
                      value: preset?.tiers.find((t) => t.id === job.job.tier)?.label ?? null,
                    },
                    { label: "Trigger word", value: job.job.triggerWord || "none" },
                    {
                      label: "Steps",
                      value: seen
                        ? `${settings.steps} (${epochsLabel((settings.steps * settings.batchSize) / seen)})`
                        : String(settings.steps),
                    },
                    { label: "Rank / alpha", value: `${settings.rank} / ${settings.alpha}` },
                    { label: "Learning rate", value: String(settings.lr) },
                    { label: "Resolution", value: `${settings.resolution} px` },
                    { label: "Save every", value: `${settings.saveEvery} steps` },
                    { label: "Samples every", value: `${settings.sampleEvery} steps` },
                    {
                      label: "Trained with",
                      value: job.job.trainer ? `ai-toolkit ${job.job.trainer.version}` : null,
                    },
                  ]}
                />
              </Panel>
            </section>
          </div>
          {part ? (
            <aside className="w-72 shrink-0 max-lg:w-full">
              <JobPartSettings
                key={`${job.name}:${part.name}`}
                job={job.name}
                part={part}
                held={held}
              />
            </aside>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** "about 3.3 epochs", "about 1 epoch": steps read as kohya's epochs. */
function epochsLabel(n: number): string {
  const shown = n >= 10 ? Math.round(n) : Math.round(n * 10) / 10;
  return `about ${shown} ${shown === 1 ? "epoch" : "epochs"}`;
}
