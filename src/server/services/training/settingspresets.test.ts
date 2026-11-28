import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { JobSettings, presetForJob } from "../../../shared/training.ts";
import type { ProfileService } from "../profiles.ts";
import { SettingsPresets } from "./settingspresets.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-settings-presets-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const profiles = { active: "p", dir: () => tmp } as unknown as ProfileService;
const presets = new SettingsPresets(profiles);
const file = path.join(tmp, "training-presets.json");
const settings = JobSettings.parse({
  steps: 1500,
  rank: 16,
  alpha: 16,
  lr: 0.0001,
  batchSize: 1,
  resolution: 1024,
  saveEvery: 250,
  sampleEvery: 250,
  samples: [{ id: "a", prompt: "[trigger] a portrait", seed: 5 }],
});

describe("SettingsPresets", () => {
  it("saves, replaces by id, exports, imports and deletes", async () => {
    expect(await presets.list()).toEqual([]);
    const a = await presets.save({
      name: "Faces SDXL",
      model: "sdxl",
      tier: null,
      concept: "style",
      settings,
    });
    expect(a).toMatchObject({ id: "faces-sdxl", name: "Faces SDXL", model: "sdxl" });
    const again = await presets.save({
      name: "Faces SDXL",
      model: "sdxl",
      tier: null,
      concept: "style",
      settings,
    });
    expect(again.id).toBe("faces-sdxl-2");
    await presets.save({
      id: a.id,
      name: "Faces SDXL",
      model: "sdxl",
      tier: null,
      concept: "style",
      settings: { ...settings, steps: 2000 },
    });
    expect((await presets.list()).map((p) => [p.id, p.settings.steps])).toEqual([
      ["faces-sdxl", 2000],
      ["faces-sdxl-2", 1500],
    ]);

    const out = await presets.exported(a.id);
    expect(out.name).toBe("faces-sdxl.training-preset.json");
    expect(out.file).toMatchObject({ format: "blombo.training-preset/1", name: "Faces SDXL" });
    // A name already taken gets a number; the settings come along as saved.
    const imported = await presets.import(JSON.parse(JSON.stringify(out.file)));
    expect(imported).toMatchObject({ name: "Faces SDXL (2)", model: "sdxl", concept: "style" });
    expect(imported.settings.steps).toBe(2000);
    expect(imported.settings.samples).toEqual(settings.samples);

    await expect(presets.import({ hello: "world" })).rejects.toThrow(/isn't a BlomboUI/);
    await presets.remove(again.id);
    await expect(presets.remove(again.id)).rejects.toThrow(/already gone/);
    expect((await presets.list()).map((p) => p.id)).toEqual(["faces-sdxl", imported.id]);
  });

  it("keeps the presets it can read when one is broken, and fills settings added since", async () => {
    // Saved before Save every had a unit.
    const { saveEveryUnit: _, ...older } = settings;
    await fs.writeFile(
      file,
      JSON.stringify({
        format: "blombo.training-presets/1",
        presets: [
          { id: "ok", name: "Old one", settings: older, savedAt: "2026-11-01T00:00:00.000Z" },
          { id: "broken", name: "No settings", savedAt: "2026-11-01T00:00:00.000Z" },
        ],
      }),
    );
    const list = await presets.list();
    expect(list.map((p) => p.id)).toEqual(["ok"]);
    expect(list[0]?.settings.saveEveryUnit).toBe("steps");
  });

  it("reads presets saved and exported before samples had their own settings", async () => {
    const { samples: _, ...rest } = settings;
    const before = {
      ...rest,
      samplePrompts: ["[trigger] a portrait", "[trigger] a castle"],
      sampleSeed: 9,
      negativePrompt: "blurry",
    };
    await fs.writeFile(
      file,
      JSON.stringify({
        format: "blombo.training-presets/1",
        presets: [
          { id: "old", name: "Old", settings: before, savedAt: "2026-11-01T00:00:00.000Z" },
        ],
      }),
    );
    const [old] = await presets.list();
    expect(old?.settings.samples.map((x) => [x.prompt, x.seed, x.negative])).toEqual([
      ["[trigger] a portrait", 9, "blurry"],
      ["[trigger] a castle", 10, "blurry"],
    ]);
    const imported = await presets.import({
      format: "blombo.training-preset/1",
      name: "Exported before",
      model: null,
      tier: null,
      concept: null,
      settings: before,
    });
    expect(imported.settings.samples.map((x) => x.prompt)).toEqual([
      "[trigger] a portrait",
      "[trigger] a castle",
    ]);
    // Saved again in the new shape.
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    expect(saved.presets[1].settings).not.toHaveProperty("samplePrompts");
    expect(saved.presets[1].settings.samples).toHaveLength(2);
  });

  it("applies a preset to a trained job without changing its LoRA's shape", () => {
    const job = { settings: { ...settings, rank: 32, alpha: 8 }, startedAt: null };
    expect(presetForJob(settings, job).rank).toBe(16);
    // The job's samples stay, whatever the preset has.
    const own = { ...job, settings: { ...job.settings, samples: [] } };
    expect(presetForJob(settings, own).samples).toEqual([]);
    expect(presetForJob({ ...settings, samples: [] }, job).samples).toEqual(settings.samples);
    const trained = { ...job, startedAt: "2026-11-28T00:00:00.000Z" };
    expect(presetForJob({ ...settings, lr: 0.0005 }, trained)).toMatchObject({
      rank: 32,
      alpha: 8,
      lr: 0.0005,
    });
  });
});
