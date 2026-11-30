/**
 * A job's ai-toolkit config (ADR-0023 §4), pure: ai-toolkit's base process config (its UI's
 * defaults, ui/src/app/jobs/new/jobConfig.ts at the pinned commit), then the model preset's
 * `config`, then its VRAM tier's, then, for a local base model, the preset's `pick.config`, then
 * the job's own text encoder and VAE files (with either base model), then the concept (timestep bias, caption dropout,
 * flips), then the job: name, paths, settings, dataset parts and samples.
 *
 * Paths: `training_folder` is the job folder and the process `name` is "output", so ai-toolkit
 * saves into <job>/output/ while the LoRA files carry the job's name (`<name>_000000250.safetensors`).
 */

import {
  configValue,
  type Json,
  type ModelFacts,
  mergeConfig,
  modelFacts,
  processDefaults,
} from "../../../shared/aitk.ts";
import {
  BETAS_OPTIMIZERS,
  cachesLatents,
  type DatasetSettings,
  epochCounts,
  epochImageCount,
  everySteps,
  type JobSettings,
  type Optimizer,
  type SampleSpec,
  sentSamples,
  type TrainingConcept,
  type TrainingJobFile,
  type TrainingPreset,
  type TrainingTier,
  trainSteps,
} from "../../../shared/training.ts";

export { mergeConfig };

