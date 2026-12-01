/**
 * A job's OneTrainer config (ADR-0024 §4), pure. OneTrainer fills in its own defaults
 * (TrainConfig.default_values), so the config holds only:
 *   1. the model preset's OneTrainer config (its preset file), its LoRA type's tuning, its VRAM
 *      tier's (each one of OneTrainer's own preset files);
 *   2. the job's settings that are set (`settingsConfig`; null ones leave 1. as it is);
 *   3. BlomboUI's own: the model type, base model and its files, the job's folders, the dataset
 *      parts as concepts, the samples, and what the launcher needs (no TensorBoard server,
 *      Continue from the newest backup, a backup before the final save).
 *
 * The job folder: OneTrainer's workspace is <job>/output/ (save/, backup/, samples/,
 * tensorboard/, config/), its cache <job>/cache/, the final LoRA <job>/output/<job>.safetensors,
 * and every file it names starts with "<job>-".
 */
import path from "node:path";
import {
  configAt,
  configValue,
  type Json,
  type ModelFacts,
  mergeConfig,
  modelFacts,
} from "../../../shared/onetrainer.ts";
import {
  type DatasetSettings,
  type JobSettings,
  sentSamples,
  type TrainingConcept,
  type TrainingJobFile,
  type TrainingPreset,
  type TrainingTier,
} from "../../../shared/training.ts";

export { mergeConfig };

/** The files a job's base model gives OneTrainer, resolved to absolute paths. */
export interface BaseFiles {
  /** A local base model file (`pick.model` says where it goes), else null (the repo). */
  model: string | null;
  textEncoder: string | null;
  vae: string | null;
}

export interface ConfigInput {
  name: string;
  job: TrainingJobFile;
  preset: TrainingPreset;
  /** The job's dataset parts: absolute folders, their repeats, and their settings when known. */
  parts: Array<{ name: string; path: string; repeats: number; settings?: DatasetSettings }>;
  jobDir: string;
  base: BaseFiles;
  /** The start LoRA's file (`startLora`, resolved in the models folders). */
  startLora?: string | null;
  /**
   * OneTrainer's defaults per optimizer (presets/training/optimizers.json): its UI fills them in
   * when an optimizer is picked, and a headless config gets none (AdamW would otherwise run
   * unfused with stochastic rounding).
   */
  optimizers: Record<string, Json>;
}

/**
 * A new job's settings: the preset's defaults, its LoRA type's tuning, its VRAM tier's, then
 * the form's.
 */
export function startSettings(
  preset: TrainingPreset,
  concept: TrainingConcept,
  overrides: Partial<JobSettings>,
  tier: TrainingTier | null = null,
): JobSettings {
  return {
    ...preset.defaults,
    ...preset.concepts[concept.id]?.settings,
    ...tier?.settings,
    ...overrides,
  };
}

/** The OneTrainer config the job's model, tier and type give, before its own settings. */
export function presetConfig(preset: TrainingPreset, tier: string | null, concept: string): Json {
  return mergeConfig(
    mergeConfig(preset.config, preset.concepts[concept]?.config ?? {}),
    preset.tiers.find((t) => t.id === tier)?.config ?? {},
  );
}

/** Only the keys whose value is set (`undefined` and `null` leave the model's). */
const only = (pairs: Array<[string, unknown]>): Json =>
  pairs
    .filter(([, v]) => v !== undefined && v !== null)
    .reduce<Json>((out, [at, v]) => mergeConfig(out, configAt(at, v)), {});

/**
 * The job's settings as OneTrainer config: only the ones that are set, each where the model
 * takes it (`modelFacts`: the unet or the transformer, one or two text encoders; a setting the
 * model doesn't take is left out, as OneTrainer's own form doesn't offer it).
 */
