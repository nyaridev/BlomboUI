import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildPresetManifest } from "../../../../tools/build-presets.ts";
import { ObjectInfo } from "../../../shared/workflow/graph.ts";
import { createConfig, parseFlags } from "../../config.ts";
import { ProfileService } from "../profiles.ts";
import { outputRoles } from "./analyze.ts";
import { compile } from "./compile.ts";
import { installPreset, listPresets, presetCategory, presetSummaries } from "./presets.ts";
import { WorkflowService } from "./store.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const info = ObjectInfo.parse(
  JSON.parse(fs.readFileSync(path.join(here, "fixtures", "object_info.json"), "utf8")),
);
const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "blombo-presets-"));
afterAll(() => fsp.rm(tmp, { recursive: true, force: true }));

const config = createConfig(parseFlags(["--data", tmp]));

describe("built-in presets", async () => {
  const presets = await listPresets(config.presetsDir);

  it("ship SD 1.5, SDXL, Illustrious and the batch tools", () => {
    expect(presets.map((p) => p.manifest.id).sort()).toEqual(
      expect.arrayContaining([
        "illustrious",
        "sd15",
        "sdxl",
        "remove-background",
        "upscale",
        "caption",
        "describe",
        "dataset-prep",
      ]),
    );
  });

  it("each go under the category of what they make", () => {
    const byId = Object.fromEntries(presets.map((p) => [p.manifest.id, presetCategory(p)]));
    expect(byId).toMatchObject({
      sd15: "image",
      sdxl: "image",
      illustrious: "image",
      "zimage-turbo": "image",
      zimage: "image",
      "moss-image": "image",
      "krea2-turbo": "image",
      chroma: "image",
      noobai: "image",
      pony: "image",
      ltx25: "video",
      "wan22-5b": "video",
      "wan22-14b": "video",
      ltx23: "video",
      "minimax-h3": "video",
      "scail2-replace": "swap",
      "minimax-h3-swap": "swap",
      "remove-background": "utility",
      upscale: "utility",
      caption: "utility",
      describe: "utility",
      "dataset-prep": "utility",
    });
  });

  it("Describe images picks a Qwen model from the node's own list, not a models folder", () => {
    const describe = presets.find((p) => p.manifest.id === "describe")?.manifest;
    const model = describe?.bindings.find((b) => b.id === "n3.model_name");
    expect(model).toMatchObject({ type: "enum" });
    expect(model?.options).toContain("Qwen3VL-4B-Instruct-Q8_0.gguf");
    expect(model).not.toHaveProperty("modelKind");
    // The vision wheel goes in with the node pack: both are listed for the node it needs.
    expect(describe?.packs.map((p) => [p.name, p.nodes, Boolean(p.pip)])).toEqual([
      ["ComfyUI-QwenVL", ["AILab_QwenVL_GGUF"], false],
      ["llama-cpp-python (vision)", ["AILab_QwenVL_GGUF"], true],
    ]);
  });

  for (const preset of presets) {
    describe(preset.manifest.id, () => {
      it("matches what the analyzer reads from its prompt.json (run tools/build-presets.ts)", () => {
        const rebuilt = buildPresetManifest(preset.manifest, preset.prompt, info);
        expect(preset.manifest.bindings).toEqual(rebuilt.bindings);
        expect(preset.manifest.values).toEqual(rebuilt.values);
      });

      it("has the roles its screen uses, and a canvas", () => {
        const roles = preset.manifest.bindings.map((b) => b.role);
        const video = outputRoles(preset.prompt, info).has("output.video");
        // A character swap takes its size, length and frame rate from the video it reads.
        const swap = roles.includes("video.input");
        const needed =
          preset.manifest.kind === "batch"
            ? ["image.input"]
            : swap
              ? ["prompt.positive", "sampler.seed", "image.input", "video.input"]
              : [
                  "prompt.positive",
                  "sampler.seed",
                  "latent.width",
                  // A distilled video model samples on a fixed schedule: no steps.
                  ...(video ? ["latent.length", "video.fps"] : ["sampler.steps"]),
                ];
        for (const role of needed) expect(roles).toContain(role);
        if (preset.manifest.kind === "generate")
          expect(roles.some((r) => r === "model.checkpoint" || r === "model.unet")).toBe(true);
        expect(preset.graph).toBeTruthy();
      });

      it("lists a pinned pack for every custom node it uses", () => {
        const known = new Set(Object.keys(info));
        const packed = new Set(preset.manifest.packs.flatMap((p) => p.nodes));
        for (const node of Object.values(preset.prompt)) {
          expect(known.has(node.class_type) || packed.has(node.class_type)).toBe(true);
          if (packed.has(node.class_type)) expect(known.has(node.class_type)).toBe(true);
        }
        for (const pack of preset.manifest.packs) expect(pack.ref).toMatch(/^[0-9a-f]{40}$/);
      });

      it("compiles", () => {
        const out = compile({
          manifest: preset.manifest,
          prompt: preset.prompt,
          values: preset.manifest.values,
          seed: 7,
          wildcards: () => undefined,
          loraFiles: null,
          filenamePrefix: "test",
        });
        expect(Object.keys(out.prompt).length).toBe(Object.keys(preset.prompt).length);
      });
    });
  }
});

describe("installing into a profile", () => {
  it("copies the package, marks where it came from and lists it as installed", async () => {
    const profiles = new ProfileService(config);
    const workflows = new WorkflowService(profiles);
    const profile = await profiles.create({
      name: "Preset test",
      accent: "blue",
      theme: "blombo",
      paths: { models: "", outputs: "", wildcards: "" },
      comfy: { mode: "managed", slot: "latest" },
      presets: [],
    });
    const installed = await installPreset(config.presetsDir, workflows, "sdxl", profile.id);
    expect(installed).toMatchObject({
      id: "sdxl",
      preset: { id: "sdxl", version: 1 },
      parentId: null,
    });
    const again = await installPreset(config.presetsDir, workflows, "sdxl", profile.id);
    expect(again.id).toBe("sdxl-2");
    const summaries = await presetSummaries(config.presetsDir, workflows, profile.id);
    expect(summaries.find((s) => s.id === "sdxl")?.installed).toBe(true);
    expect(summaries.find((s) => s.id === "sd15")?.installed).toBe(false);
    expect(fs.existsSync(path.join(workflows.root(profile.id), "sdxl", "graph.json"))).toBe(true);
  });
});
