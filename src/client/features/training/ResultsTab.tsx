/**
 * A job's Results tab (ADR-0023 §6): its samples in a grid, steps down (newest first) and
 * prompts across, each opening in the image viewer, where the arrows step through that
 * prompt's samples. Below, its LoRAs (the final one first) with Copy to LoRAs. New files
 * arrive as `training.files` messages, which refresh it.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { formatBytes } from "@client/lib/number";
import { queryClient, useTrainingResults } from "@client/lib/queries";
import {
  Badge,
  Button,
  EmptyState,
  ImageViewer,
  Notice,
  Panel,
  Spinner,
  toast,
  type ViewerImage,
} from "@client/ui";
import type { TrainingJob, TrainingSample } from "@shared/training";
import { useMemo, useState } from "react";

export function ResultsTab({ job }: { job: TrainingJob }) {
  const results = useTrainingResults(job.name);
  const [viewing, setViewing] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const data = results.data;

  const { steps, columns, byCell } = useMemo(() => {
    const samples = data?.samples ?? [];
    const byCell = new Map(samples.map((s) => [`${s.step}:${s.index}`, s]));
    const steps = [...new Set(samples.map((s) => s.step))].sort((a, b) => b - a);
    const columns = Math.max(data?.prompts.length ?? 0, ...samples.map((s) => s.index + 1), 1);
    return { steps, columns, byCell };
  }, [data]);

  const open = (sample: TrainingSample) => {
    const column = (data?.samples ?? []).filter((s) => s.index === sample.index);
    setViewing({
      images: column.map((s) => ({
        key: s.file,
        src: s.url,
        alt: `Step ${s.step}: ${data?.prompts[s.index] ?? `prompt ${s.index + 1}`}`,
      })),
      index: column.findIndex((s) => s.file === sample.file),
    });
  };

  const copy = async (file: string) => {
    setCopying(file);
    try {
      await api.copyTrainingLora(job.name, file);
      toast(`${file} is in your LoRAs now.`, "success");
      await queryClient.invalidateQueries({ queryKey: ["training"] });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setCopying(null);
    }
  };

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
          <h3 className="label-caps text-fg-3">Samples</h3>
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
              job.job.settings.samplePrompts.length
                ? `The trainer makes samples every ${job.job.settings.sampleEvery} steps (and Sample now makes some at once). They show up here.`
                : "This job has no sample prompts, so the trainer makes no samples."
            }
          />
        ) : (
          <div
            className="grid gap-2"
            // Columns share the width, but a lone prompt's samples don't grow past 13rem.
            style={{ gridTemplateColumns: `4.5rem repeat(${columns}, minmax(0, 13rem))` }}
          >
            <span />
            {Array.from({ length: columns }, (_, i) => (
              <span key={i} title={data.prompts[i]} className="truncate text-xs text-fg-3">
                {data.prompts[i] ?? `Prompt ${i + 1}`}
              </span>
            ))}
            {steps.map((step) => (
              <Row key={step} step={step} columns={columns} byCell={byCell} onOpen={open} />
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="label-caps text-fg-3">LoRAs</h3>
        {data.checkpoints.length ? (
          <Panel className="divide-y divide-line">
            {data.checkpoints.map((c) => (
              <div key={c.file} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                <Icon name="layers" size={14} className="text-fg-3" />
                <span className="min-w-0 flex-1 truncate font-mono text-fg">{c.file}</span>
                <span className="text-xs text-fg-3 tabular">
                  {c.step === null ? "Final" : `Step ${c.step}`} · {formatBytes(c.size)}
                </span>
                {c.inLoras ? (
                  <Badge tone="success">
                    <Icon name="check" size={12} /> In your LoRAs
                  </Badge>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="copy"
                    loading={copying === c.file}
                    disabled={!data.lorasFolder}
                    onClick={() => void copy(c.file)}
                  >
                    Copy to LoRAs
                  </Button>
                )}
              </div>
            ))}
          </Panel>
        ) : (
          <p className="text-xs text-fg-3">
            The trainer saves a LoRA every {job.job.settings.saveEvery} steps (Save now saves one at
            once), and the final one when it's done. It keeps the newest few.
          </p>
        )}
        <p className="text-xs text-fg-3">
          {data.lorasFolder ? (
            <>
              The final LoRA is copied to <span className="font-mono">{data.lorasFolder}</span> by
              itself; Copy to LoRAs puts any other one there.
            </>
          ) : (
            "Add a models folder (Settings → Folders) to copy LoRAs there."
          )}
        </p>
      </section>

      {viewing ? (
        <ImageViewer
          images={viewing.images}
          index={viewing.index}
          onIndex={(index) => setViewing({ ...viewing, index })}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </div>
  );
}

function Row({
  step,
  columns,
  byCell,
  onOpen,
}: {
  step: number;
  columns: number;
  byCell: Map<string, TrainingSample>;
  onOpen: (sample: TrainingSample) => void;
}) {
  return (
    <>
      <span className="pt-1 font-mono text-xs text-fg-3 tabular">Step {step}</span>
      {Array.from({ length: columns }, (_, i) => {
        const sample = byCell.get(`${step}:${i}`);
        return sample ? (
          <button
            key={sample.file}
            type="button"
            onClick={() => onOpen(sample)}
            aria-label={`Open the step ${step} sample ${i + 1}`}
            className="focus-ring overflow-hidden rounded-md bg-sunken [content-visibility:auto]"
          >
            <img
              src={sample.thumb}
              alt=""
              loading="lazy"
              className="aspect-square w-full object-cover"
            />
          </button>
        ) : (
          <span key={i} className="aspect-square rounded-md bg-sunken" />
        );
      })}
    </>
  );
}
