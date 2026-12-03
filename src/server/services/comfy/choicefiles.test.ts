import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiPrompt } from "../../../shared/workflow/graph.ts";
import type { Binding } from "../../../shared/workflow/manifest.ts";
import { downloadedChoices } from "./choicefiles.ts";

let dir: string;

async function touch(rel: string, text = "") {
  const file = path.join(dir, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

const enumOf = (id: string, node: string, input: string, options: string[]): Binding =>
  ({ id, node, input, type: "enum", label: id, hidden: false, options }) as Binding;

const prompt: ApiPrompt = {
  "3": { class_type: "WD14Tagger|pysssss", inputs: {} },
  "4": { class_type: "AILab_QwenVL_GGUF", inputs: {} },
  "7": { class_type: "SeedVR2LoadDiTModel", inputs: {} },
  "9": { class_type: "JC_GGUF_adv", inputs: {} },
  "10": { class_type: "KSampler", inputs: {} },
};

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-choicefiles-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("downloadedChoices", () => {
  it("finds each pack's files where it keeps them", async () => {
    await touch("custom_nodes/ComfyUI-WD14-Tagger/models/wd-vit-tagger-v3.onnx");
    await touch("custom_nodes/ComfyUI-WD14-Tagger/models/wd-vit-tagger-v3.csv");
    // No .csv: the tagger doesn't count it as installed.
    await touch("custom_nodes/ComfyUI-WD14-Tagger/models/wd-swinv2-tagger-v3.onnx");
    await touch("models/LLM/GGUF/Qwen/Qwen3-VL-4B-Instruct-GGUF/Qwen3VL-4B-Instruct-Q8_0.gguf");
    // Still downloading: the Hugging Face cache doesn't count.
    await touch("models/LLM/GGUF/.cache/huggingface/download/Qwen3VL-8B-Instruct-Q8_0.gguf");
    await touch("models/SEEDVR2/seedvr2_ema_3b-Q8_0.gguf");
    await touch(
      "custom_nodes/ComfyUI-JoyCaption/jc_data.json",
      JSON.stringify({
        gguf_models: {
          "JoyCaption Beta One (Q8_0)": { name: "someone/repo/llama-joycaption.Q8_0.gguf" },
          "JoyCaption Beta One (Q4_K)": { name: "someone/repo/llama-joycaption.Q4_K.gguf" },
        },
      }),
    );
    await touch(
      "custom_nodes/ComfyUI-JoyCaption/custom_models.json",
      JSON.stringify({ gguf_models: { mine: { name: "me/repo/mine.gguf" } } }),
    );
    await touch("models/LLM/GGUF/llama-joycaption.Q8_0.gguf");
    await touch("models/LLM/GGUF/mine.gguf");

    const result = await downloadedChoices(dir, prompt, [
      enumOf("n3.model", "3", "model", ["wd-vit-tagger-v3", "wd-swinv2-tagger-v3", "wd-x"]),
      enumOf("n4.model_name", "4", "model_name", [
        "Qwen3VL-4B-Instruct-Q8_0.gguf (Qwen3-VL-4B-Instruct-GGUF)",
        "Qwen3VL-8B-Instruct-Q8_0.gguf",
      ]),
      enumOf("n7.model", "7", "model", [
        "seedvr2_ema_3b-Q8_0.gguf",
        "seedvr2_ema_7b_fp16.safetensors",
      ]),
      enumOf("n9.model", "9", "model", [
        "JoyCaption Beta One (Q8_0)",
        "JoyCaption Beta One (Q4_K)",
        "mine",
      ]),
      enumOf("n10.sampler_name", "10", "sampler_name", ["euler"]),
    ]);

    expect(result).toEqual({
      "n3.model": ["wd-vit-tagger-v3"],
      "n4.model_name": ["Qwen3VL-4B-Instruct-Q8_0.gguf (Qwen3-VL-4B-Instruct-GGUF)"],
      "n7.model": ["seedvr2_ema_3b-Q8_0.gguf"],
      "n9.model": ["JoyCaption Beta One (Q8_0)", "mine"],
    });
  });

  it("says none are there when the folders aren't", async () => {
    const result = await downloadedChoices(dir, prompt, [
      enumOf("n4.model_name", "4", "model_name", ["a.gguf"]),
      enumOf("n9.model", "9", "model", ["JoyCaption Beta One (Q8_0)"]),
    ]);
    expect(result).toEqual({ "n4.model_name": [], "n9.model": [] });
  });
});
