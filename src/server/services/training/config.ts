/**
 * A job's ai-toolkit config (ADR-0023 §4), pure: ai-toolkit's base process config (its UI's
 * defaults, ui/src/app/jobs/new/jobConfig.ts at the pinned commit), then the model preset's
 * `config`, then its VRAM tier's, then, for a local base model, the preset's `pick.config` and
 * the picked text encoder and VAE files, then the concept (timestep bias, caption dropout,
 * flips), then the job: name, paths, settings, dataset parts and sample prompts.
 *
 * Paths: `training_folder` is the job folder and the process `name` is "output", so ai-toolkit
 * saves into <job>/output/ while the LoRA files carry the job's name (`<name>_000000250.safetensors`).
 */
import type {
  DatasetSettings,
  JobSettings,
  TrainingConcept,
  TrainingJobFile,
  TrainingPreset,
  TrainingTier,
} from "../../../shared/training.ts";
import { epochRepeats, trainingResolution } from "../../../shared/training.ts";

type Json = Record<string, unknown>;

/** ai-toolkit's UI defaults for a LoRA job (the arch-neutral part). */
const BASE_PROCESS: Json = {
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

/** ai-toolkit's UI defaults for one dataset entry. */
const BASE_DATASET: Json = {
  mask_path: null,
  mask_min_value: 0.1,
  default_caption: "",
  caption_ext: "txt",
  caption_dropout_rate: 0.05,
  // Off on purpose: it would write cache folders into the dataset parts (ADR-0023 §3).
  cache_latents_to_disk: false,
  is_reg: false,
  network_weight: 1,
  controls: [],
  shrink_video_to_frames: true,
  num_frames: 1,
  flip_x: false,
  flip_y: false,
};

/**
 * One dataset part's entry: ai-toolkit's defaults, the job's concept (caption dropout, and mirrored
 * copies for a part without settings), then the part's settings (`partSettings`: its dataset's, or
 * the job's own). The
 * random image changes are albumentations transforms (ai-toolkit's `augmentations`), applied as
 * each image loads; they turn off latent caching for that dataset, which Blombo doesn't use.
 */
export function datasetEntry(
  part: { path: string; repeats: number; settings?: DatasetSettings },
  concept: Pick<TrainingConcept, "captionDropout" | "flipX">,
  resolution: number,
): Json {
  const s = part.settings;
  const entry: Json = {
    ...BASE_DATASET,
    caption_dropout_rate: concept.captionDropout,
    flip_x: s ? s.mirrorCopies : concept.flipX,
    folder_path: part.path,
    resolution: [s?.trainingSize ? trainingResolution(s.trainingSize) : resolution],
    num_repeats: part.repeats,
  };
  if (!s) return entry;
  const augmentations: Json[] = [];
  if (s.randomFlip) augmentations.push({ method: "HorizontalFlip", params: { p: 0.5 } });
  if (s.rotate > 0) augmentations.push({ method: "Rotate", params: { limit: s.rotate, p: 1 } });
  if (s.brightness || s.contrast || s.saturation || s.hue)
    // Every value given: albumentations' ColorJitter changes each by 0.2 when one is left out.
    augmentations.push({
      method: "ColorJitter",
      params: {
        brightness: s.brightness,
        contrast: s.contrast,
        saturation: s.saturation,
        hue: s.hue,
        p: 1,
      },
    });
  return {
    ...entry,
    default_caption: s.defaultCaption,
    loss_multiplier: s.lossWeight,
    shuffle_tokens: s.shuffleTags,
    keep_tokens: s.keepTags,
    token_dropout_rate: s.tagDropout,
    ...(augmentations.length ? { augmentations } : {}),
  };
}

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
 * A new job's settings: the preset's defaults, its VRAM tier's (a smaller GPU trains at a lower
 * resolution), the concept's sample prompts, then the form's.
 */
export function startSettings(
  preset: TrainingPreset,
  concept: TrainingConcept,
  overrides: Partial<JobSettings>,
  tier: TrainingTier | null = null,
): JobSettings {
  return {
    ...preset.defaults,
    ...tier?.settings,
    samplePrompts: concept.samplePrompts,
    ...overrides,
  };
}

export interface ConfigInput {
  name: string;
  job: TrainingJobFile;
  preset: TrainingPreset;
  concept: TrainingConcept;
  /**
   * Absolute dataset part folders, their repeats, image counts (for parts balanced by samples:
   * `epochRepeats`) and, for library parts, their settings.
   */
  parts: Array<{ path: string; repeats: number; images?: number; settings?: DatasetSettings }>;
  jobDir: string;
  controlDb: string;
}

export function buildAitkConfig({
  name,
  job,
  preset,
  concept,
  parts,
  jobDir,
  controlDb,
}: ConfigInput) {
  const s = job.settings;
  const repeats = parts.some((p) => p.images === undefined)
    ? parts.map((p) => p.repeats)
    : epochRepeats(parts.map((p) => ({ ...p, images: p.images ?? 0 })));
  const tier = preset.tiers.find((t) => t.id === job.tier);
  const base = job.baseModel;
  // A local base model: its files, and where ai-toolkit takes the parts it has no file for.
  const files =
    base.kind === "local"
      ? mergeConfig(preset.pick.config, {
          model: {
            ...(preset.pick.textEncoder && base.textEncoder
              ? { [preset.pick.textEncoder]: base.textEncoder }
              : {}),
            ...(preset.pick.vae && base.vae ? { [preset.pick.vae]: base.vae } : {}),
          },
        })
      : {};
  const shaped = mergeConfig(
    mergeConfig(mergeConfig(BASE_PROCESS, preset.config), tier?.config ?? {}),
    files,
  );
  const process = mergeConfig(shaped, {
    training_folder: jobDir,
    name: "output",
    sqlite_db_path: controlDb,
    trigger_word: job.triggerWord || null,
    network: { linear: s.rank, linear_alpha: s.alpha },
    save: { save_every: s.saveEvery },
    datasets: parts.map((p, i) =>
      datasetEntry({ ...p, repeats: repeats[i] ?? p.repeats }, concept, s.resolution),
    ),
    train: {
      content_or_style: concept.contentOrStyle,
      batch_size: s.batchSize,
      steps: s.steps,
      lr: s.lr,
      disable_sampling: s.samplePrompts.length === 0,
    },
    model: { name_or_path: base.kind === "local" ? base.path : base.repo },
    sample: {
      sample_every: s.sampleEvery,
      width: s.resolution,
      height: s.resolution,
      samples: s.samplePrompts.map((prompt) => ({ prompt })),
    },
  });
  return {
    job: "extension",
    config: { name, process: [process] },
    meta: { name: "[name]", version: "1.0" },
  };
}