export function settingsConfig(s: JobSettings, facts: ModelFacts): Json {
  const d = facts.denoiser;
  const encoders = facts.textEncoders === 2 ? ["text_encoder", "text_encoder_2"] : ["text_encoder"];
  const each = (key: string, v: unknown): Array<[string, unknown]> =>
    encoders.map((e) => [`${e}.${key}`, v]);
  const lokr = s.peftType === "LOKR";
  return only([
    ["epochs", s.epochs],
    ["batch_size", s.batchSize],
    ["resolution", String(s.resolution)],
    ["learning_rate", s.lr],
    [lokr ? "lokr_dim" : "lora_rank", s.rank],
    ["lora_alpha", s.alpha],
    ["save_every", s.saveEvery],
    ["save_every_unit", s.saveEveryUnit],
    ["sample_after", s.sampleEvery],
    ["sample_after_unit", s.sampleEveryUnit],
    ["gradient_accumulation_steps", s.gradientAccumulation],
    ["optimizer.optimizer", s.optimizer],
    ["optimizer.weight_decay", s.weightDecay],
    ["optimizer.beta1", s.betas?.[0]],
    ["optimizer.beta2", s.betas?.[1]],
    ["learning_rate_scheduler", s.lrScheduler],
    ["learning_rate_warmup_steps", s.warmupSteps],
    ["learning_rate_min_factor", s.lrMinFactor],
    ["learning_rate_cycles", s.lrCycles],
    ["clip_grad_norm", s.clipGradNorm],
    ["train_dtype", s.trainDtype],
    ["attention_mechanism", s.attention],
    ["compile", s.compile],
    [`${d}.weight_dtype`, s.modelDtype],
    [`${d}.offload_fraction`, d === "transformer" ? s.modelOffload : null],
    [`${d}.gradient_checkpointing`, s.gradientCheckpointing],
    ["transformer.activation_offloading", d === "transformer" ? s.activationOffloading : null],
    ...each("weight_dtype", s.textEncoderDtype),
    ["text_encoder.offload_fraction", facts.textEncoderOffload ? s.textEncoderOffload : null],
    ...(facts.trainTextEncoder
      ? [
          ...each("train", s.trainTextEncoder),
          ...each("learning_rate", s.textEncoderLr),
          ["text_encoder_layer_skip", s.clipSkip] as [string, unknown],
          ...(facts.textEncoders === 2
            ? [["text_encoder_2_layer_skip", s.clipSkip] as [string, unknown]]
            : []),
        ]
      : []),
    ["text_encoder.dropout_probability", s.captionDropout],
    ["vae.weight_dtype", s.vaeDtype],
    ["latent_caching", s.latentCaching],
    ["peft_type", s.peftType],
    ["lora_decompose", s.dora],
    ["dropout_probability", s.loraDropout],
    ["lora_weight_dtype", s.loraWeightDtype],
    ["lokr_decompose_factor", lokr ? s.lokrFactor : null],
    ["layer_filter", s.layerFilter],
    ["layer_filter_preset", s.layerFilter === null ? null : "custom"],
    ["layer_filter_regex", s.layerFilterRegex],
    ["quantization.layer_filter", s.quantizeFilter],
    ["quantization.layer_filter_preset", s.quantizeFilter === null ? null : "custom"],
    ["timestep_distribution", s.timestepDistribution],
    ["timestep_shift", s.timestepShift],
    ["dynamic_timestep_shifting", facts.dynamicShift ? s.dynamicShift : null],
    ["noising_weight", s.noisingWeight],
    ["noising_bias", s.noisingBias],
    ["min_noising_strength", s.minNoising],
    ["max_noising_strength", s.maxNoising],
    ["offset_noise_weight", s.offsetNoise],
    ["generalized_offset_noise", facts.ddpm ? s.generalizedOffsetNoise : null],
    ["perturbation_noise_weight", s.perturbationNoise],
    ["rescale_noise_scheduler_to_zero_terminal_snr", facts.ddpm ? s.zeroTerminalSnr : null],
    ["mse_strength", s.mseStrength],
    ["mae_strength", s.maeStrength],
    ["log_cosh_strength", s.logCoshStrength],
    ["huber_strength", s.huberStrength],
    ["huber_delta", s.huberDelta],
    ["loss_weight_fn", s.lossWeight],
    ["loss_weight_strength", s.lossWeightStrength],
    ["loss_scaler", s.lossScaler],
    ["ema", s.ema],
    ["ema_decay", s.emaDecay],
    ["ema_update_step_interval", s.emaInterval],
    ["save_skip_first", s.saveSkipFirst],
    ["output_dtype", s.outputDtype],
    ["output_model_format", s.outputFormat],
    ["backup_after", s.backupEvery],
    ["backup_after_unit", s.backupEveryUnit],
    ["rolling_backup", s.backupsKept === null ? null : s.backupsKept > 0],
    ["rolling_backup_count", s.backupsKept || null],
    ["sample_skip_first", s.sampleSkipFirst],
    ["sample_image_format", s.sampleFormat],
  ]);
}

/** Random capitalization's kinds as OneTrainer's CapitalizeTags reads them. */
const CAPS = { capslock: "capslock", title: "title", first: "first", random: "random" } as const;
const DROPOUT_MODES = { full: "FULL", random: "RANDOM", weighted: "RANDOM WEIGHTED" } as const;

/**
 * One dataset part as a OneTrainer concept: its folder (the job's own copy), its balancing, and
 * its dataset settings (OneTrainer's concept settings, which BlomboUI's are modeled on).
 */
