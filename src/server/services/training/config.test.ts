/**
 * ai-toolkit's config for every model preset × concept file: a change to the builder, a preset
 * or a concept shows up as a snapshot diff (ADR-0023 §4). The default concept keeps the plain
 * preset key, so its snapshot is the config jobs had before concepts. Paths are made up.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONCEPT,
  TrainingConcept,
  TrainingJobFile,
  TrainingPreset,
} from "../../../shared/training.ts";
import { buildAitkConfig, mergeConfig, startSettings } from "./config.ts";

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
  const cases = presets.flatMap((preset) =>
    concepts.map((concept) => {
      const key = concept.id === DEFAULT_CONCEPT ? preset.id : `${preset.id} · ${concept.id}`;
      return [key, preset, concept] as const;
    }),
  );

  it.each(cases)("%s", (_, preset, concept) => {
    const job = TrainingJobFile.parse({
      preset: preset.id,
      concept: concept.id,
      baseModel: { kind: "local", path: "C:/path/to/models/checkpoints/base.safetensors" },
      triggerWord: "blmb",
      settings: startSettings(preset, concept, {}),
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

describe("mergeConfig", () => {
  it("merges objects deeply; arrays and other values replace", () => {
    expect(mergeConfig({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [3] }, d: null })).toEqual({
      a: { b: 1, c: [3] },
      d: null,
    });
  });
});
