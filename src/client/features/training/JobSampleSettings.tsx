/**
 * How a job's samples are made, at the top of its Results tab (ADR-0023 → Updates (16), (20),
 * (22)): when (every, from step, first and on every start), guidance rescale and the file format
 * for all of them, then the samples, each with its own prompt, negative prompt, size, steps,
 * guidance, LoRA strength and seed. None by default, and then the run never stops to sample. A
 * new sample copies the last one; the first takes the LoRA type's first prompt and the model's
 * values. Dragged by their handle into another order. Rows from `useSettingRows`.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { DRAG_LIFT, moveItem, type Sortable, useSortableRow } from "@client/lib/sortable";
import { Button, IconButton, NumberField, SectionTitle, TextArea, TextField } from "@client/ui";
import type {
  SAMPLE_FORMATS,
  SampleSpec,
  TrainingConcept,
  TrainingJob,
  TrainingPreset,
} from "@shared/training";
import type { ReactNode } from "react";
import { useSettingRows } from "./jobSettingRows";

const FORMAT_LABELS: Record<(typeof SAMPLE_FORMATS)[number], string> = {
  jpg: "JPEG",
  png: "PNG",
  webp: "WebP",
};

/** ai-toolkit's limit is ours: `JobSettings.samples`. */
const MAX_SAMPLES = 20;

/** What a sample left to the model (an older job's) comes to. */
type SampleValues = Omit<Required<{ [K in keyof SampleSpec]: NonNullable<SampleSpec[K]> }>, "id">;

export function JobSampleSettings({
  job,
  preset,
  concept,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
}) {
  const r = useSettingRows(job, preset, concept);
  const { draft, set, num, toggle, choice, every, modelValue, facts } = r;
  const samples = draft.samples;
  const model: SampleValues = {
    prompt: concept?.samplePrompts[0] ?? "",
    negative: modelValue("sample.neg", ""),
    width: draft.resolution,
    height: draft.resolution,
    seed: modelValue("sample.seed", 42),
    steps: modelValue("sample.sample_steps", 30),
    guidance: modelValue("sample.guidance_scale", 4),
    strength: modelValue("sample.network_multiplier", 1),
  };
  const setSamples = (next: SampleSpec[]) => set({ samples: next });
  const sortable = useSortableRow(samples.length, (from, to) =>
    setSamples(moveItem(samples, from, to)),
  );
  const add = () => {
    const last = samples.at(-1);
    setSamples([...samples, { ...(last ?? model), id: crypto.randomUUID().slice(0, 8) }]);
  };

  return (
    // Locked while the job runs or once it's done; the reason shows on hover.
    <fieldset
      disabled={!!r.lock}
      title={r.lock ?? undefined}
      className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
    >
      <section className="flex flex-col gap-2">
        <SectionTitle icon="settings">Sampling</SectionTitle>
        <div className="grid grid-cols-1 rounded-lg border border-line bg-surface py-1 md:grid-cols-2 xl:grid-cols-3">
          {every(
            "sampleEvery",
            "sampleEveryUnit",
            "Every",
            "Makes the samples every this many steps or epochs.",
          )}
          {num("sampleStartStep", "From step", "No samples before this step.", {
            fallback: modelValue("sample.sample_start_step", 0),
            min: 0,
            max: 200_000,
            step: 50,
          })}
          {toggle(
            "skipFirstSample",
            "Skip the first samples",
            "No samples before training starts.",
            modelValue("train.skip_first_sample", false),
          )}
          {toggle(
            "sampleOnStart",
            "Sample on every start",
            "Samples when Continue starts it again too, so changed samples show at once.",
            modelValue("train.force_first_sample", false),
          )}
          {facts.ddpm
            ? num(
                "guidanceRescale",
                "Guidance rescale",
                "Tones down the washed-out look strong guidance gives.",
                { fallback: modelValue("sample.guidance_rescale", 0), min: 0, max: 1, step: 0.05 },
              )
            : null}
          {choice(
            "sampleFormat",
            "Format",
            "The sample pictures' file format.",
            FORMAT_LABELS,
            modelValue("sample.format", "jpg"),
          )}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <SectionTitle
          icon="image"
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              disabled={samples.length >= MAX_SAMPLES}
              onClick={add}
            >
              New sample
            </Button>
          }
        >
          Samples
        </SectionTitle>
        {samples.length ? (
          <ol className="flex flex-col gap-2">
            {samples.map((x, i) => (
              <SampleCard
                key={x.id}
                sample={x}
                index={i}
                model={model}
                sortable={sortable(i)}
                onChange={(patch) =>
                  setSamples(samples.map((y) => (y.id === x.id ? { ...y, ...patch } : y)))
                }
                onRemove={() => setSamples(samples.filter((y) => y.id !== x.id))}
              />
            ))}
          </ol>
        ) : (
          <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-fg-3">
            No samples
          </p>
        )}
      </section>
    </fieldset>
  );
}

