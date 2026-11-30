import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import type { TrainingJob } from "../../../shared/training.ts";
import {
  DatasetSettings,
  fillTrigger,
  JobName,
  nextVersionName,
  parsePartFolder,
  SAMPLE_THUMB,
  TRAINER_ROOT,
  trainedLoraName,
} from "../../../shared/training.ts";
import { HttpError } from "../../lib/http.ts";
import type { ProfileService } from "../profiles.ts";
import { startSettings } from "./config.ts";
import { TrainingJobs } from "./jobs.ts";
import { saveFinished, TrainingRunner } from "./runner.ts";

const root = path.resolve(import.meta.dirname, "../../../..");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-training-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));
process.env.FAKE_TRAINER_STEP_MS = "5";

const trainingDir = path.join(tmp, "Training");
const runtime = path.join(tmp, "runtime");
const modelsDir = path.join(tmp, "Models");
const base = path.join(modelsDir, "checkpoints", "v1-5.safetensors");
await fs.mkdir(path.dirname(base), { recursive: true });
await fs.writeFile(base, "fake checkpoint");
const pick = { kind: "local", root: "models", id: "checkpoints/v1-5.safetensors" } as const;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** Just enough of the profile service: an open profile with one training folder. */
const profiles = {
  active: "p",
  dir: () => path.join(tmp, "profile"),
  get: async () => ({
    folders: {
      models: [{ id: "models", name: "Models", path: modelsDir }],
      training: [{ id: "training", name: "Training", path: trainingDir }],
    },
  }),
} as unknown as ProfileService;

let lorasCopied = 0;
const jobs = new TrainingJobs({
  profiles,
  presetsDir: path.join(root, "presets"),
  runtimeDir: runtime,
  onLorasCopied: () => lorasCopied++,
});

/** The profile's Hugging Face key, and one repo it can't read. */
const HF_KEY = "hf_runner_test_key";
const hub = {
  token: async () => HF_KEY,
  checkAccess: async (repo: string) => {
    if (repo === "org/gated") throw new HttpError(400, `${repo} is gated.`, "hf_gated");
  },
};

function makeRunner() {
  const runner = new TrainingRunner({
    jobs,
    hub,
    runtimeDir: runtime,
    root,
    fakeTrainer: true,
    claimGpu: async () => {},
  });
  const events: TrainingJob[] = [];
  runner.on("job", (j) => events.push(j));
  const logs: Array<{ name: string; from: number; to: number; text: string }> = [];
  runner.on("log", (piece) => logs.push(piece));
  const until = (name: string, ok: (j: TrainingJob) => boolean) =>
    new Promise<TrainingJob>((resolve) => {
      const hit = events.find((j) => j.name === name && ok(j));
      if (hit) return resolve(hit);
      runner.on("job", (j) => j.name === name && ok(j) && resolve(j));
    });
  return { runner, until, logs };
}

async function newJob(name: string, steps: number) {
  const ref = await jobs.create({
    name,
    preset: "sd15",
    baseModel: pick,
    triggerWord: "mcstyle",
    parts: [
      { name: "steve", repeats: 100 },
      { name: "alex", repeats: 50 },
    ],
    settings: {
      steps,
      saveEvery: 10,
      sampleEvery: 15,
      samples: [{ id: "a", prompt: "[trigger] a house" }],
    },
  });
  for (const [part, files] of [
    ["steve_100", ["a.png", "a.txt", "b.png"]],
    ["alex_50", ["c.jpg"]],
  ] as const)
    for (const f of files)
      await fs.writeFile(
        path.join(ref.dir, "dataset", part, f),
        f.endsWith(".txt") ? "mcstyle" : PNG,
      );
  return ref;
}

