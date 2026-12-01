/**
 * A job's Results tab (ADR-0023 §6), in three views. Sample settings: how samples are made and the
 * samples (JobSampleSettings). Samples: the sample pictures in a grid, steps down (newest first)
 * and samples across (their whole prompts on top), each opening in the image viewer, where the arrows step through that
 * sample's pictures; Ctrl, ⌘ or Shift + click (or a picture's corner box) picks two to compare.
 * LoRAs: every LoRA the job saved (the final one first), the ones ai-toolkit still keeps with Save
 * to LoRAs (into loras/trained/<job>/) and Try in Generate, the others without. New files arrive
 * as `training.files` messages, which refresh it.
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
  type TrainingCheckpoint,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
  type TrainingSample,
  trainedLoraName,
} from "@shared/training";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { JobSampleSettings } from "./JobSampleSettings";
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
  const picked = useTrainingUi((s) => s.resultsView);
  // Until a view is picked: a job that hasn't started has only its sample settings to show.
  const view = picked ?? (job.job.status === "draft" ? "settings" : "samples");
  const setView = useTrainingUi((s) => s.setResultsView);
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        size="sm"
        label="Results view"
        value={view}
        onChange={setView}
        options={[
          { value: "settings", label: "Sample settings" },
          { value: "samples", label: "Samples" },
          { value: "loras", label: "LoRAs" },
        ]}
        className="self-start"
      />
      {view === "settings" ? (
        <JobSampleSettings key={job.name} job={job} preset={preset} concept={concept} />
      ) : (
        <Outputs job={job} part={view} />
      )}
    </div>
  );
}

function Outputs({ job, part }: { job: TrainingJob; part: "samples" | "loras" }) {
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
      const saved = await api.copyTrainingLora(job.name, file);
      toast(`Saved ${saved.file} to your LoRAs.`, "success");
      await queryClient.invalidateQueries({ queryKey: ["training"] });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setCopying(null);
    }
  };

  // Saves it to the LoRAs first when it isn't there, then shows Generate with it on.
  const tryIt = async (c: TrainingCheckpoint) => {
    setCopying(c.file);
    try {
      // Under the name it has in the LoRAs (the job's own for it, when it has one).
      const name = c.saved ? c.savedAs : (await api.copyTrainingLora(job.name, c.file)).file;
      const base = job.job.baseModel;
      const ok = await tryTrainedLora(
        trainedLoraName(job.name, name),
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

  if (part === "loras")
    return (
      <section className="flex flex-col gap-2">
        {data.checkpoints.length ? (
          <Panel className="divide-y divide-line">
            {data.checkpoints.map((c) => (
              <LoraRow
                key={c.file}
                c={c}
                busy={copying}
                canSave={!!data.lorasFolder}
                onSave={() => void copy(c.file)}
                onTry={() => void tryIt(c)}
              />
            ))}
          </Panel>
        ) : (
          <EmptyState icon="layers" title="No LoRAs yet" />
        )}
        {data.lorasFolder ? null : (
          <p className="text-xs text-fg-3">
            Add a models folder (Settings → Folders) to save LoRAs.
          </p>
        )}
      </section>
    );

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        {steps.length === 0 ? (
          <EmptyState icon="image" title="No samples yet" />
        ) : (
          <div
            className="grid gap-2"
            // Columns share the width, but a lone sample's pictures don't grow past 17rem.
            style={{ gridTemplateColumns: `4.5rem repeat(${columns}, minmax(0, 17rem))` }}
          >
            <span />
            {Array.from({ length: columns }, (_, i) => (
              <span key={i} className="self-start text-xs break-words text-fg-3">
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

function LoraRow({
  c,
  busy,
  canSave,
  onSave,
  onTry,
}: {
  c: TrainingCheckpoint;
  busy: string | null;
  canSave: boolean;
  onSave: () => void;
  onTry: () => void;
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-3 px-3 py-2 text-sm">
      <Icon name="layers" size={14} className="text-fg-3" />
      <span className="min-w-0 flex-1 truncate font-mono text-fg" title={c.file}>
        {c.file.split("/").at(-1)}
        {c.savedAs !== c.file.split("/").at(-1) ? (
          <span className="text-fg-3" title="Its name in your LoRAs">
            <Icon name="arrow-right" size={12} className="mx-1.5 inline align-[-1px]" />
            {c.savedAs}
          </span>
        ) : null}
      </span>
      <span className="text-xs text-fg-3 tabular">
        {[
          c.final ? "Final" : null,
          c.epoch !== null ? `Epoch ${c.epoch}` : null,
          c.step !== null ? `Step ${c.step}` : null,
          formatBytes(c.size),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {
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
              loading={busy === c.file}
              disabled={!canSave || !!busy}
              onClick={onSave}
            >
              Save to LoRAs
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon="generate"
            disabled={!canSave || !!busy}
            onClick={onTry}
          >
            Try in Generate
          </Button>
        </>
      }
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
