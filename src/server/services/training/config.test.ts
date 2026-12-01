/**
 * OneTrainer's config for every model preset × LoRA type, and each smaller VRAM tier: a change to
 * the builder, a preset or a type shows up as a snapshot diff (ADR-0024 §4). Every key a config
 * holds is checked against OneTrainer's own defaults at the pin (fixtures/onetrainer-defaults.json:
 * TrainConfig, ConceptConfig and SampleConfig `default_values().to_dict()`, dumped from the
 * pinned install), so a key OneTrainer doesn't read can't slip in. Paths are made up.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  configValue,
  type Json,
  modelFacts,
  OT_DEFAULTS,
  processDefaults,
} from "../../../shared/onetrainer.ts";
import {
  DatasetSettings,
  DEFAULT_CONCEPT,
  type JobSettings,
  pickTier,
  presetChoices,
  SampleSpec,
  TrainingConcept,
  TrainingJobFile,
  TrainingPreset,
  TrainingTier,
  tierFits,
} from "../../../shared/training.ts";
import {
  buildOneTrainerConfig,
  type ConfigInput,
  conceptEntry,
  configEpochs,
  mergeConfig,
  settingsConfig,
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
const optimizers = read("optimizers.json").optimizers as Record<string, Json>;
const defaults = JSON.parse(
  fs.readFileSync(new URL("./fixtures/onetrainer-defaults.json", import.meta.url), "utf8"),
) as { train: Json; concept: Json; sample: Json };

const jobDir = "C:/path/to/training/blmb_test_v1";
const preset = (id: string) => {
  const p = presets.find((x) => x.id === id);
  if (!p) throw new Error(`no ${id} preset`);
  return p;
};
const concept = (id: string) => {
  const c = concepts.find((x) => x.id === id);
  if (!c) throw new Error(`no ${id} concept`);
  return c;
};

/** The concept's prompts as samples, each left to the model. */
const sampled = (c: TrainingConcept) =>
  c.samplePrompts.map((prompt, i) => SampleSpec.parse({ id: `s${i}`, prompt }));

/** A new job of `p` as New job makes it, its settings changed by `over`. */
function jobOf(
  p: TrainingPreset,
  c: TrainingConcept,
  tier: TrainingTier | null,
  over: Partial<JobSettings> = {},
  baseModel: object = { kind: "hf", repo: p.hfRepo },
) {
  return TrainingJobFile.parse({
    preset: p.id,
    concept: c.id,
    tier: tier?.id ?? null,
    baseModel,
    triggerWord: "blmb",
    settings: { ...startSettings(p, c, {}, tier), samples: sampled(c), ...over },
    createdAt: "2026-12-01T00:00:00.000Z",
  });
}

function build(p: TrainingPreset, job: TrainingJobFile, extra: Partial<ConfigInput> = {}): Json {
  return buildOneTrainerConfig({
    name: "blmb_test_v1",
    job,
    preset: p,
    parts: [{ name: "steve", path: `${jobDir}/dataset/steve_10`, repeats: 10 }],
    jobDir,
    base: { model: null, textEncoder: null, vae: null },
    optimizers,
    ...extra,
  });
}

/** Every key path in `config` that isn't in OneTrainer's `known` (lists: each item's keys). */
function unknownKeys(config: Json, known: Json, at = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(config)) {
    const where = at ? `${at}.${k}` : k;
    if (!(k in known)) {
      out.push(where);
      continue;
    }
    const d = known[k];
    if (v && typeof v === "object" && !Array.isArray(v) && d && typeof d === "object")
      out.push(...unknownKeys(v as Json, d as Json, where));
  }
  return out;
}

function unknownInConfig(config: Json): string[] {
  const {
    concepts = [],
    samples = [],
    ...rest
  } = config as Json & {
    concepts?: Json[];
    samples?: Json[];
  };
  return [
    ...unknownKeys(rest, defaults.train),
    ...concepts.flatMap((c, i) => unknownKeys(c, defaults.concept, `concepts.${i}`)),
    ...samples.flatMap((s, i) => unknownKeys(s, defaults.sample, `samples.${i}`)),
  ];
}

