/**
 * A job's training settings on its dashboard (ADR-0023 → Update (16)): OneTrainer's Training tab
 * limited to what the pinned ai-toolkit takes (`JobSettings`, `settingsConfig` on the server), in
 * cards of rows like a dataset's settings. A setting left to the model shows what the model's
 * config comes to (`processDefaults`: ai-toolkit's base, the preset's and its tier's), and a set one
 * has a button that hands it back. Changes save a moment later. Locked while the job runs or waits
 * and once it's done; a job that has trained keeps its LoRA's type, rank and alpha (its checkpoints).
 * Epochs is another way to set the steps: from the images an epoch goes through. Save every and
 * Sample every count steps or epochs (`everySteps`: the config gets steps). How samples are made
 * (`part: "samples"`) shows on the Results tab instead.
 */
import { api } from "@client/lib/api";
import { IconButton, NumberField, Select, Switch, TextArea, TextField, toast } from "@client/ui";
import { configValue, processDefaults } from "@shared/aitk";
import {
  type EveryUnit,
  everySteps,
  imagesPerStep,
  JobSettings,
  type LOSS_TYPES,
  type LR_SCHEDULERS,
  type NETWORK_TYPES,
  type OPTIMIZERS,
  type SAVE_DTYPES,
  type TIMESTEP_BIASES,
  type TIMESTEP_TYPES,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
  trainSteps,
} from "@shared/training";
import { type ReactNode, useRef, useState } from "react";
import { Row, Section } from "./DatasetSettings";
import { epochImages, epochsLabel } from "./jobFacts";

type Key = keyof JobSettings;
type KeysOf<T> = { [K in Key]: JobSettings[K] extends T ? K : never }[Key];

const OPTIMIZER_LABELS: Record<(typeof OPTIMIZERS)[number], string> = {
  adamw8bit: "AdamW 8-bit",
  adamw: "AdamW",
  adam: "Adam",
  adafactor: "Adafactor",
  prodigy: "Prodigy",
  prodigy8bit: "Prodigy 8-bit",
  automagic: "Automagic",
};
const SCHEDULER_LABELS: Record<(typeof LR_SCHEDULERS)[number], string> = {
  constant: "Constant",
  constant_with_warmup: "Constant, warmup",
  cosine: "Cosine",
  linear: "Linear",
};
const NETWORK_LABELS: Record<(typeof NETWORK_TYPES)[number], string> = {
  lora: "LoRA",
  lokr: "LoKr",
};
const TIMESTEP_LABELS: Record<(typeof TIMESTEP_TYPES)[number], string> = {
  sigmoid: "Sigmoid",
  linear: "Linear",
  shift: "Shift",
  weighted: "Weighted",
};
const BIAS_LABELS: Record<(typeof TIMESTEP_BIASES)[number], string> = {
  balanced: "Balanced",
  content: "High noise",
  style: "Low noise",
};
const LOSS_LABELS: Record<(typeof LOSS_TYPES)[number], string> = {
  mse: "Mean squared",
  mae: "Mean absolute",
  wavelet: "Wavelet",
  stepped: "Stepped recovery",
};
const DTYPE_LABELS: Record<(typeof SAVE_DTYPES)[number], string> = {
  bf16: "BF16",
  fp16: "FP16",
  fp32: "FP32",
};
const LOKR_FACTORS = [-1, 4, 8, 16, 32];
const EVERY_OPTIONS: { value: EveryUnit; label: string }[] = [
  { value: "steps", label: "Steps" },
  { value: "epochs", label: "Epochs" },
];

/** The settings that can be left to the model (null). */
const OPTIONAL = new Set(
  (Object.keys(JobSettings.shape) as Key[]).filter(
    (k) => JobSettings.shape[k].safeParse(null).success,
  ),
);

const options = <T extends string>(labels: Record<T, string>) =>
  (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));

