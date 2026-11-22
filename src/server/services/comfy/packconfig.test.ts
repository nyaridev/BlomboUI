import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { applyPackConfigs, readPackConfigs } from "./packconfig.ts";

const presetsDir = fileURLToPath(new URL("../../../../presets", import.meta.url));
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-packconfig-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const configs = await readPackConfigs(presetsDir);

describe("pack configs", () => {
  it("merges Blombo's QwenVL models into custom_models.json and keeps the user's", async () => {
    const customNodes = path.join(tmp, "a");
    // ComfyUI-Manager's spelling of the folder.
    const pack = path.join(customNodes, "comfyui-qwenvl");
    await fs.mkdir(pack, { recursive: true });
    const file = path.join(pack, "custom_models.json");
    const mine = { author: "me", model_files: ["Mine.gguf"] };
    await fs.writeFile(
      file,
      JSON.stringify({ hf_models: { X: { repo_id: "me/x" } }, gguf_vl_models: { Mine: mine } }),
    );

    expect(await applyPackConfigs(customNodes, configs)).toMatch(/custom_models\.json/);
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    expect(data.hf_models.X).toEqual({ repo_id: "me/x" });
    expect(data.gguf_vl_models.Mine).toEqual(mine);
    expect(data.gguf_vl_models["Huihui-Qwen3-VL-4B-Instruct-abliterated-GGUF"].model_files).toEqual(
      ["Huihui-Qwen3-VL-4B-Instruct-abliterated-Q8_0.gguf"],
    );
    // Nothing to do the second time.
    expect(await applyPackConfigs(customNodes, configs)).toBeNull();
  });

  it("creates the file, skips packs that aren't installed and leaves broken JSON alone", async () => {
    const customNodes = path.join(tmp, "b");
    await fs.mkdir(customNodes, { recursive: true });
    expect(await applyPackConfigs(customNodes, configs)).toBeNull();

    const pack = path.join(customNodes, "ComfyUI-QwenVL");
    await fs.mkdir(pack);
    await applyPackConfigs(customNodes, configs);
    const made = JSON.parse(await fs.readFile(path.join(pack, "custom_models.json"), "utf8"));
    expect(Object.keys(made.gguf_vl_models)).toHaveLength(3);

    await fs.writeFile(path.join(pack, "custom_models.json"), "{ not json");
    expect(await applyPackConfigs(customNodes, configs)).toMatch(/isn't valid JSON/);
    expect(await fs.readFile(path.join(pack, "custom_models.json"), "utf8")).toBe("{ not json");
  });
});