describe("buildOneTrainerConfig", () => {
  // Every type on the biggest tier, and every other tier with the default type.
  const cases = presets.flatMap((p) => {
    const [top = null, ...smaller] = p.tiers;
    return [
      ...concepts.map((c) => ({
        key: c.id === DEFAULT_CONCEPT ? p.id : `${p.id} · ${c.id}`,
        p,
        c,
        tier: top,
      })),
      ...smaller.map((tier) => ({
        key: `${p.id} [${tier.id}]`,
        p,
        c: concept(DEFAULT_CONCEPT),
        tier,
      })),
    ];
  });

  it.each(cases)("$key", ({ key, p, c, tier }) => {
    const config = build(p, jobOf(p, c, tier));
    expect(unknownInConfig(config)).toEqual([]);
    expect(config).toMatchSnapshot(key);
  });

  it("gives every model the job's rank and alpha, whatever its preset says", () => {
    for (const p of presets) {
      const c = concept(DEFAULT_CONCEPT);
      const config = build(p, jobOf(p, c, p.tiers[0] ?? null, { rank: 24, alpha: 12 }));
      expect([p.id, config.lora_rank, config.lora_alpha]).toEqual([p.id, 24, 12]);
      const lokr = build(p, jobOf(p, c, null, { rank: 8, alpha: 4, peftType: "LOKR" }));
      expect([lokr.peft_type, lokr.lokr_dim, lokr.lora_alpha]).toEqual(["LOKR", 8, 4]);
    }
  });

  it("names the job's folders, its LoRA and Continue from the newest backup", () => {
    const sd15 = preset("sd15");
    const config = build(sd15, jobOf(sd15, concept("style"), null));
    expect(config).toMatchObject({
      training_method: "LORA",
      model_type: "STABLE_DIFFUSION_15",
      base_model_name: sd15.hfRepo,
      workspace_dir: path.join(jobDir, "output"),
      cache_dir: path.join(jobDir, "cache"),
      output_model_destination: path.join(jobDir, "output", "blmb_test_v1.safetensors"),
      save_filename_prefix: "blmb_test_v1-",
      continue_last_backup: true,
      backup_before_save: true,
      tensorboard: false,
      lora_model_name: "",
    });
    expect(configEpochs(config)).toBe(10);
  });

  it("trains a checkpoint file as the base model, and a diffusion model file with its repo", () => {
    const sd15 = preset("sd15");
    const file = "C:/path/to/models/checkpoints/v1-5.safetensors";
    const local = { kind: "local", path: file };
    expect(
      build(sd15, jobOf(sd15, concept("style"), null, {}, local), {
        base: { model: file, textEncoder: null, vae: null },
      }).base_model_name,
    ).toBe(file);
    const zimage = preset("zimage");
    const transformer = "C:/path/to/models/diffusion_models/z_image.safetensors";
    const config = build(
      zimage,
      jobOf(zimage, concept("style"), null, {}, { kind: "local", path: transformer }),
      { base: { model: transformer, textEncoder: null, vae: null } },
    );
    expect(config.base_model_name).toBe("Tongyi-MAI/Z-Image");
    expect(configValue(config, "transformer.model_name")).toBe(transformer);
  });

  it("starts from a LoRA when asked, and never stops to sample without samples", () => {
    const sd15 = preset("sd15");
    const config = build(sd15, jobOf(sd15, concept("style"), null, { samples: [] }), {
      startLora: "C:/path/to/models/loras/start.safetensors",
    });
    expect(config.lora_model_name).toBe("C:/path/to/models/loras/start.safetensors");
    expect(config.samples).toEqual([]);
    expect(config.sample_after_unit).toBe("NEVER");
  });

  it("gives the optimizer OneTrainer's own defaults under what the preset and the job set", () => {
    const sd15 = preset("sd15");
    const c = concept("style");
    const adamw = build(sd15, jobOf(sd15, c, null, { weightDecay: 0.05 })).optimizer as Json;
    expect(adamw).toMatchObject({
      ...optimizers.ADAMW,
      optimizer: "ADAMW",
      weight_decay: 0.05,
      fused: true,
      stochastic_rounding: false,
    });
    const prodigy = build(sd15, jobOf(sd15, c, null, { optimizer: "PRODIGY", lr: 1 }))
      .optimizer as Json;
    expect(prodigy).toMatchObject({ ...optimizers.PRODIGY, optimizer: "PRODIGY" });
    // The recipe's weight decay for a character on Krea 2.
    const krea = preset("krea2");
    const character = build(krea, jobOf(krea, concept("character"), krea.tiers[1] ?? null));
    expect(configValue(character, "optimizer.weight_decay")).toBe(0.01);
  });

  it("turns a part's dataset settings into its concept, and leaves a hand-made part to OneTrainer", () => {
    const plain = { name: "steve", path: `${jobDir}/dataset/steve_10`, repeats: 10 };
    expect(conceptEntry(plain, null)).toEqual({
      name: "steve",
      path: plain.path,
      enabled: true,
      type: "STANDARD",
      include_subdirectories: false,
      image_variations: 1,
      text_variations: 1,
      balancing: 10,
      balancing_strategy: "REPEATS",
      loss_weight: 1,
      text: { prompt_source: "sample" },
    });
    const settings = DatasetSettings.parse({
      balance: "samples",
      samples: 200,
      lossWeight: 0.5,
      randomFlip: true,
      rotate: 10,
      shuffleTags: true,
      keepTags: 2,
      tagDropout: 0.1,
      tagDropoutMode: "weighted",
      specialTagsMode: "blacklist",
      specialTags: ["bad", "worse"],
    });
    const entry = conceptEntry({ ...plain, settings }, 7);
    expect(entry).toMatchObject({
      balancing: 200,
      balancing_strategy: "SAMPLES",
      loss_weight: 0.5,
      seed: 7,
      image: {
        enable_crop_jitter: true,
        enable_random_flip: true,
        enable_random_rotate: true,
        random_rotate_max_angle: 10,
        enable_random_hue: false,
      },
      text: {
        prompt_source: "sample",
        enable_tag_shuffling: true,
        keep_tags_count: 2,
        tag_dropout_enable: true,
        tag_dropout_mode: "RANDOM WEIGHTED",
        tag_dropout_probability: 0.1,
        tag_dropout_special_tags_mode: "BLACKLIST",
        tag_dropout_special_tags: "bad,worse",
      },
    });
    expect(unknownKeys(entry, defaults.concept)).toEqual([]);
  });

  it("sends each sample's own settings, and leaves the rest to the model", () => {
    const sd15 = preset("sd15");
    const config = build(
      sd15,
      jobOf(sd15, concept("style"), null, {
        resolution: 640,
        samples: [
          SampleSpec.parse({
            id: "a",
            prompt: " [trigger] a house ",
            negative: "blurry",
            width: 768,
            height: 1152,
            seed: 7,
            steps: 20,
            guidance: 5.5,
          }),
          // Still being written: not sent.
          SampleSpec.parse({ id: "b", prompt: "  " }),
          SampleSpec.parse({ id: "c", prompt: "a tree" }),
        ],
      }),
    );
    expect(config.samples).toEqual([
      {
        enabled: true,
        prompt: "blmb a house",
        negative_prompt: "blurry",
        width: 768,
        height: 1152,
        seed: 7,
        random_seed: false,
        diffusion_steps: 20,
        cfg_scale: 5.5,
        noise_scheduler: sd15.sample.scheduler,
      },
      {
        enabled: true,
        prompt: "a tree",
        negative_prompt: "",
        width: 640,
        height: 640,
        seed: 42,
        random_seed: false,
        diffusion_steps: sd15.sample.steps,
        cfg_scale: sd15.sample.guidance,
        noise_scheduler: sd15.sample.scheduler,
      },
    ]);
  });
});

