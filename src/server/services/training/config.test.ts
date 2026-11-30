/**
 * ai-toolkit's config for every model preset × concept file, and each smaller VRAM tier: a change
 * to the builder, a preset or a concept shows up as a snapshot diff (ADR-0023 §4). The default
 * concept on the biggest tier keeps the plain preset key, so its snapshot is the config jobs had
 * before concepts and tiers. Paths are made up.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { configValue, processDefaults } from "../../../shared/aitk.ts";
import { salvage } from "../../../shared/salvage.ts";
import {
  DatasetSettings,
  DEFAULT_CONCEPT,
  JobSettings,
  migrateSampleSettings,
  pickTier,
  presetChoices,
  SampleSpec,
  TrainingConcept,
  TrainingJobFile,
  TrainingPreset,
  TrainingTier,
  trainSteps,
} from "../../../shared/training.ts";
import {
  buildAitkConfig,
  datasetEntry,
  mergeConfig,
  sampleItem,
  schedulerParams,
  settingsConfig,
  settingsProblem,
  startSettings,
} from "./config.ts";

const dir = fileURLToPath(new URL("../../../../presets/training", import.meta.url));
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
const presets = fs
  .readdirSync(path.join(dir, "models"))
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => TrainingPreset.parse(read(`models/${f}`)));
const concepts = TrainingConcept.array().parse(read("concepts.json"));

const jobDir = "C:/path/to/training/blmb_test_v1";

/** The concept's prompts as samples, each left to the model. */
const sampled = (c: TrainingConcept) =>
  c.samplePrompts.map((prompt, i) => SampleSpec.parse({ id: `s${i}`, prompt }));

