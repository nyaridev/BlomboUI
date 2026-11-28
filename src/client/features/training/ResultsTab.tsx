/**
 * A job's Results tab (ADR-0023 §6), in two views. Sample settings: how samples are made and the
 * samples (JobSampleSettings). Samples and LoRAs: the sample pictures in a grid, steps down
 * (newest first) and samples across, each opening in the image viewer, where the arrows step
 * through that sample's pictures; Ctrl, ⌘ or Shift + click (or a picture's corner box) picks two
 * to compare. Below, every LoRA the job saved (the final one first): the ones ai-toolkit still
 * keeps with Save to LoRAs (into loras/trained/<job>/) and Try in Generate, the others without.
 * New files arrive as `training.files` messages, which refresh it.
 */
import { tryTrainedLora } from "@client/features/generate/applySettings";
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { formatBytes } from "@client/lib/number";
import { queryClient, useTrainingResults } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  ImageCompareDialog,
  ImageViewer,
  Notice,
  Panel,
  Segmented,
  Spinner,
  toast,
  type ViewerImage,
} from "@client/ui";
import {
  fillTrigger,
  sentSamples,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
  type TrainingSample,
  trainedLoraName,
} from "@shared/training";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { JobSampleSettings } from "./JobSampleSettings";
import { everyText } from "./jobFacts";
import { useTrainingUi } from "./state";

export function ResultsTab({
  job,
  preset,
  concept,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
}) {
  const view = useTrainingUi((s) => s.resultsView);
  const setView = useTrainingUi((s) => s.setResultsView);
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        size="sm"
        label="Results view"
        value={view}
        onChange={setView}
        options={[
          { value: "samples", label: "Sample settings" },
          { value: "outputs", label: "Samples and LoRAs" },
        ]}
        className="self-start"
      />
      {view === "samples" ? (
        <JobSampleSettings key={job.name} job={job} preset={preset} concept={concept} />
      ) : (
        <Outputs job={job} />
      )}
    </div>
  );
}

