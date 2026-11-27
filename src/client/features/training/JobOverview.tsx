/**
 * A job's Training tab as a dashboard: its headline numbers (StatStrip), its datasets as cards
 * with their first pictures (JobPart.previews; a click picks the one whose settings show on the
 * right), and its settings in two panels, the model and the run.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { Badge, Button, Panel, PropertyList, StatStrip } from "@client/ui";
import {
  type JobPart,
  PART_PREVIEWS,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { revealJob } from "./JobPanel";
import { epochsLabel, jobDate, jobEpochs } from "./jobFacts";

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

export function JobOverview({
  job,
  preset,
  concept,
  picked,
  onPick,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
  /** The part whose settings show on the right. */
  picked: JobPart | undefined;
  onPick: (name: string) => void;
}) {
  const { settings, baseModel } = job.job;
  const images = job.parts.reduce((n, p) => n + p.images, 0);
  const captioned = job.parts.reduce((n, p) => n + p.captioned, 0);
  const epochs = jobEpochs(job, concept?.flipX);
  // A stopped run has a finishedAt too; only a done one finished.
  const when =
    job.job.status === "done" && job.job.finishedAt
      ? `Finished ${jobDate(job.job.finishedAt)}`
      : job.job.startedAt
        ? `Started ${jobDate(job.job.startedAt)}`
        : "Not started yet";
  return (
    <div className="flex flex-col gap-6">
      <Panel>
        <StatStrip
          stats={[
            {
              icon: "steps",
              label: "Steps",
              value: settings.steps.toLocaleString(),
              sub: epochs ? epochsLabel(epochs) : "No images yet",
            },
            {
              icon: "image",
              label: "Images",
              value: images.toLocaleString(),
              sub: `${captioned.toLocaleString()} captioned · ${plural(job.parts.length, "dataset")}`,
            },
            {
              icon: "layers",
              label: "Model",
              value: preset?.label ?? job.job.preset,
              sub: concept?.label ?? job.job.concept,
            },
            {
              icon: "calendar",
              label: "Made",
              value: jobDate(job.job.createdAt, { time: false }),
              sub: when,
            },
          ]}
        />
      </Panel>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="label-caps text-fg-3">Datasets</h3>
          <Button
            size="sm"
            variant="ghost"
            icon="folder-open"
            onClick={() => revealJob(job.name, "dataset")}
          >
            Open dataset folder
          </Button>
        </div>
        {job.parts.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {job.parts.map((p) => (
              <PartCard
                key={p.folder}
                part={p}
                picked={p === picked}
                onPick={() => onPick(p.name)}
              />
            ))}
          </div>
        ) : null}
        {images === 0 ? (
          <p className="text-xs text-fg-3">
            Put images, each with a same-named .txt caption, into the folders in dataset/ (Open
            dataset folder), then start. A folder named name_100 repeats its images 100 times.
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="label-caps text-fg-3">Settings</h3>
        <div className="grid grid-cols-2 gap-3 max-xl:grid-cols-1">
          <Panel className="flex flex-col gap-3 p-4">
            <span className="flex items-center gap-1.5 text-xs text-fg-3">
              <Icon name="layers" size={13} />
              Model
            </span>
            <PropertyList
              labelWidth={110}
              items={[
                { label: "Model", value: preset?.label ?? job.job.preset },
                { label: "Concept", value: concept?.label ?? job.job.concept },
                baseModel.kind === "local"
                  ? {
                      label: "Base model",
                      value: fileName(baseModel.path),
                      copy: baseModel.path,
                      mono: true,
                    }
                  : {
                      label: "Base model",
                      value: baseModel.repo,
                      copy: baseModel.repo,
                      mono: true,
                    },
                {
                  label: "Text encoder",
                  value: baseModel.kind === "local" ? fileName(baseModel.textEncoder) : null,
                  mono: true,
                },
                {
                  label: "VAE",
                  value: baseModel.kind === "local" ? fileName(baseModel.vae) : null,
                  mono: true,
                },
                {
                  label: "GPU memory",
                  value: preset?.tiers.find((t) => t.id === job.job.tier)?.label ?? null,
                },
                { label: "Trigger word", value: job.job.triggerWord || "none" },
              ]}
            />
          </Panel>
          <Panel className="flex flex-col gap-3 p-4">
            <span className="flex items-center gap-1.5 text-xs text-fg-3">
              <Icon name="sliders" size={13} />
              Training
            </span>
            <PropertyList
              labelWidth={110}
              items={[
                {
                  label: "Steps",
                  value: epochs ? `${settings.steps} (${epochsLabel(epochs)})` : settings.steps,
                },
                { label: "Batch size", value: settings.batchSize },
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
        </div>
      </section>
    </div>
  );
}

/** "model.safetensors" from a path in the models folders (either slash). */
const fileName = (p: string | null | undefined) => (p ? (p.split(/[\\/]/).pop() ?? p) : null);

/** One dataset of the job: its first pictures over its name, counts and where it comes from. */
function PartCard({
  part,
  picked,
  onPick,
}: {
  part: JobPart;
  picked: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={picked}
      className={cn(
        "focus-ring flex min-w-0 flex-col overflow-hidden rounded-lg border bg-surface text-left transition-colors",
        picked ? "border-accent" : "border-line hover:border-line-strong",
      )}
    >
      {part.previews.length ? (
        <span className="grid grid-cols-4 gap-px bg-line">
          {Array.from({ length: PART_PREVIEWS }, (_, i) => {
            const src = part.previews[i];
            return src ? (
              <img
                key={i}
                src={src}
                alt=""
                loading="lazy"
                className="aspect-square w-full bg-sunken object-cover"
              />
            ) : (
              <span key={i} className="aspect-square bg-sunken" />
            );
          })}
        </span>
      ) : (
        <span className="grid aspect-[4/1] place-items-center bg-sunken text-fg-4">
          <span className="flex items-center gap-1.5 text-xs">
            <Icon name="image" size={14} />
            No images yet
          </span>
        </span>
      )}
      <span className="flex flex-col gap-1 p-3">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-sm text-fg">{part.name}</span>
          <Badge tone={picked ? "accent" : "neutral"}>{part.repeats}× repeats</Badge>
        </span>
        <span className="text-xs text-fg-3 tabular">
          {plural(part.images, "image")} · {part.captioned.toLocaleString()} captioned
        </span>
        <span className="truncate text-2xs text-fg-4">
          {part.dataset
            ? `From ${part.dataset}, copied in on the first start`
            : `In dataset/${part.folder}`}
          {part.own ? " · own settings" : ""}
        </span>
      </span>
    </button>
  );
}
