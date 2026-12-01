/**
 * How a job's samples are made, the Results tab's Sample settings (ADR-0024 §5): when (every so
 * many epochs, steps, minutes or hours, after skipping the first few) and the format for all of
 * them, then the samples, each with its own prompt, negative prompt, size, steps, guidance and
 * seed (OneTrainer's SampleConfig). None by default, and then the run never stops to sample. A new
 * sample copies the last one; the first takes the LoRA type's first prompt and the model's values.
 * Dragged by their handle into another order. Drafts and saving from `useSettingRows`.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { DRAG_LIFT, moveItem, type Sortable, useSortableRow } from "@client/lib/sortable";
import {
  Button,
  IconButton,
  NumberField,
  SectionTitle,
  Select,
  TextArea,
  TextField,
} from "@client/ui";
import type {
  EveryUnit,
  SAMPLE_FORMATS,
  SampleSpec,
  TrainingConcept,
  TrainingJob,
  TrainingPreset,
} from "@shared/training";
import type { ReactNode } from "react";
import { EVERY_LABELS, options, useSettingRows } from "./jobSettingRows";

const FORMAT_LABELS: Record<(typeof SAMPLE_FORMATS)[number], string> = {
  JPG: "JPEG",
  PNG: "PNG",
};

/** `JobSettings.samples`' limit. */
const MAX_SAMPLES = 20;

/** What a sample's unset values come to. */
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
  const r = useSettingRows(job, preset);
  const { draft, set, picked, reset, modelValue } = r;
  const samples = draft.samples;
  const model: SampleValues = {
    prompt: concept?.samplePrompts[0] ?? "",
    negative: "",
    width: draft.resolution,
    height: draft.resolution,
    seed: 42,
    steps: preset?.sample.steps ?? 20,
    guidance: preset?.sample.guidance ?? 7,
  };
  const setSamples = (next: SampleSpec[]) => set({ samples: next });
  const sortable = useSortableRow(samples.length, (from, to) =>
    setSamples(moveItem(samples, from, to)),
  );
  const add = () => {
    const last = samples.at(-1);
    setSamples([...samples, { ...(last ?? model), id: crypto.randomUUID().slice(0, 8) }]);
  };

  const unit = draft.sampleEveryUnit;
  const skipFirst = modelValue("sample_skip_first", 0);
  const format = modelValue<(typeof SAMPLE_FORMATS)[number]>("sample_image_format", "JPG");

  return (
    // Locked while the job runs or once it's done; the reason shows on hover.
    <fieldset
      disabled={!!r.lock}
      title={r.lock ?? undefined}
      className="flex min-w-0 flex-col gap-4 disabled:opacity-60"
    >
      <section className="flex flex-col gap-2">
        <SectionTitle icon="settings">Sampling</SectionTitle>
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3">
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-3">
            <Field
              label="Every"
              tip="Makes the samples every this many epochs, steps, minutes or hours."
              className="col-span-2 md:col-span-1"
            >
              <span className="flex gap-1">
                {unit !== "NEVER" ? (
                  <NumberField
                    label="Sample every"
                    value={draft.sampleEvery}
                    min={1}
                    max={100_000}
                    size="sm"
                    className="min-w-0 flex-1"
                    onChange={(v) => set({ sampleEvery: v })}
                  />
                ) : null}
                <Select<EveryUnit>
                  size="sm"
                  label="Sample every: unit"
                  value={unit}
                  options={options(EVERY_LABELS)}
                  onChange={(u) => u !== unit && set({ sampleEveryUnit: u })}
                  className="w-24"
                />
              </span>
            </Field>
            <Field
              label="Skip first"
              tip="No samples for this many of them."
              reset={reset("sampleSkipFirst", String(skipFirst), skipFirst)}
            >
              <NumberField
                label="Skip first"
                value={draft.sampleSkipFirst ?? skipFirst}
                min={0}
                max={100_000}
                size="sm"
                className="w-full"
                onChange={(v) => set({ sampleSkipFirst: picked("sampleSkipFirst", v, skipFirst) })}
              />
            </Field>
            <Field
              label="Format"
              tip="The sample pictures' file format."
              reset={reset("sampleFormat", FORMAT_LABELS[format], format)}
            >
              <Select
                size="sm"
                label="Format"
                value={draft.sampleFormat ?? format}
                options={options(FORMAT_LABELS)}
                onChange={(v) => set({ sampleFormat: picked("sampleFormat", v, format) })}
                className="w-full"
              />
            </Field>
          </div>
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

/** A small label (and the button that hands it back to the model) over its control. */
function Field({
  label,
  tip,
  note,
  reset,
  className,
  children,
}: {
  label: string;
  tip?: string;
  note?: string | null;
  reset?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)} title={tip}>
      <span className="flex h-4 items-center gap-1.5 text-2xs text-fg-3">
        {label}
        {note ? <span className="text-fg-4 tabular">{note}</span> : null}
        {reset ? <span className="ml-auto">{reset}</span> : null}
      </span>
      {children}
    </div>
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
    k: "width" | "height" | "steps" | "guidance" | "seed",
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
        "flex gap-2 rounded-lg border border-line bg-surface p-2 transition-[box-shadow] duration-150",
        sortable.dragging && DRAG_LIFT,
      )}
    >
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
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex h-7 items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg-2 tabular">{name}</span>
          <IconButton
            icon="trash"
            size="xs"
            variant="danger"
            label={`Remove ${name}`}
            onClick={onRemove}
          />
        </div>
        <TextArea
          value={x.prompt}
          rows={2}
          maxRows={6}
          resizable={false}
          maxLength={1000}
          placeholder="Prompt"
          aria-label={`${name}: prompt`}
          onChange={(e) => onChange({ prompt: e.target.value })}
        />
        <TextField
          size="sm"
          value={x.negative ?? model.negative}
          maxLength={1000}
          placeholder="Negative prompt"
          aria-label={`${name}: negative prompt`}
          onChange={(e) => onChange({ negative: e.target.value })}
        />
        <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-3 md:grid-cols-5">
          {field("width", "Width", { min: 256, max: 4096, step: 64, unit: "px" })}
          {field("height", "Height", { min: 256, max: 4096, step: 64, unit: "px" })}
          {field("steps", "Steps", { min: 1, max: 150 })}
          {field("guidance", "Guidance", { min: 0, max: 30, step: 0.5 })}
          {field("seed", "Seed", { min: 0, max: 2 ** 31 - 1 })}
        </div>
      </div>
    </li>
  );
}
