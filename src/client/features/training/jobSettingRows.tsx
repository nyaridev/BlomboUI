/**
 * The job settings forms' rows (JobSettingsForm, JobSampleSettings): the draft (jobDrafts.ts: the
 * edit not saved yet, shared by both forms, else the job's settings as they come in), the locks,
 * what a setting left to the model comes to (`processDefaults`: OneTrainer's defaults, the
 * preset's, its LoRA type's and its tier's; an optimizer's from OneTrainer's own per-optimizer
 * defaults), what the model takes (`modelFacts`), and one helper per kind of row. A set setting
 * has a button that hands it back to the model. Changes save a moment later.
 */
import { api } from "@client/lib/api";
import { takeSavedJob } from "@client/lib/live";
import { formatPlain } from "@client/lib/number";
import { useTrainingOverview } from "@client/lib/queries";
import { IconButton, NumberField, Select, Switch, TextField, toast } from "@client/ui";
import { configValue, modelFacts, processDefaults } from "@shared/onetrainer";
import {
  type EveryUnit,
  JobSettings,
  sameSetting,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import type { ReactNode } from "react";
import { Row } from "./DatasetSettings";
import { editSettings, useJobDrafts } from "./jobDrafts";
import { epochImages } from "./jobFacts";

export type Key = keyof JobSettings;
type KeysOf<T> = { [K in Key]: JobSettings[K] extends T ? K : never }[Key];

export const EVERY_LABELS: Record<EveryUnit, string> = {
  EPOCH: "Epochs",
  STEP: "Steps",
  MINUTE: "Minutes",
  HOUR: "Hours",
  NEVER: "Never",
};

/** The settings that can be left to the model (null). */
const OPTIONAL = new Set(
  (Object.keys(JobSettings.shape) as Key[]).filter(
    (k) => JobSettings.shape[k].safeParse(null).success,
  ),
);

/**
 * Whether settings differ from the model's values they'd go back to (unset counts as the model's).
 * A reset shows only then: one that changes nothing on screen looks broken.
 */
export const differsFromModel = (values: unknown[], models: unknown[]): boolean =>
  values.some((v, i) => !sameSetting(v ?? models[i], models[i]));

export const options = <T extends string>(labels: Record<T, string>) =>
  (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));

