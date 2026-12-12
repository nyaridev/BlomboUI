import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ApiPrompt, ObjectInfo } from "../../../shared/workflow/graph.ts";
import { analyze } from "./analyze.ts";
import { compile } from "./compile.ts";
import { isSvdquantHeader, SVDQ_MISSING, SVDQ_STACK, swapSvdquant, unetFiles } from "./svdquant.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const info = ObjectInfo.parse(
  JSON.parse(fs.readFileSync(path.join(here, "fixtures", "object_info.json"), "utf8")),
);
const withoutPack = Object.fromEntries(
  Object.entries(info).filter(([cls]) => !cls.startsWith("Krea2SVDQuant")),
) as ObjectInfo;
const SVDQ = new Set(["krea2.safetensors"]);

/** Krea 2 Turbo with the given prompt (LoRA tags become loaders) and diffusion model. */
function krea(text: string, unet = "krea2.safetensors"): ApiPrompt {
  const p = ApiPrompt.parse(
    JSON.parse(
      fs.readFileSync(
        path.join(here, "../../../../presets/workflows/krea2-turbo/prompt.json"),
        "utf8",
      ),
    ),
  );
  const a = analyze(p, info);
  return compile({
    manifest: { bindings: a.bindings },
    prompt: p,
    values: { ...a.values, "prompt.positive": text, "model.unet": unet },
    seed: 1,
    wildcards: () => undefined,
    loraFiles: ["detail_tweaker.safetensors", "styles/ghibli_bg.safetensors"],
    filenamePrefix: "x",
    objectInfo: info,
  }).prompt;
}

const ofClass = (p: ApiPrompt, cls: string) =>
  Object.entries(p).filter(([, n]) => n.class_type === cls);

describe("Krea 2 SVDQuant models", () => {
  it("are told by the low-rank tensors in their header", () => {
    expect(isSvdquantHeader('{"blocks.0.attn.wq.svdq_l1": {"dtype": "BF16"}}')).toBe(true);
    expect(isSvdquantHeader('{"blocks.0.attn.wq.weight": {"dtype": "I8"}}')).toBe(false);
  });

  it("load through the pack's loaders, LoRAs included, with CLIP going around them", () => {
    const p = krea("a cat <lora:detail_tweaker:0.8> <lora:ghibli_bg:0.5>");
    expect(unetFiles(p)).toEqual(["krea2.safetensors"]);
    expect(swapSvdquant(p, SVDQ, info)).toBeNull();
    expect(p["1"]).toMatchObject({
      class_type: "Krea2SVDQuantW4A4Loader",
      inputs: { model_name: "krea2.safetensors" },
    });
    expect(p["1"]?.inputs).not.toHaveProperty("weight_dtype");
    const loras = ofClass(p, "Krea2SVDQuantLoraLoader");
    expect(loras.map(([, n]) => n.inputs)).toEqual([
      { model: ["1", 0], lora_name: "detail_tweaker.safetensors", strength: 0.8 },
      { model: [loras[0]?.[0], 0], lora_name: "styles/ghibli_bg.safetensors", strength: 0.5 },
    ]);
    expect(ofClass(p, "LoraLoader")).toEqual([]);
    // The prompt reads the text encoder itself; the sampler gets the last LoRA's model.
    expect(p["5"]?.inputs.clip).toEqual(["2", 0]);
    expect(ofClass(p, "KSampler")[0]?.[1].inputs.model).toEqual([loras[1]?.[0], 0]);
    // The gallery still finds the diffusion model in the image's graph.
    const unet = analyze(p, info).bindings.find((b) => b.role === "model.unet");
    expect(unet).toMatchObject({ input: "model_name", modelKind: "diffusion_models" });
  });

  it("swap LoRAs further down the model's chain, and leave other models alone", () => {
    const p = krea("a cat");
    p["50"] = { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3 } };
    p["51"] = {
      class_type: "LoraLoaderModelOnly",
      inputs: { model: ["50", 0], lora_name: "detail_tweaker.safetensors", strength_model: 0.4 },
    };
    p["60"] = { class_type: "UNETLoader", inputs: { unet_name: "flux1-dev.safetensors" } };
    p["61"] = {
      class_type: "LoraLoaderModelOnly",
      inputs: { model: ["60", 0], lora_name: "detail_tweaker.safetensors", strength_model: 1 },
    };
    expect(swapSvdquant(p, SVDQ, info)).toBeNull();
    expect(p["51"]).toMatchObject({
      class_type: "Krea2SVDQuantLoraLoader",
      inputs: { model: ["50", 0], strength: 0.4 },
    });
    expect(p["60"]?.class_type).toBe("UNETLoader");
    expect(p["61"]?.class_type).toBe("LoraLoaderModelOnly");

    const plain = krea("a cat <lora:detail_tweaker:0.8>", "flux1-dev.safetensors");
    const before = structuredClone(plain);
    expect(swapSvdquant(plain, SVDQ, info)).toBeNull();
    expect(plain).toEqual(before);
  });

  it("stop the run when the pack is missing or the LoRAs are in a stack node", () => {
    const p = krea("a cat <lora:detail_tweaker:0.8>");
    const before = structuredClone(p);
    expect(swapSvdquant(p, SVDQ, withoutPack)).toBe(SVDQ_MISSING);
    expect(p).toEqual(before);
    // Without object_info (the workflow check) the graph is swapped, so the pack shows missing.
    expect(swapSvdquant(p, SVDQ, null)).toBeNull();
    expect(p["1"]?.class_type).toBe("Krea2SVDQuantW4A4Loader");

    // An empty stack (or one with its LoRAs off) is fine; one with a LoRA on stops the run.
    const stacked = krea("a cat");
    stacked["50"] = {
      class_type: "Power Lora Loader (rgthree)",
      inputs: {
        model: ["1", 0],
        clip: ["2", 0],
        lora_1: { on: false, lora: "detail_tweaker.safetensors", strength: 1 },
      },
    };
    const empty = structuredClone(stacked);
    expect(swapSvdquant(empty, SVDQ, info)).toBeNull();
    expect(empty["50"]?.class_type).toBe("Power Lora Loader (rgthree)");
    (stacked["50"]?.inputs.lora_1 as { on: boolean }).on = true;
    expect(swapSvdquant(stacked, SVDQ, info)).toBe(SVDQ_STACK);
    expect(stacked["1"]?.class_type).toBe("UNETLoader");
  });
});