describe("buildAitkConfig", () => {
  // Every concept on the biggest tier, and every other tier with the default concept.
  const cases = presets.flatMap((preset) => {
    const [top = null, ...smaller] = preset.tiers;
    const character = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    return [
      ...concepts.map((concept) => {
        const key = concept.id === DEFAULT_CONCEPT ? preset.id : `${preset.id} · ${concept.id}`;
        return [key, preset, concept, top] as const;
      }),
      ...(character
        ? smaller.map((t) => [`${preset.id} @ ${t.id}`, preset, character, t] as const)
        : []),
    ];
  });

  it.each(cases)("%s", (_, preset, concept, tier) => {
    const job = TrainingJobFile.parse({
      preset: preset.id,
      concept: concept.id,
      // A local pick, with a text encoder and VAE file where the preset takes them.
      baseModel: preset.sources.includes("local")
        ? {
            kind: "local",
            path: `C:/path/to/models/${preset.pick.kind}/base.safetensors`,
            textEncoder: preset.pick.textEncoder
              ? "C:/path/to/models/text_encoders/te.safetensors"
              : null,
            vae: preset.pick.vae ? "C:/path/to/models/vae/vae.safetensors" : null,
          }
        : { kind: "hf", repo: preset.hfRepo },
      triggerWord: "blmb",
      tier: tier?.id ?? null,
      settings: startSettings(preset, concept, { samples: sampled(concept) }, tier),
      createdAt: "2026-11-26T00:00:00.000Z",
    });
    const config = buildAitkConfig({
      name: "blmb_test_v1",
      job,
      preset,
      concept,
      parts: [
        { path: `${jobDir}/dataset/steve_100`, repeats: 100 },
        { path: `${jobDir}/dataset/alex_50`, repeats: 50 },
      ],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    });
    expect(config).toMatchSnapshot();
  });

  it("every model says what its text encoder and VAE are: a file pick, or a fixed source", () => {
    for (const preset of presets)
      for (const role of ["textEncoder", "vae"] as const)
        expect(
          !!preset.pick[role] !== !!preset.fixed[role],
          `${preset.id}: ${role} needs a pick key or a fixed text, not both`,
        ).toBe(true);
  });

  it("sends a text encoder and VAE file with the model's repo too", () => {
    const preset = presets.find((p) => p.id === "moss_image");
    const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    if (!preset || !concept) throw new Error("no preset");
    const job = TrainingJobFile.parse({
      preset: preset.id,
      baseModel: {
        kind: "hf",
        repo: preset.hfRepo,
        textEncoder: "C:/path/to/models/text_encoders/te.safetensors",
        vae: "C:/path/to/models/vae/vae.safetensors",
      },
      triggerWord: "blmb",
      settings: startSettings(preset, concept, {}, preset.tiers[0] ?? null),
      createdAt: "2026-11-30T00:00:00.000Z",
    });
    const config = buildAitkConfig({
      name: "own_files_v1",
      job,
      preset,
      concept,
      parts: [{ path: `${jobDir}/dataset/steve_10`, repeats: 10 }],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    });
    expect(config.config.process[0]?.model).toMatchObject({
      name_or_path: preset.hfRepo,
      te_name_or_path: "C:/path/to/models/text_encoders/te.safetensors",
      vae_path: "C:/path/to/models/vae/vae.safetensors",
    });
  });

  it("gives a library part with untouched settings its dataset entry", () => {
    const preset = presets.find((p) => p.id === "sd15");
    const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    if (!preset || !concept) throw new Error("no preset");
    const job = TrainingJobFile.parse({
      preset: preset.id,
      baseModel: { kind: "local", path: "C:/path/to/models/checkpoints/base.safetensors" },
      triggerWord: "blmb",
      settings: startSettings(preset, concept, {}),
      createdAt: "2026-11-28T00:00:00.000Z",
    });
    const config = buildAitkConfig({
      name: "library_part_v1",
      job,
      preset,
      concept,
      parts: [
        {
          path: `${jobDir}/dataset/steve_10`,
          repeats: 10,
          images: 4,
          settings: DatasetSettings.parse({}),
        },
      ],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    });
    expect(config.config.process[0]?.datasets).toMatchSnapshot();
  });

  it("saves and samples every so many epochs in the steps an epoch takes", () => {
    const preset = presets.find((p) => p.sources.includes("hf"));
    const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    if (!preset || !concept) throw new Error("no preset");
    const job = TrainingJobFile.parse({
      preset: preset.id,
      baseModel: { kind: "hf", repo: preset.hfRepo },
      settings: {
        ...startSettings(preset, concept, {}, preset.tiers[0] ?? null),
        batchSize: 2,
        gradientAccumulation: null,
        saveEvery: 2,
        saveEveryUnit: "epochs",
        sampleEvery: 3,
        sampleEveryUnit: "steps",
      },
      createdAt: "2026-11-28T00:00:00.000Z",
    });
    const config = buildAitkConfig({
      name: "every_v1",
      job,
      preset,
      concept,
      // 10 × 2 + 5 × 4 = 40 images an epoch: 20 steps of 2.
      parts: [
        { path: `${jobDir}/dataset/steve_2`, repeats: 2, images: 10 },
        { path: `${jobDir}/dataset/alex_4`, repeats: 4, images: 5 },
      ],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    });
    const process = config.config.process[0] as {
      save: { save_every: number };
      sample: { sample_every: number };
    };
    expect(process.save.save_every).toBe(40);
    expect(process.sample.sample_every).toBe(3);
  });

  it("lists exactly a part's samples: whole repeats and the rest as blombo_extra", () => {
    const preset = presets.find((p) => p.sources.includes("hf"));
    const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    if (!preset || !concept) throw new Error("no preset");
    const job = TrainingJobFile.parse({
      preset: preset.id,
      baseModel: { kind: "hf", repo: preset.hfRepo },
      settings: {
        ...startSettings(preset, concept, {}, preset.tiers[0] ?? null),
        batchSize: 1,
        gradientAccumulation: null,
        saveEvery: 1,
        saveEveryUnit: "epochs",
      },
      createdAt: "2026-11-28T00:00:00.000Z",
    });
    const config = buildAitkConfig({
      name: "samples_v1",
      job,
      preset,
      concept,
      parts: [
        {
          path: `${jobDir}/dataset/steve_1`,
          repeats: 1,
          images: 35,
          settings: DatasetSettings.parse({ balance: "samples", samples: 150 }),
        },
        { path: `${jobDir}/dataset/alex_4`, repeats: 4, images: 5 },
      ],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    });
    const process = config.config.process[0] as {
      save: { save_every: number };
      datasets: Array<Record<string, unknown>>;
    };
    expect(process.datasets[0]).toMatchObject({ num_repeats: 4, blombo_extra: 10 });
    expect(process.datasets[1]).toMatchObject({ num_repeats: 4 });
    expect(process.datasets[1]).not.toHaveProperty("blombo_extra");
    // 150 + 5 × 4 images an epoch.
    expect(process.save.save_every).toBe(170);
  });

  it("has the default concept, with ai-toolkit's own defaults", () => {
    expect(concepts.find((c) => c.id === DEFAULT_CONCEPT)).toMatchObject({
      contentOrStyle: "balanced",
      captionDropout: 0.05,
      flipX: false,
    });
  });

  it("reads a job.json from before concepts as the default concept", () => {
    const old = TrainingJobFile.parse({
      preset: "sd15",
      baseModel: { kind: "local", path: "C:/path/to/base.safetensors" },
      settings: { ...presets[0]?.defaults, samplePrompts: [] },
      createdAt: "2026-11-20T00:00:00.000Z",
    });
    expect(old.concept).toBe(DEFAULT_CONCEPT);
  });
});

