import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ApiPrompt, nodeInputs, ObjectInfo } from "../../../shared/workflow/graph.ts";
import { analyze } from "./analyze.ts";
import { compile } from "./compile.ts";
import { pickLoaders, withGgufChoices } from "./gguf.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const info = ObjectInfo.parse(
  JSON.parse(fs.readFileSync(path.join(here, "fixtures", "object_info.json"), "utf8")),
);
const preset = (id: string) =>
  ApiPrompt.parse(
    JSON.parse(
      fs.readFileSync(path.join(here, "../../../../presets/workflows", id, "prompt.json"), "utf8"),
    ),
  );
const choices = (i: ObjectInfo, cls: string, input: string) =>
  nodeInputs(i[cls]).find((s) => s.name === input)?.options ?? [];
const withoutGguf = Object.fromEntries(
  Object.entries(info).filter(([cls]) => !/GGUF$/.test(cls)),
) as ObjectInfo;

describe("GGUF models", () => {
  it("are offered on core loaders, and core files on GGUF loaders, once ComfyUI-GGUF is there", () => {
    const merged = withGgufChoices(info);
    expect(choices(merged, "UNETLoader", "unet_name")).toEqual(
      expect.arrayContaining(["flux1-dev.safetensors", "flux1-dev-Q4_K_S.gguf"]),
    );
    expect(choices(merged, "UnetLoaderGGUF", "unet_name")).toContain("flux1-dev.safetensors");
    expect(choices(merged, "DualCLIPLoader", "clip_name2")).toContain("t5xxl_q8.gguf");
    // Other inputs keep their own choices.
    expect(choices(merged, "UNETLoader", "weight_dtype")).toEqual(
      choices(info, "UNETLoader", "weight_dtype"),
    );
    expect(choices(withGgufChoices(withoutGguf), "UNETLoader", "unet_name")).not.toContain(
      "flux1-dev-Q4_K_S.gguf",
    );
  });

  it("load through the GGUF loaders, and core files through the core ones again", () => {
    const p = preset("zimage-turbo");
    (p["1"] as ApiPrompt[string]).inputs.unet_name = "z_image_turbo-Q4_K_M.gguf";
    (p["2"] as ApiPrompt[string]).inputs.clip_name = "qwen_3_4b-Q8_0.gguf";
    expect(pickLoaders(p, info)).toEqual([]);
    expect(p["1"]).toMatchObject({
      class_type: "UnetLoaderGGUF",
      inputs: { unet_name: "z_image_turbo-Q4_K_M.gguf" },
    });
    expect(p["1"]?.inputs).not.toHaveProperty("weight_dtype");
    expect(p["2"]).toMatchObject({
      class_type: "CLIPLoaderGGUF",
      inputs: { clip_name: "qwen_3_4b-Q8_0.gguf", type: "lumina2" },
    });
    expect(p["2"]?.inputs).not.toHaveProperty("device");
    // Links stay as they were.
    expect(p["4"]?.inputs.model).toEqual(["1", 0]);

    (p["1"] as ApiPrompt[string]).inputs.unet_name = "z_image_turbo_bf16.safetensors";
    pickLoaders(p, info);
    expect(p["1"]).toMatchObject({
      class_type: "UNETLoader",
      inputs: { unet_name: "z_image_turbo_bf16.safetensors", weight_dtype: "default" },
    });
    // A GGUF text encoder keeps its GGUF loader.
    expect(p["2"]?.class_type).toBe("CLIPLoaderGGUF");
  });

  it("stop a run with what to install when ComfyUI-GGUF is missing", () => {
    const p = preset("zimage-turbo");
    const a = analyze(p, info);
    const run = (objectInfo: ObjectInfo, report?: (m: string) => void) =>
      compile({
        manifest: { bindings: a.bindings },
        prompt: p,
        values: { ...a.values, "model.unet": "z_image_turbo-Q4_K_M.gguf" },
        seed: 1,
        wildcards: () => undefined,
        loraFiles: null,
        filenamePrefix: "x",
        objectInfo,
        ...(report ? { report } : {}),
      });
    expect(run(info).prompt["1"]?.class_type).toBe("UnetLoaderGGUF");
    expect(() => run(withoutGguf)).toThrow(/needs ComfyUI-GGUF/);
    // Show what runs still shows it, and says so.
    const notes: string[] = [];
    expect(run(withoutGguf, (m) => notes.push(m)).prompt["1"]?.class_type).toBe("UNETLoader");
    expect(notes).toEqual([expect.stringMatching(/needs ComfyUI-GGUF/)]);
  });
});