export function conceptEntry(part: ConfigInput["parts"][number], seed: number | null): Json {
  const s = part.settings;
  const bySamples = s?.balance === "samples";
  const entry: Json = {
    name: part.name,
    path: part.path,
    enabled: true,
    type: "STANDARD",
    include_subdirectories: false,
    image_variations: 1,
    text_variations: 1,
    balancing: bySamples ? s.samples : part.repeats,
    balancing_strategy: bySamples ? "SAMPLES" : "REPEATS",
    loss_weight: s?.lossWeight ?? 1,
    ...(seed !== null ? { seed } : {}),
    text: { prompt_source: "sample" },
  };
  if (!s) return entry;
  return {
    ...entry,
    type: s.regularization ? "PRIOR_PREDICTION" : "STANDARD",
    image_variations: s.imageVariations,
    text_variations: s.textVariations,
    image: {
      enable_crop_jitter: s.cropJitter,
      enable_random_flip: s.randomFlip,
      enable_random_rotate: s.rotate > 0,
      random_rotate_max_angle: s.rotate,
      enable_random_brightness: s.brightness > 0,
      random_brightness_max_strength: s.brightness,
      enable_random_contrast: s.contrast > 0,
      random_contrast_max_strength: s.contrast,
      enable_random_saturation: s.saturation > 0,
      random_saturation_max_strength: s.saturation,
      enable_random_hue: s.hue > 0,
      random_hue_max_strength: s.hue,
    },
    text: {
      prompt_source: "sample",
      enable_tag_shuffling: s.shuffleTags,
      tag_delimiter: s.tagDelimiter,
      keep_tags_count: s.keepTags,
      tag_dropout_enable: s.tagDropout > 0,
      tag_dropout_mode: DROPOUT_MODES[s.tagDropoutMode],
      tag_dropout_probability: s.tagDropout,
      tag_dropout_special_tags_mode: s.specialTagsMode.toUpperCase(),
      tag_dropout_special_tags: s.specialTags.join(s.tagDelimiter),
      tag_dropout_special_tags_regex: s.specialTagsRegex,
      caps_randomize_enable: s.capsChance > 0,
      caps_randomize_mode: s.capsModes.map((m) => CAPS[m]).join(", "),
      caps_randomize_probability: s.capsChance,
      caps_randomize_lowercase: s.forceLowercase,
    },
  };
}

/** The job's samples as OneTrainer's SampleConfig, every value given (see `TrainingPreset.sample`). */
export function sampleEntries(job: TrainingJobFile, preset: TrainingPreset): Json[] {
  const d = preset.sample;
  return sentSamples(job.settings).map((x) => ({
    enabled: true,
    prompt: fillPrompt(x.prompt, job.triggerWord),
    negative_prompt: x.negative ?? "",
    width: x.width ?? job.settings.resolution,
    height: x.height ?? job.settings.resolution,
    seed: x.seed ?? 42,
    random_seed: false,
    diffusion_steps: x.steps ?? d.steps,
    cfg_scale: x.guidance ?? d.guidance,
    noise_scheduler: d.scheduler,
  }));
}

/** `[trigger]` (and `[name]`) become the trigger word, or nothing without one. */
const fillPrompt = (prompt: string, trigger: string) =>
  prompt.replaceAll("[trigger]", trigger).replaceAll("[name]", trigger).replace(/\s+/g, " ").trim();

/** The final LoRA's name in output/. */
export const finalLora = (name: string) => `${name}.safetensors`;

export function buildOneTrainerConfig({
  name,
  job,
  preset,
  parts,
  jobDir,
  base,
  startLora,
  optimizers,
}: ConfigInput): Json {
  const facts = modelFacts(preset.modelType);
  const shaped = mergeConfig(
    presetConfig(preset, job.tier, job.concept),
    settingsConfig(job.settings, facts),
  );
  const optimizer = String(configValue(shaped, "optimizer.optimizer") ?? "ADAMW");
  // The optimizer's defaults first, then what the preset and the job set.
  const withOptimizer = mergeConfig(shaped, {
    optimizer: mergeConfig(
      { ...optimizers[optimizer], optimizer },
      (shaped.optimizer as Json | undefined) ?? {},
    ),
  });
  const output = path.join(jobDir, "output");
  const samples = sampleEntries(job, preset);
  const pick = preset.pick;
  const repo = job.baseModel.kind === "hf" ? job.baseModel.repo : preset.hfRepo;
  const files = only([
    ["base_model_name", base.model && pick.model === "base_model_name" ? base.model : repo],
    [pick.model, pick.model === "base_model_name" ? null : base.model],
    [pick.textEncoder ?? "", pick.textEncoder ? base.textEncoder : null],
    [pick.vae ?? "", pick.vae ? base.vae : null],
  ]);
  const own: Json = {
    training_method: "LORA",
    model_type: preset.modelType,
    workspace_dir: output,
    cache_dir: path.join(jobDir, "cache"),
    output_model_destination: path.join(output, finalLora(name)),
    save_filename_prefix: `${name}-`,
    lora_model_name: startLora ?? "",
    tensorboard: false,
    samples_to_tensorboard: false,
    continue_last_backup: true,
    backup_before_save: true,
    concepts: parts.map((p) => conceptEntry(p, job.settings.seed)),
    samples,
    ...(samples.length ? {} : { sample_after_unit: "NEVER" }),
  };
  return mergeConfig(mergeConfig(withOptimizer, files), own);
}

/** What a built config trains: its epochs (for the progress before the run reports). */
export const configEpochs = (config: Json): number => Number(configValue(config, "epochs")) || 0;
