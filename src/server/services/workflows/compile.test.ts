import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ApiPrompt, ObjectInfo } from "../../../shared/workflow/graph.ts";
import { analyze } from "./analyze.ts";
import { CompileError, compile, resolveLoraFile } from "./compile.ts";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = (name: string) =>
  ApiPrompt.parse(JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8")));
const info = ObjectInfo.parse(
  JSON.parse(fs.readFileSync(path.join(dir, "object_info.json"), "utf8")),
);
const LORAS = [
  "detail_tweaker.safetensors",
  "SDXL\\Detail Slider XL.safetensors",
  "styles/ghibli_bg.safetensors",
];
const wildcards = (name: string) => (name === "weather" ? ["rain", "snow"] : undefined);

function setup(name: string) {
  const prompt = load(name);
  const a = analyze(prompt, info);
  return { prompt, manifest: { bindings: a.bindings }, values: a.values };
}

describe("compile", () => {
  it("applies values, the seed, wildcards and the filename prefix", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const out = compile({
      manifest,
      prompt,
      values: { ...values, "sampler.steps": "30", "latent.width": 640 },
      seed: 123,
      wildcards,
      loraFiles: LORAS,
      filenamePrefix: "%year%/sd15",
    });
    expect(out.prompt["3"]?.inputs).toMatchObject({ steps: 30, seed: 123 });
    expect(out.prompt["5"]?.inputs.width).toBe(640);
    expect(out.prompt["6"]?.inputs.text).toMatch(/^a cozy cabin in the woods, (rain|snow)$/);
    expect(out.prompt["9"]?.inputs.filename_prefix).toBe("%year%/sd15");
    // The source graph is untouched.
    expect(prompt["3"]?.inputs.steps).toBe(25);
  });

  it("fills a wildcard's values, and stops when one is missing", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const files: Record<string, string[]> = {
      wall: ["wallpaper of $1(character)"],
      solo: ["$subject(Subject) at $level(Level=1)"],
    };
    const wall = (name: string) => files[name];
    const run = (text: string) =>
      compile({
        manifest,
        prompt,
        values: { ...values, "prompt.positive": text },
        seed: 1,
        wildcards: wall,
        loraFiles: LORAS,
        filenamePrefix: "x",
      });
    expect(run("__wall(Aqua)__").texts["prompt.positive"]).toBe("wallpaper of Aqua");
    expect(() => run("__wall__")).toThrow(/No value for __wall__ \$1 \(character\)/);
    expect(run("__solo(Ann, level: 3)__").texts["prompt.positive"]).toBe("Ann at 3");
    expect(() => run("__solo(level: 3)__")).toThrow(/^solo: missing subject\. /);
  });

  it("is deterministic per seed", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const run = (seed: number) =>
      compile({ manifest, prompt, values, seed, wildcards, loraFiles: LORAS, filenamePrefix: "x" })
        .texts["prompt.positive"];
    expect(run(5)).toBe(run(5));
  });

  it("keeps a filename prefix the graph set on purpose", () => {
    const { prompt, manifest, values } = setup("sdxl-api");
    const out = compile({
      manifest,
      prompt,
      values,
      seed: 1,
      wildcards,
      loraFiles: LORAS,
      filenamePrefix: "x",
    });
    expect(out.prompt["8"]?.inputs.filename_prefix).toBe("knights");
    expect(out.prompt["12"]?.inputs.value).toBe(1);
  });

  it("moves <lora:…> tags into a loader chain after the checkpoint", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const out = compile({
      manifest,
      prompt,
      values: {
        ...values,
        "prompt.positive": "cabin, <lora:detail_tweaker:0.7>, <lora:Detail Slider XL:1:0.5>",
      },
      seed: 1,
      wildcards,
      loraFiles: LORAS,
      filenamePrefix: "x",
    });
    expect(out.texts["prompt.positive"]).toBe("cabin");
    expect(out.loras).toEqual([
      { file: "detail_tweaker.safetensors", strength: 0.7, clipStrength: 0.7 },
      { file: "SDXL\\Detail Slider XL.safetensors", strength: 1, clipStrength: 0.5 },
    ]);
    const first = out.prompt["10"];
    const second = out.prompt["11"];
    expect(first).toMatchObject({
      class_type: "LoraLoader",
      inputs: { model: ["4", 0], clip: ["4", 1] },
    });
    expect(second?.inputs).toMatchObject({ model: ["10", 0], clip: ["10", 1], strength_clip: 0.5 });
    // Everything that used the checkpoint's model and CLIP now uses the last LoRA.
    expect(out.prompt["3"]?.inputs.model).toEqual(["11", 0]);
    expect(out.prompt["6"]?.inputs.clip).toEqual(["11", 1]);
    expect(out.prompt["7"]?.inputs.clip).toEqual(["11", 1]);
    // The VAE output of the checkpoint is left alone.
    expect(out.prompt["8"]?.inputs.vae).toEqual(["4", 2]);
  });

  it("adds tags to an rgthree stack instead of new nodes", () => {
    const { prompt, manifest, values } = setup("rgthree-lora-api");
    const out = compile({
      manifest,
      prompt,
      values: { ...values, "prompt.positive": "1girl <lora:detail_tweaker:0.4>" },
      seed: 1,
      wildcards,
      loraFiles: LORAS,
      filenamePrefix: "x",
    });
    expect(Object.keys(out.prompt)).toHaveLength(Object.keys(prompt).length);
    expect(out.prompt["2"]?.inputs.lora_2).toEqual({
      on: true,
      lora: "detail_tweaker.safetensors",
      strength: 0.4,
      strengthTwo: null,
    });
  });

  it("adds instant LoRAs after the tags, with their trigger words at the start or end", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const triggers: Record<string, { words: string[]; at: "start" | "end" }> = {
      "styles/ghibli_bg.safetensors": { words: ["ghibli", "painted"], at: "start" },
      "SDXL\\Detail Slider XL.safetensors": { words: ["detailed"], at: "end" },
      "detail_tweaker.safetensors": { words: ["tweak"], at: "start" },
    };
    const out = compile({
      manifest,
      prompt,
      values: { ...values, "prompt.positive": "cabin <lora:detail_tweaker:0.7>" },
      seed: 1,
      wildcards,
      loraFiles: LORAS,
      filenamePrefix: "x",
      instant: [
        { name: "styles/ghibli_bg", strength: 0.6 },
        { name: "Detail Slider XL", strength: 1.2 },
        // Already a tag: the tag's strength wins and its words aren't added.
        { name: "detail_tweaker", strength: 0.2 },
      ],
      triggersFor: (file) => triggers[file] ?? null,
    });
    expect(out.texts["prompt.positive"]).toBe("ghibli, painted, cabin, detailed");
    expect(out.prompt["6"]?.inputs.text).toBe("ghibli, painted, cabin, detailed");
    // What's shown and kept: the same words, no LoRA tags.
    expect(out.shown["prompt.positive"]).toBe("ghibli, painted, cabin, detailed");
    expect(out.loras).toEqual([
      { file: "detail_tweaker.safetensors", strength: 0.7, clipStrength: 0.7 },
      { file: "styles/ghibli_bg.safetensors", strength: 0.6, clipStrength: 0.6 },
      { file: "SDXL\\Detail Slider XL.safetensors", strength: 1.2, clipStrength: 1.2 },
    ]);
    // The negative prompt gets nothing.
    expect(out.prompt["7"]?.inputs.text).toBe(values["prompt.negative"]);
    expect(() =>
      compile({
        manifest,
        prompt,
        values,
        seed: 1,
        wildcards,
        loraFiles: LORAS,
        filenamePrefix: "x",
        instant: [{ name: "gone", strength: 1 }],
      }),
    ).toThrow(/LoRAs above the prompt/);
  });

  it("shows the prompt with wildcards resolved and without LoRA tags", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const out = compile({
      manifest,
      prompt,
      values: { ...values, "prompt.positive": "a cabin in __weather__ <lora:detail_tweaker:0.5>" },
      seed: 1,
      wildcards,
      loraFiles: LORAS,
      filenamePrefix: "x",
    });
    expect(out.shown["prompt.positive"]).toMatch(/^a cabin in (rain|snow)$/);
    expect(out.texts["prompt.positive"]).not.toContain("<lora:");
  });

  it("explains missing LoRAs and wildcards", () => {
    const { prompt, manifest, values } = setup("sd15-api");
    const base = { manifest, prompt, seed: 1, wildcards, loraFiles: LORAS, filenamePrefix: "x" };
    expect(() =>
      compile({ ...base, values: { ...values, "prompt.positive": "<lora:nope>" } }),
    ).toThrow(CompileError);
    expect(() =>
      compile({ ...base, values: { ...values, "prompt.positive": "__colors__" } }),
    ).toThrow(/colors\.txt/);
  });
});

describe("resolveLoraFile", () => {
  it("matches by name, path or file, ignoring case and slashes", () => {
    expect(resolveLoraFile("detail_tweaker", LORAS)).toBe("detail_tweaker.safetensors");
    expect(resolveLoraFile("sdxl/detail slider xl", LORAS)).toBe(
      "SDXL\\Detail Slider XL.safetensors",
    );
    expect(resolveLoraFile("ghibli_bg", LORAS)).toBe("styles/ghibli_bg.safetensors");
    expect(resolveLoraFile("missing", LORAS)).toBeNull();
    expect(resolveLoraFile("anything", null)).toBe("anything.safetensors");
  });
});
