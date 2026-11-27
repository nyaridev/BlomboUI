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
import { salvage } from "../../../shared/salvage.ts";
import {
  DatasetSettings,
  DEFAULT_CONCEPT,
  pickTier,
  TrainingConcept,
  TrainingJobFile,
  TrainingPreset,
  TrainingTier,
} from "../../../shared/training.ts";
import { buildAitkConfig, datasetEntry, mergeConfig, startSettings } from "./config.ts";

const dir = fileURLToPath(new URL("../../../../presets/training", import.meta.url));
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
const presets = fs
  .readdirSync(path.join(dir, "models"))
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => TrainingPreset.parse(read(`models/${f}`)));
const concepts = TrainingConcept.array().parse(read("concepts.json"));

const jobDir = "C:/path/to/training/blmb_test_v1";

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
      settings: startSettings(preset, concept, {}, tier),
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

describe("datasetEntry", () => {
  const concept = { captionDropout: 0.05, flipX: false };
  const part = { path: "C:/path/to/job/dataset/steve_10", repeats: 10 };

  it("follows the concept for a part that isn't from the library", () => {
    const entry = datasetEntry(part, concept, 1024);
    expect(entry).toMatchObject({ caption_dropout_rate: 0.05, flip_x: false, num_repeats: 10 });
    expect(entry).not.toHaveProperty("augmentations");
    expect(entry).not.toHaveProperty("loss_multiplier");
  });

  it("trains a part at its own size when it has one, else at the job's", () => {
    const sized = DatasetSettings.parse({ trainingSize: { width: 512, height: 768 } });
    // The same area as 512 × 768, to 64 px.
    expect(datasetEntry({ ...part, settings: sized }, concept, 1024).resolution).toEqual([640]);
    // An older file's single size is a square.
    expect(DatasetSettings.parse({ trainingSize: 768 }).trainingSize).toEqual({
      width: 768,
      height: 768,
    });
    expect(
      datasetEntry({ ...part, settings: DatasetSettings.parse({}) }, concept, 1024).resolution,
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
    // Defaults: no mirrored copies, the concept's caption dropout, no augmentations.
    const plain = datasetEntry({ ...part, settings: DatasetSettings.parse({}) }, concept, 1024);
    expect(plain).toMatchObject({ caption_dropout_rate: 0.05, flip_x: false, loss_multiplier: 1 });
    expect(plain).not.toHaveProperty("augmentations");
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
    }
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
