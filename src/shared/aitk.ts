/**
 * ai-toolkit's base process config (ADR-0023 §4): its UI's defaults for a LoRA job at the pinned
 * commit (ui/src/app/jobs/new/jobConfig.ts), and the deep merge that puts a preset's, a tier's and a
 * job's config over it. Shared so the job form can show what a setting left to the model comes to
 * (`processDefaults`); the server builds the whole config from it (services/training/config.ts).
 */
import type { TrainingPreset } from "./training.ts";

export type Json = Record<string, unknown>;

/** ai-toolkit's UI defaults for a LoRA job (the arch-neutral part). */
export const BASE_PROCESS: Json = {
  type: "diffusion_trainer",
  device: "cuda",
  performance_log_every: 10,
  network: {
    type: "lora",
    linear: 32,
    linear_alpha: 32,
    conv: 16,
    conv_alpha: 16,
    lokr_full_rank: true,
    lokr_factor: -1,
    network_kwargs: { ignore_if_contains: [] },
  },
  save: {
    dtype: "bf16",
    save_every: 250,
    max_step_saves_to_keep: 4,
    save_format: "diffusers",
    push_to_hub: false,
  },
  train: {
    batch_size: 1,
    bypass_guidance_embedding: true,
    steps: 3000,
    gradient_accumulation: 1,
    train_unet: true,
    train_text_encoder: false,
    gradient_checkpointing: true,
    noise_scheduler: "flowmatch",
    optimizer: "adamw8bit",
    timestep_type: "sigmoid",
    content_or_style: "balanced",
    optimizer_params: { weight_decay: 1e-4 },
    unload_text_encoder: false,
    cache_text_embeddings: false,
    lr: 0.0001,
    ema_config: { use_ema: false, ema_decay: 0.99 },
    skip_first_sample: false,
    force_first_sample: false,
    disable_sampling: false,
    dtype: "bf16",
    diff_output_preservation: false,
    diff_output_preservation_multiplier: 1.0,
    diff_output_preservation_class: "person",
    switch_boundary_every: 1,
    loss_type: "mse",
  },
  logging: { log_every: 1, use_ui_logger: true },
  model: {
    quantize: true,
    qtype: "qfloat8",
    quantize_te: true,
    qtype_te: "qfloat8",
    low_vram: false,
    model_kwargs: {},
    compile: false,
  },
  sample: {
    sampler: "flowmatch",
    sample_every: 250,
    sample_start_step: 0,
    width: 1024,
    height: 1024,
    neg: "",
    seed: 42,
    walk_seed: true,
    guidance_scale: 4,
    sample_steps: 30,
    num_frames: 1,
    fps: 1,
  },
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

/**
 * The process config a job of this preset starts from, before its own settings: the base, the
 * preset's, its tier's, and for a local base model the preset's `pick.config`.
 */
export function processDefaults(
  preset: TrainingPreset,
  tier: string | null,
  local: boolean,
  concept: string | null = null,
): Json {
  // ai-toolkit's base, the model's, its LoRA type's, then its tier's (what fits the GPU).
  const typed = mergeConfig(
    mergeConfig(BASE_PROCESS, preset.config),
    (concept && preset.concepts[concept]?.config) || {},
  );
  const shaped = mergeConfig(typed, preset.tiers.find((t) => t.id === tier)?.config ?? {});
  return local ? mergeConfig(shaped, preset.pick.config) : shaped;
}

/** A value in a config by its path ("train.optimizer"), or undefined. */
export function configValue(config: Json, at: string): unknown {
  let v: unknown = config;
  for (const k of at.split(".")) v = v && typeof v === "object" ? (v as Json)[k] : undefined;
  return v;
}

/**
 * What a model's config says about the settings it takes (ai-toolkit's form hides the rest per
 * model, extensions_built_in/diffusion_models/ui.tsx): `ddpm` is SD 1.5 and SDXL (conv layers, text
 * encoder training, v-prediction, min-SNR; no quantization or timestep type), the others are
 * flow-match (quantization); `stages` is Wan 2.2's two models (and noise offset raises there);
 * `lowVram` the archs ai-toolkit offers Low VRAM for.
 */
export function modelFacts(config: Json): ModelFacts {
  const arch = String(configValue(config, "model.arch") ?? "").split(":")[0] ?? "";
  return {
    ddpm: configValue(config, "train.noise_scheduler") === "ddpm",
    stages: configValue(config, "model.model_kwargs.train_high_noise") !== undefined,
    lowVram: LOW_VRAM_ARCHS.includes(arch),
  };
}

export interface ModelFacts {
  ddpm: boolean;
  stages: boolean;
  lowVram: boolean;
}

/** ai-toolkit's form offers Low VRAM for these (`additionalSections`), of the archs Blombo has presets for. */
const LOW_VRAM_ARCHS = ["zimage", "flux2_klein_4b", "krea2", "moss_image", "wan22_14b"];
