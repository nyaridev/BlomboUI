/**
 * A job's Training tab as a dashboard: its headline numbers (StatStrip), its datasets as cards
 * with their first pictures (JobPart.previews; a click picks the one whose settings show on the
 * right), the model it trains, and its settings (JobSettingsForm; Presets saves, applies, exports
 * and imports them: SettingsPresetsDialog). Datasets are added from the
 * library (copied in on the job's next start) and taken out here (the job's copy goes to the
 * profile's trash); while it runs or waits, both wait. A job without images can't start.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { queryClient, useTrainingDatasets } from "@client/lib/queries";
import {
  Badge,
  Button,
  Dialog,
  IconButton,
  Menu,
  type MenuEntry,
  openContextMenu,
  Panel,
  PropertyList,
  StatStrip,
  TextField,
  toast,
} from "@client/ui";
import {
  type JobPart,
  PART_PREVIEWS,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { type KeyboardEvent, useState } from "react";
import { JobSettingsForm } from "./JobSettingsForm";
import { epochsLabel, jobDate, jobEpochs, jobSteps } from "./jobFacts";
import { SettingsPresetsDialog } from "./SettingsPresetsDialog";
import { useTrainingUi } from "./state";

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
  const { settings, baseModel, status } = job.job;
  const held = status === "running" || status === "queued";
  // A done job keeps the datasets it trained with (clone it to train again).
  const done = status === "done";
  const lockHint = held ? "Stop it first" : done ? "The job is done" : undefined;
  const library = useTrainingDatasets().data ?? [];
  const [removing, setRemoving] = useState<JobPart | null>(null);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const images = job.parts.reduce((n, p) => n + p.images, 0);
  const has = (name: string) => job.parts.some((p) => p.name.toLowerCase() === name.toLowerCase());

  const change = async (run: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await run();
      await queryClient.invalidateQueries({ queryKey: ["training"] });
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = (p: JobPart) =>
    change(() => api.removeJobPart(job.name, p.folder)).then((ok) => {
      if (ok) setRemoving(null);
    });
  // A dataset still to copy in only leaves the list; the job's own copy asks first.
  const askRemove = (p: JobPart) => (p.dataset ? void remove(p) : setRemoving(p));

  const addItems: MenuEntry[] = library.length
    ? library.map((d) => ({
        id: d.name,
        label: d.name,
        icon: "image",
        hint: has(d.name) ? "In the job" : `${d.images} image${d.images === 1 ? "" : "s"}`,
        disabled: has(d.name),
        onSelect: () => void change(() => api.addJobPart(job.name, { dataset: d.name })),
      }))
    : [{ id: "none", label: "No datasets in the library yet", disabled: true, onSelect: () => {} }];
  const addButton = (variant: "ghost" | "primary") => (
    <Menu
      trigger={
        <Button size="sm" variant={variant} icon="plus" disabled={held} loading={busy}>
          Add dataset
        </Button>
      }
      items={addItems}
    />
  );
  const showDataset = useTrainingUi((s) => s.setDataset);
  const setMode = useTrainingUi((s) => s.setMode);
  const cardMenu = (p: JobPart): MenuEntry[] => {
    const source = library.find((d) => d.name === (p.dataset ?? p.name));
    return [
      ...(source
        ? [
            {
              id: "show",
              label: "Show in Datasets",
              icon: "image" as const,
              onSelect: () => {
                showDataset(source.name);
                setMode("datasets");
              },
            },
            { id: "sep", type: "separator" as const },
          ]
        : []),
      {
        id: "remove",
        label: p.dataset ? "Remove from the job" : "Remove from the job…",
        icon: "trash",
        tone: "danger",
        disabled: held || done,
        hint: lockHint,
        onSelect: () => askRemove(p),
      },
    ];
  };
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
            settings.epochs !== null
              ? {
                  icon: "steps",
                  label: "Epochs",
                  value: settings.epochs.toLocaleString(),
                  sub: images
                    ? `${jobSteps(job, concept?.flipX).toLocaleString()} steps`
                    : "No images yet",
                }
              : {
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
          {job.parts.length && !done ? addButton("ghost") : null}
        </div>
        {job.parts.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {job.parts.map((p) => (
              <div
                key={p.folder}
                className="group/card relative flex"
                onContextMenu={(e) => openContextMenu(e, cardMenu(p))}
              >
                <PartCard part={p} picked={p === picked} onPick={() => onPick(p.name)} />
                {done ? null : (
                  <span className="absolute top-1.5 right-1.5 opacity-0 group-hover/card:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                    <IconButton
                      icon="trash"
                      size="xs"
                      variant="overlay"
                      label={`Remove ${p.name} from the job`}
                      disabled={held || busy}
                      onClick={() => askRemove(p)}
                    />
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <Panel className="flex flex-col items-center gap-3 border-dashed px-4 py-8 text-center">
            <span className="text-sm text-fg">No datasets yet</span>
            <span className="max-w-md text-xs text-fg-3">
              Add one from your library: it's copied into the job when it starts. A job trains only
              once it has images.
            </span>
            {done ? null : addButton("primary")}
          </Panel>
        )}
        {job.parts.length && images === 0 ? (
          <p className="text-xs text-fg-3">
            Put images, each with a same-named .txt caption, into the folders in dataset/ (Open
            dataset folder), then start. A folder named name_100 repeats its images 100 times.
          </p>
        ) : null}
      </section>

      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.name ?? "the dataset"} from the job?`}
        width={460}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon="trash"
              loading={busy}
              onClick={() => removing && void remove(removing)}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">
          The job's copy, dataset/{removing?.folder}, moves to the profile's trash with its captions
          and the job's settings for it. The dataset in your library stays as it is.
        </p>
      </Dialog>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="label-caps text-fg-3">Settings</h3>
          <Button size="sm" variant="ghost" icon="sliders" onClick={() => setPresetsOpen(true)}>
            Presets
          </Button>
        </div>
        <Panel className="flex flex-col gap-3 p-4">
          <span className="flex items-center gap-1.5 text-xs text-fg-3">
            <Icon name="layers" size={13} />
            Model
          </span>
          <PropertyList
            labelWidth={110}
            items={[
              { label: "Model", value: preset?.label ?? job.job.preset },
              { label: "Type", value: concept?.label ?? job.job.concept },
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
              {
                label: "Trigger word",
                value: (
                  <TriggerField job={job} lock={lockHint} required={!!concept?.triggerRequired} />
                ),
              },
              {
                label: "Trained with",
                value: job.job.trainer ? `ai-toolkit ${job.job.trainer.version}` : null,
              },
            ]}
          />
        </Panel>
        {/* A preset applied: the form starts over from the job's new settings. */}
        <JobSettingsForm key={formKey} job={job} preset={preset} concept={concept} />
      </section>
      <SettingsPresetsDialog
        job={job}
        open={presetsOpen}
        onClose={() => setPresetsOpen(false)}
        onApplied={() => setFormKey((k) => k + 1)}
      />
    </div>
  );
}

/** The job's one trigger word, for every dataset; saved when the field is left or on Enter. */
function TriggerField({
  job,
  lock,
  required,
}: {
  job: TrainingJob;
  lock: string | undefined;
  required: boolean;
}) {
  const saved = job.job.triggerWord;
  const [text, setText] = useState(saved);
  const [shown, setShown] = useState(saved);
  // A change from elsewhere (another window, a clone's reload) replaces what's typed.
  if (saved !== shown) {
    setShown(saved);
    setText(saved);
  }
  const commit = () => {
    const word = text.trim();
    if (word === saved) return setText(saved);
    void api
      .setJobTrigger(job.name, word)
      .then(() => queryClient.invalidateQueries({ queryKey: ["training"] }))
      .catch((e: Error) => {
        toast(e.message, "error");
        setText(saved);
      });
  };
  return (
    <TextField
      size="sm"
      value={text}
      maxLength={80}
      disabled={!!lock}
      title={lock}
      invalid={required && !text.trim()}
      placeholder={required ? "Required" : "None"}
      aria-label="Trigger word"
      className="-my-1 w-48 max-w-full"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(saved);
      }}
    />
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
