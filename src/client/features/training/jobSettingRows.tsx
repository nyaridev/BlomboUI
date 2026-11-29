/**
 * The job settings forms' rows (JobSettingsForm, JobSampleSettings): the draft and its saving,
 * the locks, what a setting left to the model comes to (`processDefaults`: ai-toolkit's base, the
 * preset's and its tier's), what the model takes (`modelFacts`), and one helper per kind of row.
 * A set setting has a button that hands it back to the model. Changes save a moment later.
 */
import { api } from "@client/lib/api";
import { formatPlain } from "@client/lib/number";
import { IconButton, NumberField, Select, Switch, TextArea, toast } from "@client/ui";
import { configValue, modelFacts, processDefaults } from "@shared/aitk";
import {
  type EveryUnit,
  everySteps,
  imagesPerStep,
  JobSettings,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { type ReactNode, useRef, useState } from "react";
import { Row } from "./DatasetSettings";
import { epochImages } from "./jobFacts";

export type Key = keyof JobSettings;
type KeysOf<T> = { [K in Key]: JobSettings[K] extends T ? K : never }[Key];

export const EVERY_OPTIONS: { value: EveryUnit; label: string }[] = [
  { value: "steps", label: "Steps" },
  { value: "epochs", label: "Epochs" },
];

/** The settings that can be left to the model (null). */
const OPTIONAL = new Set(
  (Object.keys(JobSettings.shape) as Key[]).filter(
    (k) => JobSettings.shape[k].safeParse(null).success,
  ),
);

/** Save every / Sample every's number in the other unit, for about the same interval. */
export function convertEvery(
  value: number,
  unit: EveryUnit,
  to: EveryUnit,
  seen: number,
  s: Pick<JobSettings, "batchSize" | "gradientAccumulation">,
): number {
  if (to === "steps") return everySteps(value, unit, seen, s);
  return seen ? Math.max(1, Math.round((value * imagesPerStep(s)) / seen)) : 1;
}

export const options = <T extends string>(labels: Record<T, string>) =>
  (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));

/**
 * Each job's settings saves, one after another, a change saved a moment after the last one. Both
 * forms that edit a job's settings use it, so `flushSaves` can send what's waiting before
 * something replaces the settings (another model, a preset): a late save would put them back.
 */
const saves = new Map<
  string,
  { chain: Promise<unknown>; timer?: number; pending: (() => void) | null }
>();

function queueSave(job: string, save: () => Promise<void>): void {
  const q = saves.get(job) ?? { chain: Promise.resolve(), pending: null };
  saves.set(job, q);
  window.clearTimeout(q.timer);
  q.pending = () => {
    q.pending = null;
    q.chain = q.chain.then(save);
  };
  q.timer = window.setTimeout(() => q.pending?.(), 400);
}

/** Send the job's waiting settings save now; resolves once every save so far is done. */
export function flushSaves(job: string): Promise<unknown> {
  const q = saves.get(job);
  if (!q) return Promise.resolve();
  window.clearTimeout(q.timer);
  q.pending?.();
  return q.chain;
}

