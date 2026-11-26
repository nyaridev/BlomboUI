import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import type { TrainingJob } from "../../../shared/training.ts";
import { parsePartFolder } from "../../../shared/training.ts";
import type { ProfileService } from "../profiles.ts";
import { TrainingJobs } from "./jobs.ts";
import { TrainingRunner } from "./runner.ts";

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
  get: async () => ({
    folders: {
      models: [{ id: "models", name: "Models", path: modelsDir }],
      training: [{ id: "training", name: "Training", path: trainingDir }],
    },
  }),
} as unknown as ProfileService;

const jobs = new TrainingJobs({ profiles, presetsDir: path.join(root, "presets") });

function makeRunner() {
  const runner = new TrainingRunner({
    jobs,
    runtimeDir: runtime,
    root,
    fakeTrainer: true,
    claimGpu: async () => {},
  });
  const events: TrainingJob[] = [];
  runner.on("job", (j) => events.push(j));
  const until = (name: string, ok: (j: TrainingJob) => boolean) =>
    new Promise<TrainingJob>((resolve) => {
      const hit = events.find((j) => j.name === name && ok(j));
      if (hit) return resolve(hit);
      runner.on("job", (j) => j.name === name && ok(j) && resolve(j));
    });
  return { runner, until };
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
    settings: { steps, saveEvery: 10, sampleEvery: 15, samplePrompts: ["[trigger] a house"] },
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

  it("makes the job folder, trains it to the end and writes everything in its place", async () => {
    const ref = await newJob("minecraft_style_k2_v1", 30);
    for (const sub of ["logs", "output", "dataset/steve_100", "dataset/alex_50"])
      expect((await fs.stat(path.join(ref.dir, sub))).isDirectory()).toBe(true);
    expect(await jobs.parts(ref.dir)).toEqual([
      { folder: "alex_50", name: "alex", repeats: 50, images: 1, captioned: 0 },
      { folder: "steve_100", name: "steve", repeats: 100, images: 2, captioned: 1 },
    ]);
    await expect(newJob("minecraft_style_k2_v1", 30)).rejects.toThrow(/already a job/);

    const { runner, until } = makeRunner();
    await runner.start(ref);
    const done = await until(
      ref.name,
      (j) => j.job.status !== "queued" && j.job.status !== "running",
    );
    expect(done.job.status).toBe("done");
    expect(done.job.error).toBeNull();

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

  it("stops a run, and a restarted BlomboUI picks a running job up again", async () => {
    const stopping = await newJob("stop_me", 100_000);
    const first = makeRunner();
    await first.runner.start(stopping);
    await first.until("stop_me", (j) => (j.progress?.step ?? 0) > 3);
    await first.runner.stop("stop_me");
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

  it("won't start without images", async () => {
    const ref = await jobs.create({
      name: "empty",
      preset: "sd15",
      baseModel: pick,
      parts: [{ name: "nothing", repeats: 1 }],
    });
    await expect(makeRunner().runner.start(ref)).rejects.toThrow(/dataset is empty/);
  });
});
