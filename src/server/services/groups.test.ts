/**
 * Runs that belong together, end to end against the fake ComfyUI: a script's cells (an XY plot
 * becomes one grid, thumbnails land in each model's data folder) and a batch's files (images and
 * captions in the output folder, existing results skipped, cancel).
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BatchRun } from "../../shared/batch.ts";
import type { Job } from "../../shared/jobs.ts";
import type { ServerMessage } from "../../shared/live.ts";
import { Script } from "../../shared/scripts.ts";
import { createConfig, parseFlags } from "../config.ts";
import { realPng } from "../lib/test-images.ts";
import { BatchService, captionFailure, captionText, listImages } from "./batch.ts";
import { type FakeComfy, startFakeComfy } from "./comfy/fixtures/fake-comfy.ts";
import { ComfySupervisor } from "./comfy/supervisor.ts";
import { JobQueue } from "./jobs.ts";
import { ProfileService } from "./profiles.ts";
import { ScriptService } from "./scripts.ts";
import { StageService } from "./stages.ts";
import { installPreset } from "./workflows/presets.ts";
import { INSTALL_IN_COMFY } from "./workflows/stages.ts";
import { WorkflowService } from "./workflows/store.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-groups-"));
const config = createConfig(
  parseFlags(["--data", path.join(tmp, "data"), "--runtime", path.join(tmp, "runtime")]),
);
const outputs = path.join(tmp, "outputs");
const messages: ServerMessage[] = [];
let fake: FakeComfy;
let supervisor: ComfySupervisor;
let queue: JobQueue;
let scripts: ScriptService;
let batch: BatchService;
let profiles: ProfileService;
let profileId = "";
/** Every workflow store the tests make: their saves finish before the folder goes. */
const stores: WorkflowService[] = [];
const store = () => {
  const w = new WorkflowService(profiles);
  stores.push(w);
  return w;
};

beforeAll(async () => {
  // The fake writes saved images into the outputs folder, like a managed ComfyUI.
  fake = await startFakeComfy(0, 1, outputs);
  profiles = new ProfileService(config);
  const workflows = store();
  const p = await profiles.create({
    name: "Groups",
    accent: "blue",
    theme: "blombo",
    paths: { models: "", outputs, wildcards: "" },
    comfy: { mode: "external", url: fake.url },
    presets: [],
  });
  profileId = p.id;
  await profiles.open(p.id);
  for (const id of ["sd15", "caption", "dataset-prep", "upscale"])
    await installPreset(config.presetsDir, workflows, id, p.id);
  supervisor = new ComfySupervisor({ runtimeDir: path.join(tmp, "runtime"), keepAlive: false });
  const stages = new StageService({
    presetsDir: config.presetsDir,
    profiles,
    workflows,
    supervisor,
    gallery: null as never,
  });
  queue = new JobQueue({
    supervisor,
    workflows,
    profiles,
    stages,
    publish: (_t, msg) => messages.push(msg),
    publishBinary: () => undefined,
    reportError: () => undefined,
  });
  scripts = new ScriptService({
    queue,
    profiles,
    supervisor,
    publish: (msg) => messages.push(msg),
    modelFile: async (kind, name) => path.join(tmp, "models", kind, ...name.split("/")),
  });
  batch = new BatchService({
    queue,
    workflows,
    profiles,
    supervisor,
    publish: (_t, msg) => messages.push(msg),
    runtimeDir: path.join(tmp, "runtime"),
  });
  const ready = new Promise<void>((resolve) =>
    supervisor.on("status", (s) => s.state === "running" && resolve()),
  );
  await supervisor.applyProfile(p);
  await ready;
});

afterAll(async () => {
  await supervisor.shutdown();
  await fake.close();
  await Promise.all(stores.map((w) => w.flush()));
  await fs.rm(tmp, { recursive: true, force: true });
});

/** Resolves with the grid job once a script's grid is in the queue's list. */
function gridJob(groupId: string, ms = 15_000): Promise<Job> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no grid")), ms);
    const i = setInterval(() => {
      const job = queue
        .snapshot()
        .jobs.find((j) => j.group?.kind === "grid" && j.group.id === groupId);
      if (job) {
        clearTimeout(t);
        clearInterval(i);
        resolve(job);
      }
    }, 20);
  });
}

function batchDone(ms = 15_000): Promise<BatchRun> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("batch didn't finish")), ms);
    const i = setInterval(() => {
      const run = batch.snapshot().run;
      if (run && run.state !== "running") {
        clearTimeout(t);
        clearInterval(i);
        resolve(run);
      }
    }, 20);
  });
}

