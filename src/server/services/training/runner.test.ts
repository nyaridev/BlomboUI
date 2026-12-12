import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { GLOBAL_ROOT, type SharedModel } from "../../../shared/global.ts";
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
import { readCurves } from "./metrics.ts";
import { LauncherStatus, progressOf, speedText, TrainingRunner } from "./runner.ts";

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
  shared: async () => sharedModels,
});
/** Models other profiles share (ADR-0026). */
let sharedModels: SharedModel[] = [];

/** The profile's Hugging Face key, and one repo it can't read. */
const HF_KEY = "hf_runner_test_key";
const hub = {
  token: async () => HF_KEY,
  checkAccess: async (repo: string) => {
    if (repo === "org/gated") throw new HttpError(400, `${repo} is gated.`, "hf_gated");
  },
};

function makeRunner(gpuMemory?: number) {
  const runner = new TrainingRunner({
    jobs,
    hub,
    runtimeDir: runtime,
    root,
    fakeTrainer: true,
    claimGpu: async () => {},
    gpuMemory: gpuMemory === undefined ? undefined : async () => gpuMemory,
  });
  const events: TrainingJob[] = [];
  runner.on("job", (j) => events.push(j));
  const logs: Array<{ name: string; from: number; to: number; text: string }> = [];
  runner.on("log", (piece) => logs.push(piece));
  let files = 0;
  runner.on("files", () => files++);
  const until = (name: string, ok: (j: TrainingJob) => boolean) =>
    new Promise<TrainingJob>((resolve) => {
      const hit = events.find((j) => j.name === name && ok(j));
      if (hit) return resolve(hit);
      runner.on("job", (j) => j.name === name && ok(j) && resolve(j));
    });
  return { runner, until, logs, files: () => files };
}

const write = async (file: string, content: string | Buffer) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
};
const list = (dir: string) => fs.readdir(dir).catch(() => [] as string[]);

/**
 * A job of two parts: steve_2 (two images, one captioned) and alex_1 (one image). At batch 1 an
 * epoch is 2 × 2 + 1 = 5 steps; it saves and samples every epoch.
 */
async function newJob(name: string, epochs: number) {
  const ref = await jobs.create({
    name,
    preset: "sd15",
    baseModel: pick,
    triggerWord: "mcstyle",
    parts: [
      { name: "steve", repeats: 2 },
      { name: "alex", repeats: 1 },
    ],
    settings: {
      epochs,
      batchSize: 1,
      saveEvery: 1,
      sampleEvery: 1,
      samples: [{ id: "a", prompt: "[trigger] a house" }],
    },
  });
  for (const [part, files] of [
    ["steve_2", ["a.png", "a.txt", "b.png"]],
    ["alex_1", ["c.jpg"]],
  ] as const)
    for (const f of files)
      await fs.writeFile(
        path.join(ref.dir, "dataset", part, f),
        f.endsWith(".txt") ? "mcstyle" : PNG,
      );
  return ref;
}

/** OneTrainer's file names for a job's LoRAs and samples. */
const saveName = (job: string, step: number, epoch: number, time = "2026-12-01_10-00-00") =>
  `save/${job}-${time}-save-${step}-${epoch}-0.safetensors`;
const sampleName = (job: string, step: number, time: string) =>
  `${job}-${time}-training-sample-${step}-${Math.floor(step / 5)}-0.jpg`;