export function useSettingRows(
  job: TrainingJob,
  preset: TrainingPreset | undefined,
  concept: TrainingConcept | undefined,
) {
  const { status } = job.job;
  const [draft, setDraft] = useState(job.job.settings);

  const lock =
    status === "running" || status === "queued"
      ? "Stop the job to change its settings."
      : status === "done"
        ? "This job is done. Clone it to train again with other settings."
        : null;
  // Its checkpoints resume only into the same network.
  const shapeLock = job.job.startedAt
    ? "Fixed once the job has trained: clone it to change the LoRA's shape."
    : null;

  const set = (patch: Partial<JobSettings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    queueSave(job.name, async () => {
      try {
        await api.setJobSettings(job.name, next);
      } catch (e) {
        toast((e as Error).message, "error");
        setDraft(job.job.settings);
      }
    });
  };

  // What a setting left to the model comes to.
  const model = preset
    ? processDefaults(preset, job.job.tier, job.job.baseModel.kind === "local", job.job.concept)
    : {};
  const modelValue = <T,>(at: string, fallback: T): T => (configValue(model, at) as T) ?? fallback;
  const facts = modelFacts(model);
  const seen = epochImages(job, concept?.flipX);

  /** A reset button for a setting that's set: back to the model's. */
  const reset = (k: Key, shown: string) =>
    !OPTIONAL.has(k) || draft[k] === null ? null : (
      <IconButton
        icon="undo"
        size="xs"
        label={`Use the model's (${shown})`}
        onClick={() => set({ [k]: null } as Partial<JobSettings>)}
      />
    );

  const num = (
    k: KeysOf<number | null>,
    label: string,
    tip: string,
    o: {
      fallback: number;
      min: number;
      max: number;
      step?: number;
      unit?: string;
      scale?: number;
      note?: string | null;
      disabled?: boolean;
      width?: string;
      /** A rate: shown and typed as "2e-4". */
      exp?: boolean;
      /** Why it's disabled, on hover (else the shape lock's reason). */
      why?: string;
    },
  ): ReactNode => {
    const scale = o.scale ?? 1;
    const value = draft[k] ?? o.fallback;
    const fallback = o.exp ? formatPlain(o.fallback * scale) : `${o.fallback * scale}`;
    return (
      <Row
        key={k}
        label={label}
        tip={o.disabled ? (o.why ?? shapeLock ?? tip) : tip}
        note={o.note}
        dim={o.disabled}
      >
        <span className="flex items-center gap-1">
          {reset(k, `${fallback}${o.unit ? ` ${o.unit}` : ""}`)}
          <NumberField
            label={label}
            value={Number((value * scale).toFixed(6))}
            min={o.min}
            max={o.max}
            step={o.step ?? 1}
            unit={o.unit}
            size="sm"
            className={o.width ?? "w-28"}
            disabled={o.disabled}
            exp={o.exp}
            onChange={(v) => set({ [k]: v / scale })}
          />
        </span>
      </Row>
    );
  };

  const choice = <T extends string>(
    k: KeysOf<string | null>,
    label: string,
    tip: string,
    labels: Record<T, string>,
    fallback: T,
    o: { disabled?: boolean; note?: string | null } = {},
  ): ReactNode => (
    <Row key={k} label={label} tip={o.disabled && shapeLock ? shapeLock : tip} note={o.note}>
      <span className="flex items-center gap-1">
        {reset(k, labels[fallback] ?? fallback)}
        <Select<T>
          size="sm"
          label={label}
          value={(draft[k] as T | null) ?? fallback}
          options={options(labels)}
          onChange={(v) => set({ [k]: v })}
          className="w-36"
          disabled={o.disabled}
        />
      </span>
    </Row>
  );

  const toggle = (
    k: KeysOf<boolean | null>,
    label: string,
    tip: string,
    fallback: boolean,
    o: { disabled?: boolean; patch?: (on: boolean) => Partial<JobSettings> } = {},
  ) => {
    const on = draft[k] ?? fallback;
    return (
      <Row key={k} label={label} tip={o.disabled && shapeLock ? shapeLock : tip} active={on}>
        <span className="flex items-center gap-1">
          {reset(k, fallback ? "on" : "off")}
          <Switch
            checked={on}
            onCheckedChange={(v) => set({ [k]: v, ...o.patch?.(v) })}
            label={label}
            size="sm"
            disabled={o.disabled}
          />
        </span>
      </Row>
    );
  };

  /** A list of words, one a line (layer filters); empty is the model's. */
  const lines = (
    k: "onlyLayers" | "ignoreLayers",
    label: string,
    tip: string,
    fallback: string[],
    o: { disabled?: boolean } = {},
  ) => (
    <fieldset
      key={k}
      disabled={o.disabled}
      className="flex min-w-0 flex-col gap-1.5 px-3 py-2 disabled:opacity-50"
      title={o.disabled && shapeLock ? shapeLock : tip}
    >
      <span className="flex items-center justify-between gap-2 text-xs text-fg-2">
        {label}
        {reset(k, fallback.length ? fallback.join(", ") : "none")}
      </span>
      <ListArea
        value={draft[k] ?? fallback}
        label={label}
        disabled={o.disabled}
        onChange={(list) => set({ [k]: list.length ? list : null })}
      />
    </fieldset>
  );

  /** A number that's off until switched on (a seed, a cap): null is off. */
  const maybe = (
    k: "maxLoss",
    label: string,
    tip: string,
    o: { start: number; min: number; max: number; step?: number },
  ) => {
    const value = draft[k];
    return (
      <Row key={k} label={label} tip={tip} active={value !== null}>
        <span className="flex items-center gap-2">
          {value !== null ? (
            <NumberField
              label={label}
              value={value}
              min={o.min}
              max={o.max}
              step={o.step ?? 1}
              size="sm"
              className="w-28"
              onChange={(v) => set({ [k]: v })}
            />
          ) : null}
          <Switch
            checked={value !== null}
            onCheckedChange={(on) => set({ [k]: on ? o.start : null })}
            label={label}
            size="sm"
          />
        </span>
      </Row>
    );
  };

  /** Save every / Sample every: a number and what it counts; epochs show the steps they come to. */
  const every = (
    k: "saveEvery" | "sampleEvery",
    unitKey: "saveEveryUnit" | "sampleEveryUnit",
    label: string,
    tip: string,
  ): ReactNode => {
    const unit = draft[unitKey];
    const value = draft[k];
    // Switching keeps about the same interval.
    const convert = (to: EveryUnit) => convertEvery(value, unit, to, seen, draft);
    return (
      <Row
        key={k}
        label={label}
        tip={tip}
        note={
          unit === "epochs"
            ? seen
              ? `${everySteps(value, unit, seen, draft).toLocaleString()} steps`
              : "No images yet"
            : null
        }
      >
        <span className="flex items-center gap-1">
          <NumberField
            label={label}
            value={value}
            min={1}
            max={unit === "epochs" ? 10_000 : 200_000}
            step={unit === "epochs" ? 1 : 50}
            size="sm"
            className="w-24"
            onChange={(v) => set({ [k]: v })}
          />
          <Select<EveryUnit>
            size="sm"
            label={`${label}: steps or epochs`}
            value={unit}
            options={EVERY_OPTIONS}
            onChange={(u) => u !== unit && set({ [unitKey]: u, [k]: convert(u) })}
            className="w-24"
          />
        </span>
      </Row>
    );
  };

  return {
    draft,
    set,
    lock,
    shapeLock,
    modelValue,
    facts,
    seen,
    reset,
    num,
    choice,
    toggle,
    lines,
    maybe,
    every,
  };
}

