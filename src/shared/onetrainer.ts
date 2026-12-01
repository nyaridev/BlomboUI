/**
 * OneTrainer's config as BlomboUI writes it (ADR-0024 §4, §5), shared so the job form can show
 * what a setting left to the model comes to (`processDefaults`, `configValue`) and which settings
 * a model takes (`modelFacts`); the server builds the whole config from it
 * (services/training/config.ts).
 *
 * `OT_DEFAULTS` are OneTrainer's own defaults at the pin (TrainConfig.default_values,
 * TrainModelPartConfig, TrainOptimizerConfig) for the keys BlomboUI shows; OneTrainer applies its
 * defaults itself, so these only fill the form. Enum values are OneTrainer's own strings.
 */
import type { TrainingPreset } from "./training.ts";

export type Json = Record<string, unknown>;

/** OneTrainer's model types BlomboUI has presets for (modules/util/enum/ModelType.py). */
export const OT_MODEL_TYPES = [
  "STABLE_DIFFUSION_15",
  "STABLE_DIFFUSION_XL_10_BASE",
  "CHROMA_1",
  "Z_IMAGE",
  "FLUX_2",
  "KREA_2",
] as const;
export type OtModelType = (typeof OT_MODEL_TYPES)[number];

const part = (weight_dtype: string) => ({
  train: true,
  learning_rate: null,
  weight_dtype,
  dropout_probability: 0,
  gradient_checkpointing: true,
  offload_fraction: 0,
  activation_offloading: false,
});

/** OneTrainer's defaults for what BlomboUI shows (TrainConfig.default_values at the pin). */
export const OT_DEFAULTS: Json = {
  learning_rate_scheduler: "CONSTANT",
  learning_rate: 3e-6,
  learning_rate_warmup_steps: 200,
  learning_rate_cycles: 1,
  learning_rate_min_factor: 0,
  epochs: 100,
  batch_size: 1,
  gradient_accumulation_steps: 1,
  ema: "OFF",
  ema_decay: 0.999,
  ema_update_step_interval: 5,
  train_dtype: "FLOAT_16",
  fallback_train_dtype: "BFLOAT_16",
  resolution: "512",
  attention_mechanism: "SDP",
  compile: false,
  latent_caching: true,
  mse_strength: 1,
  mae_strength: 0,
  log_cosh_strength: 0,
  huber_strength: 0,
  huber_delta: 1,
  loss_weight_fn: "CONSTANT",
  loss_weight_strength: 5,
  dropout_probability: 0,
  loss_scaler: "NONE",
  clip_grad_norm: 1,
  offset_noise_weight: 0,
  generalized_offset_noise: false,
  perturbation_noise_weight: 0,
  rescale_noise_scheduler_to_zero_terminal_snr: false,
  min_noising_strength: 0,
  max_noising_strength: 1,
  timestep_distribution: "UNIFORM",
  noising_weight: 0,
  noising_bias: 0,
  timestep_shift: 1,
  dynamic_timestep_shifting: false,
  unet: part("FLOAT_32"),
  transformer: part("FLOAT_32"),
  text_encoder: { ...part("FLOAT_32"), train: true },
  text_encoder_2: { ...part("FLOAT_32"), train: true },
  vae: part("FLOAT_32"),
  text_encoder_layer_skip: 0,
  quantization: { layer_filter: "", layer_filter_preset: "full" },
  layer_filter: "",
  layer_filter_preset: "full",
  layer_filter_regex: false,
  peft_type: "LORA",
  lora_model_name: "",
  lora_rank: 16,
  lora_alpha: 1,
  lora_decompose: false,
  lora_weight_dtype: "FLOAT_32",
  lokr_decompose_factor: -1,
  optimizer: {
    optimizer: "ADAMW",
    weight_decay: null,
    beta1: null,
    beta2: null,
    eps: null,
  },
  output_dtype: "FLOAT_32",
  output_model_format: "SAFETENSORS",
  sample_after: 10,
  sample_after_unit: "MINUTE",
  sample_skip_first: 0,
  sample_image_format: "JPG",
  backup_after: 30,
  backup_after_unit: "MINUTE",
  rolling_backup: false,
  rolling_backup_count: 3,
  save_every: 0,
  save_every_unit: "NEVER",
  save_skip_first: 0,
};

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** `over` deep-merged into `base`; arrays and other values replace. */
export function mergeConfig(base: Json, over: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    out[k] = isObject(b) && isObject(v) ? mergeConfig(b, v) : v;
  }
  return out;
}

/** A value in a config by its path ("optimizer.optimizer"), or undefined. */
export function configValue(config: Json, at: string): unknown {
  let v: unknown = config;
  for (const k of at.split(".")) v = v && typeof v === "object" ? (v as Json)[k] : undefined;
  return v;
}

/** A config holding `value` at `at` ("optimizer.weight_decay" → { optimizer: { weight_decay } }). */
export function configAt(at: string, value: unknown): Json {
  return at.split(".").reduceRight<unknown>((inner, k) => ({ [k]: inner }), value) as Json;
}

/**
 * The config a job of this preset starts from, before its own settings: OneTrainer's defaults,
 * the preset's (its OneTrainer preset file), its LoRA type's tuning, then its tier's (what fits
 * the GPU).
 */
export function processDefaults(
  preset: TrainingPreset,
  tier: string | null,
  concept: string | null = null,
): Json {
  const typed = mergeConfig(
    mergeConfig(OT_DEFAULTS, preset.config),
    (concept && preset.concepts[concept]?.config) || {},
  );
  return mergeConfig(typed, preset.tiers.find((t) => t.id === tier)?.config ?? {});
}

/**
 * What a model takes, as OneTrainer's own training tab offers it per model type
 * (modules/ui/BaseTrainingTabView.py at the pin):
 *  - `denoiser`: the part that's trained, `unet` (SD 1.5, SDXL) or `transformer`;
 *  - `textEncoders`: how many text encoders (SDXL two);
 *  - `trainTextEncoder`: the text encoder can be trained (SD 1.5, SDXL, Chroma), and has Clip skip;
 *  - `textEncoderOffload`: its layers can be offloaded (not SD 1.5 / SDXL's CLIP);
 *  - `flow`: a flow-matching model (loss weighting by SNR only for the others);
 *  - `dynamicShift`: dynamic timestep shifting (FLUX.2, Krea 2, Z-Image);
 *  - `ddpm`: offset noise can be generalized, the noise schedule rescaled to zero terminal SNR,
 *    circular padding forced (SD 1.5, SDXL).
 */
export interface ModelFacts {
  denoiser: "unet" | "transformer";
  textEncoders: number;
  trainTextEncoder: boolean;
  textEncoderOffload: boolean;
  flow: boolean;
  dynamicShift: boolean;
  ddpm: boolean;
}

export function modelFacts(modelType: string): ModelFacts {
  const sd = modelType === "STABLE_DIFFUSION_15" || modelType === "STABLE_DIFFUSION_XL_10_BASE";
  return {
    denoiser: sd ? "unet" : "transformer",
    textEncoders: modelType === "STABLE_DIFFUSION_XL_10_BASE" ? 2 : 1,
    trainTextEncoder: sd || modelType === "CHROMA_1",
    textEncoderOffload: !sd,
    flow: !sd,
    dynamicShift: ["FLUX_2", "KREA_2", "Z_IMAGE"].includes(modelType),
    ddpm: sd,
  };
}
