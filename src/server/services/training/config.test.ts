/**
 * ai-toolkit's config for every model preset file: a change to the builder or to a preset shows
 * up as a snapshot diff (ADR-0023 §4). Paths are made up.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TrainingJobFile, TrainingPreset } from "../../../shared/training.ts";
import { buildAitkConfig, mergeConfig } from "./config.ts";

const dir = fileURLToPath(new URL("../../../../presets/training/models", import.meta.url));
const presets = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => TrainingPreset.parse(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))));

const jobDir = "C:/path/to/training/blmb_test_v1";

describe("buildAitkConfig", () => {
  it.each(presets.map((p) => [p.id, p] as const))("%s", (_, preset) => {
    const job = TrainingJobFile.parse({
      preset: preset.id,
      baseModel: { kind: "local", path: "C:/path/to/models/checkpoints/base.safetensors" },
      triggerWord: "blmb",
      settings: preset.defaults,
      createdAt: "2026-11-26T00:00:00.000Z",
    });
    const config = buildAitkConfig({
      name: "blmb_test_v1",
      job,
      preset,
      parts: [
        { path: `${jobDir}/dataset/steve_100`, repeats: 100 },
        { path: `${jobDir}/dataset/alex_50`, repeats: 50 },
      ],
      jobDir,
      controlDb: `${jobDir}/logs/control.db`,
    });
    expect(config).toMatchSnapshot();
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