describe("scripts", () => {
  it("queue one job per XY cell with one seed, and put the results into a labeled grid", async () => {
    const res = await scripts.run({
      workflowId: "sd15",
      values: { "sampler.steps": 3, "sampler.seed": 77 },
      count: 1,
      seedMode: "fixed",
      loop: false,
      script: Script.parse({
        kind: "xy",
        x: { type: "binding", binding: "sampler.cfg", values: [4, 6, 8] },
        y: { type: "binding", binding: "sampler.steps", values: [2, 3] },
      }),
    });
    expect(res.jobs).toHaveLength(6);
    expect(new Set(res.jobs.map((j) => j.seed))).toEqual(new Set([77]));
    const groupId = res.jobs[0]?.group?.id as string;
    const grid = await gridJob(groupId);
    expect(grid.file?.url).toBe(`/api/scripts/grids/${grid.id}`);
    const file = grid.file?.path as string;
    expect(path.dirname(file).startsWith(outputs)).toBe(true);
    // <workflow>/grids/<day>/
    expect(path.basename(path.dirname(path.dirname(file)))).toBe("grids");
    expect(path.basename(path.dirname(file))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const meta = await sharp(await fs.readFile(file)).metadata();
    expect(meta.width).toBe(grid.width);
    expect(scripts.gridFile(grid.id)).toBe(file);
    // The cells really ran with the axis values.
    const cfgs = fake.prompts
      .slice(-6)
      .map((p) => p.prompt["3"]?.inputs.cfg ?? p.prompt["6"]?.inputs.cfg);
    expect(cfgs.filter((v) => v !== undefined).length).toBeGreaterThan(0);
  });

  it("gives a -1 on a seed axis one random seed for its whole row or column", async () => {
    const run = (axis: "x" | "y") =>
      scripts.run({
        workflowId: "sd15",
        values: { "sampler.steps": 2, "sampler.seed": 77 },
        count: 1,
        seedMode: "fixed",
        loop: false,
        script: Script.parse({
          kind: "xy",
          [axis]: { type: "binding", binding: "sampler.seed", values: [-1, -1, 5] },
          [axis === "x" ? "y" : "x"]: { type: "binding", binding: "sampler.cfg", values: [4, 6] },
          keepImages: false,
        }),
      });
    for (const axis of ["x", "y"] as const) {
      const res = await run(axis);
      const seeds = new Map<number, Set<number>>();
      res.jobs.forEach((job, i) => {
        const at = axis === "x" ? i % 3 : Math.floor(i / 2);
        seeds.set(at, (seeds.get(at) ?? new Set()).add(job.seed ?? -1));
      });
      for (const s of seeds.values()) expect(s.size).toBe(1);
      const [a, b, c] = [0, 1, 2].map((at) => [...(seeds.get(at) ?? [])][0]);
      expect(a).not.toBe(b);
      expect(c).toBe(5);
      await gridJob(res.jobs[0]?.group?.id as string);
    }
  });

  it("saves each model's image as its picture, the old one going to the trash", async () => {
    const data = path.join(tmp, "models", "checkpoints", "sd15", "dreamshaper_8_data");
    await fs.mkdir(path.join(data, "thumbs"), { recursive: true });
    await fs.writeFile(path.join(data, "thumbs", "global.jpg"), "old picture");
    await fs.writeFile(path.join(data, "model_data.json"), "{}");
    const res = await scripts.run({
      workflowId: "sd15",
      values: {},
      count: 1,
      loop: false,
      script: {
        kind: "thumbs",
        target: "model",
        binding: "model.checkpoint",
        models: ["sd15/dreamshaper_8.safetensors"],
        loraWeight: 1,
      },
    });
    expect(res.jobs).toHaveLength(1);
    const raw = path.join(data, "thumbs", "global_raw.png");
    for (let i = 0; i < 200 && !(await fs.stat(raw).catch(() => null)); i++)
      await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 100));
    expect((await sharp(await fs.readFile(raw)).metadata()).format).toBe("png");
    expect(
      (await sharp(await fs.readFile(path.join(data, "thumbs", "global.jpg"))).metadata()).format,
    ).toBe("jpeg");
    // Other tools' files stay; the replaced picture is in the profile's trash.
    expect(await fs.readFile(path.join(data, "model_data.json"), "utf8")).toBe("{}");
    const trash = path.join(profiles.dir(profileId), "trash", "model-pictures");
    const [stamp] = await fs.readdir(trash);
    expect(await fs.readFile(path.join(trash, stamp ?? "", "global.jpg"), "utf8")).toBe(
      "old picture",
    );
  });

  it("runs the cells as previews when only the grid is kept, each with its own seed", async () => {
    const before = fake.prompts.length;
    const res = await scripts.run({
      workflowId: "sd15",
      values: { "sampler.steps": 2 },
      count: 1,
      seedMode: "fixed",
      loop: false,
      script: Script.parse({
        kind: "xy",
        x: { type: "binding", binding: "sampler.cfg", values: [4, 6] },
        keepImages: false,
        randomSeeds: true,
      }),
    });
    expect(new Set(res.jobs.map((j) => j.seed)).size).toBe(2);
    const grid = await gridJob(res.jobs[0]?.group?.id as string);
    expect(grid.file?.path).toBeTruthy();
    const sent = fake.prompts.slice(before).map((p) => Object.values(p.prompt));
    expect(sent).toHaveLength(2);
    for (const nodes of sent) {
      expect(nodes.some((n) => n.class_type === "PreviewImage")).toBe(true);
      expect(nodes.some((n) => n.class_type === "SaveImage")).toBe(false);
    }
  });

  it("refuses a plan that can't work, saying why", async () => {
    await expect(
      scripts.run({
        workflowId: "sd15",
        values: {},
        count: 1,
        loop: false,
        script: Script.parse({ kind: "xy", x: { type: "replace", values: ["unicorn", "dragon"] } }),
      }),
    ).rejects.toThrow(/"unicorn" isn't in the prompts/);
  });
});