describe("training jobs", () => {
  it("reads repeats from part folder names", () => {
    expect(parsePartFolder("steve_100")).toEqual({ name: "steve", repeats: 100 });
    expect(parsePartFolder("big_red_car_5")).toEqual({ name: "big_red_car", repeats: 5 });
    expect(parsePartFolder("bob")).toEqual({ name: "bob", repeats: 1 });
  });

  it("fills sample prompts as ai-toolkit does, and names a copied LoRA as tags do", () => {
    expect(fillTrigger("[trigger] a house", "")).toBe("a house");
    expect(fillTrigger("[name], [trigger] a house", "mc")).toBe("mc, mc a house");
    expect(trainedLoraName("style_v1", "style_v1_000000250.safetensors")).toBe(
      "trained/style_v1/style_v1_000000250",
    );
  });

  it("suggests the next free version for a clone", () => {
    expect(nextVersionName("style_k2_v1", [])).toBe("style_k2_v2");
    expect(nextVersionName("style_k2_v1", ["style_k2_v2", "STYLE_K2_V3"])).toBe("style_k2_v4");
    expect(nextVersionName("style", ["style"])).toBe("style_v2");
    const long = nextVersionName(`${"a".repeat(80)}`, []);
    expect(long).toHaveLength(80);
    expect(JobName.safeParse(long).success).toBe(true);
  });

  it("starts a Hugging Face job only when the key can read the repo, and gives the key only as HF_TOKEN", async () => {
    const { runner, until } = makeRunner();
    const hfJob = async (name: string, repo: string) => {
      const ref = await jobs.create({
        name,
        preset: "sd15",
        baseModel: { kind: "hf", repo },
        triggerWord: "mc",
        parts: [{ name: "steve", repeats: 2 }],
        settings: { steps: 5 },
      });
      await fs.writeFile(path.join(ref.dir, "dataset", "steve_2", "a.png"), PNG);
      return ref;
    };
    const gated = await hfJob("hf_gated_v1", "org/gated");
    await expect(runner.start(gated)).rejects.toThrow(/gated/);
    expect((await jobs.read(gated.dir)).status).toBe("draft");

    const open = await hfJob("hf_open_v1", "stable-diffusion-v1-5/stable-diffusion-v1-5");
    await runner.start(open);
    await until(open.name, (j) => j.job.status === "done");
    const log = await fs.readFile(path.join(open.dir, "logs", "log.txt"), "utf8");
    expect(log).toContain("base model stable-diffusion-v1-5/stable-diffusion-v1-5, HF_TOKEN set");
    for (const file of ["logs/log.txt", "logs/config.json", "job.json"])
      expect(await fs.readFile(path.join(open.dir, file), "utf8")).not.toContain(HF_KEY);
  });

  it("clones a job with its dataset only, and moves a job to the trash", async () => {
    const source = await newJob("clone_me_v1", 30);
    await fs.writeFile(path.join(source.dir, "output", "clone_me_v1.safetensors"), "lora");
    // ai-toolkit's caches in a part (latents, cached captions) stay with its job.
    for (const name of ["_latent_cache", "_t_e_cache"]) {
      const cache = path.join(source.dir, "dataset", "steve_100", name);
      await fs.mkdir(cache);
      await fs.writeFile(path.join(cache, "a_x.safetensors"), "cached");
    }
    const clone = await jobs.create({ name: "clone_me_v2", preset: "sd15", cloneOf: source.name });
    expect(await jobs.read(clone.dir)).toMatchObject({
      baseModel: { kind: "local", path: base },
      concept: "character",
      triggerWord: "mcstyle",
    });
    // The same parts; only the pictures' addresses name the job.
    const parts = async (dir: string) =>
      (await jobs.parts(dir)).map(({ previews, ...p }) => ({ ...p, previews: previews.length }));
    expect(await parts(clone.dir)).toEqual(await parts(source.dir));
    expect(await fs.readdir(path.join(clone.dir, "output"))).toEqual([]);
    expect((await fs.readdir(path.join(clone.dir, "dataset", "steve_100"))).sort()).toEqual([
      "a.png",
      "a.txt",
      "b.png",
    ]);
    // Onto another model: that model's repo, not the source's file.
    const other = await jobs.create({ name: "clone_me_v3", preset: "sdxl", cloneOf: source.name });
    expect((await jobs.read(other.dir)).baseModel).toMatchObject({
      kind: "hf",
      repo: (await jobs.preset("sdxl")).hfRepo,
    });

    await jobs.trash(clone);
    await jobs.trash(other);
    expect(await fs.readdir(path.join(tmp, "profile", "trash", "training"))).toEqual([
      "clone_me_v2",
      "clone_me_v3",
    ]);
    expect((await jobs.list()).some((j) => j.name === "clone_me_v2")).toBe(false);
  });

  it("makes a job from a name, preset, type and trigger word alone", async () => {
    const ref = await jobs.create({
      name: "plain_v1",
      preset: "sdxl",
      concept: "style",
      triggerWord: "mc",
    });
    const job = await jobs.read(ref.dir);
    const sdxl = await jobs.preset("sdxl");
    // The model's repo, as long as its preset trains that type, no datasets yet.
    expect(job).toMatchObject({ baseModel: { kind: "hf", repo: sdxl.hfRepo }, datasets: [] });
    expect(job.settings.steps).toBe(startSettings(sdxl, await jobs.concept("style"), {}).steps);
    expect(job.settings.epochs).toBeNull();
    expect(await jobs.parts(ref.dir)).toEqual([]);
    await jobs.trash(ref);
  });

  it("takes a text encoder and a VAE of its own, with either base model", async () => {
    const files = {
      model: "diffusion_models/moss.safetensors",
      textEncoder: "text_encoders/te.safetensors",
      vae: "vae/vae.safetensors",
    };
    for (const id of Object.values(files)) {
      await fs.mkdir(path.dirname(path.join(modelsDir, id)), { recursive: true });
      await fs.writeFile(path.join(modelsDir, id), "fake");
    }
    const file = (id: string) => ({ root: "models", id });
    const ref = await jobs.create({ name: "files_v1", preset: "moss_image", concept: "style" });
    const same = { preset: "moss_image", tier: (await jobs.read(ref.dir)).tier, concept: "style" };
    // On the repo too: the file is the job's, not the base model's.
    await jobs.setModel(ref, { ...same, textEncoder: file(files.textEncoder) });
    const repo = (await jobs.preset("moss_image")).hfRepo;
    expect((await jobs.read(ref.dir)).baseModel).toEqual({
      kind: "hf",
      repo,
      textEncoder: path.join(modelsDir, files.textEncoder),
      vae: null,
    });
    // A base model file picked after keeps it.
    await jobs.setModel(ref, { ...same, baseModel: { kind: "local", ...file(files.model) } });
    await jobs.setModel(ref, { ...same, vae: file(files.vae) });
    expect((await jobs.read(ref.dir)).baseModel).toEqual({
      kind: "local",
      path: path.join(modelsDir, files.model),
      textEncoder: path.join(modelsDir, files.textEncoder),
      vae: path.join(modelsDir, files.vae),
    });
    // Files deleted after they were picked are named, each on its own; a repo is never one.
    const hf = (vae: string | null) => ({
      baseModel: {
        kind: "hf" as const,
        repo: "OpenMOSS-Team/MOSS-Image-SFT",
        textEncoder: null,
        vae,
      },
    });
    expect(await jobs.missingBase(hf(null))).toEqual([]);
    expect(await jobs.missingBase(hf(path.join(modelsDir, "vae/never.safetensors")))).toEqual([
      "vae",
    ]);
    expect(await jobs.missingBase(await jobs.read(ref.dir))).toEqual([]);
    await fs.rename(path.join(modelsDir, files.vae), path.join(modelsDir, "vae/moved.safetensors"));
    expect(await jobs.missingBase(await jobs.read(ref.dir))).toEqual(["vae"]);
    await fs.rename(path.join(modelsDir, files.model), path.join(modelsDir, "moved.safetensors"));
    expect(await jobs.missingBase(await jobs.read(ref.dir))).toEqual(["model", "vae"]);
    await fs.rename(path.join(modelsDir, "vae/moved.safetensors"), path.join(modelsDir, files.vae));
    // Back to ai-toolkit's own; the other stays.
    await jobs.setModel(ref, { ...same, textEncoder: null });
    expect((await jobs.read(ref.dir)).baseModel).toMatchObject({
      textEncoder: null,
      vae: path.join(modelsDir, files.vae),
    });
    // Back on the repo it stays; another model starts without, and takes none it has no use for.
    await jobs.setModel(ref, { ...same, baseModel: { kind: "hf", repo: repo ?? "" } });
    expect((await jobs.read(ref.dir)).baseModel).toMatchObject({
      kind: "hf",
      vae: path.join(modelsDir, files.vae),
    });
    await jobs.setModel(ref, { preset: "zimage", concept: "style", vae: file(files.vae) });
    expect((await jobs.read(ref.dir)).baseModel).toEqual({
      kind: "hf",
      repo: (await jobs.preset("zimage")).hfRepo,
      textEncoder: null,
      vae: null,
    });
    await jobs.trash(ref);
  });

  it("trains from a file in the trainer's models folder, and from nowhere outside it", async () => {
    const file = path.join(runtime, "cache", "training", "models", "checkpoints", "dl.safetensors");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "fake");
    const ref = await jobs.create({ name: "cached_v1", preset: "sd15", concept: "style" });
    const same = { preset: "sd15", tier: (await jobs.read(ref.dir)).tier, concept: "style" };
    await jobs.setModel(ref, {
      ...same,
      baseModel: { kind: "local", root: TRAINER_ROOT, id: "checkpoints/dl.safetensors" },
    });
    expect((await jobs.read(ref.dir)).baseModel).toMatchObject({ kind: "local", path: file });
    // A file that exists, but beside the folder: refused for where it is, not for being missing.
    await fs.writeFile(path.join(path.dirname(file), "..", "..", "outside.safetensors"), "fake");
    await expect(
      jobs.setModel(ref, {
        ...same,
        baseModel: { kind: "local", root: TRAINER_ROOT, id: "../outside.safetensors" },
      }),
    ).rejects.toThrow(/outside the allowed folder/);
    await jobs.trash(ref);
  });

  it("starts with no samples, and asks for a trigger word only where it's needed", async () => {
    await expect(
      jobs.create({ name: "no_trigger_v1", preset: "sd15", concept: "character", baseModel: pick }),
    ).rejects.toThrow(/Character LoRAs need a trigger word/);
    const style = await jobs.create({
      name: "a_style_v1",
      preset: "sd15",
      concept: "style",
      baseModel: pick,
    });
    const job = await jobs.read(style.dir);
    // No samples until some are added: the run never stops to sample.
    expect(job.settings.samples).toEqual([]);
    // The same seed every run until it's set to -1 (null: none sent, a new one each run).
    expect(job.settings.trainingSeed).toBe(42);
    // Changed later on the job, still only required where it's needed.
    await jobs.setTrigger(style, "");
    const person = await jobs.create({
      name: "a_person_v1",
      preset: "sd15",
      concept: "character",
      baseModel: pick,
      triggerWord: "anna",
    });
    await jobs.setTrigger(person, "  bob ");
    expect((await jobs.read(person.dir)).triggerWord).toBe("bob");
    await expect(jobs.setTrigger(person, "")).rejects.toThrow(/need a trigger word/);
  });

  it("trains another model, tier or type until it has trained, keeping samples and trigger word", async () => {
    const ref = await newJob("swap_v1", 300);
    await jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, lr: 0.123 });
    // Another model: its settings for the type, its repo, the samples and trigger word kept.
    await jobs.setModel(ref, { preset: "sdxl", tier: null, concept: "style" });
    let job = await jobs.read(ref.dir);
    const sdxl = await jobs.preset("sdxl");
    expect(job).toMatchObject({
      preset: "sdxl",
      concept: "style",
      triggerWord: "mcstyle",
      baseModel: { kind: "hf", repo: sdxl.hfRepo },
    });
    expect(job.settings.lr).toBe(startSettings(sdxl, await jobs.concept("style"), {}, null).lr);
    expect(job.settings.samples.map((x) => x.prompt)).toEqual(["[trigger] a house"]);
    // Only the base model: the settings stay.
    await jobs.setSettings(ref, { ...job.settings, lr: 0.0002 });
    await jobs.setModel(ref, { preset: "sdxl", tier: null, concept: "style", baseModel: pick });
    job = await jobs.read(ref.dir);
    expect(job.baseModel.kind).toBe("local");
    expect(job.settings.lr).toBe(0.0002);
    await expect(
      jobs.setModel(ref, { preset: "krea2", tier: "nope", concept: "style" }),
    ).rejects.toThrow(/memory setting/);
    await jobs.setTrigger(ref, "");
    await expect(
      jobs.setModel(ref, { preset: "sdxl", tier: null, concept: "character" }),
    ).rejects.toThrow(/need a trigger word/);
    // Its checkpoints belong to the model once it has trained.
    await jobs.patch(ref.dir, { startedAt: new Date().toISOString() });
    await expect(
      jobs.setModel(ref, { preset: "sd15", tier: null, concept: "style" }),
    ).rejects.toThrow(/keeps its model/);
    await jobs.patch(ref.dir, { status: "done" });
    await expect(
      jobs.setModel(ref, { preset: "sd15", tier: null, concept: "style" }),
    ).rejects.toThrow(/done/);
  });

  it("leaves a dataset's small images out of the count and the copy, unless asked to keep them", async () => {
    const lib = await jobs.datasets.create("sizes");
    await fs.writeFile(path.join(lib.dir, "tiny.png"), PNG);
    await fs.writeFile(path.join(lib.dir, "tiny.txt"), "small");
    const big = sharp({ create: { width: 600, height: 600, channels: 3, background: "#808080" } });
    await fs.writeFile(path.join(lib.dir, "big.png"), await big.png().toBuffer());
    await jobs.datasets.saveSettings(lib, DatasetSettings.parse({ trainingSize: 512 }));
    const ref = await jobs.create({
      name: "sizes_v1",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "mc",
      parts: [{ name: "sizes", repeats: 1, dataset: "sizes" }],
    });
    // Exclude small images is on by default: 1x1 is under 512, so only big.png counts and goes in.
    expect((await jobs.parts(ref.dir))[0]?.images).toBe(1);
    await jobs.setPartSettings(
      ref,
      "sizes_1",
      DatasetSettings.parse({ repeats: 1, trainingSize: 512, excludeSmall: false }),
    );
    expect((await jobs.parts(ref.dir))[0]?.images).toBe(2);
    await jobs.setPartSettings(
      ref,
      "sizes_1",
      DatasetSettings.parse({ repeats: 1, trainingSize: 512 }),
    );
    await jobs.copyIn(ref);
    expect(await fs.readdir(path.join(ref.dir, "dataset", "sizes_1"))).toEqual(["big.png"]);
  });

  it("lists results like ai-toolkit leaves them, and saves a LoRA into the LoRAs once", async () => {
    const ref = await newJob("results_v1", 300);
    const samples = path.join(ref.dir, "output", "samples");
    await fs.mkdir(path.join(samples, ".thumbs"), { recursive: true });
    await fs.mkdir(path.join(samples, ".tmp"), { recursive: true });
    // A continued job made step 0 twice; the newer one is listed.
    for (const f of [
      "1795650722652__000000000_0.jpg",
      "1795650795237__000000076_0.jpg",
      "1795650850767__000000000_0.jpg",
      "1795651022901__000000300_0.jpg",
      "notes.txt",
    ])
      await fs.writeFile(path.join(samples, f), PNG);
    const out = path.join(ref.dir, "output");
    for (const f of [
      "results_v1_000000100.safetensors",
      "results_v1.safetensors",
      "results_v1_2_000000100.safetensors",
      "optimizer.pt",
    ])
      await fs.writeFile(path.join(out, f), "lora");
    // Every save the log tells of, kept or not (ai-toolkit keeps only the newest few).
    await fs.writeFile(
      path.join(ref.dir, "logs", "log.txt"),
      [
        "results_v1:  10%|█| 30/300 [loss: 0.1]\rresults_v1:  17%|█| 50/300 [loss: 0.1]",
        `Saved checkpoint to ${path.join(out, "results_v1_000000050.safetensors")}`,
        "Saved checkpoint to C:\\path\\to\\output\\results_v1_000000100.safetensors\r",
        "Saved checkpoint to /path/to/output/other_job_000000100.safetensors",
        "Saved optimizer to /path/to/output/optimizer.pt",
      ].join("\n"),
    );

    const results = await jobs.results(ref);
    expect(results.samples.map((s) => [s.step, s.file])).toEqual([
      [0, "1795650850767__000000000_0.jpg"],
      [76, "1795650795237__000000076_0.jpg"],
      [300, "1795651022901__000000300_0.jpg"],
    ]);
    expect(results.checkpoints.map((c) => [c.file, c.step, c.exists, c.size, c.saved])).toEqual([
      ["results_v1.safetensors", null, true, 4, false],
      ["results_v1_000000100.safetensors", 100, true, 4, false],
      ["results_v1_000000050.safetensors", 50, false, null, false],
    ]);
    expect(await jobs.cover(ref)).toBe(results.samples[2]?.thumb);
    const thumb = await jobs.sampleFile(ref, "1795650795237__000000076_0.jpg", SAMPLE_THUMB);
    expect((await fs.stat(thumb)).size).toBeGreaterThan(0);
    await expect(jobs.sampleFile(ref, "../job.json", null)).rejects.toMatchObject({ status: 400 });

    expect(results.checkpoints.every((c) => c.savedAs === c.file)).toBe(true);
    expect(await jobs.copyToLoras(ref, "results_v1.safetensors")).toBe("results_v1.safetensors");
    expect(lorasCopied).toBe(1);
    const trained = path.join(modelsDir, "loras", "trained", "results_v1");
    expect(await fs.readFile(path.join(trained, "results_v1.safetensors"), "utf8")).toBe("lora");
    expect(
      JSON.parse(await fs.readFile(path.join(trained, "results_v1.json"), "utf8")),
    ).toMatchObject({ "activation text": "mcstyle", "sd version": "SD 1.5" });
    expect(await jobs.copyToLoras(ref, "results_v1.safetensors")).toBeNull();
    expect((await jobs.results(ref)).checkpoints[0]?.saved).toBe(true);
    // Saved under its own name: nothing to remember.
    expect((await jobs.read(ref.dir)).savedLoras).toEqual({});
    await expect(jobs.copyToLoras(ref, "results_v1_000000050.safetensors")).rejects.toMatchObject({
      status: 404,
    });
    await expect(jobs.copyToLoras(ref, "optimizer.pt")).rejects.toMatchObject({ status: 400 });
  });

  it("saves a LoRA under the job's file name, and knows it by that name afterwards", async () => {
    // 2 × 100 + 1 × 50 images an epoch at batch 1: step 100 is epoch 0, the 300 steps' end epoch 1.
    const ref = await newJob("named_v1", 300);
    const out = path.join(ref.dir, "output");
    const [final, at100, at200] = [
      "named_v1.safetensors",
      "named_v1_000000100.safetensors",
      "named_v1_000000200.safetensors",
    ];
    for (const f of [final, at100, at200]) await fs.writeFile(path.join(out, f), f);
    const name = async (loraName: string) =>
      jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, loraName });
    const listed = async () =>
      (await jobs.results(ref)).checkpoints.map((c) => [c.file, c.saved, c.savedAs]);

    await name("mc-[name]-e[epochs]-s[steps]");
    expect(await listed()).toEqual([
      [final, false, "mc-named_v1-e1-s300.safetensors"],
      [at200, false, "mc-named_v1-e1-s200.safetensors"],
      [at100, false, "mc-named_v1-e0-s100.safetensors"],
    ]);
    expect(await jobs.copyToLoras(ref, final)).toBe("mc-named_v1-e1-s300.safetensors");
    const trained = path.join(modelsDir, "loras", "trained", "named_v1");
    expect((await fs.readdir(trained)).sort()).toEqual([
      "mc-named_v1-e1-s300.json",
      "mc-named_v1-e1-s300.safetensors",
    ]);
    expect(await fs.readFile(path.join(trained, "mc-named_v1-e1-s300.safetensors"), "utf8")).toBe(
      final,
    );
    expect(await jobs.copyToLoras(ref, final)).toBeNull();

    // Another name later: the saved one keeps the name it got, the others take the new one.
    await name("same");
    expect(await listed()).toEqual([
      [final, true, "mc-named_v1-e1-s300.safetensors"],
      [at200, false, "same.safetensors"],
      [at100, false, "same.safetensors"],
    ]);
    expect(await jobs.copyToLoras(ref, at100)).toBe("same.safetensors");
    // A name without [steps] is one file: another checkpoint isn't taken for saved, or put over it.
    await expect(jobs.copyToLoras(ref, at200)).rejects.toMatchObject({ code: "name_taken" });
    expect(await listed()).toEqual([
      [final, true, "mc-named_v1-e1-s300.safetensors"],
      [at200, false, "same.safetensors"],
      [at100, true, "same.safetensors"],
    ]);
    expect(await fs.readFile(path.join(trained, "same.safetensors"), "utf8")).toBe(at100);
    // A name that isn't a file name never reaches job.json.
    await expect(name("../up")).rejects.toThrow();
  });

  it("doesn't take the final LoRA for saved when a step's file was saved under its name", async () => {
    const ref = await newJob("plain_v1", 300);
    const out = path.join(ref.dir, "output");
    const [final, at100] = ["plain_v1.safetensors", "plain_v1_000000100.safetensors"];
    for (const f of [final, at100]) await fs.writeFile(path.join(out, f), f);
    await jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, loraName: "[name]" });
    expect(await jobs.copyToLoras(ref, at100)).toBe(final);
    expect((await jobs.results(ref)).checkpoints.map((c) => [c.file, c.saved, c.savedAs])).toEqual([
      [final, false, final],
      [at100, true, final],
    ]);
    await expect(jobs.copyToLoras(ref, final)).rejects.toMatchObject({ code: "name_taken" });
    const trained = path.join(modelsDir, "loras", "trained", "plain_v1");
    expect(await fs.readFile(path.join(trained, final), "utf8")).toBe(at100);
  });

  it("keeps its queue through a restart, and stops a job it lost", async () => {
    const long = await newJob("queue_long", 100_000);
    const waiting = await newJob("queue_waiting", 30);
    const first = makeRunner();
    await first.runner.start(long);
    await first.until(long.name, (j) => (j.progress?.step ?? 0) > 2);
    await first.runner.start(waiting);
    expect(first.runner.queued).toEqual(["queue_waiting"]);
    first.runner.shutdown();

    const second = makeRunner();
    await second.runner.reattach();
    expect(second.runner.queued).toEqual(["queue_waiting"]);
    await second.runner.stop(waiting);
    expect(second.runner.queued).toEqual([]);
    expect((await jobs.read(waiting.dir)).status).toBe("stopped");
    await second.runner.stop(long);
    await second.until(long.name, (j) => j.job.status === "stopped");

    // job.json says running, but no runner has it (BlomboUI restarted while it started).
    await jobs.patch(waiting.dir, { status: "running" });
    await makeRunner().runner.stop(waiting);
    expect((await jobs.read(waiting.dir)).status).toBe("stopped");
    await expect(makeRunner().runner.stop(waiting)).rejects.toThrow(/isn't running/);
  }, 30_000);

  it("makes the job folder, trains it to the end and writes everything in its place", async () => {
    const ref = await newJob("minecraft_style_k2_v1", 30);
    for (const sub of ["logs", "output", "dataset/steve_100", "dataset/alex_50"])
      expect((await fs.stat(path.join(ref.dir, sub))).isDirectory()).toBe(true);
    expect(await jobs.parts(ref.dir)).toMatchObject([
      { folder: "alex_50", name: "alex", repeats: 50, images: 1, captioned: 0, dataset: null },
      { folder: "steve_100", name: "steve", repeats: 100, images: 2, captioned: 1, dataset: null },
    ]);
    await expect(newJob("minecraft_style_k2_v1", 30)).rejects.toThrow(/already a job/);

    process.env.FAKE_TRAINER_STEP_MS = "60";
    const { runner, until, logs } = makeRunner();
    await runner.start(ref);
    const done = await until(
      ref.name,
      (j) => j.job.status !== "queued" && j.job.status !== "running",
    );
    process.env.FAKE_TRAINER_STEP_MS = "5";
    expect(done.job.status).toBe("done");
    expect(done.job.error).toBeNull();
    // The log went out live in pieces that follow each other byte for byte.
    expect(logs.length).toBeGreaterThan(0);
    for (const [i, piece] of logs.entries()) if (i) expect(piece.from).toBe(logs[i - 1]?.to);
    expect(await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8")).toContain(
      logs.map((p) => p.text).join(""),
    );

    const config = JSON.parse(await fs.readFile(path.join(ref.dir, "logs", "config.json"), "utf8"));
    const proc = config.config.process[0];
    expect(config.config.name).toBe("minecraft_style_k2_v1");
    expect(proc).toMatchObject({
      type: "diffusion_trainer",
      training_folder: ref.dir,
      name: "output",
      trigger_word: "mcstyle",
      model: { arch: "sd1", name_or_path: base, quantize: false },
      train: { steps: 30, noise_scheduler: "ddpm" },
      sample: { sampler: "ddpm", width: 512, samples: [{ prompt: "[trigger] a house" }] },
      logging: { use_ui_logger: true },
    });
    expect(
      proc.datasets.map((d: { folder_path: string; num_repeats: number }) => [
        path.basename(d.folder_path),
        d.num_repeats,
      ]),
    ).toEqual([
      ["alex_50", 50],
      ["steve_100", 100],
    ]);

    const output = await fs.readdir(path.join(ref.dir, "output"));
    expect(output).toContain("minecraft_style_k2_v1_000000010.safetensors");
    expect(output).toContain("minecraft_style_k2_v1.safetensors");
    expect((await fs.readdir(path.join(ref.dir, "output", "samples"))).length).toBeGreaterThan(0);
    const curves = new DatabaseSync(path.join(ref.dir, "logs", "loss_log.db"), { readOnly: true });
    expect(
      curves.prepare("SELECT COUNT(*) AS n FROM metrics WHERE key = 'loss/loss'").get(),
    ).toEqual({
      n: 30,
    });
    curves.close();
    expect(await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8")).toContain(
      "fake trainer: done",
    );
  });

  it("restarts a stopped job from step 0, its earlier run in the trash", async () => {
    const ref = await newJob("start_over", 100_000);
    const r = makeRunner();
    await r.runner.start(ref);
    await r.until(ref.name, (j) => (j.progress?.step ?? 0) > 12);
    await r.runner.stop(ref);
    await r.until(ref.name, (j) => j.job.status === "stopped");
    const made = (await fs.readdir(path.join(ref.dir, "output"))).sort();
    const saved = made.find((f) => /_\d{9}\.safetensors$/.test(f)) ?? "";
    expect(saved).not.toBe("");
    await jobs.patch(ref.dir, { savedLoras: { [saved]: "kept" } });

    // A start that's refused leaves the run where it is.
    const first = await jobs.read(ref.dir);
    await jobs.patch(ref.dir, {
      baseModel: { kind: "hf", repo: "org/gated", textEncoder: null, vae: null },
    });
    await expect(r.runner.start(ref, { restart: true })).rejects.toThrow(/gated/);
    expect((await fs.readdir(path.join(ref.dir, "output"))).sort()).toEqual(made);
    await jobs.patch(ref.dir, {
      baseModel: first.baseModel,
      settings: { ...first.settings, steps: 40 },
    });

    await r.runner.start(ref, { restart: true });
    await r.until(ref.name, (j) => j.job.status === "done");
    const again = await jobs.read(ref.dir);
    expect(again.savedLoras).toEqual({});
    expect(again.startedAt).not.toBe(first.startedAt);
    const trash = path.join(tmp, "profile", "trash", "training", ref.name);
    const [run, ...more] = await fs.readdir(trash);
    expect(run).toMatch(/^run \d{4}-\d\d-\d\d \d\d-\d\d-\d\d$/);
    expect(more).toEqual([]);
    expect((await fs.readdir(path.join(trash, run ?? "", "output"))).sort()).toEqual(made);
    expect(await fs.readdir(path.join(trash, run ?? "", "logs"))).toContain("log.txt");
    // The job's own log has the new run only, and it began at step 0.
    const log = await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8");
    expect(log.match(/BlomboUI starts/g)).toHaveLength(1);
    expect(log).toContain("fake trainer: start_over, steps 0/40");
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual(["alex_50", "steve_100"]);
  }, 30_000);

  it("stops a run, and a restarted BlomboUI picks a running job up again", async () => {
    const stopping = await newJob("stop_me", 100_000);
    const first = makeRunner();
    await first.runner.start(stopping);
    await first.until("stop_me", (j) => (j.progress?.step ?? 0) > 3);
    await first.runner.stop(stopping);
    expect((await first.until("stop_me", (j) => j.job.status === "stopped")).job.error).toBeNull();

    const ref = await newJob("outlives_the_server", 300);
    await first.runner.start(ref);
    await first.until(ref.name, (j) => (j.progress?.step ?? 0) > 3);
    first.runner.shutdown();
    const second = makeRunner();
    await second.runner.reattach();
    expect(second.runner.busy).toBe(true);
    expect((await second.until(ref.name, (j) => j.job.status === "done")).job.status).toBe("done");
  }, 30_000);

  it("saves before it stops when asked, and stops only once the save is written", async () => {
    const ref = await newJob("save_then_stop", 100_000);
    const r = makeRunner();
    // Saves take a while and clear save_now first, as ai-toolkit's do.
    process.env.FAKE_TRAINER_SAVE_MS = "1500";
    try {
      await r.runner.start(ref);
      await r.until(ref.name, (j) => (j.progress?.step ?? 0) > 3);
    } finally {
      delete process.env.FAKE_TRAINER_SAVE_MS;
    }
    const out = path.join(ref.dir, "output");
    const saves = async () =>
      (await fs.readdir(out)).filter((f) => /_\d{9}\.safetensors$/.test(f)).sort();
    const before = await saves();
    await r.runner.stop(ref, { save: true });
    await r.until(ref.name, (j) => j.progress?.stopping === "save");
    const stopped = await r.until(ref.name, (j) => j.job.status === "stopped");
    expect(stopped.job.error).toBeNull();
    const added = (await saves()).filter((f) => !before.includes(f));
    expect(added.length).toBeGreaterThan(0);
    for (const f of added) expect(await fs.readFile(path.join(out, f), "utf8")).toBe("fake lora");
    const log = await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8");
    expect(log).not.toContain("stopped while saving");
  }, 30_000);

  it("waits two steps past a save before it stops", () => {
    const row = { status: "running", info: "", speed: "", saveNow: false };
    expect(saveFinished({ ...row, step: 9 }, { askedAt: 0, savedAt: null })).toBe(false);
    expect(saveFinished({ ...row, step: 11 }, { askedAt: 0, savedAt: 10 })).toBe(false);
    expect(saveFinished({ ...row, step: 12 }, { askedAt: 0, savedAt: 10 })).toBe(true);
  });

  it("copies a library dataset into the job on its first start, not before", async () => {
    const lib = await jobs.datasets.create("steve");
    for (const f of ["a.png", "b.png"]) await fs.writeFile(path.join(lib.dir, f), PNG);
    await fs.writeFile(path.join(lib.dir, "a.txt"), "mcstyle");
    const ref = await jobs.create({
      name: "from_library_v1",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "mcstyle",
      parts: [{ name: "steve", repeats: 20, dataset: "steve" }],
      settings: { steps: 10, saveEvery: 10, sampleEvery: 10, samples: [] },
    });
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual([]);
    expect(await jobs.parts(ref.dir)).toEqual([
      {
        folder: "steve_20",
        name: "steve",
        repeats: 20,
        images: 2,
        captioned: 1,
        dataset: "steve",
        settings: DatasetSettings.parse({ repeats: 20 }),
        own: false,
        base: DatasetSettings.parse({}),
        // The dataset's images until it's copied in.
        previews: [
          "/api/training/datasets/steve/images/a.png?size=320",
          "/api/training/datasets/steve/images/b.png?size=320",
        ],
      },
    ]);
    // A clone made before the first start keeps the row.
    const clone = await jobs.create({ name: "from_library_v2", preset: "sd15", cloneOf: ref.name });
    expect((await jobs.read(clone.dir)).datasets).toEqual([
      { dataset: "steve", part: "steve", repeats: 20 },
    ]);
    // A caption written before the start reaches the job, and so do the dataset's settings.
    await jobs.datasets.setCaption(lib, "b.png", "mcstyle, b");
    await jobs.datasets.saveSettings(
      lib,
      DatasetSettings.parse({ repeats: 20, randomFlip: true, lossWeight: 0.5 }),
    );

    const { runner, until } = makeRunner();
    await runner.start(ref);
    expect((await until(ref.name, (j) => j.job.status === "done")).job.status).toBe("done");
    expect((await fs.readdir(path.join(ref.dir, "dataset", "steve_20"))).sort()).toEqual([
      "a.png",
      "a.txt",
      "b.png",
      "b.txt",
    ]);
    expect((await jobs.read(ref.dir)).datasets).toEqual([]);
    const config = JSON.parse(await fs.readFile(path.join(ref.dir, "logs", "config.json"), "utf8"));
    expect(config.config.process[0].datasets).toMatchObject([
      {
        num_repeats: 20,
        loss_multiplier: 0.5,
        augmentations: [{ method: "HorizontalFlip", params: { p: 0.5 } }],
      },
    ]);
    // From then on the job has its own copy, settings too.
    await jobs.datasets.trashImage(lib, "a.png");
    await jobs.datasets.saveSettings(lib, DatasetSettings.parse({ randomFlip: false }));
    expect((await jobs.parts(ref.dir))[0]).toMatchObject({
      images: 2,
      dataset: null,
      previews: [
        "/api/training/jobs/from_library_v1/parts/steve_20/images/a.png?size=320",
        "/api/training/jobs/from_library_v1/parts/steve_20/images/b.png?size=320",
      ],
    });
    // Its card's pictures come from its own folder, and only from there.
    expect(await jobs.partImageFile(ref, "steve_20", "a.png", null)).toBe(
      path.join(ref.dir, "dataset", "steve_20", "a.png"),
    );
    await expect(jobs.partImageFile(ref, "..", "job.json", null)).rejects.toThrow();
    await expect(jobs.partImageFile(ref, "steve_20", "../../job.json", null)).rejects.toThrow();
    await expect(jobs.partImageFile(ref, "steve_20", "c.png", null)).rejects.toThrow(/isn.t in/);
    expect((await jobs.read(ref.dir)).partSettings.steve).toMatchObject({ randomFlip: true });
    // Renaming the folder for other repeats keeps them: they're kept by part name.
    await fs.rename(
      path.join(ref.dir, "dataset", "steve_20"),
      path.join(ref.dir, "dataset", "steve_5"),
    );
    const [renamed] = await jobs.parts(ref.dir);
    expect(renamed).toMatchObject({ name: "steve", repeats: 5 });
    expect((await jobs.read(ref.dir)).partSettings[renamed?.name ?? ""]).toMatchObject({
      lossWeight: 0.5,
    });
  }, 30_000);

  it("changes a job's settings, keeping a trained LoRA's shape and a done job's settings", async () => {
    const ref = await jobs.create({
      name: "tune_v1",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "tune",
      settings: { steps: 10, saveEvery: 10, sampleEvery: 10, samples: [] },
    });
    const first = (await jobs.read(ref.dir)).settings;
    expect(first).toMatchObject({ optimizer: null, lrScheduler: null, warmupSteps: 100 });
    await jobs.setSettings(ref, { ...first, rank: 16, optimizer: "prodigy", lr: 1 });
    expect((await jobs.read(ref.dir)).settings).toMatchObject({ rank: 16, optimizer: "prodigy" });
    // Once it has trained: the shape stays, the rest can change.
    const file = path.join(ref.dir, "job.json");
    const edit = async (patch: object) =>
      fs.writeFile(
        file,
        JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), ...patch }),
      );
    await edit({ startedAt: "2026-11-27T10:00:00.000Z", status: "stopped" });
    const now = (await jobs.read(ref.dir)).settings;
    await expect(jobs.setSettings(ref, { ...now, rank: 32 })).rejects.toThrow(/Clone the job/);
    await expect(jobs.setSettings(ref, { ...now, networkType: "lokr" })).rejects.toThrow(/stay/);
    // The newer shape settings too, compared by content.
    await expect(jobs.setSettings(ref, { ...now, onlyLayers: ["attn"] })).rejects.toThrow(/stay/);
    await expect(
      jobs.setSettings(ref, { ...now, startLora: { root: "m", id: "loras/a.safetensors" } }),
    ).rejects.toThrow(/stay/);
    await expect(jobs.setSettings(ref, { ...now, dop: true, bpp: true })).rejects.toThrow(
      /can't both be on/,
    );
    await jobs.setSettings(ref, { ...now, steps: 20, lrScheduler: "cosine" });
    expect((await jobs.read(ref.dir)).settings).toMatchObject({ steps: 20, lrScheduler: "cosine" });
    await edit({ status: "done" });
    await expect(jobs.setSettings(ref, { ...now, steps: 30 })).rejects.toThrow(/done/);
    // Its datasets (the routes ask notDone) and training again are locked too.
    await expect(jobs.notDone(ref)).rejects.toThrow(/Clone it/);
    await expect(makeRunner().runner.start(ref)).rejects.toThrow(/done/);
  });

  it("adds a dataset to a job and takes parts out, its copy to the trash", async () => {
    const lib = await jobs.datasets.create("kim");
    await fs.writeFile(path.join(lib.dir, "a.png"), PNG);
    // A job without datasets is fine; it just can't start.
    const ref = await jobs.create({
      name: "parts_v1",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "kim",
      settings: { steps: 10, saveEvery: 10, sampleEvery: 10, samples: [] },
    });
    expect(await jobs.parts(ref.dir)).toEqual([]);
    await jobs.addPart(ref, { dataset: "kim", repeats: 3 });
    expect(await jobs.parts(ref.dir)).toMatchObject([{ folder: "kim_3", dataset: "kim" }]);
    await expect(jobs.addPart(ref, { dataset: "kim" })).rejects.toThrow(/already trains/);
    // Still to copy in: it only leaves the list.
    await jobs.removePart(ref, "kim_3");
    expect(await jobs.parts(ref.dir)).toEqual([]);
    expect((await jobs.read(ref.dir)).datasets).toEqual([]);
    // Copied in, with settings of its own: the copy goes to the trash and the settings go.
    await jobs.addPart(ref, { dataset: "kim", repeats: 2 });
    await jobs.copyIn(ref);
    await jobs.setPartSettings(ref, "kim_2", DatasetSettings.parse({ repeats: 2, lossWeight: 2 }));
    await jobs.removePart(ref, "kim_2");
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual([]);
    expect((await jobs.read(ref.dir)).partSettings).toEqual({});
    expect(
      await fs.readdir(path.join(tmp, "profile", "trash", "training", "parts_v1", "kim_2")),
    ).toContain("a.png");
    await expect(jobs.removePart(ref, "kim_2")).rejects.toThrow(/no dataset part/);
  });

  it("keeps a job's own part settings through the first start, and renames a part for new repeats", async () => {
    const lib = await jobs.datasets.create("alex");
    await fs.writeFile(path.join(lib.dir, "a.png"), PNG);
    await jobs.datasets.saveSettings(lib, DatasetSettings.parse({ lossWeight: 0.5 }));
    const ref = await jobs.create({
      name: "own_settings_v1",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "mcstyle",
      parts: [{ name: "alex", repeats: 10, dataset: "alex" }],
      settings: { steps: 10, saveEvery: 10, sampleEvery: 10, samples: [] },
    });
    // Before any change it shows the dataset's settings, with the job's repeats; its base (what
    // the job's resets compare to) is the dataset's.
    expect((await jobs.parts(ref.dir))[0]).toMatchObject({
      own: false,
      settings: { lossWeight: 0.5, repeats: 10 },
      base: { lossWeight: 0.5 },
    });
    // A change before the start: the row's repeats follow, and the copy-in keeps the job's own.
    const mine = DatasetSettings.parse({ repeats: 3, lossWeight: 2, mirrorCopies: true });
    await jobs.setPartSettings(ref, "alex_10", mine);
    expect((await jobs.read(ref.dir)).datasets).toEqual([
      { dataset: "alex", part: "alex", repeats: 3 },
    ]);
    const { runner, until } = makeRunner();
    await runner.start(ref);
    await until(ref.name, (j) => j.job.status === "done");
    const config = JSON.parse(await fs.readFile(path.join(ref.dir, "logs", "config.json"), "utf8"));
    expect(config.config.process[0].datasets).toMatchObject([
      { num_repeats: 3, loss_multiplier: 2, flip_x: true },
    ]);
    // The copy-in keeps the dataset's settings as the base, apart from the job's own.
    await jobs.datasets.saveSettings(lib, DatasetSettings.parse({ lossWeight: 3 }));
    expect((await jobs.parts(ref.dir))[0]).toMatchObject({
      settings: { lossWeight: 2 },
      base: { lossWeight: 0.5 },
    });
    // After it: new repeats rename the folder; another part's name is refused.
    await jobs.setPartSettings(ref, "alex_3", { ...mine, repeats: 7 });
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual(["alex_7"]);
    expect((await jobs.parts(ref.dir))[0]).toMatchObject({ own: true, settings: { repeats: 7 } });
    await fs.mkdir(path.join(ref.dir, "dataset", "alex_9"));
    await expect(jobs.setPartSettings(ref, "alex_7", { ...mine, repeats: 9 })).rejects.toThrow(
      /already a part/,
    );
    await expect(jobs.setPartSettings(ref, "nope_1", mine)).rejects.toThrow(/no dataset part/);
  }, 30_000);

  it("renames a dataset, and the jobs still to copy it in, its groups and removed images follow", async () => {
    const lib = await jobs.datasets.create("rename_me");
    for (const f of ["a.png", "b.png"]) await fs.writeFile(path.join(lib.dir, f), PNG);
    await jobs.datasets.trashImage(lib, "b.png");
    await jobs.datasets.groups.save({
      version: 1,
      ungrouped: [],
      groups: [{ id: "bbbbbbbbbbbb", name: "Chars", datasets: ["rename_me"] }],
    });
    const ref = await jobs.create({
      name: "waits_for_rename",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "mcstyle",
      parts: [{ name: "rename_me", repeats: 2, dataset: "rename_me" }],
      settings: { steps: 10, saveEvery: 10, sampleEvery: 10, samples: [] },
    });
    await jobs.setPartSettings(
      ref,
      "rename_me_2",
      DatasetSettings.parse({ repeats: 2, rotate: 5 }),
    );

    await jobs.renameDataset("rename_me", "renamed");
    const renamed = await jobs.datasets.find("renamed");
    expect(await fs.readdir(renamed.dir)).toEqual(["a.png"]);
    await expect(jobs.datasets.find("rename_me")).rejects.toMatchObject({ status: 404 });
    expect((await jobs.datasets.removed(renamed)).map((r) => r.file)).toEqual(["b.png"]);
    expect((await jobs.datasets.groups.get()).groups[0]?.datasets).toEqual(["renamed"]);
    const job = await jobs.read(ref.dir);
    expect(job.datasets).toEqual([{ dataset: "renamed", part: "renamed", repeats: 2 }]);
    expect(job.partSettings).toMatchObject({ renamed: { rotate: 5 } });
    expect(job.partSettings).not.toHaveProperty("rename_me");

    // Another dataset's name, or a name that won't do, is refused.
    await jobs.datasets.create("other");
    await expect(jobs.renameDataset("renamed", "other")).rejects.toMatchObject({ status: 409 });
    await expect(jobs.renameDataset("renamed", "Bad Name")).rejects.toMatchObject({ status: 400 });
  });

  it("reads a job.json whose part settings are from before mirrored copies were a switch", async () => {
    const ref = await newJob("old_settings", 10);
    const file = path.join(ref.dir, "job.json");
    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    raw.partSettings = { old: { repeats: 4, mirrorCopies: null, captionDropout: 0.2 } };
    await fs.writeFile(file, JSON.stringify(raw));
    expect((await jobs.read(ref.dir)).partSettings.old).toMatchObject({
      repeats: 4,
      mirrorCopies: false,
    });
  });

  it("lets go of a run whose PID now belongs to another process", async () => {
    const ref = await newJob("lost_after_reboot", 300);
    await jobs.patch(ref.dir, { status: "running" });
    // This test's own process: alive, but not started when the run was.
    const active = { ...ref, pid: process.pid, startedAt: Date.now() - 86_400_000, total: 300 };
    await fs.mkdir(path.join(runtime, "cache", "training"), { recursive: true });
    await fs.writeFile(
      path.join(runtime, "cache", "training", "active.json"),
      JSON.stringify(active),
    );
    const { runner } = makeRunner();
    let idle = false;
    runner.on("idle", () => {
      idle = true;
    });
    await runner.reattach();
    expect(runner.busy).toBe(false);
    expect(idle).toBe(true);
    expect(await jobs.read(ref.dir)).toMatchObject({
      status: "error",
      error: expect.stringMatching(/lost track/),
    });
  }, 30_000);

  it("says a job.json that can't be read can't be read", async () => {
    const ref = await newJob("broken_file", 10);
    await fs.writeFile(path.join(ref.dir, "job.json"), JSON.stringify({ version: 1 }));
    await expect(jobs.read(ref.dir)).rejects.toMatchObject({ status: 422 });
    await fs.writeFile(path.join(ref.dir, "job.json"), "{ not json");
    await expect(jobs.read(ref.dir)).rejects.toMatchObject({ status: 422 });
  });

  it("needs the start LoRA only on a first start: ai-toolkit reads it only then", async () => {
    const ref = await newJob("start_lora", 4);
    const missing = { root: pick.root, id: "loras/gone.safetensors" };
    await jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, startLora: missing });
    const first = makeRunner();
    await first.runner.start(ref);
    const failed = await first.until(ref.name, (j) => j.job.status === "error");
    expect(failed.job.error).toMatch(/start LoRA isn't there/);
    // Once it has trained, a moved start LoRA doesn't stop Continue.
    const file = path.join(ref.dir, "job.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        ...JSON.parse(await fs.readFile(file, "utf8")),
        startedAt: "2026-11-28T10:00:00.000Z",
        status: "stopped",
      }),
    );
    const again = makeRunner();
    await again.runner.start(ref);
    const done = await again.until(ref.name, (j) => j.job.status === "done");
    expect(done.job.error).toBeNull();
    const config = JSON.parse(await fs.readFile(path.join(ref.dir, "logs", "config.json"), "utf8"));
    expect(config.config.process[0].network).not.toHaveProperty("pretrained_lora_path");
  });

  it("won't start without images", async () => {
    const ref = await jobs.create({
      name: "empty",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "mcstyle",
      parts: [{ name: "nothing", repeats: 1 }],
    });
    await expect(makeRunner().runner.start(ref)).rejects.toThrow(/dataset is empty/);
  });
});