describe("training jobs", () => {
  it("reads repeats from part folder names", () => {
    expect(parsePartFolder("steve_100")).toEqual({ name: "steve", repeats: 100 });
    expect(parsePartFolder("big_red_car_5")).toEqual({ name: "big_red_car", repeats: 5 });
    expect(parsePartFolder("bob")).toEqual({ name: "bob", repeats: 1 });
  });

  it("fills sample prompts, and names a copied LoRA as tags do", () => {
    expect(fillTrigger("[trigger] a house", "")).toBe("a house");
    expect(fillTrigger("[name], [trigger] a house", "mc")).toBe("mc, mc a house");
    expect(
      trainedLoraName("style_v1", "style_v1-2026-12-01_10-00-00-save-250-5-0.safetensors"),
    ).toBe("trained/style_v1/style_v1-2026-12-01_10-00-00-save-250-5-0");
  });

  it("suggests the next free version for a clone", () => {
    expect(nextVersionName("style_k2_v1", [])).toBe("style_k2_v2");
    expect(nextVersionName("style_k2_v1", ["style_k2_v2", "STYLE_K2_V3"])).toBe("style_k2_v4");
    expect(nextVersionName("style", ["style"])).toBe("style_v2");
    const long = nextVersionName(`${"a".repeat(80)}`, []);
    expect(long).toHaveLength(80);
    expect(JobName.safeParse(long).success).toBe(true);
  });

  it("turns the launcher's status into progress", () => {
    const training = LauncherStatus.parse({
      state: "training",
      status: "training",
      step: 12,
      epoch: 2,
      epochStep: 2,
      epochLength: 5,
      epochs: 3,
      secondsPerStep: 1.523,
    });
    expect(progressOf(training, 9)).toEqual({
      step: 12,
      totalSteps: 15,
      epoch: 3,
      epochs: 3,
      speed: "1.52 s/step",
      info: "training",
      stopping: null,
    });
    // Before the run knows its epoch length: the job's epochs, no total yet.
    expect(progressOf(LauncherStatus.parse({}), 4)).toMatchObject({
      step: 0,
      totalSteps: 0,
      epoch: 0,
      epochs: 4,
      speed: "",
    });
    expect(speedText(0.25)).toBe("4.0 steps/s");
    expect(speedText(null)).toBe("");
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
        settings: { epochs: 1, batchSize: 1 },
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
    expect(log).toContain(
      'base model stable-diffusion-v1-5/stable-diffusion-v1-5, HF_TOKEN set, trigger "mc"',
    );
    for (const file of ["logs/log.txt", "logs/config.json", "logs/status.json", "job.json"])
      expect(await fs.readFile(path.join(open.dir, file), "utf8")).not.toContain(HF_KEY);
  });

  it("clones a job with its dataset only, and moves a job to the trash", async () => {
    const source = await newJob("clone_me_v1", 3);
    await fs.writeFile(path.join(source.dir, "output", "clone_me_v1.safetensors"), "lora");
    await write(path.join(source.dir, "cache", "image", "0.pt"), "cached");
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
    expect((await fs.readdir(clone.dir)).sort()).toEqual(["dataset", "job.json", "logs", "output"]);
    expect((await fs.readdir(path.join(clone.dir, "dataset", "steve_2"))).sort()).toEqual([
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
    expect(job.settings).toEqual(startSettings(sdxl, await jobs.concept("style"), {}, null));
    expect(job.settings.backupsKept).toBe(sdxl.defaults.backupsKept);
    expect(await jobs.parts(ref.dir)).toEqual([]);
    await jobs.trash(ref);
  });

  it("trains a model's own file with its repo, and names a file that went missing", async () => {
    const id = "diffusion_models/z_image.safetensors";
    const file = path.join(modelsDir, id);
    await write(file, "fake");
    const ref = await jobs.create({ name: "files_v1", preset: "zimage", concept: "style" });
    const same = { preset: "zimage", tier: (await jobs.read(ref.dir)).tier, concept: "style" };
    // OneTrainer takes no text encoder file for it: a pick is left out.
    await jobs.setModel(ref, {
      ...same,
      baseModel: { kind: "local", root: "models", id },
      textEncoder: { root: "models", id },
    });
    const job = await jobs.read(ref.dir);
    expect(job.baseModel).toEqual({ kind: "local", path: file, textEncoder: null, vae: null });
    expect(await jobs.missingBase(job)).toEqual([]);
    await fs.rename(file, `${file}.moved`);
    expect(await jobs.missingBase(job)).toEqual(["model"]);
    await fs.rename(`${file}.moved`, file);
    // A repo is never missing.
    await jobs.setModel(ref, { ...same, baseModel: { kind: "hf", repo: "Tongyi-MAI/Z-Image" } });
    expect(await jobs.missingBase(await jobs.read(ref.dir))).toEqual([]);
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

  it("trains from a model another profile shares, by its path there", async () => {
    const file = path.join(tmp, "elsewhere", "checkpoints", "shared.safetensors");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "fake");
    const id = "checkpoints/shared.safetensors";
    sharedModels = [
      {
        kind: "checkpoints",
        root: path.join(tmp, "elsewhere"),
        id,
        name: "shared.safetensors",
        path: file,
        profile: "other",
        at: "2026-12-05T00:00:00.000Z",
      },
    ];
    const ref = await jobs.create({ name: "shared_v1", preset: "sd15", concept: "style" });
    const same = { preset: "sd15", tier: (await jobs.read(ref.dir)).tier, concept: "style" };
    await jobs.setModel(ref, { ...same, baseModel: { kind: "local", root: GLOBAL_ROOT, id } });
    expect((await jobs.read(ref.dir)).baseModel).toMatchObject({ kind: "local", path: file });
    sharedModels = [];
    await expect(
      jobs.setModel(ref, { ...same, baseModel: { kind: "local", root: GLOBAL_ROOT, id } }),
    ).rejects.toThrow(/isn't shared/);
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
    // No samples until some are added: the run never stops to sample.
    expect((await jobs.read(style.dir)).settings.samples).toEqual([]);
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
    const ref = await newJob("swap_v1", 3);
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
    // Its LoRA and backups belong to the model once it has trained.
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

  it("lists results as OneTrainer leaves them, and saves a LoRA into the LoRAs once", async () => {
    const ref = await newJob("results_v1", 3);
    const out = path.join(ref.dir, "output");
    const house = "0 - mcstyle a house";
    // A continued job sampled step 0 twice; the newer one is listed.
    await write(
      path.join(out, "samples", house, sampleName(ref.name, 0, "2026-12-01_10-00-00")),
      PNG,
    );
    await write(
      path.join(out, "samples", house, sampleName(ref.name, 0, "2026-12-01_11-00-00")),
      PNG,
    );
    await write(
      path.join(out, "samples", house, sampleName(ref.name, 10, "2026-12-01_10-01-00")),
      PNG,
    );
    await write(
      path.join(out, "samples", "1 - a cat", sampleName(ref.name, 10, "2026-12-01_10-01-00")),
      PNG,
    );
    // Not the job's samples: the EMA run's other set, Sample now's custom ones, other files.
    await write(
      path.join(
        out,
        "samples",
        `${house} - no-ema`,
        sampleName(ref.name, 15, "2026-12-01_10-02-00"),
      ),
      PNG,
    );
    await write(
      path.join(out, "samples", "custom", sampleName(ref.name, 15, "2026-12-01_10-02-00")),
      PNG,
    );
    await write(path.join(out, "samples", house, "notes.txt"), "x");
    for (const f of [
      saveName(ref.name, 5, 1),
      saveName(ref.name, 10, 2),
      saveName("other_job", 5, 1),
      `${ref.name}.safetensors`,
      "backup/2026-12-01_10-00-00-backup-10-2-0/lora/lora.safetensors",
    ])
      await write(path.join(out, f), "lora");
    await write(path.join(ref.dir, "logs", "status.json"), JSON.stringify({ step: 15 }));

    const results = await jobs.results(ref);
    expect(results.samples.map((s) => [s.step, s.index, s.file])).toEqual([
      [0, 0, `${house}/${sampleName(ref.name, 0, "2026-12-01_11-00-00")}`],
      [10, 0, `${house}/${sampleName(ref.name, 10, "2026-12-01_10-01-00")}`],
      [10, 1, `1 - a cat/${sampleName(ref.name, 10, "2026-12-01_10-01-00")}`],
    ]);
    expect(
      results.checkpoints.map((c) => [c.file, c.step, c.epoch, c.final, c.size, c.saved]),
    ).toEqual([
      ["results_v1.safetensors", 15, 3, true, 4, false],
      [saveName(ref.name, 10, 2), 10, 2, false, 4, false],
      [saveName(ref.name, 5, 1), 5, 1, false, 4, false],
    ]);
    expect(await jobs.cover(ref)).toBe(results.samples[1]?.thumb);
    const sample = results.samples[1];
    expect(sample?.url).toBe(
      `/api/training/jobs/results_v1/samples/${encodeURIComponent(sample?.file ?? "")}`,
    );
    const thumb = await jobs.sampleFile(ref, sample?.file ?? "", SAMPLE_THUMB);
    expect((await fs.stat(thumb)).size).toBeGreaterThan(0);
    for (const bad of [
      "../job.json",
      `${house}/../../job.json`,
      `custom/${sampleName(ref.name, 15, "2026-12-01_10-02-00")}`,
    ])
      await expect(jobs.sampleFile(ref, bad, null)).rejects.toMatchObject({ status: 400 });

    expect(results.checkpoints.map((c) => c.savedAs)).toEqual(
      results.checkpoints.map((c) => path.basename(c.file)),
    );
    expect(await jobs.copyToLoras(ref, "results_v1.safetensors")).toBe("results_v1.safetensors");
    expect(lorasCopied).toBe(1);
    const trained = path.join(modelsDir, "loras", "trained", "results_v1");
    expect(await fs.readFile(path.join(trained, "results_v1.safetensors"), "utf8")).toBe("lora");
    expect(
      JSON.parse(await fs.readFile(path.join(trained, "results_v1.json"), "utf8")),
    ).toMatchObject({ "activation text": "mcstyle", "sd version": "SD 1.5" });
    expect(await jobs.copyToLoras(ref, "results_v1.safetensors")).toBeNull();
    expect((await jobs.results(ref)).checkpoints[0]?.saved).toBe(true);
    // A saved one goes under its own file name, in the job's LoRAs folder.
    const step5 = saveName(ref.name, 5, 1);
    expect(await jobs.copyToLoras(ref, step5)).toBe(path.basename(step5));
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(trained, path.basename(step5).replace(".safetensors", ".json")),
          "utf8",
        ),
      ),
    ).toMatchObject({ description: "Trained in BlomboUI: results_v1, step 5." });
    // Saved under its own name: nothing to remember.
    expect((await jobs.read(ref.dir)).savedLoras).toEqual({});
    await expect(jobs.copyToLoras(ref, saveName(ref.name, 99, 9))).rejects.toMatchObject({
      status: 404,
    });
    for (const bad of [
      saveName("other_job", 5, 1),
      "backup/2026-12-01_10-00-00-backup-10-2-0/lora/lora.safetensors",
      "../job.json",
    ])
      await expect(jobs.copyToLoras(ref, bad)).rejects.toMatchObject({ status: 400 });
  });

  it("saves a LoRA under the job's file name, and knows it by that name afterwards", async () => {
    // 5 steps an epoch, 3 epochs: saved at steps 5 and 10, the final one at 15.
    const ref = await newJob("named_v1", 3);
    const out = path.join(ref.dir, "output");
    const [final, at5, at10] = [
      "named_v1.safetensors",
      saveName(ref.name, 5, 1),
      saveName(ref.name, 10, 2),
    ];
    for (const f of [final, at5, at10]) await write(path.join(out, f), f);
    await write(path.join(ref.dir, "logs", "status.json"), JSON.stringify({ step: 15 }));
    const name = async (loraName: string) =>
      jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, loraName });
    const listed = async () =>
      (await jobs.results(ref)).checkpoints.map((c) => [c.file, c.saved, c.savedAs]);

    await name("mc-[name]-e[epochs]-s[steps]");
    expect(await listed()).toEqual([
      [final, false, "mc-named_v1-e3-s15.safetensors"],
      [at10, false, "mc-named_v1-e2-s10.safetensors"],
      [at5, false, "mc-named_v1-e1-s5.safetensors"],
    ]);
    expect(await jobs.copyToLoras(ref, final)).toBe("mc-named_v1-e3-s15.safetensors");
    const trained = path.join(modelsDir, "loras", "trained", "named_v1");
    expect((await fs.readdir(trained)).sort()).toEqual([
      "mc-named_v1-e3-s15.json",
      "mc-named_v1-e3-s15.safetensors",
    ]);
    expect(await fs.readFile(path.join(trained, "mc-named_v1-e3-s15.safetensors"), "utf8")).toBe(
      final,
    );
    expect(await jobs.copyToLoras(ref, final)).toBeNull();

    // Another name later: the saved one keeps the name it got, the others take the new one.
    await name("same");
    expect(await listed()).toEqual([
      [final, true, "mc-named_v1-e3-s15.safetensors"],
      [at10, false, "same.safetensors"],
      [at5, false, "same.safetensors"],
    ]);
    expect(await jobs.copyToLoras(ref, at5)).toBe("same.safetensors");
    // A name without [steps] is one file: another LoRA isn't taken for saved, or put over it.
    await expect(jobs.copyToLoras(ref, at10)).rejects.toMatchObject({ code: "name_taken" });
    expect(await listed()).toEqual([
      [final, true, "mc-named_v1-e3-s15.safetensors"],
      [at10, false, "same.safetensors"],
      [at5, true, "same.safetensors"],
    ]);
    expect(await fs.readFile(path.join(trained, "same.safetensors"), "utf8")).toBe(at5);
    // A name that isn't a file name never reaches job.json.
    await expect(name("../up")).rejects.toThrow();
  });

  it("doesn't take the final LoRA for saved when another of its LoRAs was saved under its name", async () => {
    const ref = await newJob("plain_v1", 3);
    const out = path.join(ref.dir, "output");
    const [final, at5] = ["plain_v1.safetensors", saveName(ref.name, 5, 1)];
    for (const f of [final, at5]) await write(path.join(out, f), f);
    await jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, loraName: "[name]" });
    expect(await jobs.copyToLoras(ref, at5)).toBe(final);
    expect((await jobs.results(ref)).checkpoints.map((c) => [c.file, c.saved, c.savedAs])).toEqual([
      [final, false, final],
      [at5, true, final],
    ]);
    await expect(jobs.copyToLoras(ref, final)).rejects.toMatchObject({ code: "name_taken" });
    const trained = path.join(modelsDir, "loras", "trained", "plain_v1");
    expect(await fs.readFile(path.join(trained, final), "utf8")).toBe(at5);
  });

  it("keeps its queue through a restart, and stops a job it lost", async () => {
    const long = await newJob("queue_long", 10_000);
    const waiting = await newJob("queue_waiting", 3);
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
    const ref = await newJob("minecraft_style_k2_v1", 3);
    for (const sub of ["logs", "output", "dataset/steve_2", "dataset/alex_1"])
      expect((await fs.stat(path.join(ref.dir, sub))).isDirectory()).toBe(true);
    expect(await jobs.parts(ref.dir)).toMatchObject([
      { folder: "alex_1", name: "alex", repeats: 1, images: 1, captioned: 0, dataset: null },
      { folder: "steve_2", name: "steve", repeats: 2, images: 2, captioned: 1, dataset: null },
    ]);
    await expect(newJob("minecraft_style_k2_v1", 3)).rejects.toThrow(/already a job/);

    process.env.FAKE_TRAINER_STEP_MS = "60";
    const { runner, until, logs, files } = makeRunner();
    await runner.start(ref);
    const running = await until(ref.name, (j) => (j.progress?.totalSteps ?? 0) > 0);
    expect(running.progress).toMatchObject({ totalSteps: 15, epochs: 3 });
    const done = await until(
      ref.name,
      (j) => j.job.status !== "queued" && j.job.status !== "running",
    );
    process.env.FAKE_TRAINER_STEP_MS = "5";
    expect(done.job.status).toBe("done");
    expect(done.job.error).toBeNull();
    expect(files()).toBeGreaterThan(0);
    // The log went out live in pieces that follow each other byte for byte.
    expect(logs.length).toBeGreaterThan(0);
    for (const [i, piece] of logs.entries()) if (i) expect(piece.from).toBe(logs[i - 1]?.to);
    expect(await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8")).toContain(
      logs.map((p) => p.text).join(""),
    );

    const config = JSON.parse(await fs.readFile(path.join(ref.dir, "logs", "config.json"), "utf8"));
    const out = path.join(ref.dir, "output");
    expect(config).toMatchObject({
      training_method: "LORA",
      model_type: "STABLE_DIFFUSION_15",
      base_model_name: base,
      workspace_dir: out,
      cache_dir: path.join(ref.dir, "cache"),
      output_model_destination: path.join(out, "minecraft_style_k2_v1.safetensors"),
      save_filename_prefix: "minecraft_style_k2_v1-",
      epochs: 3,
      batch_size: 1,
      save_every: 1,
      save_every_unit: "EPOCH",
      continue_last_backup: true,
      samples: [{ prompt: "mcstyle a house", width: 512 }],
    });
    expect(
      config.concepts.map((c: { path: string; balancing: number; balancing_strategy: string }) => [
        path.basename(c.path),
        c.balancing,
        c.balancing_strategy,
      ]),
    ).toEqual([
      ["alex_1", 1, "REPEATS"],
      ["steve_2", 2, "REPEATS"],
    ]);

    // Saved after epochs 1 and 2, the final one at the end, a backup before it.
    expect(
      (await list(path.join(out, "save")))
        .map((f) => f.replace(/\d{4}(-\d\d){2}_\d\d(-\d\d){2}/, "T"))
        .sort(),
    ).toEqual([
      "minecraft_style_k2_v1-T-save-10-2-0.safetensors",
      "minecraft_style_k2_v1-T-save-5-1-0.safetensors",
    ]);
    expect(await list(out)).toContain("minecraft_style_k2_v1.safetensors");
    expect((await list(path.join(out, "backup"))).length).toBe(1);
    expect((await list(path.join(out, "samples", "0 - mcstyle a house"))).length).toBe(3);
    const results = await jobs.results(ref);
    expect(results.checkpoints.map((c) => [c.step, c.epoch, c.final])).toEqual([
      [15, 3, true],
      [10, 2, false],
      [5, 1, false],
    ]);
    expect(results.samples.map((s) => s.step)).toEqual([0, 5, 10]);
    const [loss] = await readCurves(ref.dir);
    expect(loss?.key).toBe("loss/train_step");
    expect(loss?.points.map((p) => p[0])).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    const log = await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8");
    expect(log).toContain('trigger "mcstyle"');
    expect(log).toContain("fake trainer: done");
  });

  it("restarts a stopped job from step 0, its earlier run in the trash", async () => {
    const ref = await newJob("start_over", 10_000);
    const r = makeRunner();
    await r.runner.start(ref);
    await r.until(ref.name, (j) => (j.progress?.step ?? 0) > 12);
    await r.runner.stop(ref);
    await r.until(ref.name, (j) => j.job.status === "stopped");
    const made = (await list(path.join(ref.dir, "output", "save"))).sort();
    expect(made.length).toBeGreaterThan(0);
    await jobs.patch(ref.dir, { savedLoras: { [`save/${made[0]}`]: "kept" } });

    // A start that's refused leaves the run where it is.
    const first = await jobs.read(ref.dir);
    await jobs.patch(ref.dir, {
      baseModel: { kind: "hf", repo: "org/gated", textEncoder: null, vae: null },
    });
    await expect(r.runner.start(ref, { restart: true })).rejects.toThrow(/gated/);
    expect((await list(path.join(ref.dir, "output", "save"))).sort()).toEqual(made);
    await jobs.patch(ref.dir, {
      baseModel: first.baseModel,
      settings: { ...first.settings, epochs: 2 },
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
    expect((await list(path.join(trash, run ?? "", "output", "save"))).sort()).toEqual(made);
    expect(await fs.readdir(path.join(trash, run ?? "", "logs"))).toContain("log.txt");
    // The job's own log has the new run only, and it began at step 0, not from a backup.
    const log = await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8");
    expect(log.match(/BlomboUI starts/g)).toHaveLength(1);
    expect(log).toContain("from step 0");
    expect(log).not.toContain("continuing from backup");
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual(["alex_1", "steve_2"]);
  }, 30_000);

  it("stops a run, and a restarted BlomboUI picks a running job up again", async () => {
    const stopping = await newJob("stop_me", 10_000);
    const first = makeRunner();
    await first.runner.start(stopping);
    await first.until("stop_me", (j) => (j.progress?.step ?? 0) > 3);
    await first.runner.stop(stopping);
    expect((await first.until("stop_me", (j) => j.job.status === "stopped")).job.error).toBeNull();
    // A plain stop writes nothing after it.
    expect(await list(path.join(stopping.dir, "output", "backup"))).toEqual([]);

    const ref = await newJob("outlives_the_server", 60);
    await first.runner.start(ref);
    await first.until(ref.name, (j) => (j.progress?.step ?? 0) > 3);
    first.runner.shutdown();
    const second = makeRunner();
    await second.runner.reattach();
    expect(second.runner.busy).toBe(true);
    expect((await second.until(ref.name, (j) => j.job.status === "done")).job.status).toBe("done");
  }, 30_000);

  it("saves and samples when asked, saves before it stops, and continues from there", async () => {
    const ref = await newJob("save_then_stop", 10_000);
    const out = path.join(ref.dir, "output");
    const r = makeRunner();
    await r.runner.start(ref);
    const at = (await r.until(ref.name, (j) => (j.progress?.step ?? 0) > 2)).progress?.step ?? 0;
    // Save now: a LoRA in save/ and a backup for Continue; Sample now: a sample.
    await r.runner.flag(ref.name, "save_now");
    await r.runner.flag(ref.name, "sample_now");
    await r.until(ref.name, (j) => (j.progress?.step ?? 0) > at + 3);
    expect((await list(path.join(out, "backup"))).length).toBe(1);
    expect((await list(path.join(out, "save"))).length).toBeGreaterThan(0);
    expect((await jobs.samples(ref)).length).toBeGreaterThan(1);
    await expect(r.runner.flag("nope", "save_now")).rejects.toThrow(/isn't running/);

    const before = await list(path.join(out, "save"));
    await r.runner.stop(ref, { save: true });
    await r.until(ref.name, (j) => j.progress?.stopping === "save");
    const stopped = await r.until(ref.name, (j) => j.job.status === "stopped");
    expect(stopped.job.error).toBeNull();
    const added = (await list(path.join(out, "save"))).filter((f) => !before.includes(f));
    expect(added).toHaveLength(1);
    const backups = (await list(path.join(out, "backup"))).sort();
    expect(backups).toHaveLength(2);
    const step = Number(/-backup-(\d+)-/.exec(backups.at(-1) ?? "")?.[1]);
    expect(added[0]).toContain(`-save-${step}-`);

    // Continue: from the newest backup, not from step 0.
    await r.runner.start(ref);
    await r.until(ref.name, (j) => j.job.status === "running" && (j.progress?.step ?? 0) > step);
    await r.runner.stop(ref);
    await r.until(ref.name, (j) => j.job.status === "stopped");
    const log = await fs.readFile(path.join(ref.dir, "logs", "log.txt"), "utf8");
    expect(log).toContain(`continuing from backup ${backups.at(-1)}`);
  }, 30_000);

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
      settings: { epochs: 1, batchSize: 4, saveEvery: 1, sampleEvery: 1, samples: [] },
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
    expect(config.concepts).toMatchObject([
      {
        balancing: 20,
        balancing_strategy: "REPEATS",
        loss_weight: 0.5,
        image: { enable_random_flip: true },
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
      settings: { epochs: 1, saveEvery: 1, sampleEvery: 1, samples: [] },
    });
    const first = (await jobs.read(ref.dir)).settings;
    expect(first).toMatchObject({ optimizer: null, lrScheduler: null });
    await jobs.setSettings(ref, { ...first, rank: 16, optimizer: "PRODIGY", lr: 1 });
    expect((await jobs.read(ref.dir)).settings).toMatchObject({ rank: 16, optimizer: "PRODIGY" });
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
    await expect(jobs.setSettings(ref, { ...now, alpha: 8 })).rejects.toThrow(/stay/);
    await expect(jobs.setSettings(ref, { ...now, peftType: "LOKR" })).rejects.toThrow(/stay/);
    await expect(jobs.setSettings(ref, { ...now, layerFilter: "attn" })).rejects.toThrow(/stay/);
    await expect(
      jobs.setSettings(ref, { ...now, startLora: { root: "m", id: "loras/a.safetensors" } }),
    ).rejects.toThrow(/stay/);
    await jobs.setSettings(ref, { ...now, epochs: 20, lrScheduler: "COSINE" });
    expect((await jobs.read(ref.dir)).settings).toMatchObject({
      epochs: 20,
      lrScheduler: "COSINE",
    });
    await edit({ status: "done" });
    await expect(jobs.setSettings(ref, { ...now, epochs: 30 })).rejects.toThrow(/done/);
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
      settings: { epochs: 1, samples: [] },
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

  it("replaces a part with another dataset, with its settings or the part's", async () => {
    for (const name of ["ana", "lee", "max"]) {
      const lib = await jobs.datasets.create(name);
      await fs.writeFile(path.join(lib.dir, "a.png"), PNG);
      await jobs.datasets.saveSettings(lib, DatasetSettings.parse({ repeats: 5, lossWeight: 0.5 }));
    }
    const ref = await jobs.create({
      name: "replace_v1",
      preset: "sd15",
      baseModel: pick,
      triggerWord: "ana",
      settings: { epochs: 1, samples: [] },
    });
    // Still to copy in, with the new dataset's settings: only the row changes.
    await jobs.addPart(ref, { dataset: "ana", repeats: 3 });
    await jobs.replacePart(ref, "ana_3", { dataset: "lee", settings: true });
    expect(await jobs.parts(ref.dir)).toMatchObject([
      { folder: "lee_5", dataset: "lee", own: false },
    ]);
    // Copied in, keeping the part's own settings: its copy goes to the trash, they carry over.
    await jobs.copyIn(ref);
    await jobs.setPartSettings(ref, "lee_5", DatasetSettings.parse({ repeats: 2, lossWeight: 2 }));
    await jobs.addPart(ref, { dataset: "max" });
    // A dataset another part trains is refused, and nothing moves.
    await expect(
      jobs.replacePart(ref, "lee_2", { dataset: "max", settings: true }),
    ).rejects.toThrow(/already trains/);
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual(["lee_2"]);
    await jobs.replacePart(ref, "lee_2", { dataset: "ana", settings: false });
    expect(await fs.readdir(path.join(ref.dir, "dataset"))).toEqual([]);
    expect(
      await fs.readdir(path.join(tmp, "profile", "trash", "training", "replace_v1", "lee_2")),
    ).toContain("a.png");
    const parts = await jobs.parts(ref.dir);
    expect(parts.map((p) => p.folder)).toEqual(["ana_2", "max_5"]);
    expect(parts[0]).toMatchObject({ own: true, settings: { repeats: 2, lossWeight: 2 } });
    expect((await jobs.read(ref.dir)).partSettings).not.toHaveProperty("lee");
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
      settings: { epochs: 1, batchSize: 1, samples: [] },
    });
    // Before any change it shows the dataset's settings, with the job's repeats; its base (what
    // the job's resets compare to) is the dataset's.
    expect((await jobs.parts(ref.dir))[0]).toMatchObject({
      own: false,
      settings: { lossWeight: 0.5, repeats: 10 },
      base: { lossWeight: 0.5 },
    });
    // A change before the start: the row's repeats follow, and the copy-in keeps the job's own.
    const mine = DatasetSettings.parse({ repeats: 3, lossWeight: 2, randomFlip: true });
    await jobs.setPartSettings(ref, "alex_10", mine);
    expect((await jobs.read(ref.dir)).datasets).toEqual([
      { dataset: "alex", part: "alex", repeats: 3 },
    ]);
    const { runner, until } = makeRunner();
    await runner.start(ref);
    await until(ref.name, (j) => j.job.status === "done");
    const config = JSON.parse(await fs.readFile(path.join(ref.dir, "logs", "config.json"), "utf8"));
    expect(config.concepts).toMatchObject([
      { balancing: 3, loss_weight: 2, image: { enable_random_flip: true } },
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
      settings: { epochs: 1, samples: [] },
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

  it("lets go of a run whose PID now belongs to another process", async () => {
    const ref = await newJob("lost_after_reboot", 3);
    await jobs.patch(ref.dir, { status: "running" });
    // This test's own process: alive, but not started when the run was.
    const active = { ...ref, pid: process.pid, startedAt: Date.now() - 86_400_000, epochs: 3 };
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
    const ref = await newJob("broken_file", 3);
    await fs.writeFile(path.join(ref.dir, "job.json"), JSON.stringify({ version: 1 }));
    await expect(jobs.read(ref.dir)).rejects.toMatchObject({ status: 422 });
    await fs.writeFile(path.join(ref.dir, "job.json"), "{ not json");
    await expect(jobs.read(ref.dir)).rejects.toMatchObject({ status: 422 });
  });

  it("needs the start LoRA only on a first start: Continue loads the newest backup", async () => {
    const ref = await newJob("start_lora", 1);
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
    expect(config.lora_model_name).toBe("");
  });

  it("leaves a run that failed before writing weights as not started, so its model can change", async () => {
    const ref = await newJob("no_weights", 1);
    // Bigger than the dataset: the trainer stops before its first step.
    await jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, batchSize: 64 });
    const run = makeRunner();
    await run.runner.start(ref);
    const failed = await run.until(ref.name, (j) => j.job.status === "error");
    expect(failed.job.startedAt).toBeNull();
    const job = await jobs.read(ref.dir);
    await jobs.setModel(ref, { preset: job.preset, tier: job.tier, concept: job.concept });
    await jobs.setSettings(ref, { ...(await jobs.read(ref.dir)).settings, rank: 8, batchSize: 1 });
    expect((await jobs.read(ref.dir)).settings.rank).toBe(8);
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

  it("won't start a VRAM tier bigger than the GPU", async () => {
    const ref = await jobs.create({
      name: "big_tier",
      preset: "krea2",
      concept: "character",
      tier: "24gb",
      triggerWord: "mcstyle",
      parts: [{ name: "nothing", repeats: 1 }],
    });
    await expect(makeRunner(15.9).runner.start(ref)).rejects.toMatchObject({
      status: 409,
      code: "tier_too_big",
    });
    // A card that holds it gets past the check (to the next one: no images).
    await expect(makeRunner(23.99).runner.start(ref)).rejects.toThrow(/dataset is empty/);
    await jobs.trash(ref);
  });
});