function SampleCard({
  sample: x,
  index,
  model,
  sortable,
  onChange,
  onRemove,
}: {
  sample: SampleSpec;
  index: number;
  model: SampleValues;
  sortable: Sortable;
  onChange: (patch: Partial<SampleSpec>) => void;
  onRemove: () => void;
}) {
  const name = `Sample ${index + 1}`;
  const field = (
    k: "width" | "height" | "steps" | "guidance" | "strength" | "seed",
    label: string,
    o: { min: number; max: number; step?: number; unit?: string },
  ) => (
    <Field label={label}>
      <NumberField
        label={`${name}: ${label}`}
        value={x[k] ?? model[k]}
        min={o.min}
        max={o.max}
        step={o.step ?? 1}
        unit={o.unit}
        size="sm"
        className="w-full"
        onChange={(v) => onChange({ [k]: v })}
      />
    </Field>
  );
  return (
    <li
      ref={sortable.ref}
      className={cn(
        "flex flex-col rounded-lg border border-line bg-surface transition-[box-shadow] duration-150",
        sortable.dragging && DRAG_LIFT,
      )}
    >
      <div className="flex items-center gap-1.5 border-b border-line py-1 pr-1.5 pl-1">
        <button
          type="button"
          aria-label={`Drag ${name} to reorder`}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          {...sortable.handle}
          onKeyDown={sortable.onKeyDown}
          className="grid h-7 w-5 shrink-0 cursor-grab touch-none place-items-center rounded-xs text-fg-4 hover:text-fg-2 focus-ring active:cursor-grabbing"
        >
          <Icon name="grip" size={14} />
        </button>
        <span className="flex-1 text-xs font-medium text-fg tabular">{name}</span>
        <IconButton
          icon="trash"
          size="sm"
          variant="danger"
          label={`Remove ${name}`}
          onClick={onRemove}
        />
      </div>
      <div className="grid gap-x-4 gap-y-3 p-3 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="flex min-w-0 flex-col gap-3">
          <Field label="Prompt">
            <TextArea
              value={x.prompt}
              rows={2}
              maxRows={6}
              resizable={false}
              maxLength={1000}
              aria-label={`${name}: prompt`}
              onChange={(e) => onChange({ prompt: e.target.value })}
            />
          </Field>
          <Field label="Negative prompt">
            <TextField
              size="sm"
              value={x.negative ?? model.negative}
              maxLength={1000}
              aria-label={`${name}: negative prompt`}
              onChange={(e) => onChange({ negative: e.target.value })}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 content-start gap-x-3 gap-y-3 sm:grid-cols-3 lg:grid-cols-2">
          {field("width", "Width", { min: 256, max: 4096, step: 64, unit: "px" })}
          {field("height", "Height", { min: 256, max: 4096, step: 64, unit: "px" })}
          {field("steps", "Steps", { min: 1, max: 150 })}
          {field("guidance", "Guidance", { min: 0, max: 30, step: 0.5 })}
          {field("strength", "LoRA strength", { min: -4, max: 4, step: 0.05 })}
          {field("seed", "Seed", { min: 0, max: 2 ** 31 - 1 })}
        </div>
      </div>
    </li>
  );
}

/** A small label over its control. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-2xs text-fg-3">{label}</span>
      {children}
    </div>
  );
}
