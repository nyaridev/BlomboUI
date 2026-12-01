/**
 * Get base model (ADR-0024 §6) through the real wiring against the fake Hugging Face: each kind
 * of part listed and downloaded into its place in the trainer's cache, a part already in a models folder found, and a
 * gated repo refused without the key and fetched with it (the key only to Hugging Face).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kindFolder } from "../../../shared/downloads.ts";
import { TRAINER_ROOT } from "../../../shared/training.ts";
import { FAKE_HF_KEY } from "../civitai/fixtures/fake-civitai.ts";
import { type Online, setupOnline, waitFor } from "../civitai/fixtures/setup.ts";
import { hubRepoFolder } from "./parts.ts";

let online: Online;
beforeAll(async () => {
  online = await setupOnline();
});
afterAll(() => online.close());

const cache = () => path.join(online.tmp, "runtime", "cache", "training");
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
  it("puts a model file in the trainer's models folder, not among the profile's models", async () => {
    const parts = online.services.trainingParts;
    const before = await parts.status("sd15");
    expect(before.map((p) => [p.to, p.files, p.missing, p.found])).toEqual([
      ["models", 1, 1, null],
    ]);
    const id = `${kindFolder("checkpoints")}/v1-5-pruned-emaonly-fp16.safetensors`;
    expect(before[0]?.dest).toBe(`models/${id}`);

    expect(await parts.download("sd15", 0)).toBe(1);
    const model = await settled("sd15", 0);
    // In the trainer's own models folder, found there, and not among the profile's models.
    expect(model.found).toEqual({ root: TRAINER_ROOT, id });
    expect(await isFile(path.join(cache(), "models", id))).toBe(true);
    expect(await isFile(path.join(online.models, id))).toBe(false);
    // Nothing left to fetch: queuing it again adds nothing.
    expect(await parts.download("sd15", 0)).toBe(0);
  });

  it("names a repo part's folder as huggingface_hub keeps it", () => {
    expect(hubRepoFolder("Tongyi-MAI/Z-Image")).toBe("huggingface/hub/models--Tongyi-MAI--Z-Image");
  });

  it("finds a part already in a models folder", async () => {
    const dir = path.join(online.models, kindFolder("checkpoints"), "base");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "v1-5-pruned-emaonly-fp16.safetensors"), "weights");
    online.services.models.invalidate();
    const [part] = await online.services.trainingParts.status("sd15");
    expect(part).toMatchObject({
      missing: 0,
      found: { id: `${kindFolder("checkpoints")}/base/v1-5-pruned-emaonly-fp16.safetensors` },
    });
  });

  it("asks for the key on a gated repo, and sends it only to Hugging Face", async () => {
    const { trainingParts: parts, downloads, profiles } = online.services;
    // Krea 2's repo part: the diffusers folders OneTrainer loads, one download a file.
    const queued = await parts.download("krea2", 0);
    expect(queued).toBeGreaterThan(1);
    const krea = () =>
      downloads.snapshot().items.filter((d) => d.name.startsWith("Krea 2 Raw · "));
    const refused = await waitFor(() => {
      const items = krea();
      return items.length === queued && items.every((d) => d.state === "error") ? items : null;
    });
    expect(refused[0]?.error).toMatch(/needs your key/);

    await profiles.updateSecrets(online.profileId, {
      huggingface: { key: FAKE_HF_KEY, username: null, checkedAt: null },
    });
    for (const d of refused) await downloads.resume(d.id);
    await settled("krea2", 0);
    const fetched = online.fake.requests.filter((r) => r.path.startsWith("/krea/"));
    expect(fetched.at(-1)?.auth).toBe(`Bearer ${FAKE_HF_KEY}`);
  });
});