/** One entry a line, kept as typed (a new line stays) while the list goes out. */
function ListArea({
  value,
  label,
  disabled,
  onChange,
}: {
  value: string[];
  label: string;
  disabled?: boolean;
  onChange: (list: string[]) => void;
}) {
  const [text, setText] = useState(value.join("\n"));
  // The list this box last sent: one that differs came from outside (a reset), so it shows that.
  const sent = useRef(JSON.stringify(value));
  if (JSON.stringify(value) !== sent.current) {
    sent.current = JSON.stringify(value);
    setText(value.join("\n"));
  }
  return (
    <TextArea
      value={text}
      rows={2}
      resizable={false}
      placeholder="One a line"
      aria-label={label}
      disabled={disabled}
      onChange={(e) => {
        const list = e.target.value
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 50);
        setText(e.target.value);
        sent.current = JSON.stringify(list);
        onChange(list);
      }}
    />
  );
}

export type SettingRows = ReturnType<typeof useSettingRows>;

/** A form's frame: a disabled fieldset turns off every control in it. */
export function SettingsFieldset({ lock, children }: { lock: string | null; children: ReactNode }) {
  return (
    <fieldset
      disabled={!!lock}
      title={lock ?? undefined}
      className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
    >
      {children}
    </fieldset>
  );
}
