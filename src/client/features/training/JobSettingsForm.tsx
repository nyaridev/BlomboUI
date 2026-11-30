/**
 * A job's training settings on its dashboard (ADR-0023 → Updates (16), (20)): OneTrainer's
 * Training tab limited to what the pinned ai-toolkit takes (`JobSettings`, `settingsConfig` on the
 * server), in cards of rows like a dataset's settings, each only for the models that take it
 * (`modelFacts`, as ai-toolkit's own form). Rows, locks and saving are `useSettingRows`. A job that
 * has trained keeps its LoRA's shape (`SHAPE_SETTINGS`: its checkpoints). Epochs is another way to
 * set the steps: from the images an epoch goes through. The settings most jobs change (how long,
 * batch, accumulation, resolution, optimizer, schedule, rate, seed, rank and alpha, saving and
 * its precision) and what trades memory for
 * speed (Performance) are always shown; the rest fold into Advanced settings, closed until opened
 * (`advancedOpen`). How samples are made is JobSampleSettings, on
 * the Results tab.
 */
import { Collapsible, NumberField, Select, TextField } from "@client/ui";
import {
  BETAS_OPTIMIZERS,
  checkLoraName,
  type EveryUnit,
  imagesPerStep,
  type LOSS_TYPES,
  type LR_SCHEDULERS,
  type NETWORK_TYPES,
  type Optimizer,
  QTYPES,
  type SAVE_DTYPES,
  type TEXT_ENCODER_MODES,
  type TIMESTEP_BIASES,
  type TIMESTEP_TYPES,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
  trainSteps,
  type WAN_STAGES,
} from "@shared/training";
import { type ReactNode, useEffect, useState } from "react";
import { Row, Section } from "./DatasetSettings";
import { epochsLabel } from "./jobFacts";
import { EVERY_OPTIONS, SettingsFieldset, useSettingRows } from "./jobSettingRows";
import { ModelField } from "./ModelPicker";
import { useTrainingUi } from "./state";

const OPTIMIZER_LABELS: Record<Optimizer, string> = {
  adamw8bit: "AdamW 8-bit",
  adamw: "AdamW",
  adam: "Adam",
  adam8bit: "Adam 8-bit",
  adamw8: "AdamW 8-bit (ai-toolkit)",
  adam8: "Adam 8-bit (ai-toolkit)",
  ademamix8bit: "AdEMAMix 8-bit",
  lion8bit: "Lion 8-bit",
  adafactor: "Adafactor",
  adagrad: "Adagrad",
  prodigy: "Prodigy",
  prodigy8bit: "Prodigy 8-bit",
  automagic: "Automagic",
  automagic2: "Automagic 2",
  automagic3: "Automagic 3",
  automagic4: "Automagic 4",
  adamconvrot: "Adam ConvRot",
};
const SCHEDULER_LABELS: Record<(typeof LR_SCHEDULERS)[number], string> = {
  constant: "Constant",
  constant_with_warmup: "Constant (Warmup)",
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
const TE_LABELS: Record<(typeof TEXT_ENCODER_MODES)[number], string> = {
  keep: "Keep loaded",
  cache: "Cache captions",
  unload: "Unload",
};
const STAGE_LABELS: Record<(typeof WAN_STAGES)[number], string> = {
  both: "Both",
  high: "High noise",
  low: "Low noise",
};
const LOKR_FACTORS = [-1, 4, 8, 16, 32];

/** ai-toolkit's names, and the model's own type when it isn't one of them (Wan's carries its adapter). */
function qtypeLabels(own: string): Record<string, string> {
  const labels: Record<string, string> = Object.fromEntries(QTYPES.map((q) => [q, q]));
  if (!(own in labels)) labels[own] = own.includes("|") ? `${own.split("|")[0]} + adapter` : own;
  return labels;
}

/**
 * The name a LoRA gets when it's saved to the LoRAs: typed freely, saved once it's a usable
 * pattern (`checkLoraName`); empty is the name it has in the job's folder.
 */
function LoraNameRow({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const [text, setText] = useState(value ?? "");
  // Another value from outside (a preset, another window), not what was just typed here.
  useEffect(() => setText((t) => (t.trim() === (value ?? "") ? t : (value ?? ""))), [value]);
  const error = text.trim() ? checkLoraName(text) : null;
  return (
    <>
      <Row
        label="File name"
        tip="The LoRA's file name when it's saved to your LoRAs. [name] is the job's name, [steps] and [epochs] where training was. Empty: its name in the job's folder."
      >
        <TextField
          size="sm"
          mono
          value={text}
          invalid={!!error}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            if (!next.trim()) onChange(null);
            else if (checkLoraName(next) === null) onChange(next.trim());
          }}
          // Left unusable, it goes back to the saved one: the job never took it.
          onBlur={() => error && setText(value ?? "")}
          placeholder="[name]_[steps]"
          aria-label="File name"
          className="w-56 max-lg:w-40"
        />
      </Row>
      {error ? <p className="px-3 pb-1.5 text-right text-2xs text-danger">{error}</p> : null}
    </>
  );
}