describe("settingsConfig", () => {
  const sd15 = presets.find((p) => p.id === "sd15");
  if (!sd15) throw new Error("no sd15 preset");
  const settings = (over: object = {}) => JobSettings.parse({ ...sd15.defaults, ...over });

  it("leaves everything to the model while nothing is set", () => {
    expect(settingsConfig(settings())).toEqual({
      network: {},
      model: {},
      train: {},
      save: {},
      sample: {},
    });
  });

  it("puts each set value under ai-toolkit's key", () => {
    expect(
      settingsConfig(
        settings({
          optimizer: "prodigy",
          weightDecay: 0.01,
          gradientAccumulation: 4,
          maxGradNorm: 0.5,
          networkType: "lokr",
          lokrFactor: 8,
          networkDropout: 0.1,
          timestepType: "shift",
          timestepBias: "content",
          lossType: "mae",
          minSnrGamma: 5,
          noiseOffset: 0.05,
          ema: true,
          emaDecay: 0.999,
          gradientCheckpointing: false,
          saveDtype: "fp16",
          maxSaves: 10,
          skipFirstSample: true,
          dop: true,
          dopMultiplier: 0.5,
          dopClass: "woman",
        }),
      ),
    ).toEqual({
      network: { type: "lokr", lokr_factor: 8, dropout: 0.1 },
      model: {},
      train: {
        optimizer: "prodigy",
        optimizer_params: { weight_decay: 0.01 },
        gradient_accumulation: 4,
        max_grad_norm: 0.5,
        timestep_type: "shift",
        content_or_style: "content",
        loss_type: "mae",
        min_snr_gamma: 5,
        noise_offset: 0.05,
        ema_config: { use_ema: true, ema_decay: 0.999 },
        gradient_checkpointing: false,
        skip_first_sample: true,
        diff_output_preservation: true,
        diff_output_preservation_multiplier: 0.5,
        diff_output_preservation_class: "woman",
      },
      save: { dtype: "fp16", max_step_saves_to_keep: 10 },
      sample: {},
    });
  });

  it("puts the newer settings under their keys", () => {
    const c = settingsConfig(
      settings({
        optimizer: "lion8bit",
        weightDecay: 0.01,
        betas: [0.95, 0.98],
        networkType: "lokr",
        lokrFullRank: false,
        onlyLayers: ["attn"],
        quantize: true,
        qtype: "uint4",
        quantizeTe: false,
        qtypeTe: "uint4",
        lowVram: true,
        vPred: true,
        wanStages: "high",
        switchEvery: 10,
        bpp: true,
        bppMultiplier: 0.5,
        regWeight: 0.7,
        trainDtype: "fp16",
        promptDropout: 0.1,
        maxLoss: 2,
        poolDatasets: true,
        textEncoderMode: "unload",
        trainTextEncoder: true,
        guidanceRescale: 0.7,
        sampleOnStart: true,
        sampleFormat: "png",
      }),
    );
    expect(c).toEqual({
      network: {
        type: "lokr",
        lokr_full_rank: false,
        network_kwargs: { only_if_contains: ["attn"] },
      },
      model: {
        quantize: true,
        qtype: "uint4",
        quantize_te: false,
        low_vram: true,
        is_v_pred: true,
        model_kwargs: { train_high_noise: true, train_low_noise: false },
      },
      train: {
        optimizer: "lion8bit",
        optimizer_params: { weight_decay: 0.01, betas: [0.95, 0.98] },
        blank_prompt_preservation: true,
        blank_prompt_preservation_multiplier: 0.5,
        reg_weight: 0.7,
        dtype: "fp16",
        prompt_dropout_prob: 0.1,
        max_loss: 2,
        pool_datasets: true,
        unload_text_encoder: true,
        cache_text_embeddings: false,
        train_text_encoder: true,
        switch_boundary_every: 10,
        force_first_sample: true,
      },
      save: {},
      sample: {
        guidance_rescale: 0.7,
        format: "png",
      },
    });
    // Betas only for the optimizers that take two.
    expect(settingsConfig(settings({ optimizer: "adafactor", betas: [0.9, 0.99] })).train).toEqual({
      optimizer: "adafactor",
    });
    // Conv alpha only with conv layers.
    expect(settingsConfig(settings({ conv: 0, convAlpha: 8 })).network).toEqual({ conv: 0 });
  });

  it("leaves out what the model doesn't take, as ai-toolkit's form hides it", () => {
    const all = settings({
      conv: 16,
      convAlpha: 8,
      trainTextEncoder: true,
      vPred: true,
      minSnrGamma: 5,
      guidanceRescale: 0.5,
      quantize: true,
      lowVram: true,
      timestepType: "shift",
      noiseOffset: 0.05,
      wanStages: "low",
      switchEvery: 5,
    });
    const sd = settingsConfig(all, { ddpm: true, stages: false, lowVram: false });
    expect(sd.network).toEqual({ conv: 16, conv_alpha: 8 });
    expect(sd.model).toEqual({ is_v_pred: true });
    expect(sd.train).toMatchObject({
      train_text_encoder: true,
      min_snr_gamma: 5,
      noise_offset: 0.05,
    });
    expect(sd.train).not.toHaveProperty("timestep_type");
    expect(sd.train).not.toHaveProperty("switch_boundary_every");
    const wan = settingsConfig(all, { ddpm: false, stages: true, lowVram: true });
    expect(wan.network).toEqual({});
    expect(wan.model).toEqual({
      quantize: true,
      low_vram: true,
      model_kwargs: { train_high_noise: false, train_low_noise: true },
    });
    expect(wan.train).toEqual({ timestep_type: "shift", switch_boundary_every: 5 });
    // Chroma: ai-toolkit offers no Low VRAM there.
    const chroma = settingsConfig(all, { ddpm: false, stages: false, lowVram: false });
    expect(chroma.model).toEqual({ quantize: true });
  });

  it("refuses keeping the class with keeping the blank prompt", () => {
    expect(settingsProblem(settings({ dop: true, bpp: true }))).toMatch(/can't both be on/);
    expect(settingsProblem(settings({ dop: true, bpp: false }))).toBeNull();
  });

  it("caches captions as a text encoder mode, never with a trained text encoder", () => {
    expect(settingsConfig(settings({ textEncoderMode: "cache" })).train).toEqual({
      unload_text_encoder: false,
      cache_text_embeddings: true,
    });
    // Keep loaded turns off a cache the model's own config asks for.
    expect(settingsConfig(settings({ textEncoderMode: "keep" })).train).toEqual({
      unload_text_encoder: false,
      cache_text_embeddings: false,
    });
    for (const textEncoderMode of ["cache", "unload"] as const)
      expect(settingsProblem(settings({ textEncoderMode, trainTextEncoder: true }))).toMatch(
        /can't be trained/,
      );
    expect(
      settingsProblem(settings({ textEncoderMode: "keep", trainTextEncoder: true })),
    ).toBeNull();
    expect(settingsProblem(settings({ textEncoderMode: "cache" }))).toBeNull();
  });

  it("sends a LoKr factor only for LoKr, and min-SNR gamma 0 as off", () => {
    const c = settingsConfig(settings({ networkType: "lora", lokrFactor: 8, minSnrGamma: 0 }));
    expect(c.network).toEqual({ type: "lora" });
    expect(c.train).toEqual({});
  });

  it("gives each learning rate schedule the params ai-toolkit's scheduler takes", () => {
    const at = (lrScheduler: string, over: object = {}) =>
      schedulerParams(
        settings({ lr: 0.0002, lrScheduler, warmupSteps: 50, lrMinFactor: 0.1, ...over }),
      );
    expect(at("constant")).toEqual({});
    expect(at("constant_with_warmup")).toEqual({ num_warmup_steps: 50 });
    expect(at("cosine")).toEqual({ eta_min: 0.0002 * 0.1 });
    expect(at("linear")).toEqual({ start_factor: 1, end_factor: 0.1 });
    expect(schedulerParams(settings())).toBeNull();
  });

  it("merges over the preset's config: weight decay keeps the other optimizer params", () => {
    const job = TrainingJobFile.parse({
      preset: "sd15",
      baseModel: { kind: "local", path: "C:/path/to/base.safetensors" },
      triggerWord: "blmb",
      settings: settings({ weightDecay: 0.05, lrScheduler: "cosine" }),
      createdAt: "2026-11-27T00:00:00.000Z",
    });
    const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    if (!concept) throw new Error("no concept");
    const { config } = buildAitkConfig({
      name: "t",
      job,
      preset: sd15,
      concept,
      parts: [],
      jobDir,
      controlDb: "db",
    });
    expect(config.process[0]).toMatchObject({
      train: {
        optimizer: "adamw8bit",
        optimizer_params: { weight_decay: 0.05 },
        lr_scheduler: "cosine",
        lr_scheduler_params: { eta_min: 0 },
        noise_scheduler: "ddpm",
      },
    });
  });

  it("sends the run's seed and start LoRA as process keys, and only settings the model takes", () => {
    const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
    const wan = presets.find((p) => p.id === "wan22_14b");
    if (!concept || !wan) throw new Error("no concept or Wan preset");
    const job = TrainingJobFile.parse({
      preset: "wan22_14b",
      baseModel: { kind: "hf", repo: "ai-toolkit/Wan2.2-T2V-A14B-Diffusers-bf16" },
      settings: JobSettings.parse({
        ...wan.defaults,
        trainingSeed: 7,
        noiseOffset: 0.1,
        wanStages: "low",
        conv: 16,
      }),
      createdAt: "2026-11-28T00:00:00.000Z",
    });
    const { config } = buildAitkConfig({
      name: "t",
      job,
      preset: wan,
      concept,
      parts: [],
      jobDir,
      controlDb: "db",
      startLora: "C:/path/to/start.safetensors",
    });
    const p = config.process[0] ?? {};
    expect(p).toMatchObject({
      training_seed: 7,
      network: { pretrained_lora_path: "C:/path/to/start.safetensors", conv: null },
      // The preset's other model_kwargs stay.
      model: { model_kwargs: { train_high_noise: false, train_low_noise: true } },
    });
    // Noise offset raises on Wan, conv layers are SD only.
    expect(configValue(p, "train.noise_offset")).toBeUndefined();
  });
});

describe("datasetEntry", () => {
  const concept = { captionDropout: 0.05, flipX: false };
  const part = { path: "C:/path/to/job/dataset/steve_10", repeats: 10 };

  it("follows the concept for a part that isn't from the library", () => {
    const entry = datasetEntry(part, concept, 1024);
    expect(entry).toMatchObject({ caption_dropout_rate: 0.05, flip_x: false, num_repeats: 10 });
    expect(entry).not.toHaveProperty("augmentations");
    expect(entry).not.toHaveProperty("loss_multiplier");
  });

  it("trains every part at the job's resolution, whatever its minimum size", () => {
    for (const trainingSize of [768, 2048, { width: 512, height: 768 }, null])
      expect(
        datasetEntry({ ...part, settings: DatasetSettings.parse({ trainingSize }) }, concept, 1024)
          .resolution,
      ).toEqual([1024]);
  });

  it("turns a library part's settings into ai-toolkit's dataset options", () => {
    const settings = DatasetSettings.parse({
      lossWeight: 0.5,
      defaultCaption: "steve",
      mirrorCopies: true,
      randomFlip: true,
      rotate: 10,
      hue: 0.05,
      shuffleTags: true,
      keepTags: 2,
      tagDropout: 0.2,
    });
    expect(datasetEntry({ ...part, settings }, concept, 1024)).toMatchObject({
      caption_dropout_rate: 0.05,
      flip_x: true,
      default_caption: "steve",
      loss_multiplier: 0.5,
      shuffle_tokens: true,
      keep_tokens: 2,
      token_dropout_rate: 0.2,
      augmentations: [
        { method: "HorizontalFlip", params: { p: 0.5 } },
        { method: "Rotate", params: { limit: 10, p: 1 } },
        {
          method: "ColorJitter",
          params: { brightness: 0, contrast: 0, saturation: 0, hue: 0.05, p: 1 },
        },
      ],
    });
    // Defaults: no mirrored copies, the concept's caption dropout, no augmentations, and no
    // caption patch (ai-toolkit's captions as written).
    const plain = datasetEntry({ ...part, settings: DatasetSettings.parse({}) }, concept, 1024);
    expect(plain).toMatchObject({ caption_dropout_rate: 0.05, flip_x: false, loss_multiplier: 1 });
    expect(plain).not.toHaveProperty("augmentations");
    expect(plain).not.toHaveProperty("blombo_text");
  });

  it("hands tag changes to BlomboUI's caption patch, keeping ai-toolkit's own fields", () => {
    const settings = DatasetSettings.parse({
      tagDelimiter: "|",
      keepTags: 2,
      tagDropout: 0.3,
      tagDropoutMode: "weighted",
      specialTagsMode: "whitelist",
      specialTags: ["red hair", "photo.*"],
      specialTagsRegex: true,
      capsChance: 0.1,
      capsModes: ["capslock", "title"],
    });
    expect(datasetEntry({ ...part, settings }, concept, 1024)).toMatchObject({
      keep_tokens: 2,
      token_dropout_rate: 0.3,
      blombo_text: {
        delimiter: "|",
        keep: 2,
        shuffle: false,
        dropout: 0.3,
        dropout_mode: "weighted",
        special_mode: "whitelist",
        special: ["red hair", "photo.*"],
        regex: true,
        lowercase: false,
        caps: 0.1,
        caps_modes: ["capslock", "title"],
      },
    });
    // Lowercase alone is a change too.
    const lower = DatasetSettings.parse({ forceLowercase: true });
    expect(datasetEntry({ ...part, settings: lower }, concept, 1024)).toHaveProperty(
      "blombo_text.lowercase",
      true,
    );
  });

  it("turns the new dataset options into ai-toolkit's, and keeps images in memory unless something changes them each step", () => {
    const settings = DatasetSettings.parse({
      captionDropoutRate: 0.2,
      flipCopies: true,
      regularization: true,
      randomTriggers: ["smiling", "outdoors"],
      randomTriggersMax: 2,
      replacements: [{ from: "girl", to: "woman" }],
      squareCrop: true,
    });
    expect(datasetEntry({ ...part, settings }, concept, 1024)).toMatchObject({
      caption_dropout_rate: 0.2,
      flip_y: true,
      resolution: [1024],
      is_reg: true,
      random_triggers: ["smiling", "outdoors"],
      random_triggers_max: 2,
      replacements: ["girl|woman"],
      square_crop: true,
      random_crop: false,
      cache_latents: true,
    });
    const plain = datasetEntry({ ...part, settings: DatasetSettings.parse({}) }, concept, 1024);
    expect(plain).toMatchObject({ cache_latents: true, caption_dropout_rate: 0.05 });
    expect(plain).not.toHaveProperty("trigger_word");
    expect(plain).not.toHaveProperty("random_triggers");
    expect(plain.cache_latents_to_disk).toBe(false);
    // On disk only with caching on, and only when caching can happen.
    const disk = (over: object) =>
      datasetEntry({ ...part, settings: DatasetSettings.parse(over) }, concept, 1024)
        .cache_latents_to_disk;
    expect(disk({ cacheLatentsToDisk: true })).toBe(true);
    expect(disk({ cacheLatents: false, cacheLatentsToDisk: true })).toBe(false);
    expect(disk({ cacheLatentsToDisk: true, randomFlip: true })).toBe(false);
    // Random changes and random crops: encoded every step.
    for (const over of [{ randomFlip: true }, { rotate: 5 }, { randomCrop: true }])
      expect(
        datasetEntry({ ...part, settings: DatasetSettings.parse(over) }, concept, 1024)
          .cache_latents,
      ).toBe(false);
    // Random scale only with random crop.
    const scale = DatasetSettings.parse({ randomScale: true });
    expect(datasetEntry({ ...part, settings: scale }, concept, 1024).random_scale).toBe(false);
    // ai-toolkit splits each pair at its "|".
    expect(DatasetSettings.safeParse({ replacements: [{ from: "a|b", to: "c" }] }).success).toBe(
      false,
    );
  });

  it("reads an older file's settings: a null mirrorCopies is off, its caption dropout dropped", () => {
    const { data, fixed } = salvage(DatasetSettings, {
      repeats: 5,
      mirrorCopies: null,
      captionDropout: 0.3,
      randomFlip: true,
    });
    expect(data).toMatchObject({ repeats: 5, mirrorCopies: false, randomFlip: true });
    expect(data).not.toHaveProperty("captionDropout");
    expect(data.captionDropoutRate).toBeNull();
    expect(fixed).not.toContain("*");
  });
});

describe("pickTier", () => {
  it("picks the biggest tier the GPU reaches, else the smallest", () => {
    const tiers = TrainingTier.array().parse([
      { id: "24gb", label: "24 GB and up", minVram: 23 },
      { id: "low", label: "Under 24 GB", minVram: 0, settings: { resolution: 512 } },
    ]);
    expect(pickTier(tiers, 31.8)?.id).toBe("24gb");
    expect(pickTier(tiers, 15.9)?.id).toBe("low");
    expect(pickTier(tiers, null)?.id).toBe("low");
    expect(pickTier([], 24)).toBeNull();
  });

  it("gives every preset's tiers, biggest first, a smallest one any GPU reaches", () => {
    for (const preset of presets.filter((p) => p.tiers.length)) {
      const sizes = preset.tiers.map((t) => t.minVram);
      expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
      expect(sizes.at(-1)).toBe(0);
      expect(preset.tiers.every((t) => t.short)).toBe(true);
    }
  });
});

describe("presets per LoRA type", () => {
  const krea = presets.find((p) => p.id === "krea2");
  const character = concepts.find((c) => c.id === "character");
  if (!krea || !character) throw new Error("no krea2 or character");

  it("lists each model on each of its tiers, the biggest by the model's name", () => {
    const labels = presetChoices(presets).map((c) => c.label);
    expect(labels).toContain("Krea 2");
    expect(labels).toContain("Krea 2 [16 GB]");
    expect(labels).toContain("SD 1.5");
    // Every preset has a section for each type, so they can be tuned.
    for (const p of presets)
      expect(Object.keys(p.concepts).sort()).toEqual(concepts.map((c) => c.id).sort());
  });

  it("starts a job from the model, its type's tuning, then its tier, then what was asked", () => {
    const tuned = TrainingPreset.parse({
      ...krea,
      concepts: { character: { settings: { rank: 16, resolution: 768, lr: 0.0002 } } },
    });
    const low = tuned.tiers.find((t) => t.id === "low") ?? null;
    expect(startSettings(tuned, character, { lr: 0.0003 }, low)).toMatchObject({
      rank: 16,
      // The tier is what fits the GPU, so it wins over the type's resolution.
      resolution: 512,
      lr: 0.0003,
      samples: [],
    });
  });

  it("puts a type's config between the model's and the tier's", () => {
    const tuned = TrainingPreset.parse({
      ...krea,
      concepts: {
        character: { config: { train: { timestep_type: "sigmoid" }, model: { low_vram: false } } },
      },
    });
    const config = processDefaults(tuned, "low", false, "character");
    expect(configValue(config, "train.timestep_type")).toBe("sigmoid");
    expect(configValue(config, "model.layer_offloading")).toBe(true);
    expect(configValue(processDefaults(tuned, "low", false, "style"), "train.timestep_type")).toBe(
      "linear",
    );
  });

  it("trains epochs as steps from the datasets, and reads an old object job as a concept", () => {
    const s = { steps: 2000, epochs: 10, batchSize: 2, gradientAccumulation: null };
    expect(trainSteps(s, 40)).toBe(200);
    expect(trainSteps(s, 0)).toBe(2000);
    expect(trainSteps({ ...s, epochs: null }, 40)).toBe(2000);
    const job = TrainingJobFile.parse({
      preset: "sd15",
      concept: "object",
      baseModel: { kind: "hf", repo: "a/b" },
      settings: startSettings(krea, character, {}),
      createdAt: "2026-11-28T00:00:00.000Z",
    });
    expect(job.concept).toBe("concept");
  });
});

describe("samples", () => {
  const sd15 = presets.find((p) => p.id === "sd15");
  const concept = concepts.find((c) => c.id === DEFAULT_CONCEPT);
  if (!sd15 || !concept) throw new Error("no sd15 preset");
  const sampleConfig = (settings: unknown) => {
    const job = TrainingJobFile.parse({
      preset: "sd15",
      baseModel: { kind: "local", path: "C:/path/to/models/checkpoints/base.safetensors" },
      settings,
      createdAt: "2026-11-28T00:00:00.000Z",
    });
    const process = buildAitkConfig({
      name: "t",
      job,
      preset: sd15,
      concept,
      parts: [{ path: `${jobDir}/dataset/steve_10`, repeats: 10 }],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    }).config.process[0] as { train: Record<string, unknown>; sample: Record<string, unknown> };
    return { sampling: !process.train.disable_sampling, ...process.sample } as Record<
      string,
      unknown
    >;
  };

  it("never stops to sample without samples, and sends each one's own settings", () => {
    expect(sampleConfig({ ...sd15.defaults })).toMatchObject({ sampling: false, samples: [] });
    const c = sampleConfig({
      ...sd15.defaults,
      samples: [
        {
          id: "a",
          prompt: " [trigger] a house ",
          negative: "blurry",
          width: 768,
          height: 1152,
          seed: 7,
          steps: 20,
          guidance: 5.5,
          strength: 0.8,
        },
        // Still being written: not sent, so the next one keeps its place in the files' count.
        { id: "b", prompt: "  " },
        { id: "c", prompt: "a tree" },
      ],
    });
    expect(c.sampling).toBe(true);
    expect(c.samples).toEqual([
      {
        prompt: "[trigger] a house",
        neg: "blurry",
        width: 768,
        height: 1152,
        seed: 7,
        sample_steps: 20,
        guidance_scale: 5.5,
        network_multiplier: 0.8,
      },
      // Left to the model: the job's size and the base seed, never the one before it's.
      { prompt: "a tree", seed: 42 },
    ]);
    expect(c).toMatchObject({ width: 512, height: 512, seed: 42 });
  });

  it("counts From step like Sample every: steps, or epochs in steps", () => {
    const start = (over: object, images?: number) => {
      const job = TrainingJobFile.parse({
        preset: "sd15",
        baseModel: { kind: "hf", repo: "a/b" },
        settings: { ...sd15.defaults, batchSize: 1, ...over },
        createdAt: "2026-11-28T00:00:00.000Z",
      });
      const process = buildAitkConfig({
        name: "t",
        job,
        preset: sd15,
        concept: { ...concept, flipX: false },
        parts: [{ path: `${jobDir}/dataset/steve_1`, repeats: 1, images }],
        jobDir,
        controlDb: `${jobDir}/logs/control.db`,
      }).config.process[0] as { sample: Record<string, unknown> };
      return process.sample.sample_start_step;
    };
    expect(start({})).toBe(0);
    expect(start({ sampleStartStep: 300 })).toBe(300);
    // 40 images a step at a time: an epoch is 40 steps.
    expect(start({ sampleStartStep: 3, sampleEveryUnit: "epochs" }, 40)).toBe(120);
    expect(start({ sampleStartStep: 0, sampleEveryUnit: "epochs" }, 40)).toBe(0);
  });

  it("reads the old shape as samples that come out the same", () => {
    const { samples: _, ...before } = sd15.defaults;
    const old = (over: object) =>
      TrainingJobFile.parse({
        preset: "sd15",
        baseModel: { kind: "hf", repo: "a/b" },
        settings: { ...before, samplePrompts: ["one", "two"], ...over },
        createdAt: "2026-11-28T00:00:00.000Z",
      }).settings.samples;
    const seeds = (over: object) => old(over).map((x) => x.seed);
    // ai-toolkit walked from its base seed, 42, by prompt unless walk_seed was off.
    expect(seeds({})).toEqual([42, 43]);
    expect(seeds({ walkSeed: true, sampleSeed: 7 })).toEqual([7, 8]);
    expect(seeds({ walkSeed: false })).toEqual([42, 42]);
    expect(seeds({ walkSeed: false, sampleSeed: 7 })).toEqual([7, 7]);
    const [first] = old({
      negativePrompt: "blurry",
      sampleWidth: 768,
      sampleHeight: null,
      sampleSteps: 20,
      guidanceScale: 6,
      sampleStrength: 0.9,
    });
    expect(first && sampleItem(first, 42)).toEqual({
      prompt: "one",
      neg: "blurry",
      width: 768,
      seed: 42,
      sample_steps: 20,
      guidance_scale: 6,
      network_multiplier: 0.9,
    });
    // Unset before is unset now: the model's, and the job's size.
    expect(old({})[1]).toMatchObject({ width: null, steps: null, guidance: null, negative: null });
    // New settings are left alone.
    const now = { ...sd15.defaults, samples: [] };
    expect(migrateSampleSettings(now)).toBe(now);
  });
});

describe("mergeConfig", () => {
  it("merges objects deeply; arrays and other values replace", () => {
    expect(mergeConfig({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [3] }, d: null })).toEqual({
      a: { b: 1, c: [3] },
      d: null,
    });
  });
});
