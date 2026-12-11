import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildPresetManifest } from "../../../../tools/build-presets.ts";
import { TORCH_BUILDS } from "../../../shared/install.ts";
import { allBlocks, blockChildren, LayoutDocument } from "../../../shared/layout/schema.ts";
import { ObjectInfo } from "../../../shared/workflow/graph.ts";
import { resolveBind, whenHolds } from "../../../shared/workflow/manifest.ts";
import { type NodePack, pipLines } from "../../../shared/workflow/packs.ts";
import { createConfig, parseFlags } from "../../config.ts";
import { readPackConfigs } from "../comfy/packconfig.ts";
import { ProfileService } from "../profiles.ts";
import { workflowMedia } from "./analyze.ts";
import { compile, withValues } from "./compile.ts";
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
      anima: "image",
      "anima-turbo": "image",
      noobai: "image",
      pony: "image",
      "qwen-edit-character": "image",
      "qwen-edit-object": "image",
      ideogram46: "image",
      "ideogram46-edit": "image",
      ltx25: "video",
      "wan22-5b": "video",
      "wan22-14b": "video",
      ltx23: "video",
      "minimax-h3": "video",
      "scail2-replace": "swap",
      "minimax-h3-swap": "swap",
      yue2: "audio",
      "yue2-cover": "audio",
      "remove-background": "utility",
      upscale: "utility",
      caption: "utility",
      "dataset-prep": "utility",
    });
  });

  it("Caption images and Dataset prep caption with WD14 tags, or Qwen-VL or JoyCaption when switched", async () => {
    // The models presets/packs adds to QwenVL's list show by the name QwenVL gives them (the file's).
    const added = (await readPackConfigs(config.presetsDir))
      .filter((c) => c.folder === "ComfyUI-QwenVL")
      .flatMap((c) => Object.values(c.merge).flatMap((s) => Object.values(s)))
      .flatMap((e) => e.model_files as string[])
      .map((f) => path.basename(f));
    expect(added).toContain("Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf");
    for (const id of ["caption", "dataset-prep"]) {
      const preset = presets.find((p) => p.manifest.id === id);
      if (!preset) throw new Error(`no ${id}`);
      const { manifest } = preset;
      const model = manifest.bindings.find((b) => b.label === "Qwen-VL · Model name");
      // QwenVL's model list is its own (it downloads them), not the upscale models folder.
      expect(model).toMatchObject({ type: "enum" });
      expect(model?.options).toContain("Qwen3VL-4B-Instruct-Q8_0.gguf");
      expect(model?.options).toEqual(expect.arrayContaining(added));
      expect(model).not.toHaveProperty("modelKind");
      const toggle = manifest.bindings.find((b) => b.label.startsWith("Sentences instead"));
      const joyToggle = manifest.bindings.find((b) => b.label.startsWith("JoyCaption instead"));
      expect(toggle).toMatchObject({ type: "bool" });
      expect(joyToggle).toMatchObject({ type: "bool" });
      // JoyCaption's model list is its own too; Q8_0 by default, not the node's first (IQ4_XS).
      const joyModel = manifest.bindings.find((b) => b.label === "JoyCaption · Model");
      expect(joyModel).toMatchObject({ type: "enum" });
      expect(manifest.values[joyModel?.id ?? ""]).toBe("JoyCaption Beta One (Q8_0)");
      // Both sentence captioners start from the same Subject formula.
      expect(manifest.values["n9.custom_prompt"]).toMatch(/^Mark the subject as `Subject`/);
      expect(manifest.values["n9.custom_prompt"]).toBe(manifest.values["n4.custom_prompt"]);
      const classes = (on: boolean, joy = false) => {
        const run = compile({
          manifest,
          prompt: preset.prompt,
          values: { ...manifest.values, [toggle?.id ?? ""]: on, [joyToggle?.id ?? ""]: joy },
          seed: 7,
          wildcards: () => undefined,
          loraFiles: null,
          filenamePrefix: "test",
        });
        return Object.values(run.prompt).map((n) => n.class_type);
      };
      // Off (the default): no sentence captioner, so their packs aren't needed; on: no tagger.
      expect(classes(false)).toContain("WD14Tagger|pysssss");
      expect(classes(false)).not.toContain("AILab_QwenVL_GGUF");
      expect(classes(false, true)).not.toContain("JC_GGUF_adv");
      expect(classes(true)).toContain("AILab_QwenVL_GGUF");
      expect(classes(true)).not.toContain("JC_GGUF_adv");
      expect(classes(true)).not.toContain("WD14Tagger|pysssss");
      expect(classes(true)).not.toContain("ComfySwitchNode");
      expect(classes(true, true)).toContain("JC_GGUF_adv");
      expect(classes(true, true)).not.toContain("AILab_QwenVL_GGUF");
      expect(classes(true, true)).not.toContain("ComfySwitchNode");
      // JoyCaption's caption is its second output (the first is the prompt it used).
      const joy = Object.keys(preset.prompt).find(
        (k) => preset.prompt[k]?.class_type === "JC_GGUF_adv",
      );
      expect(
        Object.values(preset.prompt).some((n) =>
          Object.values(n.inputs).some((v) => Array.isArray(v) && v[0] === joy && v[1] === 1),
        ),
      ).toBe(true);
      // The vision wheel installs with the node packs: listed for each node that needs it.
      expect(manifest.packs.map((p) => [p.name, p.nodes, Boolean(p.pip)])).toEqual([
        ["WD14 Tagger", ["WD14Tagger|pysssss"], false],
        ["ComfyUI-QwenVL", ["AILab_QwenVL_GGUF"], false],
        ["ComfyUI-JoyCaption", ["JC_GGUF_adv"], false],
        ["llama-cpp-python (vision)", ["AILab_QwenVL_GGUF", "JC_GGUF_adv"], true],
      ]);
      // A pinned wheel for each CUDA build a slot can have.
      const vision = manifest.packs.find((p) => p.pip);
      for (const build of [null, ...TORCH_BUILDS]) {
        const [line = ""] = pipLines(vision as NodePack, build);
        expect(line).toContain(`%2B${build ?? "cu128"}-cp312`);
        expect(line).toMatch(/--hash=sha256:[0-9a-f]{64}$/);
      }
    }
  });

  it("Upscale images uses an upscale model, or the SeedVR2 pack when switched", () => {
    const preset = presets.find((p) => p.manifest.id === "upscale");
    if (!preset) throw new Error("no upscale");
    const { manifest } = preset;
    expect(manifest.kind).toBe("batch");
    expect(manifest.packs).toEqual([
      expect.objectContaining({
        url: "https://github.com/ainvfx/ComfyUI-SeedVR2_VideoUpscaler",
        nodes: ["SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel", "SeedVR2VideoUpscaler"],
        ref: expect.stringMatching(/^[0-9a-f]{40}$/),
      }),
    ]);
    const run = (on: boolean) =>
      compile({
        manifest,
        prompt: preset.prompt,
        values: { ...manifest.values, "n2.switch": on },
        seed: 7,
        wildcards: () => undefined,
        loraFiles: null,
        filenamePrefix: "test",
      }).prompt;
    const classes = (on: boolean) => Object.values(run(on)).map((n) => n.class_type);
    expect(classes(false)).toContain("UpscaleModelLoader");
    expect(classes(false)).not.toContain("SeedVR2VideoUpscaler");
    expect(classes(true)).toEqual(
      expect.arrayContaining([
        "SeedVR2LoadDiTModel",
        "SeedVR2LoadVAEModel",
        "SeedVR2VideoUpscaler",
      ]),
    );
    expect(classes(true)).not.toContain("UpscaleModelLoader");
    // SeedVR2 sizes by the short edge: the Scale-sized target's, kept even.
    const nodes = Object.values(run(true));
    const upscaler = nodes.find((n) => n.class_type === "SeedVR2VideoUpscaler");
    const link = upscaler?.inputs.resolution as [string, number] | undefined;
    expect(run(true)[link?.[0] ?? ""]?.inputs.expression).toBe("int(min(a, b) / 2) * 2");
    // With no sampler, SeedVR2's seed is the run's, so After generation works for it.
    expect(manifest.bindings.find((b) => b.role === "sampler.seed")?.id).toBe("n11.seed");
    // One switch keeps both SeedVR2 models loaded between images.
    const cached = nodes.filter((n) => n.class_type.startsWith("SeedVR2Load"));
    expect(new Set(cached.map((n) => JSON.stringify(n.inputs.cache_model))).size).toBe(1);
    // One Scale for both: the size SeedVR2 works at and the one the upscale model's output fits.
    expect(manifest.bindings.find((b) => b.id === "n3.resize_type.multiplier")).toMatchObject({
      type: "float",
      label: "Size · Multiplier",
      min: 0.01,
      max: 8,
    });
  });

  it("link layouts whose parameters they have", () => {
    for (const preset of presets.filter((p) => p.manifest.layout)) {
      const { manifest } = preset;
      const doc = LayoutDocument.parse(
        JSON.parse(
          fs.readFileSync(
            path.join(config.presetsDir, "layouts", `${manifest.layout}.json`),
            "utf8",
          ),
        ),
      );
      const binds = allBlocks(doc.regions.params).flatMap((b) =>
        b.type === "param" ? [b.bind, ...(b.when ? [b.when.bind] : [])] : [],
      );
      const missing = binds.filter((bind) => !resolveBind(manifest.bindings, bind));
      // Captions' training size is Dataset prep's; the swaps' layout serves two graphs; the
      // Song layout's song to cover is the cover's.
      const allowed = (bind: string) =>
        (manifest.id === "caption" && bind.startsWith("id:n6.")) ||
        manifest.layout === "swap" ||
        (manifest.id === "yue2" && bind === "role:audio.input");
      expect(missing.filter((bind) => !allowed(bind))).toEqual([]);
    }
  });

  it("Captions still shows Qwen-VL's settings for a copy made before JoyCaption", () => {
    const preset = presets.find((p) => p.manifest.id === "dataset-prep");
    if (!preset) throw new Error("no dataset-prep");
    const doc = LayoutDocument.parse(
      JSON.parse(fs.readFileSync(path.join(config.presetsDir, "layouts", "captions.json"), "utf8")),
    );
    // A preset copy always shows the current layout; an older copy has no n8 or n9.
    const old = preset.manifest.bindings.filter((b) => !/^n[89]\./.test(b.id));
    // A block shows when its own `when` and its card's hold.
    const shown = (values: Record<string, unknown>, blocks = doc.regions.params): string[] =>
      blocks
        .filter((b) => whenHolds(b.when, old, values))
        .flatMap((b) => [
          ...(b.type === "param" && resolveBind(old, b.bind) ? [b.bind] : []),
          ...shown(values, blockChildren(b)),
        ]);
    expect(shown({ "n2.switch": true })).toEqual(
      expect.arrayContaining(["id:n4.model_name", "id:n4.custom_prompt"]),
    );
    expect(shown({ "n2.switch": false })).not.toContain("id:n4.model_name");
    expect(shown({ "n2.switch": false })).toContain("id:n3.model");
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
        const media = workflowMedia(preset.prompt, info);
        // A character swap takes its size, length and frame rate from the video it reads.
        const swap = roles.includes("video.input");
        // An image edit (Qwen Edit angles) takes its size from the picture it reads.
        const edit = roles.includes("image.input");
        const needed =
          preset.manifest.kind === "batch"
            ? ["image.input"]
            : media === "audio"
              ? ["prompt.positive", "sampler.seed", "sampler.steps"]
              : swap
                ? ["prompt.positive", "sampler.seed", "image.input", "video.input"]
                : edit
                  ? ["prompt.positive", "sampler.seed", "image.input", "sampler.steps"]
                  : [
                      "prompt.positive",
                      "sampler.seed",
                      "latent.width",
                      // A distilled video model samples on a fixed schedule: no steps.
                      ...(media === "video" ? ["latent.length", "video.fps"] : ["sampler.steps"]),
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
        // Every node, except a switch decided by a value and the side it doesn't take.
        const decided = withValues(preset.prompt, preset.manifest.bindings, preset.manifest.values);
        expect(Object.keys(out.prompt).length).toBe(Object.keys(decided).length);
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