export function JobSettingsForm({
  job,
  preset,
  concept,
  model,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
  /** The Model card, first in the left column. */
  model?: ReactNode;
}) {
  const r = useSettingRows(job, preset, concept);
  const advanced = useTrainingUi((s) => s.advancedOpen);
  const setAdvanced = useTrainingUi((s) => s.setAdvancedOpen);
  const { draft, set, num, choice, toggle, lines, every, modelValue, facts, seen, shapeLock } = r;
  const optimizer = draft.optimizer ?? modelValue<Optimizer>("train.optimizer", "adamw8bit");
  const scheduler = draft.lrScheduler ?? "constant";
  const ema = draft.ema ?? modelValue("train.ema_config.use_ema", false);
  const dop = draft.dop ?? modelValue("train.diff_output_preservation", false);
  const bpp = draft.bpp ?? modelValue("train.blank_prompt_preservation", false);
  const networkType = draft.networkType ?? modelValue("network.type", "lora");
  const conv = draft.conv ?? modelValue<number | null>("network.conv", null) ?? 0;
  const quantize = draft.quantize ?? modelValue("model.quantize", false);
  const quantizeTe = draft.quantizeTe ?? modelValue("model.quantize_te", false);
  const modelQtype = modelValue("model.qtype", "qfloat8");
  const modelQtypeTe = modelValue("model.qtype_te", "qfloat8");
  const teMode = modelValue("train.cache_text_embeddings", false)
    ? "cache"
    : modelValue("train.unload_text_encoder", false)
      ? "unload"
      : "keep";
  const hasReg = job.parts.some((p) => p.settings.regularization);
  const perStep = imagesPerStep(draft);
  const byEpochs = draft.epochs !== null;
  const epochs = seen ? (draft.steps * perStep) / seen : null;
  const shaped = !!shapeLock;

  return (
    <SettingsFieldset lock={r.lock}>
      <div className="grid grid-cols-2 items-start gap-x-4 gap-y-5 max-xl:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-5">
          {model}
          <Section title="LoRA" icon="layers">
            {networkType === "lokr" ? (
              <>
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
                    disabled={shaped}
                  />
                </Row>
                {toggle(
                  "lokrFullRank",
                  "Full rank",
                  "The LoKr's small half at full size, not cut to the rank.",
                  modelValue("network.lokr_full_rank", true),
                  { disabled: shaped },
                )}
              </>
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
                    disabled: shaped,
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
                    disabled: shaped,
                  },
                )}
              </>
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
            <LoraNameRow value={draft.loraName} onChange={(loraName) => set({ loraName })} />
          </Section>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Section title="Training" icon="steps">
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
              { fallback: draft.batchSize, min: 1, max: 64 },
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
              { fallback: draft.resolution, min: 256, max: 2048, step: 64, unit: "px" },
            )}
            {choice(
              "optimizer",
              "Optimizer",
              "How each update follows the loss. Prodigy finds its own rate.",
              OPTIMIZER_LABELS,
              modelValue<Optimizer>("train.optimizer", "adamw8bit"),
            )}
            {choice(
              "lrScheduler",
              "Schedule",
              "How the rate changes over the run. Constant (Warmup) climbs over the warmup first; cosine and linear end at the min rate. ai-toolkit has no warmup for the others and no cycles.",
              SCHEDULER_LABELS,
              "constant",
            )}
            {/* Always shown, so they're found: greyed out under a schedule that doesn't use them. */}
            {num("warmupSteps", "Warmup", "Steps the rate takes to climb to its full value.", {
              fallback: 100,
              min: 0,
              max: 100_000,
              step: 10,
              unit: "steps",
              disabled: scheduler !== "constant_with_warmup",
              why: "Only with the Constant (Warmup) schedule",
            })}
            {num("lrMinFactor", "Min rate", "Where the rate ends, as a share of the first.", {
              fallback: 0,
              min: 0,
              max: 100,
              scale: 100,
              unit: "%",
              disabled: scheduler !== "cosine" && scheduler !== "linear",
              why: "Only with the Cosine and Linear schedules",
            })}
            {num("lr", "Learning rate", "How big each update is.", {
              fallback: draft.lr,
              min: 0.000001,
              max: 1,
              step: 0.000001,
              exp: true,
              note: optimizer.startsWith("prodigy")
                ? "Prodigy finds its own; under 0.1 counts as 1"
                : null,
            })}
            <Row
              label="Seed"
              tip="The same seed gives the same noise and order on every run, so two runs compare fairly. -1 is a new seed each run."
            >
              <NumberField
                label="Seed (-1 is random)"
                value={draft.trainingSeed ?? -1}
                min={-1}
                max={2 ** 31 - 1}
                size="sm"
                className="w-28"
                onChange={(v) => set({ trainingSeed: v < 0 ? null : v })}
              />
            </Row>
          </Section>
          <Section title="Performance" icon="gauge">
            {toggle(
              "gradientCheckpointing",
              "Gradient checkpointing",
              "Less GPU memory for a little speed.",
              modelValue("train.gradient_checkpointing", true),
            )}
            {facts.lowVram
              ? toggle(
                  "lowVram",
                  "Low VRAM",
                  "Keeps parts of the model off the GPU while they aren't needed: slower, for smaller cards.",
                  modelValue("model.low_vram", false),
                )
              : null}
            {!facts.ddpm
              ? toggle(
                  "quantize",
                  "Quantize the model",
                  "Stores the model's weights in fewer bits: much less GPU memory, a little quality.",
                  modelValue("model.quantize", false),
                )
              : null}
            {!facts.ddpm && quantize
              ? choice(
                  "qtype",
                  "Model bits",
                  "How the model's weights are stored. qfloat8 is ai-toolkit's usual; fewer bits, less memory.",
                  qtypeLabels(modelQtype),
                  modelQtype,
                )
              : null}
            {!facts.ddpm
              ? toggle(
                  "quantizeTe",
                  "Quantize the text encoder",
                  "The same for the text encoder.",
                  modelValue("model.quantize_te", false),
                )
              : null}
            {!facts.ddpm && quantizeTe
              ? choice(
                  "qtypeTe",
                  "Text encoder bits",
                  "How the text encoder's weights are stored.",
                  qtypeLabels(modelQtypeTe),
                  modelQtypeTe,
                )
              : null}
            {choice(
              "trainDtype",
              "Precision",
              "The number format the model trains in.",
              DTYPE_LABELS,
              modelValue("train.dtype", "bf16"),
            )}
          </Section>
        </div>
      </div>
      <Collapsible
        title="Advanced settings"
        icon="sliders"
        open={advanced}
        onOpenChange={setAdvanced}
        tone="inset"
      >
        <div className="grid grid-cols-2 items-start gap-x-4 gap-y-5 max-xl:grid-cols-1">
          <div className="flex min-w-0 flex-col gap-5">
            <Section title="Datasets" icon="stack">
              {toggle(
                "poolDatasets",
                "Mix datasets",
                "One set of buckets for every dataset, so a batch mixes their images.",
                modelValue("train.pool_datasets", false),
              )}
            </Section>
            <Section title="Learning rate" icon="chart">
              {num(
                "weightDecay",
                "Weight decay",
                "Pulls weights toward zero a little each update.",
                {
                  fallback: modelValue("train.optimizer_params.weight_decay", 0.0001),
                  min: 0,
                  max: 1,
                  step: 0.0001,
                  exp: true,
                },
              )}
              {BETAS_OPTIMIZERS.includes(optimizer) ? (
                <Row
                  label="Betas"
                  tip="How much each update keeps of the earlier ones: the first for the direction, the second for the size. 0.9 and 0.999 are usual."
                >
                  <span className="flex items-center gap-1">
                    {r.reset("betas", "0.9, 0.999")}
                    {[0, 1].map((i) => (
                      <NumberField
                        key={i}
                        label={`Beta ${i + 1}`}
                        value={draft.betas?.[i] ?? (i ? 0.999 : 0.9)}
                        min={0}
                        max={0.99999}
                        step={0.001}
                        size="sm"
                        className="w-20"
                        onChange={(v) => {
                          const betas: [number, number] = [...(draft.betas ?? [0.9, 0.999])] as [
                            number,
                            number,
                          ];
                          betas[i] = v;
                          // Both back at the usual ones: the model's again.
                          set({ betas: betas[0] === 0.9 && betas[1] === 0.999 ? null : betas });
                        }}
                      />
                    ))}
                  </span>
                </Row>
              ) : null}
              {num(
                "maxGradNorm",
                "Clip gradients",
                "The largest an update may be (its gradient norm). Keeps a bad batch from throwing the LoRA off.",
                { fallback: modelValue("train.max_grad_norm", 1), min: 0.01, max: 100, step: 0.01 },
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
            <Section title="LoRA" icon="layers">
              {choice(
                "networkType",
                "Type",
                "LoRA, or LoKr (a smaller file for the same detail).",
                NETWORK_LABELS,
                modelValue("network.type", "lora"),
                { disabled: shaped },
              )}
              {facts.ddpm
                ? num(
                    "conv",
                    "Conv rank",
                    "LoRA layers on the convolutions too, for textures and fine detail (LoCon). 0 is none.",
                    { fallback: conv, min: 0, max: 256, disabled: shaped },
                  )
                : null}
              {facts.ddpm && conv > 0
                ? num("convAlpha", "Conv alpha", "Scales the convolution layers' updates.", {
                    fallback: modelValue("network.conv_alpha", conv),
                    min: 1,
                    max: 256,
                    disabled: shaped,
                  })
                : null}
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
              {lines(
                "onlyLayers",
                "Only layers named",
                "Trains only the layers whose names contain one of these (attn, for attention only). Empty: every layer.",
                modelValue<string[]>("network.network_kwargs.only_if_contains", []),
                { disabled: shaped },
              )}
              {lines(
                "ignoreLayers",
                "Skip layers named",
                "Leaves out the layers whose names contain one of these.",
                modelValue<string[]>("network.network_kwargs.ignore_if_contains", []),
                { disabled: shaped },
              )}
              {/* A disabled fieldset turns off the picker and its clear button. */}
              <fieldset
                disabled={shaped}
                className="flex min-w-0 flex-col gap-1.5 px-3 py-2 disabled:opacity-50"
                title={
                  shapeLock ??
                  "Starts from this LoRA instead of from nothing. It must have this job's type, rank and alpha."
                }
              >
                <ModelField
                  label="Start from a LoRA"
                  spec={{ kind: "loras" }}
                  value={draft.startLora}
                  onChange={(startLora) => set({ startLora })}
                  placeholder="From nothing"
                  optional
                />
              </fieldset>
            </Section>
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            <Section title="Loss and noise" icon="wave">
              {!facts.ddpm
                ? choice(
                    "timestepType",
                    "Timesteps",
                    "How the noise levels each step trains on are picked.",
                    TIMESTEP_LABELS,
                    modelValue("train.timestep_type", "sigmoid"),
                  )
                : null}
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
              {facts.ddpm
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
              {!facts.stages
                ? num(
                    "noiseOffset",
                    "Noise offset",
                    "Helps the LoRA reach very dark and very bright pictures. Small values, like 0.05.",
                    {
                      fallback: modelValue("train.noise_offset", 0) ?? 0,
                      min: 0,
                      max: 1,
                      step: 0.01,
                    },
                  )
                : null}
              {num(
                "promptDropout",
                "Prompt dropout",
                "How often the text encoder gets an empty prompt, so the LoRA also works without one.",
                {
                  fallback: modelValue("train.prompt_dropout_prob", 0),
                  min: 0,
                  max: 100,
                  scale: 100,
                  unit: "%",
                },
              )}
              {r.maybe(
                "maxLoss",
                "Loss cap",
                "The highest a step's loss counts, so one odd image can't throw the LoRA off.",
                { start: 1, min: 0.001, max: 1000, step: 0.01 },
              )}
            </Section>
            <Section title="Model options" icon="models">
              {choice(
                "textEncoderMode",
                "Text encoder",
                "Cache captions encodes every caption once (a _t_e_cache folder in the job's copy of the images), then frees the text encoder: faster steps. Tag shuffle, capitalization and random words are drawn once; tag dropout is off. Unload trains on the trigger word alone: every caption is ignored.",
                TE_LABELS,
                teMode,
              )}
              {facts.ddpm
                ? toggle(
                    "trainTextEncoder",
                    "Train the text encoder",
                    "LoRA layers on the text encoder too, at the same rate: the trigger word sticks better, overtrains sooner.",
                    modelValue("train.train_text_encoder", false),
                  )
                : null}
              {facts.ddpm
                ? toggle(
                    "vPred",
                    "V-prediction",
                    "For v-prediction checkpoints, like NoobAI's v-pred ones. On any other checkpoint, samples come out grey.",
                    modelValue("model.is_v_pred", false),
                  )
                : null}
              {facts.stages
                ? choice(
                    "wanStages",
                    "Train",
                    "Which of Wan 2.2's two models get a LoRA: high noise shapes the motion and layout, low noise the detail. Both makes two LoRAs.",
                    STAGE_LABELS,
                    "both",
                  )
                : null}
              {facts.stages
                ? num(
                    "switchEvery",
                    "Switch every",
                    "Steps before the run switches to the other model. With low VRAM, 10 to 20: each switch moves a model.",
                    {
                      fallback: modelValue("train.switch_boundary_every", 1),
                      min: 1,
                      max: 1000,
                      unit: "steps",
                    },
                  )
                : null}
            </Section>

            <Section title="Preservation" icon="lock">
              {toggle(
                "dop",
                "Keep the class",
                "Differential output preservation: also trains the prompt without the trigger word to stay as the model made it, so the LoRA changes only the trigger word.",
                dop,
                { patch: (on) => (on ? { bpp: false } : {}) },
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
                      value={
                        draft.dopClass ?? modelValue("train.diff_output_preservation_class", "")
                      }
                      onChange={(e) => set({ dopClass: e.target.value })}
                      placeholder="person"
                      aria-label="Class"
                      className="w-36"
                    />
                  </Row>
                </>
              ) : null}
              {toggle(
                "bpp",
                "Keep the blank prompt",
                "Blank prompt preservation: also trains an empty prompt to stay as the model made it, so the LoRA stays out of pictures that don't ask for it. Not with Keep the class.",
                bpp,
                { patch: (on) => (on ? { dop: false } : {}) },
              )}
              {bpp
                ? num(
                    "bppMultiplier",
                    "Strength",
                    "How much keeping the blank prompt counts against learning.",
                    {
                      fallback: modelValue("train.blank_prompt_preservation_multiplier", 1),
                      min: 0,
                      max: 10,
                      step: 0.1,
                    },
                  )
                : null}
              {hasReg
                ? num(
                    "regWeight",
                    "Regularization weight",
                    "How much the regularization datasets' images count.",
                    { fallback: modelValue("train.reg_weight", 1), min: 0, max: 10, step: 0.05 },
                  )
                : null}
            </Section>
          </div>
        </div>
      </Collapsible>
    </SettingsFieldset>
  );
}