export function JobSettingsForm({
  job,
  preset,
  concept,
  part = "training",
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
  /** The training settings (the Training tab), or how samples are made (the Results tab). */
  part?: "training" | "samples";
}) {
  const { status } = job.job;
  const [draft, setDraft] = useState(job.job.settings);
  const [prompts, setPrompts] = useState(job.job.settings.samplePrompts.join("\n"));
  const timer = useRef<number | undefined>(undefined);
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  const lock =
    status === "running" || status === "queued"
      ? "Stop the job to change its settings."
      : status === "done"
        ? "This job is done. Clone it to train again with other settings."
        : null;
  // Its checkpoints resume only into the same network.
  const shapeLock = job.job.startedAt
    ? "Fixed once the job has trained: clone it for another type, rank or alpha."
    : null;

  const set = (patch: Partial<JobSettings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      chain.current = chain.current
        .then(() => api.setJobSettings(job.name, next))
        .catch((e: Error) => {
          toast(e.message, "error");
          setDraft(job.job.settings);
        });
    }, 400);
  };

  // What a setting left to the model comes to.
  const model = preset
    ? processDefaults(preset, job.job.tier, job.job.baseModel.kind === "local", job.job.concept)
    : {};
  const modelValue = <T,>(at: string, fallback: T): T => (configValue(model, at) as T) ?? fallback;
  const ddpm = configValue(model, "train.noise_scheduler") === "ddpm";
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
    },
  ): ReactNode => {
    const scale = o.scale ?? 1;
    const value = draft[k] ?? o.fallback;
    return (
      <Row key={k} label={label} tip={o.disabled && shapeLock ? shapeLock : tip} note={o.note}>
        <span className="flex items-center gap-1">
          {reset(k, `${o.fallback * scale}${o.unit ? ` ${o.unit}` : ""}`)}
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

  const toggle = (k: KeysOf<boolean | null>, label: string, tip: string, fallback: boolean) => {
    const on = draft[k] ?? fallback;
    return (
      <Row key={k} label={label} tip={tip} active={on}>
        <span className="flex items-center gap-1">
          {reset(k, fallback ? "on" : "off")}
          <Switch checked={on} onCheckedChange={(v) => set({ [k]: v })} label={label} size="sm" />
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
    const convert = (to: EveryUnit) =>
      to === "steps"
        ? everySteps(value, unit, seen, draft)
        : seen
          ? Math.max(1, Math.round((value * imagesPerStep(draft)) / seen))
          : 1;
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

  const optimizer = draft.optimizer ?? modelValue("train.optimizer", "adamw8bit");
  const scheduler = draft.lrScheduler ?? "constant";
  const ema = draft.ema ?? modelValue("train.ema_config.use_ema", false);
  const dop = draft.dop ?? modelValue("train.diff_output_preservation", false);
  const perStep = imagesPerStep(draft);
  const byEpochs = draft.epochs !== null;
  const epochs = seen ? (draft.steps * perStep) / seen : null;

  if (part === "samples")
    return (
      <fieldset
        disabled={!!lock}
        title={lock ?? undefined}
        className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
      >
        {lock ? <p className="text-xs text-fg-3">{lock}</p> : null}
        <Section title="Samples" icon="image">
          {every(
            "sampleEvery",
            "sampleEveryUnit",
            "Every",
            "Pictures from the sample prompts every this many steps or epochs.",
          )}
          {num("sampleSteps", "Sample steps", "Steps each sample picture takes.", {
            fallback: modelValue("sample.sample_steps", 30),
            min: 1,
            max: 150,
          })}
          {num("guidanceScale", "Guidance", "How closely the samples follow their prompt (CFG).", {
            fallback: modelValue("sample.guidance_scale", 4),
            min: 0,
            max: 30,
            step: 0.5,
          })}
          {num("sampleSeed", "Seed", "The samples' seed, so they compare from save to save.", {
            fallback: modelValue("sample.seed", 42),
            min: 0,
            max: 2 ** 31 - 1,
          })}
          {toggle(
            "walkSeed",
            "Next seed per prompt",
            "Each prompt takes the next seed instead of the same one.",
            modelValue("sample.walk_seed", true),
          )}
          {toggle(
            "skipFirstSample",
            "Skip the first samples",
            "No samples before training starts.",
            modelValue("train.skip_first_sample", false),
          )}
          <Row label="Negative prompt" tip="For every sample picture.">
            <TextField
              size="sm"
              value={draft.negativePrompt ?? modelValue("sample.neg", "")}
              onChange={(e) => set({ negativePrompt: e.target.value })}
              placeholder="None"
              aria-label="Negative prompt"
              className="w-44"
            />
          </Row>
          <div
            className="flex flex-col gap-1.5 px-3 py-2"
            title="One prompt a line; no prompts, no samples."
          >
            <span className="text-xs text-fg-2">Prompts</span>
            <TextArea
              value={prompts}
              rows={3}
              resizable={false}
              placeholder="One prompt a line; none turns sampling off"
              aria-label="Sample prompts"
              onChange={(e) => {
                setPrompts(e.target.value);
                set({
                  samplePrompts: e.target.value
                    .split("\n")
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .slice(0, 20),
                });
              }}
            />
          </div>
        </Section>
      </fieldset>
    );

  return (
    // A disabled fieldset turns off every control in it.
    <fieldset
      disabled={!!lock}
      title={lock ?? undefined}
      className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
    >
      {lock ? <p className="text-xs text-fg-3">{lock}</p> : null}
      <div className="grid grid-cols-2 items-start gap-x-4 gap-y-5 max-xl:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-5">
          <Section title="Steps" icon="steps">
            <Row
              label="Train for"
              tip="Steps: how many times the LoRA is updated. Epochs: how many times every image, with its repeats, is seen; they become steps from the datasets on each start."
              note={
                byEpochs
                  ? seen
                    ? `${trainSteps(draft, seen).toLocaleString()} steps`
                    : "No images yet"
                  : epochs
                    ? epochsLabel(epochs)
                    : null
              }
            >
              <span className="flex items-center gap-1">
                <NumberField
                  label="Train for"
                  value={byEpochs ? (draft.epochs ?? 1) : draft.steps}
                  min={1}
                  max={byEpochs ? 10_000 : 200_000}
                  step={byEpochs ? 1 : 50}
                  size="sm"
                  className="w-24"
                  onChange={(v) => set(byEpochs ? { epochs: v } : { steps: v })}
                />
                <Select<EveryUnit>
                  size="sm"
                  label="Train for: steps or epochs"
                  value={byEpochs ? "epochs" : "steps"}
                  options={EVERY_OPTIONS}
                  onChange={(u) =>
                    // Switching keeps about the same length.
                    u === "epochs"
                      ? !byEpochs &&
                        set({
                          epochs: seen
                            ? Math.max(1, Math.round((draft.steps * perStep) / seen))
                            : 10,
                        })
                      : byEpochs && set({ steps: trainSteps(draft, seen), epochs: null })
                  }
                  className="w-24"
                />
              </span>
            </Row>
            {num(
              "batchSize",
              "Batch size",
              "Images each step trains on at once. More needs more GPU memory.",
              {
                fallback: draft.batchSize,
                min: 1,
                max: 64,
              },
            )}
            {num(
              "gradientAccumulation",
              "Accumulation",
              "Batches added up before each update: a bigger batch without the memory. A step takes batch size × this many images.",
              { fallback: modelValue("train.gradient_accumulation", 1), min: 1, max: 64 },
            )}
            {num(
              "resolution",
              "Resolution",
              "The size images train at, unless a dataset has its own.",
              {
                fallback: draft.resolution,
                min: 256,
                max: 2048,
                step: 64,
                unit: "px",
              },
            )}
          </Section>

          <Section title="Learning rate" icon="chart">
            {choice(
              "optimizer",
              "Optimizer",
              "How each update follows the loss. Prodigy finds its own rate.",
              OPTIMIZER_LABELS,
              modelValue("train.optimizer", "adamw8bit"),
            )}
            {num("lr", "Learning rate", "How big each update is.", {
              fallback: draft.lr,
              min: 0.000001,
              max: 1,
              step: 0.000001,
              width: "w-32",
              note: optimizer.startsWith("prodigy")
                ? "Prodigy finds its own; under 0.1 counts as 1"
                : null,
            })}
            {num("weightDecay", "Weight decay", "Pulls weights toward zero a little each update.", {
              fallback: modelValue("train.optimizer_params.weight_decay", 0.0001),
              min: 0,
              max: 1,
              step: 0.0001,
            })}
            {choice(
              "lrScheduler",
              "Schedule",
              "How the rate changes over the run. Cosine and linear end at the last rate below.",
              SCHEDULER_LABELS,
              "constant",
            )}
            {scheduler === "constant_with_warmup"
              ? num("warmupSteps", "Warmup", "Steps the rate takes to climb to its full value.", {
                  fallback: 100,
                  min: 0,
                  max: 100_000,
                  step: 10,
                  unit: "steps",
                })
              : null}
            {scheduler === "cosine" || scheduler === "linear"
              ? num("lrMinFactor", "Last rate", "Where the rate ends, as a share of the first.", {
                  fallback: 0,
                  min: 0,
                  max: 100,
                  scale: 100,
                  unit: "%",
                })
              : null}
            {num(
              "maxGradNorm",
              "Clip gradients",
              "The largest an update may be (its gradient norm). Keeps a bad batch from throwing the LoRA off.",
              { fallback: modelValue("train.max_grad_norm", 1), min: 0.01, max: 100, step: 0.01 },
            )}
          </Section>

          <Section title="LoRA" icon="layers">
            {choice(
              "networkType",
              "Type",
              "LoRA, or LoKr (a smaller file for the same detail).",
              NETWORK_LABELS,
              modelValue("network.type", "lora"),
              { disabled: !!shapeLock },
            )}
            {(draft.networkType ?? modelValue("network.type", "lora")) === "lokr" ? (
              <Row
                label="LoKr factor"
                tip={shapeLock ?? "How the LoKr splits its weights. Auto is ai-toolkit's pick."}
              >
                <Select<string>
                  size="sm"
                  label="LoKr factor"
                  value={String(draft.lokrFactor ?? modelValue("network.lokr_factor", -1))}
                  options={LOKR_FACTORS.map((f) => ({
                    value: String(f),
                    label: f === -1 ? "Auto" : String(f),
                  }))}
                  onChange={(v) => set({ lokrFactor: Number(v) })}
                  className="w-36"
                  disabled={!!shapeLock}
                />
              </Row>
            ) : (
              <>
                {num(
                  "rank",
                  "Rank",
                  "How much the LoRA can hold. More: a bigger file, more detail.",
                  {
                    fallback: draft.rank,
                    min: 1,
                    max: 256,
                    disabled: !!shapeLock,
                  },
                )}
                {num(
                  "alpha",
                  "Alpha",
                  "Scales the LoRA's updates; the same as the rank is usual.",
                  {
                    fallback: draft.alpha,
                    min: 1,
                    max: 256,
                    disabled: !!shapeLock,
                  },
                )}
              </>
            )}
            {num(
              "networkDropout",
              "Dropout",
              "Leaves out a share of the LoRA each step, against overtraining.",
              {
                fallback: modelValue("network.dropout", 0) ?? 0,
                min: 0,
                max: 50,
                scale: 100,
                unit: "%",
              },
            )}
          </Section>

          <Section title="Memory and EMA" icon="gauge">
            {toggle(
              "gradientCheckpointing",
              "Gradient checkpointing",
              "Less GPU memory for a little speed.",
              modelValue("train.gradient_checkpointing", true),
            )}
            {toggle(
              "ema",
              "EMA",
              "Keeps a moving average of the weights: smoother, less varied. For big datasets.",
              modelValue("train.ema_config.use_ema", false),
            )}
            {ema
              ? num(
                  "emaDecay",
                  "EMA decay",
                  "How slowly the average follows: 0.999 for small datasets, 0.9999 for big ones.",
                  {
                    fallback: modelValue("train.ema_config.ema_decay", 0.99),
                    min: 0.9,
                    max: 0.99999,
                    step: 0.0001,
                  },
                )
              : null}
          </Section>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Section title="Loss and noise" icon="wave">
            {choice(
              "timestepType",
              "Timesteps",
              "How the noise levels each step trains on are picked.",
              TIMESTEP_LABELS,
              modelValue("train.timestep_type", "sigmoid"),
            )}
            {choice(
              "timestepBias",
              "Timestep bias",
              "High noise leans on shapes and layout, low noise on fine detail and style. The concept picks one.",
              BIAS_LABELS,
              concept?.contentOrStyle ?? "balanced",
            )}
            {choice(
              "lossType",
              "Loss",
              "How far a prediction is from the picture.",
              LOSS_LABELS,
              modelValue("train.loss_type", "mse"),
            )}
            {ddpm
              ? num(
                  "minSnrGamma",
                  "Min-SNR gamma",
                  "Evens out how much each noise level counts. 5 is usual for SD 1.5 and SDXL; 0 is off.",
                  {
                    fallback: modelValue("train.min_snr_gamma", 0) ?? 0,
                    min: 0,
                    max: 20,
                    step: 0.5,
                  },
                )
              : null}
            {num(
              "noiseOffset",
              "Noise offset",
              "Helps the LoRA reach very dark and very bright pictures. Small values, like 0.05.",
              {
                fallback: modelValue("train.noise_offset", 0) ?? 0,
                min: 0,
                max: 1,
                step: 0.01,
              },
            )}
          </Section>

          <Section title="Saving" icon="save">
            {every(
              "saveEvery",
              "saveEveryUnit",
              "Save every",
              "A LoRA file every this many steps or epochs.",
            )}
            {num("maxSaves", "Keep", "How many of the newest step files to keep.", {
              fallback: modelValue("save.max_step_saves_to_keep", 4),
              min: 1,
              max: 1000,
              unit: "files",
            })}
            {choice(
              "saveDtype",
              "Precision",
              "The LoRA file's number format.",
              DTYPE_LABELS,
              modelValue("save.dtype", "bf16"),
            )}
          </Section>

          <Section title="Preservation" icon="lock">
            {toggle(
              "dop",
              "Keep the class",
              "Differential output preservation: also trains the prompt without the trigger word to stay as the model made it, so the LoRA changes only the trigger word.",
              dop,
            )}
            {dop ? (
              <>
                {num(
                  "dopMultiplier",
                  "Strength",
                  "How much keeping the class counts against learning.",
                  {
                    fallback: modelValue("train.diff_output_preservation_multiplier", 1),
                    min: 0,
                    max: 10,
                    step: 0.1,
                  },
                )}
                <Row
                  label="Class"
                  tip="What the trigger word is a kind of: woman, dog, style. It stands in for the trigger word."
                  note={job.job.triggerWord ? null : "Needs a trigger word"}
                >
                  <TextField
                    size="sm"
                    value={draft.dopClass ?? modelValue("train.diff_output_preservation_class", "")}
                    onChange={(e) => set({ dopClass: e.target.value })}
                    placeholder="person"
                    aria-label="Class"
                    className="w-36"
                  />
                </Row>
              </>
            ) : null}
          </Section>
        </div>
      </div>
      {shapeLock && !lock ? <p className="text-2xs text-fg-4">{shapeLock}</p> : null}
    </fieldset>
  );
}
