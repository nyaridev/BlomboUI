/**
 * A job's training settings on its dashboard (ADR-0024 §5): OneTrainer's training, LoRA and
 * backup settings a LoRA job takes (`JobSettings`, `settingsConfig` on the server), in cards of
 * rows like a dataset's settings, each only for the models OneTrainer's own training tab offers it
 * for (`modelFacts`). Rows, locks and saving are `useSettingRows`. A job that has trained keeps its
 * LoRA's shape (`SHAPE_SETTINGS`: its backups). The settings most jobs change (how long, batch,
 * resolution, optimizer, schedule, rate, the LoRA's shape, saving) and what trades memory for speed
 * (Performance) are always shown; the rest fold into Advanced settings, closed until opened
 * (`advancedOpen`). How samples are made is JobSampleSettings, on the Results tab.
 */
import { Collapsible, NumberField, TextField } from "@client/ui";
import {
  type ATTENTIONS,
  BETAS_OPTIMIZERS,
  checkLoraName,
  type EMA_MODES,
  epochSteps,
  type LORA_FORMATS,
  type LOSS_SCALERS,
  type LOSS_WEIGHTS,
  type LR_SCHEDULERS,
  type Optimizer,
  type OUTPUT_DTYPES,
  type PEFT_TYPES,
  type TIMESTEP_DISTRIBUTIONS,
  type TRAIN_DTYPES,
  type TrainingJob,
  type TrainingPreset,
  type WEIGHT_DTYPES,
} from "@shared/training";
import { type ReactNode, useEffect, useState } from "react";
import { Row, Section } from "./DatasetSettings";
import { SettingsFieldset, useSettingRows } from "./jobSettingRows";
import { ModelField } from "./ModelPicker";
import { useTrainingUi } from "./state";

const OPTIMIZER_LABELS: Record<Optimizer, string> = {
  ADAMW: "AdamW",
  ADAMW_8BIT: "AdamW 8-bit",
  ADAM: "Adam",
  ADAM_8BIT: "Adam 8-bit",
  ADAMW_ADV: "AdamW (advanced)",
  AdEMAMix: "AdEMAMix",
  AdEMAMix_8BIT: "AdEMAMix 8-bit",
  ADAFACTOR: "Adafactor",
  CAME: "CAME",
  CAME_8BIT: "CAME 8-bit",
  LION: "Lion",
  LION_8BIT: "Lion 8-bit",
  PRODIGY: "Prodigy",
  PRODIGY_PLUS_SCHEDULE_FREE: "Prodigy + schedule-free",
  PRODIGY_ADV: "Prodigy (advanced)",
  SCHEDULE_FREE_ADAMW: "AdamW schedule-free",
};
const SCHEDULER_LABELS: Record<(typeof LR_SCHEDULERS)[number], string> = {
  CONSTANT: "Constant",
  LINEAR: "Linear",
  COSINE: "Cosine",
  COSINE_WITH_RESTARTS: "Cosine with restarts",
  COSINE_WITH_HARD_RESTARTS: "Cosine with hard restarts",
  REX: "REX",
  ADAFACTOR: "Adafactor",
};
const PEFT_LABELS: Record<(typeof PEFT_TYPES)[number], string> = {
  LORA: "LoRA",
  LOHA: "LoHa",
  LOKR: "LoKr",
};
const TIMESTEP_LABELS: Record<(typeof TIMESTEP_DISTRIBUTIONS)[number], string> = {
  UNIFORM: "Uniform",
  SIGMOID: "Sigmoid",
  LOGIT_NORMAL: "Logit normal",
  HEAVY_TAIL: "Heavy tail",
  COS_MAP: "Cosine map",
  INVERTED_PARABOLA: "Inverted parabola",
  BETA: "Beta",
};
const LOSS_WEIGHT_LABELS: Record<(typeof LOSS_WEIGHTS)[number], string> = {
  CONSTANT: "Constant",
  P2: "P2",
  MIN_SNR_GAMMA: "Min-SNR gamma",
  DEBIASED_ESTIMATION: "Debiased estimation",
  SIGMA: "Sigma",
};
const LOSS_SCALER_LABELS: Record<(typeof LOSS_SCALERS)[number], string> = {
  NONE: "None",
  BATCH: "Batch",
  GRADIENT_ACCUMULATION: "Accumulation",
  BOTH: "Both",
};
const EMA_LABELS: Record<(typeof EMA_MODES)[number], string> = {
  OFF: "Off",
  GPU: "On the GPU",
  CPU: "In system memory",
};
const ATTENTION_LABELS: Record<(typeof ATTENTIONS)[number], string> = {
  SDP: "PyTorch SDP",
  FLASH: "Flash",
  CUDNN: "cuDNN",
};
const TRAIN_DTYPE_LABELS: Record<(typeof TRAIN_DTYPES)[number], string> = {
  FLOAT_32: "FP32",
  FLOAT_16: "FP16",
  BFLOAT_16: "BF16",
  TFLOAT_32: "TF32",
};
const WEIGHT_LABELS: Record<(typeof WEIGHT_DTYPES)[number], string> = {
  FLOAT_32: "FP32",
  BFLOAT_16: "BF16",
  FLOAT_16: "FP16",
  FLOAT_8: "FP8",
  INT_8: "INT8",
  NFLOAT_4: "NF4",
  FLOAT_W8A8: "FP8 W8A8",
  INT_W8A8: "INT8 W8A8",
};
const OUTPUT_LABELS: Record<(typeof OUTPUT_DTYPES)[number], string> = {
  FLOAT_32: "FP32",
  FLOAT_16: "FP16",
  BFLOAT_16: "BF16",
};
const FORMAT_LABELS: Record<(typeof LORA_FORMATS)[number], string> = {
  DIFFUSERS_LORA: "Diffusers",
  KOHYA_LORA: "Kohya",
  COMFY_LORA: "ComfyUI",
  ORIGINAL_LORA: "Original",
};
const LORA_WEIGHT_LABELS = { FLOAT_32: "FP32", BFLOAT_16: "BF16" } as const;