export function useSettingRows(job: TrainingJob, preset: TrainingPreset | undefined) {
  const { status } = job.job;
  const draft = useJobDrafts((s) => s.drafts[job.name]) ?? job.job.settings;
  const optimizers = useTrainingOverview().data?.optimizers ?? {};

  const lock =
    status === "running" || status === "queued"
      ? "Stop the job to change its settings."
      : status === "done"
        ? "This job is done. Clone it to train again with other settings."
        : null;
  // Its backups continue only into the same LoRA.
  const shapeLock = job.job.startedAt
    ? "Fixed once the job has trained: clone it to change the LoRA's shape."
    : null;

  const set = (patch: Partial<JobSettings>) =>
    editSettings(
      job.name,
      job.job.settings,
      patch,
      // The answer is the saved job: shown from it, not from a bus message still to come.
      (next) => api.setJobSettings(job.name, next).then(takeSavedJob),
      (e) => toast(e.message, "error"),
    );

  // What a setting left to the model comes to.
  const model = preset ? processDefaults(preset, job.job.tier, job.job.concept) : {};
  const optimizer = String(draft.optimizer ?? configValue(model, "optimizer.optimizer") ?? "ADAMW");
  const modelValue = <T,>(at: string, fallback: T): T => {
    const own = configValue(model, at);
    if (own !== undefined && own !== null) return own as T;
    // An optimizer's: OneTrainer's defaults for the one picked.
    const opt = at.startsWith("optimizer.") ? optimizers[optimizer]?.[at.slice(10)] : undefined;
    return (opt ?? fallback) as T;
  };
  const facts = modelFacts(preset?.modelType ?? "");
  const seen = epochImages(job);

  /** What a row saves: picking the model's own value leaves the setting to the model again. */
  const picked = <T,>(k: Key, value: T, fallback: T): T | null =>
    OPTIONAL.has(k) && value === fallback ? null : value;

  /** A reset button: the settings back to the model's (`shown`), unset. */
  const resetButton = (keys: Key[], shown: string) => (
    <IconButton
      icon="undo"
      size="xs"
      label={`Use the model's (${shown})`}
      onClick={() => set(Object.fromEntries(keys.map((k) => [k, null])) as Partial<JobSettings>)}
    />
  );

  /** A reset for a setting that isn't the model's `model` (what the row shows when it's unset). */
  const reset = (k: Key, shown: string, model: unknown) =>
    OPTIONAL.has(k) && differsFromModel([draft[k]], [model]) ? resetButton([k], shown) : null;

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
    const value = (draft[k] as number | null) ?? o.fallback;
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
          {reset(k, `${fallback}${o.unit ? ` ${o.unit}` : ""}`, o.fallback)}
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
            onChange={(v) => set({ [k]: picked(k, v / scale, o.fallback) })}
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
        {reset(k, labels[fallback] ?? fallback, fallback)}
        <Select<T>
          size="sm"
          label={label}
          value={(draft[k] as T | null) ?? fallback}
          options={options(labels)}
          onChange={(v) => set({ [k]: picked(k, v, fallback) })}
          className="w-40"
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
    o: { disabled?: boolean } = {},
  ) => {
    const on = (draft[k] as boolean | null) ?? fallback;
    return (
      <Row key={k} label={label} tip={o.disabled && shapeLock ? shapeLock : tip} active={on}>
        <span className="flex items-center gap-1">
          {reset(k, fallback ? "on" : "off", fallback)}
          <Switch
            checked={on}
            onCheckedChange={(v) => set({ [k]: picked(k, v, fallback) })}
            label={label}
            size="sm"
            disabled={o.disabled}
          />
        </span>
      </Row>
    );
  };

  /** A line of text (a layer filter); empty is the model's. */
  const text = (
    k: KeysOf<string | null>,
    label: string,
    tip: string,
    fallback: string,
    o: { disabled?: boolean; placeholder?: string } = {},
  ) => (
    <Row key={k} label={label} tip={o.disabled && shapeLock ? shapeLock : tip}>
      <span className="flex items-center gap-1">
        {reset(k, fallback || "every layer", fallback)}
        <TextField
          size="sm"
          mono
          value={(draft[k] as string | null) ?? fallback}
          placeholder={o.placeholder}
          aria-label={label}
          disabled={o.disabled}
          onChange={(e) => set({ [k]: picked(k, e.target.value.trim(), fallback) })}
          className="w-40"
        />
      </span>
    </Row>
  );

  /** Save every / Sample every / Backup every: a number and what it counts. */
  const every = (
    k: "saveEvery" | "sampleEvery" | "backupEvery",
    unitKey: "saveEveryUnit" | "sampleEveryUnit" | "backupEveryUnit",
    label: string,
    tip: string,
    fallback: { every: number; unit: EveryUnit },
  ): ReactNode => {
    const unit = (draft[unitKey] as EveryUnit | null) ?? fallback.unit;
    const value = (draft[k] as number | null) ?? fallback.every;
    return (
      <Row key={k} label={label} tip={tip}>
        <span className="flex items-center gap-1">
          {k === "backupEvery" &&
          differsFromModel([draft[k], draft[unitKey]], [fallback.every, fallback.unit])
            ? resetButton(
                [k, unitKey],
                `${fallback.every} ${EVERY_LABELS[fallback.unit].toLowerCase()}`,
              )
            : null}
          {unit !== "NEVER" ? (
            <NumberField
              label={label}
              value={value}
              min={1}
              max={100_000}
              size="sm"
              className="w-20"
              onChange={(v) => set({ [k]: v })}
            />
          ) : null}
          <Select<EveryUnit>
            size="sm"
            label={`${label}: unit`}
            value={unit}
            options={options(EVERY_LABELS)}
            onChange={(u) => u !== unit && set({ [unitKey]: u, [k]: value })}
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
    optimizer,
    facts,
    seen,
    picked,
    reset,
    num,
    choice,
    toggle,
    text,
    every,
  };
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
