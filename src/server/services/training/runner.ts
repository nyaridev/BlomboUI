/**
 * Runs training jobs, one at a time (ADR-0024 §2). A second queue next to ComfyUI's on
 * purpose: training doesn't go through ComfyUI, runs for hours and takes the whole GPU.
 *
 * Starting a job: wait for the Generate run on ComfyUI to finish and free ComfyUI's VRAM
 * (`claimGpu`; new runs wait while training runs), write logs/config.json (OneTrainer's config)
 * and a fresh logs/control.json, then start BlomboUI's launcher (src/trainer/blombo_onetrainer.py)
 * with the install's Python, detached, with its output appended to logs/log.txt. Detached, so a
 * run outlives BlomboUI closing or the dev server restarting: runtime/cache/training/active.json
 * remembers it, and the next start picks it up again.
 *
 * While it runs, the launcher's logs/status.json (state, step, epoch, speed) is read once a
 * second and sent as `training.job`. Stop, Save now and Sample now raise counters in
 * logs/control.json, which the launcher turns into OneTrainer's commands at the next step; Stop
 * says whether to save first (`stopSave`). A run that doesn't stop within a while is killed.
 */
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  type JobPart,
  type JobProgress,
  type TrainingJob,
  type TrainingJobFile,
  tierFits,
} from "../../../shared/training.ts";
import { Emitter } from "../../lib/emitter.ts";
import { readJsonFile, writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import { buildOneTrainerConfig, configEpochs } from "./config.ts";
import type { TrainingHub } from "./hub.ts";
import type { JobRef, TrainingJobs } from "./jobs.ts";
import { LOG_CHUNK, readLogPiece, readLogTail } from "./logfile.ts";
import {
  currentTrainer,
  ONETRAINER_PIN,
  sourceDir,
  trainingCacheEnv,
  trainingTempDir,
  venvPython,
} from "./onetrainer.ts";

const POLL_MS = 1000;
/** A stop without a save; one that saves first gets SAVE_GRACE_MS more. */
const STOP_GRACE_MS = 90_000;
const SAVE_GRACE_MS = 10 * 60_000;

const Ref = z.object({
  name: z.string(),
  dir: z.string(),
  folderId: z.string(),
  /** The profile whose training folder holds it: the run can outlive that profile being open. */
  profileId: z.string().default(""),
});

const Active = Ref.extend({
  pid: z.number().int(),
  /** When it was spawned (ms), to tell it from a later process that got the same PID. */
  startedAt: z.number().default(0),
  /** The epochs it trains, until the run reports them. */
  epochs: z.number().int(),
});
type Active = z.infer<typeof Active>;

type Events = {
  /** A job's state or progress changed. */
  job: (job: TrainingJob) => void;
  /** Training let go of the GPU (finished, stopped, failed): Generate may run again. */
  idle: () => void;
  /** A job trained to its last step (its final LoRA is in output/). */
  done: (ref: JobRef) => void;
  /** The running job wrote samples or LoRAs (`outputStamp` changed). */
  files: (ref: JobRef) => void;
  /** New lines in the running job's logs/log.txt: its bytes `from` to `to`. */
  log: (piece: { name: string; from: number; to: number; text: string }) => void;
};

/**
 * When the run's LoRAs and samples last changed: a new file changes its folder's time, and
 * OneTrainer writes them into output/save/ and output/samples/<i> - <prompt>/.
 */
async function outputStamp(dir: string): Promise<string> {
  const out = path.join(dir, "output");
  const samples = path.join(out, "samples");
  const prompts = await fs.readdir(samples).catch(() => [] as string[]);
  const folders = [
    out,
    path.join(out, "save"),
    samples,
    ...prompts.map((p) => path.join(samples, p)),
  ];
  const times = await Promise.all(
    folders.map((d) =>
      fs.stat(d).then(
        (s) => s.mtimeMs,
        () => 0,
      ),
    ),
  );
  return times.join("|");
}

export interface RunnerOptions {
  jobs: TrainingJobs;
  /** The job's profile's Hugging Face key (HF_TOKEN) and the check that it can read a repo. */
  hub: Pick<TrainingHub, "token" | "checkAccess">;
  runtimeDir: string;
  /** BlomboUI's folder (src/trainer/blombo_onetrainer.py lives there). */
  root: string;
  /** Dev checks: run fixtures/fake-trainer.ts with Node instead of OneTrainer. */
  fakeTrainer?: boolean;
  /** Resolves once ComfyUI's current run is done and its VRAM is freed. */
  claimGpu: () => Promise<void>;
  /** The GPU's memory in GiB, or null when it can't be read (then any tier may start). */
  gpuMemory?: () => Promise<number | null>;
}

/* ── the launcher's files ─────────────────────────────────────────────────── */

/** logs/control.json: counters that only grow, each step up one command (blombo_onetrainer.py). */
export const Control = z.object({
  stop: z.number().int().default(0),
  save: z.number().int().default(0),
  backup: z.number().int().default(0),
  sample: z.number().int().default(0),
  /** What a stop does: save the LoRA and a backup first, or nothing. */
  stopSave: z.boolean().default(false),
});
export type Control = z.infer<typeof Control>;

/** logs/status.json, as the launcher writes it. */
export const LauncherStatus = z.object({
  state: z.enum(["loading", "training", "saving", "done", "stopped", "error"]).catch("loading"),
  status: z.string().catch(""),
  step: z.number().int().catch(0),
  epoch: z.number().int().catch(0),
  epochStep: z.number().int().catch(0),
  epochLength: z.number().int().catch(0),
  epochs: z.number().int().catch(0),
  secondsPerStep: z.number().nullable().catch(null),
  error: z.string().nullable().catch(null),
});
export type LauncherStatus = z.infer<typeof LauncherStatus>;

export async function readStatus(file: string): Promise<LauncherStatus | null> {
  try {
    return LauncherStatus.parse(JSON.parse(await fs.readFile(file, "utf8")));
  } catch {
    // Not written yet, or being replaced this instant.
    return null;
  }
}

/** "1.52 s/step" below one step a second, else "2.4 steps/s". */
export function speedText(secondsPerStep: number | null): string {
  if (!secondsPerStep || secondsPerStep <= 0) return "";
  return secondsPerStep >= 1
    ? `${secondsPerStep.toFixed(2)} s/step`
    : `${(1 / secondsPerStep).toFixed(1)} steps/s`;
}

/** The progress a status says: the total is the epochs × the epoch's steps once known. */
export function progressOf(st: LauncherStatus, fallbackEpochs: number): JobProgress {
  const epochs = st.epochs || fallbackEpochs;
  return {
    step: st.step,
    totalSteps: st.epochLength > 0 ? st.epochLength * epochs : 0,
    epoch: st.state === "loading" ? 0 : Math.min(epochs, st.epoch + 1),
    epochs,
    speed: speedText(st.secondsPerStep),
    info: st.status,
    stopping: null,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When process `pid` started (ms), or null when that can't be told. */
function processStart(pid: number): Promise<number | null> {
  const [command, args] =
    process.platform === "win32"
      ? [
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`,
          ],
        ]
      : ["ps", ["-o", "lstart=", "-p", String(pid)]];
  return new Promise((resolve) =>
    execFile(command, args, { windowsHide: true, timeout: 20_000 }, (error, stdout) => {
      const ms = error ? Number.NaN : Date.parse(stdout.trim());
      resolve(Number.isFinite(ms) ? ms : null);
    }),
  );
}

function killTree(pid: number): void {
  if (process.platform === "win32")
    spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }).on(
      "error",
      () => {},
    );
  else
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
}

async function lastLogLine(file: string): Promise<string | null> {
  const text = await fs.readFile(file, "utf8").catch(() => "");
  const lines = text
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.at(-1) ?? null;
}

/* ── the runner ───────────────────────────────────────────────────────────── */

export class TrainingRunner extends Emitter<Events> {
  private readonly opts: RunnerOptions;
  private active: Active | null = null;
  private activeJob: TrainingJobFile | null = null;
  private activeParts: JobPart[] = [];
  private progress: JobProgress | null = null;
  /** Waiting jobs, next first; saved in queue.json beside active.json. */
  private queue: JobRef[] = [];
  /** The job being started (waiting for the GPU, or spawning). */
  private starting: JobRef | null = null;
  private startCancelled = false;
  /** When Stop was asked, and whether it saves first (a longer wait before it's killed). */
  private stopAsked: { at: number; save: boolean } | null = null;
  /** The running job's control.json as last written. */
  private control: Control = Control.parse({});
  private outputs: string | null = null;
  /** How much of the running job's log.txt went out as `log` events (at a line break). */
  private logAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: RunnerOptions) {
    super();
    this.opts = opts;
  }

  /** Training has (or is about to take) the GPU: Generate's runs wait. */
  get busy(): boolean {
    return this.active !== null || this.starting !== null;
  }

  /** The jobs waiting to run, next first. */
  get queued(): string[] {
    return [...(this.starting ? [this.starting] : []), ...this.queue].map((q) => q.name);
  }

  /** Tell the windows about a job changed outside a run (its parts' settings). */
  announce(job: TrainingJob): void {
    this.emit("job", job);
  }

  /** `name` is running, starting or waiting. */
  holds(name: string): boolean {
    return this.active?.name === name || this.queued.includes(name);
  }

  private activeFile(): string {
    return path.join(this.opts.runtimeDir, "cache", "training", "active.json");
  }

  private queueFile(): string {
    return path.join(this.opts.runtimeDir, "cache", "training", "queue.json");
  }

  private saveQueue(): Promise<void> {
    return writeJsonAtomic(this.queueFile(), [
      ...(this.starting ? [this.starting] : []),
      ...this.queue,
    ]);
  }

  /** The progress of `name` while it runs, else null. */
  progressOf(name: string): JobProgress | null {
    return this.active?.name === name ? this.progress : null;
  }

  /** While `name` runs: the byte of its log.txt the next `log` event starts at. */
  logOffset(name: string): number | null {
    return this.active?.name === name ? this.logAt : null;
  }

  /** Pick up the run and the queue there were when BlomboUI last stopped. */
  async reattach(): Promise<void> {
    const saved = await readJsonFile(this.activeFile(), Active.nullable(), null).catch(() => null);
    const queued = await readJsonFile(this.queueFile(), z.array(Ref), []).catch(() => []);
    for (const ref of queued) {
      const job = await this.opts.jobs.read(ref.dir).catch(() => null);
      if (job?.status === "queued" && ref.name !== saved?.name && !this.holds(ref.name))
        this.queue.push(ref);
    }
    if (!saved) {
      void this.next();
      return;
    }
    this.active = saved;
    this.control = await readJsonFile(
      this.controlFile(saved.dir),
      Control,
      Control.parse({}),
    ).catch(() => Control.parse({}));
    this.activeJob = await this.opts.jobs.read(saved.dir).catch(() => null);
    this.activeParts = await this.opts.jobs.parts(saved.dir);
    // After a restart of the PC (or a crash) Windows may have given the PID to another
    // process: never watch, hold Generate for or kill that one.
    const started = saved.startedAt && alive(saved.pid) ? await processStart(saved.pid) : null;
    if (started !== null && Math.abs(started - saved.startedAt) > 10_000) {
      await this.finish(
        saved,
        await readStatus(this.statusFile(saved.dir)),
        "BlomboUI lost track of this run (the PC restarted, or the trainer was closed). Continue training picks it up from the last saved checkpoint.",
      );
      return;
    }
    this.watch();
  }

  /** Start a job now, or queue it behind the running one. */
  /** `restart`: the job's earlier runs go to the trash first, so it trains from step 0. */
  async start(ref: JobRef, { restart = false } = {}): Promise<void> {
    if (this.holds(ref.name))
      throw new HttpError(409, `"${ref.name}" is already running or waiting.`, "busy");
    const { baseModel, preset: presetId, tier: tierId } = await this.opts.jobs.notDone(ref);
    const tier = tierId
      ? (await this.opts.jobs.preset(presetId)).tiers.find((t) => t.id === tierId)
      : undefined;
    if (tier) {
      const vram = (await this.opts.gpuMemory?.()) ?? null;
      if (vram !== null && !tierFits(tier, vram))
        throw new HttpError(
          409,
          `The ${tier.label} tier needs about ${tier.minVram} GB of GPU memory and this GPU has ${Math.round(vram)} GB. Pick a smaller tier on the Model card, then start again.`,
          "tier_too_big",
        );
    }
    const parts = await this.opts.jobs.parts(ref.dir);
    if (!parts.some((p) => p.images > 0))
      throw new HttpError(
        400,
        "The dataset is empty. Put images (with .txt captions next to them) into a folder in the job's dataset/ folder, then start again.",
        "empty",
      );
    if (!this.opts.fakeTrainer && !(await currentTrainer(this.opts.runtimeDir)))
      throw new HttpError(409, "Install the trainer first (Settings → Training).", "no_trainer");
    // Here, not at launch: a gated repo says so at once and never holds Generate.
    if (baseModel.kind === "hf") await this.opts.hub.checkAccess(baseModel.repo, ref.profileId);
    // After the checks: a start that's refused leaves the last run where it is.
    if (restart) await this.opts.jobs.clearRun(ref);
    const job = await this.opts.jobs.patch(ref.dir, { status: "queued", error: null });
    this.emitJob(ref, job, parts, null);
    this.queue.push(ref);
    await this.saveQueue();
    void this.next();
  }

  /**
   * Stop the running job, or take a waiting one out of the queue. A running job saves nothing new
   * unless `save`: then its LoRA and a backup are saved as it stops, so Continue picks up there
   * (Stop again without `save` stops without them, if the save hasn't begun). A job whose job.json
   * still says running or waiting though the runner doesn't have it (it was lost) is marked
   * stopped.
   */
  async stop(ref: JobRef, { save = false } = {}): Promise<void> {
    const a = this.active;
    if (a?.name === ref.name) {
      if (this.stopAsked && (save || !this.stopAsked.save)) return;
      this.stopAsked = { at: this.stopAsked?.at ?? Date.now(), save };
      await this.writeControl(a, {
        stop: this.control.stop + (this.control.stop > 0 ? 0 : 1),
        stopSave: save,
      });
      if (this.progress) {
        this.progress = { ...this.progress, stopping: save ? "save" : "now" };
        this.emitActive();
      }
      return;
    }
    if (this.starting?.name === ref.name) this.startCancelled = true;
    else if (this.queue.some((q) => q.name === ref.name)) {
      this.queue = this.queue.filter((q) => q.name !== ref.name);
      await this.saveQueue();
    } else if (!["queued", "running"].includes((await this.opts.jobs.read(ref.dir)).status))
      throw new HttpError(409, `"${ref.name}" isn't running.`, "not_running");
    const job = await this.opts.jobs.patch(ref.dir, { status: "stopped" });
    this.emitJob(ref, job, await this.opts.jobs.parts(ref.dir), null);
  }

  /** Save the LoRA (and a backup, for Continue), or make samples, at the next step. */
  async flag(name: string, what: "save_now" | "sample_now"): Promise<void> {
    const a = this.requireActive(name);
    const c = this.control;
    await this.writeControl(
      a,
      what === "save_now" ? { save: c.save + 1, backup: c.backup + 1 } : { sample: c.sample + 1 },
    );
  }

  private async writeControl(a: Active, change: Partial<Control>): Promise<void> {
    this.control = { ...this.control, ...change };
    await writeJsonAtomic(this.controlFile(a.dir), this.control);
  }

  shutdown(): void {
    // The run keeps going on its own; the next start reattaches to it.
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private requireActive(name: string): Active {
    if (this.active?.name !== name)
      throw new HttpError(409, `"${name}" isn't running.`, "not_running");
    return this.active;
  }

  private controlFile(dir: string): string {
    return path.join(dir, "logs", "control.json");
  }

  private statusFile(dir: string): string {
    return path.join(dir, "logs", "status.json");
  }

  private async next(): Promise<void> {
    if (this.active || this.starting) return;
    const ref = this.queue.shift();
    if (!ref) return;
    this.starting = ref;
    this.startCancelled = false;
    try {
      await this.opts.claimGpu();
      if (!this.startCancelled) await this.launch(ref);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const job = await this.opts.jobs
        .patch(ref.dir, { status: "error", error: message, finishedAt: new Date().toISOString() })
        .catch(() => null);
      if (job) this.emitJob(ref, job, await this.opts.jobs.parts(ref.dir), null);
    } finally {
      this.starting = null;
      await this.saveQueue().catch(() => undefined);
    }
    if (!this.active) {
      // Failed or stopped before it ran. Only now: Generate's queue asks `busy` when it hears this.
      this.emit("idle");
      void this.next();
    }
  }

  private async launch(ref: JobRef): Promise<void> {
    // The first start copies the job's library datasets into its dataset/ folder.
    await this.opts.jobs.copyIn(ref);
    const job = await this.opts.jobs.read(ref.dir);
    const preset = await this.opts.jobs.preset(job.preset);
    const parts = await this.opts.jobs.parts(ref.dir);
    // A start LoRA only matters on a first start: Continue loads the newest backup.
    const pick = job.settings.startLora;
    const startLora = !pick
      ? null
      : job.startedAt
        ? await this.opts.jobs.modelFilePath(pick, "start LoRA").catch(() => null)
        : await this.opts.jobs.modelFilePath(pick, "start LoRA");
    const logs = path.join(ref.dir, "logs");
    await fs.mkdir(logs, { recursive: true });
    const config = buildOneTrainerConfig({
      name: ref.name,
      job,
      preset,
      parts: parts
        .filter((p) => p.images > 0 && !p.dataset)
        .map((p) => ({
          name: p.name,
          path: path.join(ref.dir, "dataset", p.folder),
          repeats: p.repeats,
          settings: job.partSettings[p.name],
        })),
      jobDir: ref.dir,
      base: {
        model: job.baseModel.kind === "local" ? job.baseModel.path : null,
        textEncoder: job.baseModel.textEncoder,
        vae: job.baseModel.vae,
      },
      startLora,
      optimizers: await this.opts.jobs.optimizers(),
    });
    const configFile = path.join(logs, "config.json");
    await writeJsonAtomic(configFile, config);
    // A fresh control file (counters from 0) and no status from the last run.
    this.control = Control.parse({});
    await writeJsonAtomic(this.controlFile(ref.dir), this.control);
    await fs.rm(this.statusFile(ref.dir), { force: true });
    const logFile = path.join(logs, "log.txt");
    await fs.appendFile(
      logFile,
      `\n=== ${new Date().toISOString()} · BlomboUI starts ${ref.name} ===\n`,
    );
    await fs.mkdir(trainingTempDir(this.opts.runtimeDir), { recursive: true });

    let command: string;
    let args: string[];
    if (this.opts.fakeTrainer) {
      command = process.execPath;
      args = [
        path.join(this.opts.root, "src/server/services/training/fixtures/fake-trainer.ts"),
        configFile,
        logs,
      ];
    } else {
      const install = await currentTrainer(this.opts.runtimeDir);
      if (!install) throw new Error("Install the trainer first (Settings → Training).");
      command = venvPython(install, process.platform);
      args = [
        path.join(this.opts.root, "src/trainer/blombo_onetrainer.py"),
        sourceDir(install),
        configFile,
        logs,
      ];
    }
    const hfToken = await this.opts.hub.token(ref.profileId);
    const out = openSync(logFile, "a");
    let pid: number | undefined;
    try {
      const child = spawn(command, args, {
        cwd: ref.dir,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", out, out],
        env: {
          ...process.env,
          ...trainingCacheEnv(this.opts.runtimeDir),
          PYTHONUNBUFFERED: "1",
          PYTHONIOENCODING: "utf-8",
          CUDA_DEVICE_ORDER: "PCI_BUS_ID",
          BLOMBO_TRIGGER: job.triggerWord,
          // The only way the key reaches the trainer: never in config.json, job.json or the log.
          ...(hfToken ? { HF_TOKEN: hfToken } : {}),
        },
      });
      child.on("error", () => {});
      child.unref();
      pid = child.pid;
    } finally {
      closeSync(out);
    }
    if (!pid) throw new Error(`The trainer didn't start (${path.basename(command)}).`);
    const epochs = configEpochs(config);
    this.active = {
      name: ref.name,
      dir: ref.dir,
      folderId: ref.folderId,
      profileId: ref.profileId,
      pid,
      startedAt: Date.now(),
      epochs,
    };
    await writeJsonAtomic(this.activeFile(), this.active);
    this.activeJob = await this.opts.jobs.patch(ref.dir, {
      status: "running",
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      trainer: this.opts.fakeTrainer ? null : { commit: ONETRAINER_PIN.commit },
    });
    this.activeParts = parts;
    this.progress = {
      step: 0,
      totalSteps: 0,
      epoch: 0,
      epochs,
      speed: "",
      info: "Starting",
      stopping: null,
    };
    this.stopAsked = null;
    this.emitActive();
    this.watch();
  }

  private watch(): void {
    if (this.timer) clearInterval(this.timer);
    this.outputs = null;
    this.logAt = null;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.tick();
  }

  private ticking = false;
  private async tick(): Promise<void> {
    const a = this.active;
    if (!a || this.ticking) return;
    this.ticking = true;
    try {
      const status = await readStatus(this.statusFile(a.dir));
      const before = JSON.stringify(this.progress);
      if (status)
        this.progress = {
          ...progressOf(status, a.epochs),
          stopping: this.stopAsked ? (this.stopAsked.save ? "save" : "now") : null,
        };
      if (JSON.stringify(this.progress) !== before) this.emitActive();
      const outputs = await outputStamp(a.dir);
      if (this.outputs !== null && outputs !== this.outputs) this.emit("files", a);
      this.outputs = outputs;
      await this.sendLog(a);
      const grace = STOP_GRACE_MS + (this.stopAsked?.save ? SAVE_GRACE_MS : 0);
      if (this.stopAsked && Date.now() - this.stopAsked.at > grace) killTree(a.pid);
      if (!alive(a.pid)) await this.finish(a, await readStatus(this.statusFile(a.dir)));
    } finally {
      this.ticking = false;
    }
  }

  /** What the trainer added to log.txt since the last tick, as a `log` event. */
  private async sendLog(a: Active): Promise<void> {
    const file = path.join(a.dir, "logs", "log.txt");
    const size = await fs.stat(file).then(
      (s) => s.size,
      () => 0,
    );
    if (this.logAt === null || size < this.logAt) {
      this.logAt = (await readLogTail(file)).size;
      return;
    }
    if (size <= this.logAt) return;
    // Far behind (a burst of output): skip ahead; the view reads the end again.
    const from = Math.max(this.logAt, size - LOG_CHUNK);
    const piece = await readLogPiece(file, from, size);
    if (!piece) return;
    this.logAt = piece.to;
    this.emit("log", { name: a.name, from, to: piece.to, text: piece.text });
  }

  /** The run ended (or, with `lost`, was found gone): record how, and let go of the GPU. */
  private async finish(a: Active, st: LauncherStatus | null, lost?: string): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const done = st?.state === "done";
    const stopped = !done && (st?.state === "stopped" || this.stopAsked !== null);
    const error =
      done || stopped
        ? null
        : lost
          ? lost
          : st?.state === "error" && st.error
            ? st.error
            : `The trainer stopped unexpectedly. Last line of logs/log.txt: ${(await lastLogLine(path.join(a.dir, "logs", "log.txt"))) ?? "(empty)"}`;
    // A run that ended before it wrote any weights (a model that wouldn't load) leaves the job as
    // if it never started, so its model and LoRA shape can still change.
    const unstarted = !done && !(await this.opts.jobs.hasWeights(a));
    const job = await this.opts.jobs
      .patch(a.dir, {
        status: done ? "done" : stopped ? "stopped" : "error",
        error,
        finishedAt: new Date().toISOString(),
        ...(unstarted ? { startedAt: null } : {}),
      })
      .catch(() => null);
    this.active = null;
    this.stopAsked = null;
    await fs.rm(this.activeFile(), { force: true });
    const last = this.progress && { ...this.progress, stopping: null };
    if (job) this.emitJob(a, job, await this.opts.jobs.parts(a.dir), last);
    this.progress = null;
    this.activeJob = null;
    if (done) this.emit("done", a);
    this.emit("idle");
    void this.next();
  }

  private emitActive(): void {
    const a = this.active;
    if (a && this.activeJob) this.emitJob(a, this.activeJob, this.activeParts, this.progress);
  }

  private emitJob(
    ref: { name: string; folderId: string },
    job: TrainingJobFile,
    parts: JobPart[],
    progress: JobProgress | null,
  ): void {
    this.emit("job", { name: ref.name, folderId: ref.folderId, job, parts, progress });
  }
}
