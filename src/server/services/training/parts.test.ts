/**
 * Get base model (ADR-0023 §5) through the real wiring against the fake Hugging Face: each kind
 * of part listed and downloaded into its place in the trainer's cache, a part already in a models folder found, and a
 * gated repo refused without the key and fetched with it (the key only to Hugging Face).
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kindFolder } from "../../../shared/downloads.ts";
import { TRAINER_ROOT } from "../../../shared/training.ts";
import { FAKE_HF_KEY } from "../civitai/fixtures/fake-civitai.ts";
import { type Online, setupOnline, waitFor } from "../civitai/fixtures/setup.ts";
import { aitkPath, hubRepoFolder } from "./parts.ts";

let online: Online;
beforeAll(async () => {
  online = await setupOnline();
});
afterAll(() => online.close());

const cache = () => path.join(online.tmp, "runtime", "cache", "training");
const sha = (repo: string) => createHash("sha1").update(repo).digest("hex");
const isFile = (file: string) =>
  fs.stat(file).then(
    (s) => s.isFile(),
    () => false,
  );
const settled = async (preset: string, index: number) =>
  waitFor(async () => {
    const part = (await online.services.trainingParts.status(preset))[index];
    return part?.missing === 0 ? part : null;
  });

describe("Get base model", () => {
  it("puts a model file in the trainer's models folder and a repo part in its Hugging Face cache", async () => {
    const parts = online.services.trainingParts;
    const before = await parts.status("zimage");
    expect(before.map((p) => [p.to, p.files, p.missing, p.found])).toEqual([
      ["models", 1, 1, null],
      ["hub", 10, 10, null],
    ]);
    const id = `${kindFolder("diffusion_models")}/z_image_bf16.safetensors`;
    expect(before[0]?.dest).toBe(`models/${id}`);

    expect(await parts.download("zimage", 0)).toBe(1);
    const model = await settled("zimage", 0);
    // In the trainer's own models folder, found there, and not among the profile's models.
    expect(model.found).toEqual({ root: TRAINER_ROOT, id });
    expect(await isFile(path.join(cache(), "models", id))).toBe(true);
    expect(await isFile(path.join(online.models, id))).toBe(false);
    expect(await parts.download("zimage", 0)).toBe(0);

    expect(await parts.download("zimage", 1)).toBe(10);
    await settled("zimage", 1);
    const repo = path.join(cache(), hubRepoFolder("Tongyi-MAI/Z-Image"));
    expect(await fs.readFile(path.join(repo, "refs", "main"), "utf8")).toBe(
      sha("Tongyi-MAI/Z-Image"),
    );
    expect(
      await isFile(
        path.join(
          repo,
          "snapshots",
          sha("Tongyi-MAI/Z-Image"),
          "text_encoder",
          "model.safetensors",
        ),
      ),
    ).toBe(true);
    // Nothing left to fetch: queuing it again adds nothing.
    expect(await parts.download("zimage", 1)).toBe(0);
  });

  it("puts a by-name part in ai-toolkit's models folder, and leaves out a whole repo's readme", async () => {
    const parts = online.services.trainingParts;
    const status = await parts.status("wan22_14b");
    expect(status.find((p) => p.label === "Wan 2.1 VAE")?.files).toBe(2);
    await parts.download("wan22_14b", 0);
    await settled("wan22_14b", 0);
    const file = "split_files/diffusion_models/wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors";
    expect(aitkPath(file)).toBe(
      "models/diffusion_models/wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors",
    );
    expect(await isFile(path.join(cache(), aitkPath(file)))).toBe(true);
  });

  it("finds a part already in a models folder", async () => {
    const dir = path.join(online.models, kindFolder("checkpoints"), "base");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "sd_xl_base_1.0.safetensors"), "weights");
    online.services.models.invalidate();
    const [part] = await online.services.trainingParts.status("sdxl");
    expect(part).toMatchObject({
      missing: 0,
      found: { id: `${kindFolder("checkpoints")}/base/sd_xl_base_1.0.safetensors` },
    });
  });

  it("asks for the key on a gated repo, and sends it only to Hugging Face", async () => {
    const { trainingParts: parts, downloads, profiles } = online.services;
    await parts.download("krea2", 0);
    const refused = await waitFor(() =>
      downloads.snapshot().items.find((d) => d.name === "Krea 2 Raw model" && d.state === "error"),
    );
    expect(refused.error).toMatch(/needs your key/);

    await profiles.updateSecrets(online.profileId, {
      huggingface: { key: FAKE_HF_KEY, username: null, checkedAt: null },
    });
    await downloads.resume(refused.id);
    await settled("krea2", 0);
    const fetched = online.fake.requests.filter((r) => r.path.startsWith("/krea/"));
    expect(fetched.at(-1)?.auth).toBe(`Bearer ${FAKE_HF_KEY}`);
  });
});