/** The loss weightings OneTrainer offers a model: constant, and those for its kind. */
function lossWeightLabels(flow: boolean): Partial<Record<(typeof LOSS_WEIGHTS)[number], string>> {
  const flowOnes = ["CONSTANT", "SIGMA"];
  return Object.fromEntries(
    Object.entries(LOSS_WEIGHT_LABELS).filter(
      ([k]) => k === "CONSTANT" || flowOnes.includes(k) === flow,
    ),
  );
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
          placeholder="[name]_e[epochs]"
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
  model,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  /** The Model card, first in the left column. */
  model?: ReactNode;
}) {
  const r = useSettingRows(job, preset);
  const advanced = useTrainingUi((s) => s.advancedOpen);
  const setAdvanced = useTrainingUi((s) => s.setAdvancedOpen);
  const { draft, set, num, choice, toggle, text, every, modelValue, facts, seen, shapeLock } = r;
  const optimizer = r.optimizer as Optimizer;
  const scheduler = draft.lrScheduler ?? modelValue("learning_rate_scheduler", "CONSTANT");
  const peft = draft.peftType ?? modelValue<(typeof PEFT_TYPES)[number]>("peft_type", "LORA");
  const ema = draft.ema ?? modelValue("ema", "OFF");
  const lossWeight = draft.lossWeight ?? modelValue("loss_weight_fn", "CONSTANT");
  const d = facts.denoiser;
  const trainsTe =
    facts.trainTextEncoder && (draft.trainTextEncoder ?? modelValue("text_encoder.train", true));
  const steps = epochSteps(draft, seen);
  const shaped = !!shapeLock;
  const cycles = scheduler === "COSINE_WITH_RESTARTS" || scheduler === "COSINE_WITH_HARD_RESTARTS";

  return (
    <SettingsFieldset lock={r.lock}>
      <div className="grid grid-cols-2 items-start gap-x-4 gap-y-5 max-xl:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-5">
          {model}
          <Section title="LoRA" icon="layers">
            {choice(
              "peftType",
              "Type",
              "LoRA, LoHa, or LoKr (a smaller file for the same detail).",
              PEFT_LABELS,
              modelValue("peft_type", "LORA"),
              { disabled: shaped },
            )}
            {num("rank", "Rank", "How much the LoRA can hold. More: a bigger file, more detail.", {
              fallback: draft.rank,
              min: 1,
              max: 256,
              disabled: shaped,
            })}
            {num(
              "alpha",
              "Alpha",
              "Scales the LoRA's updates by alpha ÷ rank. 1 with a small rate, or the rank with a large one.",
              { fallback: draft.alpha, min: 0.0001, max: 256, step: 0.5, disabled: shaped },
            )}
            {peft === "LORA"
              ? toggle(
                  "dora",
                  "DoRA",
                  "The LoRA learns its weights' size and direction apart.",
                  modelValue("lora_decompose", false),
                  { disabled: shaped },
                )
              : null}
            {peft === "LOKR" ? (
              <Row
                label="LoKr factor"
                tip={shapeLock ?? "How the LoKr splits its weights. Auto is OneTrainer's pick."}
              >
                <span className="flex items-center gap-1">
                  {r.reset("lokrFactor", "Auto", modelValue("lokr_decompose_factor", -1))}
                  <NumberField
                    label="LoKr factor (-1 is auto)"
                    value={draft.lokrFactor ?? modelValue("lokr_decompose_factor", -1)}
                    min={-1}
                    max={64}
                    size="sm"
                    className="w-28"
                    disabled={shaped}
                    onChange={(v) => set({ lokrFactor: v > 0 ? v : -1 })}
                  />
                </span>
              </Row>
            ) : null}
            {text(
              "layerFilter",
              "Layers",
              "Trains only the layers whose names contain one of these, comma-separated (attn,ff). Empty: every layer.",
              modelValue("layer_filter", ""),
              { disabled: shaped, placeholder: "Every layer" },
            )}
            {toggle(
              "layerFilterRegex",
              "Layers as regex",
              "Read the layers as regular expressions.",
              modelValue("layer_filter_regex", false),
              { disabled: shaped },
            )}
            {/* A disabled fieldset turns off the picker and its clear button. */}
            <fieldset
              disabled={shaped}
              className="flex min-w-0 flex-col gap-1.5 px-3 py-2 disabled:opacity-50"
              title={
                shapeLock ??
                "Starts from this LoRA instead of from nothing. It must have this job's type, rank and layers."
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
          <Section title="Saving" icon="save">
            {every(
              "saveEvery",
              "saveEveryUnit",
              "Save every",
              "A LoRA file every this many epochs, steps, minutes or hours. The last one is always saved.",
              { every: draft.saveEvery, unit: draft.saveEveryUnit },
            )}
            {num("saveSkipFirst", "Skip first", "No saves before this many of them.", {
              fallback: modelValue("save_skip_first", 0),
              min: 0,
              max: 100_000,
            })}
            {choice(
              "outputDtype",
              "Precision",
              "The LoRA file's number format.",
              OUTPUT_LABELS,
              modelValue("output_dtype", "FLOAT_32"),
            )}
            {choice(
              "outputFormat",
              "Format",
              "How the LoRA file names its weights. ComfyUI reads them all.",
              FORMAT_LABELS,
              modelValue("output_model_format", "DIFFUSERS_LORA"),
            )}
            {every(
              "backupEvery",
              "backupEveryUnit",
              "Backup every",
              "The LoRA with its optimizer state, what Continue starts from. A stop that saves makes one too.",
              {
                every: modelValue("backup_after", 30),
                unit: modelValue("backup_after_unit", "MINUTE"),
              },
            )}
            {num("backupsKept", "Backups kept", "The newest backups kept; 0 keeps every one.", {
              fallback: modelValue("rolling_backup", false)
                ? modelValue("rolling_backup_count", 3)
                : 0,
              min: 0,
              max: 100,
            })}
            <LoraNameRow value={draft.loraName} onChange={(loraName) => set({ loraName })} />
          </Section>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Section title="Training" icon="steps">
            {num(
              "epochs",
              "Epochs",
              "How many times every image, with its repeats or samples, is seen.",
              {
                fallback: draft.epochs,
                min: 1,
                max: 10_000,
                note: seen
                  ? `about ${(steps * draft.epochs).toLocaleString()} steps`
                  : "No images yet",
              },
            )}
            {num(
              "batchSize",
              "Batch size",
              "Images each step trains on at once. More needs more GPU memory.",
              { fallback: draft.batchSize, min: 1, max: 64 },
            )}
            {num(
              "gradientAccumulation",
              "Accumulation",
              "Steps added up before each update: a bigger batch without the memory.",
              { fallback: modelValue("gradient_accumulation_steps", 1), min: 1, max: 64 },
            )}
            {num("resolution", "Resolution", "The size images train at.", {
              fallback: draft.resolution,
              min: 256,
              max: 2048,
              step: 64,
              unit: "px",
            })}
            {choice(
              "optimizer",
              "Optimizer",
              "How each update follows the loss. Prodigy finds its own rate.",
              OPTIMIZER_LABELS,
              modelValue<Optimizer>("optimizer.optimizer", "ADAMW"),
            )}
            {num("lr", "Learning rate", "How big each update is.", {
              fallback: draft.lr,
              min: 0.0000001,
              max: 1,
              step: 0.000001,
              exp: true,
              note: optimizer.startsWith("PRODIGY") ? "Prodigy finds its own; 1 is usual" : null,
            })}
            {choice(
              "lrScheduler",
              "Schedule",
              "How the rate changes over the run, after the warmup.",
              SCHEDULER_LABELS,
              modelValue("learning_rate_scheduler", "CONSTANT"),
            )}
            {num("warmupSteps", "Warmup", "Steps the rate takes to climb to its full value.", {
              fallback: modelValue("learning_rate_warmup_steps", 200),
              min: 0,
              max: 100_000,
              step: 10,
              unit: "steps",
            })}
            {/* Always shown, so they're found: greyed out under a schedule that doesn't use them. */}
            {num("lrMinFactor", "Min rate", "Where the rate ends, as a share of the first.", {
              fallback: modelValue("learning_rate_min_factor", 0),
              min: 0,
              max: 99,
              scale: 100,
              unit: "%",
              disabled: scheduler === "CONSTANT",
              why: "Not with the Constant schedule",
            })}
            {num("lrCycles", "Cycles", "How many times the rate starts over.", {
              fallback: modelValue("learning_rate_cycles", 1),
              min: 0.01,
              max: 100,
              step: 0.5,
              disabled: !cycles,
              why: "Only with the Cosine with restarts schedules",
            })}
            <Row
              label="Seed"
              tip="The same seed gives the same image order, crops and noise on every run, so two runs compare fairly. -1: OneTrainer's own."
            >
              <span className="flex items-center gap-1">
                {r.reset("seed", "OneTrainer's", null)}
                <NumberField
                  label="Seed (-1 is OneTrainer's)"
                  value={draft.seed ?? -1}
                  min={-1}
                  max={2 ** 31 - 1}
                  size="sm"
                  className="w-28"
                  onChange={(v) => set({ seed: v < 0 ? null : v })}
                />
              </span>
            </Row>
          </Section>
          <Section title="Performance" icon="gauge">
            {choice(
              "trainDtype",
              "Precision",
              "The number format the model trains in.",
              TRAIN_DTYPE_LABELS,
              modelValue("train_dtype", "FLOAT_16"),
            )}
            {choice(
              "modelDtype",
              d === "unet" ? "UNet weights" : "Transformer weights",
              "How the model's weights are held: fewer bits, less GPU memory, a little quality.",
              WEIGHT_LABELS,
              modelValue(`${d}.weight_dtype`, "FLOAT_32"),
            )}
            {d === "transformer"
              ? num(
                  "modelOffload",
                  "Offload",
                  "Share of the transformer's layers kept in system memory: less GPU memory, slower steps.",
                  {
                    fallback: modelValue("transformer.offload_fraction", 0),
                    min: 0,
                    max: 100,
                    scale: 100,
                    unit: "%",
                  },
                )
              : null}
            {toggle(
              "gradientCheckpointing",
              "Gradient checkpointing",
              "Less GPU memory for a little speed.",
              modelValue(`${d}.gradient_checkpointing`, true),
            )}
            {d === "transformer"
              ? toggle(
                  "activationOffloading",
                  "Activation offloading",
                  "Keeps the checkpointed activations in system memory.",
                  modelValue("transformer.activation_offloading", false),
                )
              : null}
            {choice(
              "textEncoderDtype",
              "Text encoder weights",
              "How the text encoder's weights are held.",
              WEIGHT_LABELS,
              modelValue("text_encoder.weight_dtype", "FLOAT_32"),
            )}
            {facts.textEncoderOffload
              ? num(
                  "textEncoderOffload",
                  "Text encoder offload",
                  "Share of the text encoder's layers kept in system memory.",
                  {
                    fallback: modelValue("text_encoder.offload_fraction", 0),
                    min: 0,
                    max: 100,
                    scale: 100,
                    unit: "%",
                  },
                )
              : null}
            {choice(
              "attention",
              "Attention",
              "How attention is computed. cuDNN is fastest on recent NVIDIA cards.",
              ATTENTION_LABELS,
              modelValue("attention_mechanism", "SDP"),
            )}
            {toggle(
              "compile",
              "Compile",
              "Compiles the model's blocks first: a slower start, faster steps.",
              modelValue("compile", false),
            )}
            {toggle(
              "latentCaching",
              "Cache latents",
              "Encodes the images, and the captions while the text encoder isn't trained, once before training.",
              modelValue("latent_caching", true),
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
            <Section title="Optimizer" icon="chart">
              {num(
                "weightDecay",
                "Weight decay",
                "Pulls weights toward zero a little each update.",
                {
                  fallback: modelValue("optimizer.weight_decay", 0),
                  min: 0,
                  max: 1,
                  step: 0.001,
                  exp: true,
                },
              )}
              {BETAS_OPTIMIZERS.includes(optimizer) ? (
                <Row
                  label="Betas"
                  tip="How much each update keeps of the earlier ones: the first for the direction, the second for the size."
                >
                  <span className="flex items-center gap-1">
                    {r.reset(
                      "betas",
                      `${modelValue("optimizer.beta1", 0.9)}, ${modelValue("optimizer.beta2", 0.999)}`,
                      [modelValue("optimizer.beta1", 0.9), modelValue("optimizer.beta2", 0.999)],
                    )}
                    {[0, 1].map((i) => {
                      const own: [number, number] = [
                        modelValue("optimizer.beta1", 0.9),
                        modelValue("optimizer.beta2", 0.999),
                      ];
                      return (
                        <NumberField
                          key={i}
                          label={`Beta ${i + 1}`}
                          value={draft.betas?.[i] ?? own[i] ?? 0.9}
                          min={0}
                          max={0.99999}
                          step={0.001}
                          size="sm"
                          className="w-20"
                          onChange={(v) => {
                            const betas: [number, number] = [...(draft.betas ?? own)] as [
                              number,
                              number,
                            ];
                            betas[i] = v;
                            // Both back at the optimizer's: the model's again.
                            set({
                              betas: betas[0] === own[0] && betas[1] === own[1] ? null : betas,
                            });
                          }}
                        />
                      );
                    })}
                  </span>
                </Row>
              ) : null}
              {num(
                "clipGradNorm",
                "Clip gradients",
                "The largest an update may be (its gradient norm). Keeps a bad batch from throwing the LoRA off.",
                { fallback: modelValue("clip_grad_norm", 1), min: 0, max: 100, step: 0.1 },
              )}
              {choice(
                "ema",
                "EMA",
                "Keeps a moving average of the weights: smoother, less varied. For big datasets.",
                EMA_LABELS,
                modelValue("ema", "OFF"),
              )}
              {ema !== "OFF"
                ? num("emaDecay", "EMA decay", "How slowly the average follows.", {
                    fallback: modelValue("ema_decay", 0.999),
                    min: 0.9,
                    max: 0.99999,
                    step: 0.0001,
                  })
                : null}
              {ema !== "OFF"
                ? num("emaInterval", "EMA every", "Steps between the average's updates.", {
                    fallback: modelValue("ema_update_step_interval", 5),
                    min: 1,
                    max: 1000,
                    unit: "steps",
                  })
                : null}
              {choice(
                "lossScaler",
                "Scale the rate",
                "Scales the learning rate with the batch size, the accumulation or both.",
                LOSS_SCALER_LABELS,
                modelValue("loss_scaler", "NONE"),
              )}
            </Section>
            <Section title="Text encoder" icon="text">
              {facts.trainTextEncoder
                ? toggle(
                    "trainTextEncoder",
                    "Train the text encoder",
                    "LoRA layers on the text encoder too: the trigger word sticks better, overtrains sooner.",
                    modelValue("text_encoder.train", true),
                    { disabled: shaped },
                  )
                : null}
              {trainsTe
                ? num(
                    "textEncoderLr",
                    "Text encoder rate",
                    "Its own learning rate; empty is the main one.",
                    {
                      fallback: modelValue("text_encoder.learning_rate", draft.lr),
                      min: 0.0000001,
                      max: 1,
                      step: 0.000001,
                      exp: true,
                    },
                  )
                : null}
              {facts.trainTextEncoder
                ? num("clipSkip", "Clip skip", "Text encoder layers left out from the end.", {
                    fallback: modelValue("text_encoder_layer_skip", 0),
                    min: 0,
                    max: 12,
                  })
                : null}
              {num(
                "captionDropout",
                "Caption dropout",
                "How often a caption is left out, so the LoRA also works without one.",
                {
                  fallback: modelValue("text_encoder.dropout_probability", 0),
                  min: 0,
                  max: 100,
                  scale: 100,
                  unit: "%",
                },
              )}
              {choice(
                "vaeDtype",
                "VAE weights",
                "How the VAE's weights are held.",
                WEIGHT_LABELS,
                modelValue("vae.weight_dtype", "FLOAT_32"),
              )}
            </Section>
            <Section title="LoRA details" icon="layers">
              {num(
                "loraDropout",
                "Dropout",
                "Leaves out a share of the LoRA each step, against overtraining.",
                {
                  fallback: modelValue("dropout_probability", 0),
                  min: 0,
                  max: 50,
                  scale: 100,
                  unit: "%",
                },
              )}
              {choice(
                "loraWeightDtype",
                "LoRA weights",
                "The number format the LoRA trains in.",
                LORA_WEIGHT_LABELS,
                modelValue<keyof typeof LORA_WEIGHT_LABELS>("lora_weight_dtype", "FLOAT_32"),
              )}
              {text(
                "quantizeFilter",
                "Quantized layers",
                "The layers whose weights are quantized, comma-separated. Empty: every layer.",
                modelValue("quantization.layer_filter", ""),
                { placeholder: "Every layer" },
              )}
            </Section>
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            <Section title="Noise" icon="wave">
              {choice(
                "timestepDistribution",
                "Timesteps",
                "How the noise levels each step trains on are picked.",
                TIMESTEP_LABELS,
                modelValue("timestep_distribution", "UNIFORM"),
              )}
              {num("timestepShift", "Shift", "Moves the noise levels higher (over 1) or lower.", {
                fallback: modelValue("timestep_shift", 1),
                min: 0.01,
                max: 100,
                step: 0.1,
              })}
              {facts.dynamicShift
                ? toggle(
                    "dynamicShift",
                    "Dynamic shift",
                    "Shifts by the image's size, as the model does when it generates.",
                    modelValue("dynamic_timestep_shifting", false),
                  )
                : null}
              {num("noisingWeight", "Weight", "Bends the timestep distribution.", {
                fallback: modelValue("noising_weight", 0),
                min: -100,
                max: 100,
                step: 0.1,
              })}
              {num("noisingBias", "Bias", "Moves the timestep distribution.", {
                fallback: modelValue("noising_bias", 0),
                min: -100,
                max: 100,
                step: 0.1,
              })}
              {num("minNoising", "Min noise", "The lowest noise level trained.", {
                fallback: modelValue("min_noising_strength", 0),
                min: 0,
                max: 1,
                step: 0.01,
              })}
              {num("maxNoising", "Max noise", "The highest noise level trained.", {
                fallback: modelValue("max_noising_strength", 1),
                min: 0,
                max: 1,
                step: 0.01,
              })}
              {num(
                "offsetNoise",
                "Offset noise",
                "Helps the LoRA reach very dark and very bright pictures. Small values, like 0.05.",
                { fallback: modelValue("offset_noise_weight", 0), min: 0, max: 1, step: 0.01 },
              )}
              {facts.ddpm
                ? toggle(
                    "generalizedOffsetNoise",
                    "Generalized offset noise",
                    "Offset noise that follows the noise level.",
                    modelValue("generalized_offset_noise", false),
                  )
                : null}
              {num(
                "perturbationNoise",
                "Perturbation noise",
                "A little extra noise on the input, against overtraining.",
                {
                  fallback: modelValue("perturbation_noise_weight", 0),
                  min: 0,
                  max: 1,
                  step: 0.01,
                },
              )}
              {facts.ddpm
                ? toggle(
                    "zeroTerminalSnr",
                    "Zero terminal SNR",
                    "Rescales the noise schedule to reach pure noise and switches to v-prediction.",
                    modelValue("rescale_noise_scheduler_to_zero_terminal_snr", false),
                  )
                : null}
            </Section>
            <Section title="Loss" icon="activity">
              {num("mseStrength", "MSE", "How much the mean squared error counts.", {
                fallback: modelValue("mse_strength", 1),
                min: 0,
                max: 100,
                step: 0.1,
              })}
              {num("maeStrength", "MAE", "How much the mean absolute error counts.", {
                fallback: modelValue("mae_strength", 0),
                min: 0,
                max: 100,
                step: 0.1,
              })}
              {num("logCoshStrength", "Log-cosh", "How much the log-cosh error counts.", {
                fallback: modelValue("log_cosh_strength", 0),
                min: 0,
                max: 100,
                step: 0.1,
              })}
              {num("huberStrength", "Huber", "How much the Huber error counts.", {
                fallback: modelValue("huber_strength", 0),
                min: 0,
                max: 100,
                step: 0.1,
              })}
              {num("huberDelta", "Huber delta", "Where the Huber error turns linear.", {
                fallback: modelValue("huber_delta", 1),
                min: 0,
                max: 100,
                step: 0.1,
              })}
              {choice(
                "lossWeight",
                "Loss weight",
                "How much each noise level counts.",
                lossWeightLabels(facts.flow) as Record<(typeof LOSS_WEIGHTS)[number], string>,
                modelValue("loss_weight_fn", "CONSTANT"),
              )}
              {!facts.flow && (lossWeight === "MIN_SNR_GAMMA" || lossWeight === "P2")
                ? num("lossWeightStrength", "Gamma", "How strongly the loss is weighted.", {
                    fallback: modelValue("loss_weight_strength", 5),
                    min: 0,
                    max: 100,
                    step: 0.5,
                  })
                : null}
            </Section>
          </div>
        </div>
      </Collapsible>
    </SettingsFieldset>
  );
}