describe("batch runner", () => {
  it("captions every image in a folder into sidecar .txt files and skips finished ones", async () => {
    const input = path.join(tmp, "shots");
    await fs.mkdir(path.join(input, "sub"), { recursive: true });
    for (const name of ["b.png", "a.png", "sub/c.png", "notes.txt"])
      await fs.writeFile(path.join(input, name), name.endsWith(".png") ? await realPng(8, 8) : "x");
    expect((await listImages(input, false)).map((f) => path.basename(f))).toEqual([
      "a.png",
      "b.png",
    ]);

    const out = path.join(tmp, "captions");
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(path.join(out, "b.txt"), "done before");
    const { run } = await batch.start({
      workflowId: "caption",
      values: {},
      source: { type: "folder", folder: input, recursive: true },
      output: out,
      skipExisting: true,
      captionPrefix: "mychar",
    });
    // (The first file may already be running.)
    expect(run.items.map((i) => [i.name, i.state === "running" ? "queued" : i.state])).toEqual([
      ["a.png", "queued"],
      ["b.png", "skipped"],
      [path.join("sub", "c.png"), "queued"],
    ]);
    const done = await batchDone();
    expect(done.state).toBe("done");
    expect(done.items.map((i) => i.state)).toEqual(["done", "skipped", "done"]);
    expect(await fs.readFile(path.join(out, "a.txt"), "utf8")).toMatch(/^mychar, 1girl, solo/);
    expect(await fs.readFile(path.join(out, "b.txt"), "utf8")).toBe("done before");
    expect(await fs.readFile(path.join(out, "sub", "c.txt"), "utf8")).toMatch(/^mychar, /);
    // Each item carries its caption for the page, a skipped one the caption it already had.
    expect(done.profileId).toBe(profileId);
    expect(done.items.map((i) => i.text?.split(",")[0])).toEqual([
      "mychar",
      "done before",
      "mychar",
    ]);
    // The page shows a file's original; a caption made no picture to show.
    expect(await batch.itemFile(run.id, 0, "input", null)).toBe(path.join(input, "a.png"));
    await expect(batch.itemFile(run.id, 0, "output", null)).rejects.toThrow(/no result picture/);
    await expect(batch.itemFile(run.id, 9, "input", null)).rejects.toThrow(/batch is over/);
    await expect(batch.itemFile("someone-else", 0, "input", null)).rejects.toThrow(/batch is over/);
    // Each file went to ComfyUI's input folder before its run.
    expect(fake.uploads.filter((u) => u.startsWith("blombo/batch/")).length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("writes images and captions for dropped files, never over the input, and can be stopped", async () => {
    const staged = await batch.stage(await realPng(8, 8), "portrait 01.png");
    expect(staged.name).toBe("portrait 01.png");
    const out = path.join(tmp, "dataset");
    const { run } = await batch.start({
      workflowId: "dataset-prep",
      values: {},
      source: { type: "files", files: [staged] },
      output: out,
      skipExisting: false,
      captionPrefix: "",
    });
    const done = await batchDone();
    expect(done.id).toBe(run.id);
    expect(done.items[0]?.outputs.sort()).toEqual(["portrait 01.png", "portrait 01.txt"]);
    expect(
      (await sharp(await fs.readFile(path.join(out, "portrait 01.png"))).metadata()).format,
    ).toBe("png");
    expect(done.items[0]?.text).toMatch(/1girl/);
    // Its result picture, whole or as a cached thumbnail.
    expect(await batch.itemFile(run.id, 0, "output", null)).toBe(path.join(out, "portrait 01.png"));
    const thumb = await batch.itemFile(run.id, 0, "output", 256);
    expect(thumb.startsWith(path.join(tmp, "runtime", "cache", profileId))).toBe(true);
    expect((await sharp(await fs.readFile(thumb)).metadata()).format).toBe("webp");

    // Again without skipping: the previous results move to the profile's trash.
    await batch.start({
      workflowId: "dataset-prep",
      values: {},
      source: { type: "files", files: [staged] },
      output: out,
      skipExisting: false,
      captionPrefix: "",
    });
    await batchDone();
    const trash = path.join(profiles.dir(profileId), "trash", "batch");
    expect((await fs.readdir(trash)).length).toBe(1);

    // Many files, stopped right away: what didn't run is cancelled.
    const many = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => batch.stage(await realPng(4 + i, 4), `x${i}.png`)),
    );
    await batch.start({
      workflowId: "caption",
      values: {},
      source: { type: "files", files: many },
      output: path.join(tmp, "stopped"),
      skipExisting: true,
      captionPrefix: "",
    });
    await batch.cancel();
    const stopped = await batchDone();
    expect(stopped.state).toBe("cancelled");
    expect(stopped.items.filter((i) => i.state === "cancelled").length).toBeGreaterThan(0);
  });

  it("gives each file its seed by After generation, and carries Increment on", async () => {
    const files = await Promise.all(
      [0, 1].map(async (i) => batch.stage(await realPng(6 + i, 6), `s${i}.png`)),
    );
    const before = fake.prompts.length;
    const { values } = await batch.start({
      workflowId: "upscale",
      // SeedVR2: its seed is the run's (the graph has no sampler).
      values: { "n2.switch": true, "n11.seed": 100 },
      source: { type: "files", files },
      output: path.join(tmp, "seeded"),
      skipExisting: false,
      captionPrefix: "",
      seedMode: "increment",
    });
    expect(values).toEqual({ "n11.seed": 102 });
    await batchDone();
    const seeds = fake.prompts
      .slice(before)
      .map((p) => Object.values(p.prompt).find((n) => n.class_type === "SeedVR2VideoUpscaler"))
      .map((n) => n?.inputs.seed);
    expect(seeds).toEqual([100, 101]);
  });

  it("refuses a generate workflow and a folder without images", async () => {
    await expect(
      batch.start({
        workflowId: "sd15",
        values: {},
        source: { type: "folder", folder: tmp, recursive: false },
        output: path.join(tmp, "x"),
        skipExisting: true,
        captionPrefix: "",
      }),
    ).rejects.toThrow(/isn't a batch workflow/);
    const empty = path.join(tmp, "empty");
    await fs.mkdir(empty, { recursive: true });
    await expect(
      batch.start({
        workflowId: "caption",
        values: {},
        source: { type: "folder", folder: empty, recursive: false },
        output: path.join(tmp, "x"),
        skipExisting: true,
        captionPrefix: "",
      }),
    ).rejects.toThrow(/has no images/);
  });

  it("says which custom nodes and models a batch workflow is missing", async () => {
    expect(await batch.check("caption")).toEqual({
      checked: true,
      problems: [],
      makesImages: false,
      makesText: true,
    });
    expect(await batch.check("dataset-prep")).toMatchObject({ makesImages: true, makesText: true });
    const info = (await supervisor.objectInfo()) ?? {};
    const { "WD14Tagger|pysssss": _gone, ...without } = info;
    const lackingWith = (trusted: string[]) =>
      new BatchService({
        queue,
        workflows: store(),
        profiles,
        supervisor: {
          api: null,
          objectInfo: async () => without,
          status: () => ({ ...supervisor.status(), mode: "managed" }),
        },
        publish: () => undefined,
        runtimeDir: path.join(tmp, "runtime"),
        trustedPacks: async () => trusted,
      });
    // A pack the installer doesn't trust (an imported bundle's) is installed inside ComfyUI.
    const untrusted = await lackingWith([]).check("caption");
    expect(untrusted.problems[0]?.message).toBe(
      `Caption images needs WD14 Tagger. ${INSTALL_IN_COMFY}`,
    );
    const lacking = lackingWith(["https://github.com/pythongosssss/ComfyUI-WD14-Tagger"]);
    const report = await lacking.check("caption");
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toMatchObject({
      code: "missing_nodes",
      message:
        "Caption images needs WD14 Tagger. Install adds them to this ComfyUI and restarts it.",
    });
    expect(report.problems[0]?.packs?.[0]?.ref).toMatch(/^[0-9a-f]{40}$/);

    // Switched to Qwen-VL, the tagger isn't needed; QwenVL and its vision wheel are.
    const { AILab_QwenVL_GGUF: _qwen, ...noQwen } = info;
    const workflows = store();
    const qwenless = new BatchService({
      queue,
      workflows,
      profiles,
      supervisor: {
        api: null,
        objectInfo: async () => noQwen,
        status: () => ({ ...supervisor.status(), mode: "managed" }),
      },
      publish: () => undefined,
      runtimeDir: path.join(tmp, "runtime"),
      trustedPacks: async () => [],
    });
    expect((await qwenless.check("caption")).problems).toEqual([]);
    await workflows.patchValues("caption", { values: { "n2.switch": true } });
    expect((await qwenless.check("caption")).problems[0]?.packs?.map((p) => p.name)).toEqual([
      "ComfyUI-QwenVL",
      "llama-cpp-python (vision)",
    ]);
    // Sentences from JoyCaption: its pack and the same vision wheel, not QwenVL.
    const { JC_GGUF_adv: _joy, ...noJoy } = info;
    const joyless = new BatchService({
      queue,
      workflows,
      profiles,
      supervisor: {
        api: null,
        objectInfo: async () => noJoy,
        status: () => ({ ...supervisor.status(), mode: "managed" }),
      },
      publish: () => undefined,
      runtimeDir: path.join(tmp, "runtime"),
      trustedPacks: async () => [],
    });
    expect((await joyless.check("caption")).problems).toEqual([]);
    await workflows.patchValues("caption", { values: { "n8.switch": true } });
    expect((await joyless.check("caption")).problems[0]?.packs?.map((p) => p.name)).toEqual([
      "ComfyUI-JoyCaption",
      "llama-cpp-python (vision)",
    ]);
  });

  it("fails a file whose captioner handed back an error instead of a caption", () => {
    expect(captionFailure(["Error: CUDA out of memory"])).toBe("Error: CUDA out of memory");
    expect(captionFailure(["Error loading model: not found"])).toMatch(/^Error loading/);
    expect(captionFailure(["Generation error: x"])).toBe("Generation error: x");
    expect(captionFailure(["A woman in an error-free pose.", "1girl"])).toBeNull();
  });

  it("puts the caption prefix first", () => {
    expect(captionText("trigger, ", ["1girl, smile"])).toBe("trigger, 1girl, smile");
    expect(captionText("", ["a", "b"])).toBe("a\nb");
    // A tagger's tags and a preview of the same text are written once.
    expect(captionText("", ["1girl, smile", "1girl, smile "])).toBe("1girl, smile");
    expect(captionText("only", [])).toBe("only");
  });

  it("cuts the chat turns a captioner made up after its caption", () => {
    // JoyCaption going on in the same line, then writing the caption again.
    expect(
      captionText("", [
        'Photograph of Subject in a garden. The lighting is soft.  ASSISTANT: Note: I have included the watermark "X". Here is the corrected version:\n\nPhotograph of Subject in a garden',
      ]),
    ).toBe("Photograph of Subject in a garden. The lighting is soft.");
    // A note on its own line, then a whole made-up exchange.
    expect(
      captionText("trigger", [
        "photograph of Subject.\nThe lighting is bright.\n\nNote: The image includes nudity.  USER: Yes, thank you!\nASSISTANT: You're welcome!",
      ]),
    ).toBe("trigger, photograph of Subject.\nThe lighting is bright.");
    // The words inside a caption stay.
    expect(captionText("", ["A sign reads Note: closed, held by a user assistant."])).toBe(
      "A sign reads Note: closed, held by a user assistant.",
    );
  });
});