function Outputs({ job }: { job: TrainingJob }) {
  const results = useTrainingResults(job.name);
  const [viewing, setViewing] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [picks, setPicks] = useState<TrainingSample[]>([]);
  const [comparing, setComparing] = useState(false);
  const profileId = useSession((s) => s.profileId);
  const navigate = useNavigate();
  const data = results.data;
  // The job's samples as they are now, which the grid's columns are made from.
  const prompts = useMemo(
    () => sentSamples(job.job.settings).map((x) => fillTrigger(x.prompt, job.job.triggerWord)),
    [job.job.settings, job.job.triggerWord],
  );

  const { steps, columns, byCell } = useMemo(() => {
    const samples = data?.samples ?? [];
    const byCell = new Map(samples.map((s) => [`${s.step}:${s.index}`, s]));
    const steps = [...new Set(samples.map((s) => s.step))].sort((a, b) => b - a);
    const columns = Math.max(prompts.length, ...samples.map((s) => s.index + 1), 1);
    return { steps, columns, byCell };
  }, [data, prompts]);

  const open = (sample: TrainingSample) => {
    const column = (data?.samples ?? []).filter((s) => s.index === sample.index);
    setViewing({
      images: column.map((s) => ({
        key: s.file,
        src: s.url,
        alt: `Step ${s.step}: ${prompts[s.index] ?? `prompt ${s.index + 1}`}`,
      })),
      index: column.findIndex((s) => s.file === sample.file),
    });
  };

  const copy = async (file: string) => {
    setCopying(file);
    try {
      await api.copyTrainingLora(job.name, file);
      toast(`Saved ${file} to your LoRAs.`, "success");
      await queryClient.invalidateQueries({ queryKey: ["training"] });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setCopying(null);
    }
  };

  // Saves it to the LoRAs first when it isn't there, then shows Generate with it on.
  const tryIt = async (file: string, saved: boolean) => {
    setCopying(file);
    try {
      if (!saved) await api.copyTrainingLora(job.name, file);
      const base = job.job.baseModel;
      const ok = await tryTrainedLora(
        trainedLoraName(job.name, file),
        base.kind === "local" ? (base.path.split(/[\\/]/).at(-1) ?? null) : null,
      );
      if (ok && profileId)
        void navigate({ to: "/p/$profileId/$view", params: { profileId, view: "generate" } });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setCopying(null);
    }
  };

  const pick = (sample: TrainingSample) =>
    setPicks((p) =>
      p.some((s) => s.file === sample.file)
        ? p.filter((s) => s.file !== sample.file)
        : [...p, sample].slice(-2),
    );
  const side = (s: TrainingSample, other: TrainingSample, letter: string) => ({
    src: s.url,
    label: `${letter} · step ${s.step}${s.index !== other.index ? ` · prompt ${s.index + 1}` : ""}`,
  });

  if (results.isLoading)
    return (
      <div className="grid place-items-center py-16">
        <Spinner size={20} />
      </div>
    );
  if (results.error || !data)
    return (
      <Notice tone="danger" title="Couldn't read the results">
        {results.error?.message}
      </Notice>
    );

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="label-caps text-fg-3">Sample pictures</h3>
          <Button
            size="sm"
            variant="ghost"
            icon="folder-open"
            onClick={() =>
              void api
                .revealTrainingJob(job.name, "output")
                .catch((e: Error) => toast(e.message, "error"))
            }
          >
            Open output folder
          </Button>
        </div>
        {steps.length === 0 ? (
          <EmptyState
            icon="image"
            title="No samples yet"
            text={
              sentSamples(job.job.settings).length
                ? `The trainer makes samples ${everyText(job.job.settings.sampleEvery, job.job.settings.sampleEveryUnit)} (and Sample now makes some at once). They show up here.`
                : "Add samples in Sample settings to see the LoRA as it trains."
            }
          />
        ) : (
          <>
            <p className="text-xs text-fg-3">
              Click a sample to open it; Ctrl + click two to compare them.
            </p>
            <div
              className="grid gap-2"
              // Columns share the width, but a lone prompt's samples don't grow past 13rem.
              style={{ gridTemplateColumns: `4.5rem repeat(${columns}, minmax(0, 13rem))` }}
            >
              <span />
              {Array.from({ length: columns }, (_, i) => (
                <span key={i} title={prompts[i]} className="truncate text-xs text-fg-3">
                  {prompts[i] ?? `Sample ${i + 1}`}
                </span>
              ))}
              {steps.map((step) => (
                <Row
                  key={step}
                  step={step}
                  columns={columns}
                  byCell={byCell}
                  picks={picks}
                  onOpen={open}
                  onPick={pick}
                />
              ))}
            </div>
          </>
        )}
        {picks.length ? (
          <div className="pointer-events-none sticky bottom-4 z-30 flex justify-center">
            <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-line bg-surface-3 px-3 py-2 text-sm shadow-pop">
              <span className="text-fg-2">
                {picks.length === 2 ? "Two picked" : "One picked: Ctrl + click another to compare"}
              </span>
              <Button
                size="sm"
                variant="primary"
                icon="compare"
                disabled={picks.length < 2}
                onClick={() => setComparing(true)}
              >
                Compare
              </Button>
              <IconButton icon="x" label="Clear the picks" size="sm" onClick={() => setPicks([])} />
            </div>
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="label-caps text-fg-3">LoRAs</h3>
        {data.checkpoints.length ? (
          <Panel className="divide-y divide-line">
            {data.checkpoints.map((c) => (
              <div
                key={c.file}
                className="flex min-h-11 flex-wrap items-center gap-3 px-3 py-2 text-sm"
                title={c.exists ? undefined : "The trainer didn't keep this one."}
              >
                <Icon name="layers" size={14} className={c.exists ? "text-fg-3" : "text-fg-4"} />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate font-mono",
                    c.exists ? "text-fg" : "text-fg-4",
                  )}
                >
                  {c.file}
                </span>
                <span className={cn("text-xs tabular", c.exists ? "text-fg-3" : "text-fg-4")}>
                  {c.step === null ? "Final" : `Step ${c.step}`}
                  {c.size !== null ? ` · ${formatBytes(c.size)}` : " · not kept"}
                </span>
                {c.exists ? (
                  <>
                    {c.saved ? (
                      <Badge tone="success">
                        <Icon name="check" size={12} /> Saved
                      </Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="save"
                        loading={copying === c.file}
                        disabled={!data.lorasFolder || !!copying}
                        onClick={() => void copy(c.file)}
                      >
                        Save to LoRAs
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="generate"
                      disabled={!data.lorasFolder || !!copying}
                      onClick={() => void tryIt(c.file, c.saved)}
                    >
                      Try in Generate
                    </Button>
                  </>
                ) : null}
              </div>
            ))}
          </Panel>
        ) : (
          <p className="text-xs text-fg-3">No LoRAs yet</p>
        )}
        {data.lorasFolder ? null : (
          <p className="text-xs text-fg-3">
            Add a models folder (Settings → Folders) to save LoRAs.
          </p>
        )}
      </section>

      {viewing ? (
        <ImageViewer
          images={viewing.images}
          index={viewing.index}
          onIndex={(index) => setViewing({ ...viewing, index })}
          onClose={() => setViewing(null)}
        />
      ) : null}
      {comparing && picks[0] && picks[1] ? (
        <ImageCompareDialog
          title="Compare two samples"
          a={side(picks[0], picks[1], "A")}
          b={side(picks[1], picks[0], "B")}
          onClose={() => setComparing(false)}
        />
      ) : null}
    </div>
  );
}

function Row({
  step,
  columns,
  byCell,
  picks,
  onOpen,
  onPick,
}: {
  step: number;
  columns: number;
  byCell: Map<string, TrainingSample>;
  picks: TrainingSample[];
  onOpen: (sample: TrainingSample) => void;
  onPick: (sample: TrainingSample) => void;
}) {
  return (
    <>
      <span className="pt-1 font-mono text-xs text-fg-3 tabular">Step {step}</span>
      {Array.from({ length: columns }, (_, i) => {
        const sample = byCell.get(`${step}:${i}`);
        if (!sample) return <span key={i} className="aspect-square rounded-md bg-sunken" />;
        // 0 or 1 when picked to compare (A or B), else -1.
        const pick = picks.findIndex((p) => p.file === sample.file);
        const label = `step ${step} sample ${i + 1}`;
        return (
          <div
            key={sample.file}
            className={cn(
              "group relative overflow-hidden rounded-md bg-sunken [content-visibility:auto]",
              pick >= 0 && "ring-2 ring-accent-ink",
            )}
          >
            <button
              type="button"
              onClick={(e) =>
                e.ctrlKey || e.metaKey || e.shiftKey ? onPick(sample) : onOpen(sample)
              }
              aria-label={`Open the ${label}`}
              className="block w-full focus-ring"
            >
              <img
                src={sample.thumb}
                alt=""
                loading="lazy"
                draggable={false}
                className="aspect-square w-full object-cover"
              />
            </button>
            <button
              type="button"
              aria-label={pick >= 0 ? `Unpick the ${label}` : `Pick the ${label} to compare`}
              aria-pressed={pick >= 0}
              onClick={() => onPick(sample)}
              className={cn(
                "absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-md text-xs font-semibold focus-ring",
                pick >= 0
                  ? "bg-accent text-on-accent"
                  : "bg-black/55 text-white/80 opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 focus-visible:opacity-100",
              )}
            >
              {pick >= 0 ? pick === 0 ? "A" : "B" : <Icon name="compare" size={13} />}
            </button>
          </div>
        );
      })}
    </>
  );
}