describe("settingsConfig", () => {
  const required = startSettings(preset("sd15"), concept("style"), {});

  it("leaves everything else to the model while nothing else is set", () => {
    expect(settingsConfig(required, modelFacts("STABLE_DIFFUSION_15"))).toEqual({
      epochs: 10,
      batch_size: 4,
      resolution: "512",
      learning_rate: 0.0003,
      lora_rank: 16,
      lora_alpha: 1,
      save_every: 1,
      save_every_unit: "EPOCH",
      sample_after: 1,
      sample_after_unit: "EPOCH",
      rolling_backup: true,
      rolling_backup_count: 3,
    });
  });

  it("puts each setting where the model takes it, as OneTrainer's own form offers it", () => {
    const all: JobSettings = {
      ...required,
      modelDtype: "FLOAT_8",
      modelOffload: 0.5,
      activationOffloading: true,
      textEncoderDtype: "BFLOAT_16",
      textEncoderOffload: 0.2,
      trainTextEncoder: true,
      textEncoderLr: 0.0001,
      clipSkip: 1,
      dynamicShift: true,
      generalizedOffsetNoise: true,
      zeroTerminalSnr: true,
      lokrFactor: 4,
    };
    const sd15 = settingsConfig(all, modelFacts("STABLE_DIFFUSION_15"));
    expect(sd15).toMatchObject({
      unet: { weight_dtype: "FLOAT_8" },
      text_encoder: { weight_dtype: "BFLOAT_16", train: true, learning_rate: 0.0001 },
      text_encoder_layer_skip: 1,
      generalized_offset_noise: true,
      rescale_noise_scheduler_to_zero_terminal_snr: true,
    });
    expect(Object.keys(sd15)).not.toEqual(
      expect.arrayContaining(["transformer", "dynamic_timestep_shifting", "text_encoder_2"]),
    );
    expect(configValue(sd15, "unet.offload_fraction")).toBeUndefined();
    expect(configValue(sd15, "text_encoder.offload_fraction")).toBeUndefined();
    expect(sd15).not.toHaveProperty("lokr_decompose_factor");

    const sdxl = settingsConfig(all, modelFacts("STABLE_DIFFUSION_XL_10_BASE"));
    expect(sdxl).toMatchObject({
      text_encoder_2: { weight_dtype: "BFLOAT_16", train: true },
      text_encoder_2_layer_skip: 1,
    });

    const krea = settingsConfig(all, modelFacts("KREA_2"));
    expect(krea).toMatchObject({
      transformer: { weight_dtype: "FLOAT_8", offload_fraction: 0.5, activation_offloading: true },
      text_encoder: { weight_dtype: "BFLOAT_16", offload_fraction: 0.2 },
      dynamic_timestep_shifting: true,
    });
    expect(configValue(krea, "text_encoder.train")).toBeUndefined();
    expect(krea).not.toHaveProperty("text_encoder_layer_skip");
    expect(krea).not.toHaveProperty("generalized_offset_noise");
    expect(krea).not.toHaveProperty("rescale_noise_scheduler_to_zero_terminal_snr");

    const chroma = settingsConfig(all, modelFacts("CHROMA_1"));
    expect(configValue(chroma, "text_encoder.train")).toBe(true);
    expect(chroma).not.toHaveProperty("dynamic_timestep_shifting");
  });

  it("sends a layer filter as a custom one, a LoKr factor only for LoKr, and no backups as no rolling", () => {
    const facts = modelFacts("KREA_2");
    expect(
      settingsConfig({ ...required, layerFilter: "attn", quantizeFilter: "ff" }, facts),
    ).toMatchObject({
      layer_filter: "attn",
      layer_filter_preset: "custom",
      quantization: { layer_filter: "ff", layer_filter_preset: "custom" },
    });
    expect(settingsConfig({ ...required, peftType: "LOKR", lokrFactor: 4 }, facts)).toMatchObject({
      lokr_dim: 16,
      lokr_decompose_factor: 4,
    });
    expect(settingsConfig({ ...required, backupsKept: 0 }, facts)).toMatchObject({
      rolling_backup: false,
    });
    expect(settingsConfig({ ...required, backupsKept: 0 }, facts)).not.toHaveProperty(
      "rolling_backup_count",
    );
  });

  it("knows OneTrainer's own defaults for what the form shows", () => {
    const leaves = (o: Json, at = ""): Array<[string, unknown]> =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? leaves(v as Json, `${at}${k}.`)
          : [[`${at}${k}`, v] as [string, unknown]],
      );
    const wrong = leaves(OT_DEFAULTS).filter(
      ([at, v]) => JSON.stringify(configValue(defaults.train, at)) !== JSON.stringify(v),
    );
    expect(wrong).toEqual([]);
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
    // A tier the card can't hold isn't started (the runner asks tierFits).
    const [big, low] = tiers as [TrainingTier, TrainingTier];
    expect(tierFits(big, 15.9)).toBe(false);
    expect(tierFits(big, 23.99)).toBe(true);
    expect(tierFits(low, 4)).toBe(true);
    expect(tierFits(big, null)).toBe(true);
  });

  it("gives every preset's tiers, biggest first, a smallest one any GPU reaches", () => {
    for (const p of presets.filter((x) => x.tiers.length)) {
      const sizes = p.tiers.map((t) => t.minVram);
      expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
      expect(sizes.at(-1)).toBe(0);
      expect(p.tiers.every((t) => t.short)).toBe(true);
    }
  });
});