/** ai-toolkit's UI defaults for one dataset entry. */
const BASE_DATASET: Json = {
  mask_path: null,
  mask_min_value: 0.1,
  default_caption: "",
  caption_ext: "txt",
  caption_dropout_rate: 0.05,
  // Off unless a part's settings ask: it writes cache folders into the job's part (ADR-0023 §3).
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
 * The dataset changes its captions' tags, so its entry carries `blombo_text` for BlomboUI's
 * caption patch (src/trainer/blombo_captions.py); without it ai-toolkit's captions are untouched.
 */
const textChanges = (s: DatasetSettings) =>
  s.shuffleTags || s.tagDropout > 0 || s.forceLowercase || s.capsChance > 0;

/**
 * One dataset part's entry: ai-toolkit's defaults, the job's concept (caption dropout, and mirrored
 * copies for a part without settings), then the part's settings (`partSettings`: its dataset's, or
 * the job's own). The
 * random image changes are albumentations transforms (ai-toolkit's `augmentations`), applied as
 * each image loads; they turn off latent caching for that dataset, which Blombo doesn't use.
 * `extra`: images listed once more past the whole repeats (`epochCounts`), added by BlomboUI's
 * patch (`blombo_extra`, src/trainer/blombo_extra.py).
 */
export function datasetEntry(
  part: { path: string; repeats: number; extra?: number; settings?: DatasetSettings },
  concept: Pick<TrainingConcept, "captionDropout" | "flipX">,
  resolution: number,
): Json {
  const s = part.settings;
  const entry: Json = {
    ...BASE_DATASET,
    caption_dropout_rate: s?.captionDropoutRate ?? concept.captionDropout,
    flip_x: s ? s.mirrorCopies : concept.flipX,
    folder_path: part.path,
    // The job's, always: a dataset's minimum size only leaves images out (copyInto).
    resolution: [resolution],
    num_repeats: part.repeats,
    ...(part.extra ? { blombo_extra: part.extra } : {}),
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
    // ai-toolkit's own, for a run without BlomboUI's caption patch (blombo_text below).
    shuffle_tokens: s.shuffleTags,
    keep_tokens: s.keepTags,
    token_dropout_rate: s.tagDropout,
    ...(textChanges(s)
      ? {
          blombo_text: {
            delimiter: s.tagDelimiter,
            keep: s.keepTags,
            shuffle: s.shuffleTags,
            dropout: s.tagDropout,
            dropout_mode: s.tagDropoutMode,
            special_mode: s.specialTagsMode,
            special: s.specialTags,
            regex: s.specialTagsRegex,
            lowercase: s.forceLowercase,
            caps: s.capsChance,
            caps_modes: s.capsModes,
          },
        }
      : {}),
    flip_y: s.flipCopies,
    // In memory, and on disk (`_latent_cache/` in the job's own copy) only when asked.
    cache_latents: cachesLatents(s),
    cache_latents_to_disk: cachesLatents(s) && s.cacheLatentsToDisk,
    is_reg: s.regularization,
    random_crop: s.randomCrop,
    random_scale: s.randomCrop && s.randomScale,
    square_crop: s.squareCrop,
    ...(s.randomTriggers.length
      ? { random_triggers: s.randomTriggers, random_triggers_max: s.randomTriggersMax }
      : {}),
    ...(s.replacements.length
      ? { replacements: s.replacements.map((r) => `${r.from}|${r.to}`) }
      : {}),
    ...(augmentations.length ? { augmentations } : {}),
  };
}

/**
 * A new job's settings: the preset's defaults, its VRAM tier's (a smaller GPU trains at a lower
 * resolution), then the form's. No samples unless the form brings some, and seed 42 unless the
 * preset or the form has another (null, the form's -1, is a new seed each run).
 */
/** A new job's training seed. */
export const START_SEED = 42;

export function startSettings(
  preset: TrainingPreset,
  concept: TrainingConcept,
  overrides: Partial<JobSettings>,
  tier: TrainingTier | null = null,
): JobSettings {
  const tuned = preset.concepts[concept.id]?.settings;
  return {
    ...preset.defaults,
    ...tuned,
    ...tier?.settings,
    // Parsed partial settings carry null for a seed they don't set.
    trainingSeed: tuned?.trainingSeed ?? preset.defaults.trainingSeed ?? START_SEED,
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
   * `epochCounts`) and, for library parts, their settings.
   */
  parts: Array<{ path: string; repeats: number; images?: number; settings?: DatasetSettings }>;
  jobDir: string;
  controlDb: string;
  /** The start LoRA's file (`startLora`, resolved in the models folders). */
  startLora?: string | null;
}

/** Only the keys whose value is set (`undefined` and `null` leave the model's). */
const only = (o: Json): Json =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/**
 * The learning rate schedule's ai-toolkit params (toolkit/scheduler.py): ai-toolkit adds
 * `total_iters` (the run's steps) itself. Cosine's `eta_min` is a rate, so the last share is
 * times the first rate; linear goes from the whole rate to that share; the warmup is always sent
 * (ai-toolkit's own default is 1000 steps).
 */
export function schedulerParams(s: JobSettings): Json | null {
  switch (s.lrScheduler) {
    case "constant_with_warmup":
      return { num_warmup_steps: s.warmupSteps };
    case "cosine":
      return { eta_min: s.lr * s.lrMinFactor };
    case "linear":
      return { start_factor: 1, end_factor: s.lrMinFactor };
    case "constant":
      return {};
    default:
      return null;
  }
}

/** Only what the model takes (`modelFacts`): the rest is left out, as ai-toolkit's form hides it. */
function forModel(s: JobSettings, facts: ModelFacts | null): JobSettings {
  if (!facts) return s;
  const { ddpm, stages, lowVram } = facts;
  return {
    ...s,
    ...(lowVram ? {} : { lowVram: null }),
    ...(ddpm
      ? {
          quantize: null,
          qtype: null,
          quantizeTe: null,
          qtypeTe: null,
          lowVram: null,
          timestepType: null,
        }
      : {
          conv: null,
          convAlpha: null,
          trainTextEncoder: null,
          vPred: null,
          minSnrGamma: null,
          guidanceRescale: null,
        }),
    ...(stages ? { noiseOffset: null } : { wanStages: null, switchEvery: null }),
  };
}

const TE_MODES = {
  keep: { unload_text_encoder: false, cache_text_embeddings: false },
  cache: { unload_text_encoder: false, cache_text_embeddings: true },
  unload: { unload_text_encoder: true, cache_text_embeddings: false },
} as const;

/**
 * The job's settings past the basics, as ai-toolkit config: only the ones set, each under its key
 * in toolkit/config_modules.py (TrainConfig, NetworkConfig, ModelConfig, SaveConfig, SampleConfig),
 * so a job that changes none trains as before, and only those the model takes (`facts`, from its
 * config). ADR-0023 → Updates (16) and (20) have the table.
 */
export function settingsConfig(settings: JobSettings, facts: ModelFacts | null = null): Json {
  const s = forModel(settings, facts);
  const params = schedulerParams(s);
  const optimizerParams = only({
    weight_decay: s.weightDecay,
    // Only the optimizers that take two (the model's own when it isn't changed).
    betas:
      s.betas && BETAS_OPTIMIZERS.includes((s.optimizer ?? "adamw8bit") as Optimizer)
        ? s.betas
        : null,
  });
  return {
    network: only({
      type: s.networkType,
      lokr_factor: s.networkType === "lokr" ? s.lokrFactor : null,
      lokr_full_rank: s.networkType === "lokr" ? s.lokrFullRank : null,
      dropout: s.networkDropout,
      conv: s.conv,
      conv_alpha: s.conv ? s.convAlpha : null,
      network_kwargs:
        s.onlyLayers || s.ignoreLayers
          ? only({ only_if_contains: s.onlyLayers, ignore_if_contains: s.ignoreLayers })
          : null,
    }),
    model: only({
      quantize: s.quantize,
      qtype: s.quantize === false ? null : s.qtype,
      quantize_te: s.quantizeTe,
      qtype_te: s.quantizeTe === false ? null : s.qtypeTe,
      low_vram: s.lowVram,
      is_v_pred: s.vPred,
      model_kwargs: s.wanStages
        ? { train_high_noise: s.wanStages !== "low", train_low_noise: s.wanStages !== "high" }
        : null,
    }),
    train: only({
      optimizer: s.optimizer,
      optimizer_params: Object.keys(optimizerParams).length ? optimizerParams : null,
      lr_scheduler: s.lrScheduler,
      lr_scheduler_params: params,
      gradient_accumulation: s.gradientAccumulation,
      max_grad_norm: s.maxGradNorm,
      timestep_type: s.timestepType,
      content_or_style: s.timestepBias,
      loss_type: s.lossType,
      min_snr_gamma: s.minSnrGamma || null,
      noise_offset: s.noiseOffset,
      ema_config:
        s.ema === null && s.emaDecay === null
          ? null
          : only({ use_ema: s.ema, ema_decay: s.emaDecay }),
      gradient_checkpointing: s.gradientCheckpointing,
      skip_first_sample: s.skipFirstSample,
      diff_output_preservation: s.dop,
      diff_output_preservation_multiplier: s.dopMultiplier,
      diff_output_preservation_class: s.dopClass || null,
      blank_prompt_preservation: s.bpp,
      blank_prompt_preservation_multiplier: s.bppMultiplier,
      reg_weight: s.regWeight,
      dtype: s.trainDtype,
      prompt_dropout_prob: s.promptDropout,
      max_loss: s.maxLoss,
      pool_datasets: s.poolDatasets,
      ...(s.textEncoderMode ? TE_MODES[s.textEncoderMode] : {}),
      train_text_encoder: s.trainTextEncoder,
      switch_boundary_every: s.switchEvery,
      force_first_sample: s.sampleOnStart,
    }),
    save: only({ dtype: s.saveDtype, max_step_saves_to_keep: s.maxSaves }),
    sample: only({
      guidance_rescale: s.guidanceRescale,
      format: s.sampleFormat,
    }),
  };
}

/**
 * One sample's item. Its seed always goes, the model's when unset: an item without one takes the
 * one before it's or, walking, the base seed plus its place, which a reorder would change.
 */
export function sampleItem(x: SampleSpec, baseSeed: number): Json {
  return only({
    prompt: x.prompt.trim(),
    neg: x.negative,
    width: x.width,
    height: x.height,
    seed: x.seed ?? baseSeed,
    sample_steps: x.steps,
    guidance_scale: x.guidance,
    network_multiplier: x.strength,
  });
}

/** What stops these settings from running, in words, or null (ai-toolkit's `validate_configs`). */
export function settingsProblem(s: JobSettings): string | null {
  if (s.dop && s.bpp)
    return "Keep the class and Keep the blank prompt can't both be on. Turn one off.";
  // ai-toolkit stops at the first step otherwise ("Cannot unload text encoder if training…").
  if (s.trainTextEncoder && (s.textEncoderMode === "cache" || s.textEncoderMode === "unload"))
    return "The text encoder can't be trained while it's cached or unloaded. Set Text encoder to Keep loaded, or turn Train the text encoder off.";
  return null;
}

export function buildAitkConfig({
  name,
  job,
  preset,
  concept,
  parts,
  jobDir,
  controlDb,
  startLora = null,
}: ConfigInput) {
  const s = job.settings;
  const counts = parts.some((p) => p.images === undefined)
    ? parts.map((p) => ({ repeats: p.repeats, extra: 0 }))
    : epochCounts(parts.map((p) => ({ ...p, images: p.images ?? 0 })));
  // Save every / Sample every in epochs: the steps an epoch takes with these parts.
  const seen = parts.some((p) => p.images === undefined)
    ? 0
    : epochImageCount(
        parts.map((p) => ({ images: p.images ?? 0, repeats: p.repeats, settings: p.settings })),
        concept.flipX,
      );
  const base = job.baseModel;
  // The job's own text encoder and VAE files, with any base model, under the loader's keys.
  const own = {
    model: {
      ...(preset.pick.textEncoder && base.textEncoder
        ? { [preset.pick.textEncoder]: base.textEncoder }
        : {}),
      ...(preset.pick.vae && base.vae ? { [preset.pick.vae]: base.vae } : {}),
    },
  };
  // A local base model also says where ai-toolkit takes the parts it has no file for.
  const files = base.kind === "local" ? mergeConfig(preset.pick.config, own) : own;
  const shaped = mergeConfig(processDefaults(preset, job.tier, false, concept.id), files);
  // The concept's timestep bias, under the job's settings (which win where they're set).
  const process = mergeConfig(shaped, {
    training_folder: jobDir,
    name: "output",
    sqlite_db_path: controlDb,
    trigger_word: job.triggerWord || null,
    // The run's seed is a process key (jobs/process/BaseTrainProcess.py).
    ...(s.trainingSeed !== null ? { training_seed: s.trainingSeed } : {}),
    network: {
      linear: s.rank,
      linear_alpha: s.alpha,
      ...(startLora ? { pretrained_lora_path: startLora } : {}),
    },
    save: { save_every: everySteps(s.saveEvery, s.saveEveryUnit, seen, s) },
    datasets: parts.map((p, i) => datasetEntry({ ...p, ...counts[i] }, concept, s.resolution)),
    train: {
      content_or_style: concept.contentOrStyle,
      batch_size: s.batchSize,
      steps: trainSteps(s, seen),
      lr: s.lr,
      disable_sampling: sentSamples(s).length === 0,
    },
    model: { name_or_path: base.kind === "local" ? base.path : base.repo },
    sample: {
      sample_every: everySteps(s.sampleEvery, s.sampleEveryUnit, seen, s),
      // Counted like Sample every; 0 is from the start whatever the unit.
      ...(s.sampleStartStep !== null
        ? {
            sample_start_step: s.sampleStartStep
              ? everySteps(s.sampleStartStep, s.sampleEveryUnit, seen, s)
              : 0,
          }
        : {}),
      width: s.resolution,
      height: s.resolution,
      samples: sentSamples(s).map((x) =>
        sampleItem(x, (configValue(shaped, "sample.seed") as number | undefined) ?? 42),
      ),
    },
  });
  const tuned = mergeConfig(process, settingsConfig(s, modelFacts(shaped)));
  return {
    job: "extension",
    config: { name, process: [tuned] },
    meta: { name: "[name]", version: "1.0" },
  };
}