describe("presets per LoRA type", () => {
  const krea = preset("krea2");
  const character = concept("character");

  it("lists each model on each of its tiers, the biggest by the model's name", () => {
    const labels = presetChoices(presets).map((c) => c.label);
    expect(labels).toContain("Krea 2");
    expect(labels).toContain("Krea 2 [16 GB]");
    expect(labels).toContain("SD 1.5");
    expect(labels).toContain("Chroma [8 GB]");
  });

  it("starts a job from the model, its type's tuning, then its tier, then what was asked", () => {
    const tuned = TrainingPreset.parse({
      ...krea,
      concepts: { character: { settings: { rank: 32, resolution: 768, lr: 0.0002 } } },
      tiers: [{ id: "low", label: "Low", short: "Low", minVram: 0, settings: { resolution: 512 } }],
    });
    const low = tuned.tiers[0] ?? null;
    expect(startSettings(tuned, character, { lr: 0.0003 }, low)).toMatchObject({
      rank: 32,
      // The tier is what fits the GPU, so it wins over the type's resolution.
      resolution: 512,
      lr: 0.0003,
      samples: [],
    });
  });

  it("keeps the model's defaults a type or tier leaves alone", () => {
    const tier = krea.tiers.find((t) => t.id === "16gb") ?? null;
    expect(startSettings(krea, character, {}, tier)).toMatchObject({
      epochs: 10,
      lr: 0.0003,
      weightDecay: 0.01,
      backupsKept: 3,
      rank: 16,
      alpha: 1,
    });
    // Nothing the type's tuning doesn't name is in it.
    expect(Object.keys(krea.concepts.character?.settings ?? {}).sort()).toEqual([
      "epochs",
      "lr",
      "weightDecay",
    ]);
  });

  it("puts a type's config between the model's and the tier's", () => {
    const tuned = TrainingPreset.parse({
      ...krea,
      concepts: {
        character: {
          config: { timestep_distribution: "SIGMOID", transformer: { offload_fraction: 0.9 } },
        },
      },
    });
    const config = processDefaults(tuned, "16gb", "character");
    expect(config.timestep_distribution).toBe("SIGMOID");
    // The tier's offload wins: it's what fits the GPU.
    expect(configValue(config, "transformer.offload_fraction")).toBe(0.3);
    expect(processDefaults(tuned, "16gb", "style").timestep_distribution).toBe("LOGIT_NORMAL");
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

describe("the Krea 2 recipe", () => {
  // The owner's own OneTrainer run at the pin (Krea 2, rank 16, alpha 1, AdamW, INT_W8A8 with
  // offload 0.3; fixtures/krea2-recipe.json, paths left out): a character job on the 16 GB tier,
  // laid over OneTrainer's defaults, is that config but for how BlomboUI runs it.
  const recipe = JSON.parse(
    fs.readFileSync(new URL("./fixtures/krea2-recipe.json", import.meta.url), "utf8"),
  ) as { train: Json; concept: Json };

  /** Every key path where `a` and `b` differ. */
  function differences(a: Json, b: Json, at = ""): string[] {
    const out: string[] = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const where = at ? `${at}.${k}` : k;
      const x = a[k];
      const y = b[k];
      if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x))
        out.push(...differences(x as Json, y as Json, where));
      else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(where);
    }
    return out;
  }

  it("builds the owner's config, apart from BlomboUI's backups, samples and paths", () => {
    const krea = preset("krea2");
    const tier = krea.tiers.find((t) => t.id === "16gb") ?? null;
    const config = build(krea, jobOf(krea, concept("character"), tier, { samples: [] }));
    const { concepts: built, ...rest } = mergeConfig(defaults.train, config) as Json & {
      concepts: Json[];
    };
    const ignored = new Set([
      // Paths and names.
      "workspace_dir",
      "cache_dir",
      "output_model_destination",
      "save_filename_prefix",
      "concept_file_name",
      "sample_definition_file_name",
      "debug_dir",
      "samples",
      // Parts of OneTrainer's UI and cloud runs BlomboUI doesn't use.
      "secrets",
      "cloud",
      "embedding",
      "additional_embeddings",
      "optimizer_defaults",
    ]);
    const train = Object.fromEntries(Object.entries(rest).filter(([k]) => !ignored.has(k)));
    expect(differences(train, recipe.train).sort()).toEqual([
      "continue_last_backup", // Continue training picks up the newest backup
      "rolling_backup", // backups kept: 3
      "sample_after", // no samples: the unit is NEVER either way
      "samples_to_tensorboard",
      "tensorboard", // OneTrainer's TensorBoard server; the event files are written either way
    ]);
    const part = mergeConfig(defaults.concept, built[0] ?? {});
    const sameKeys = Object.fromEntries(Object.keys(recipe.concept).map((k) => [k, part[k]]));
    expect(differences(sameKeys, recipe.concept).sort()).toEqual([
      "balancing", // the dataset's own setting (200 samples in the owner's run)
      "balancing_strategy",
      // On in the owner's run at strength 0, which changes nothing.
      "image.enable_random_brightness",
      "image.enable_random_contrast",
      "image.enable_random_saturation",
    ]);
  });
});
