/**
 * Runs training jobs, one at a time (ADR-0023 §2). A second queue next to ComfyUI's on
 * purpose: training doesn't go through ComfyUI, runs for hours and takes the whole GPU.
 *
 * Starting a job: wait for the Generate run on ComfyUI to finish and free ComfyUI's VRAM
 * (`claimGpu`; new runs wait while training runs), write logs/config.json and a fresh
 * logs/control.db (ai-toolkit's `Job` table, one row), then start
 * `python blombo_run.py <ai-toolkit> <config>` detached, with its output appended to
 * logs/log.txt. Detached, so a run outlives BlomboUI closing or the dev server restarting:
 * runtime/cache/training/active.json remembers it, and the next start picks it up again.
 *
 * While it runs, the control row (status, info, step, speed) is read once a second and sent
 * as `training.job`. Stop, Save now and Sample now set the row's flags; ai-toolkit acts on
 * them at its next step (a run that doesn't stop within a minute is killed). Stop with a save
 * first sets save_now and sets stop only once the save is finished (`SaveThenStop`).
 */
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { configValue } from "../../../shared/aitk.ts";
import type {
  JobPart,
  JobProgress,
  TrainingJob,
  TrainingJobFile,
} from "../../../shared/training.ts";
import { Emitter } from "../../lib/emitter.ts";
import { readJsonFile, writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import { buildAitkConfig, settingsProblem } from "./config.ts";
import type { TrainingHub } from "./hub.ts";
import type { JobRef, TrainingJobs } from "./jobs.ts";
import { LOG_CHUNK, readLogPiece, readLogTail } from "./logfile.ts";
import {
  currentTrainer,
  installFolderName,
  ONETRAINER_PIN,
  sourceDir,
  trainingCacheEnv,
  trainingTempDir,
  venvPython,
} from "./onetrainer.ts";

const POLL_MS = 1000;
const STOP_GRACE_MS = 60_000;
const CONTROL_ID = "blombo";
/** ai-toolkit opens the control file with a 30 s timeout; ours wait for its writes too. */
const BUSY_MS = 5000;
/** A save before stopping that hasn't finished by then is given up on: the run stops anyway. */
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
  total: z.number().int(),
});
type Active = z.infer<typeof Active>;

type Events = {
  /** A job's state or progress changed. */
  job: (job: TrainingJob) => void;
  /** Training let go of the GPU (finished, stopped, failed): Generate may run again. */
  idle: () => void;
  /** A job trained to its last step (its final LoRA is in output/). */
  done: (ref: JobRef) => void;
  /** The running job wrote samples or checkpoints (output/ or output/samples/ changed). */
  files: (ref: JobRef) => void;
  /** New lines in the running job's logs/log.txt: its bytes `from` to `to`. */
  log: (piece: { name: string; from: number; to: number; text: string }) => void;
};

/** When output/ and output/samples/ last changed: a new file changes its folder's time. */
async function outputStamp(dir: string): Promise<string> {
  const times = await Promise.all(
    [path.join(dir, "output"), path.join(dir, "output", "samples")].map((d) =>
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
  /** BlomboUI's folder (src/trainer/blombo_run.py lives there). */
  root: string;
  /** Dev checks: run fixtures/fake-trainer.ts with Node instead of ai-toolkit. */
  fakeTrainer?: boolean;
  /** Resolves once ComfyUI's current run is done and its VRAM is freed. */
  claimGpu: () => Promise<void>;
}

/* ── ai-toolkit's control file ────────────────────────────────────────────── */

/** ai-toolkit's UI `Job` table (ui/prisma/schema.prisma at the pin), with one row. */
export function createControlDb(file: string, name: string): void {
  const db = new DatabaseSync(file, { timeout: BUSY_MS });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS Job (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, gpu_ids TEXT NOT NULL DEFAULT '0',
      job_config TEXT NOT NULL DEFAULT '{}', created_at TEXT, updated_at TEXT,
      status TEXT NOT NULL DEFAULT 'running', stop INTEGER NOT NULL DEFAULT 0,
      return_to_queue INTEGER NOT NULL DEFAULT 0, step INTEGER NOT NULL DEFAULT 0,
      total_steps INTEGER, info TEXT NOT NULL DEFAULT '', speed_string TEXT NOT NULL DEFAULT '',
      queue_position INTEGER NOT NULL DEFAULT 0, pid INTEGER, job_type TEXT NOT NULL DEFAULT 'train',
      job_ref TEXT, save_now INTEGER NOT NULL DEFAULT 0, sample_now INTEGER NOT NULL DEFAULT 0)`);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT OR REPLACE INTO Job (id, name, created_at, updated_at, status, info) VALUES (?, ?, ?, ?, 'running', 'Starting')",
    ).run(CONTROL_ID, name, now, now);
  } finally {
    db.close();
  }
}

interface ControlRow {
  status: string;
  info: string;
  step: number;
  speed: string;
  saveNow: boolean;
}

/**
 * A stop that saves first. ai-toolkit clears save_now when its save starts, before it writes the
 * LoRA and optimizer.pt, and on Windows a stop interrupts within 2 s even mid-save; so stop is set
 * only once the step counter has moved on past the save. ai-toolkit writes the step and clears
 * the flag through one queue, in that order, so the step seen with the flag cleared is the save's
 * (`savedAt`); the next step is written after the save, and one more is the margin.
 */
interface SaveThenStop {
  askedAt: number;
  /** The step seen when save_now was cleared (its save started), or null while it's still set. */
  savedAt: number | null;
}

/** Whether a save-then-stop can stop now: the run moved two steps past the save. */
export function saveFinished(row: ControlRow, wait: SaveThenStop): boolean {
  return wait.savedAt !== null && row.step >= wait.savedAt + 2;
}

export function readControl(file: string): ControlRow | null {
  try {
    const db = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MS });
    try {
      const row = db
        .prepare("SELECT status, info, step, speed_string, save_now FROM Job WHERE id = ?")
        .get(CONTROL_ID) as Record<string, unknown> | undefined;
      return row
        ? {
            status: String(row.status ?? ""),
            info: String(row.info ?? ""),
            step: Number(row.step ?? 0),
            speed: String(row.speed_string ?? ""),
            saveNow: Number(row.save_now ?? 0) === 1,
          }
        : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function setControlFlag(file: string, flag: "stop" | "save_now" | "sample_now"): void {
  const db = new DatabaseSync(file, { timeout: BUSY_MS });
  try {
    db.prepare(`UPDATE Job SET ${flag} = 1 WHERE id = ?`).run(CONTROL_ID);
  } finally {
    db.close();
  }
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
  private stopAsked: number | null = null;
  /** Stop asked with a save first, while that save hasn't finished. */
  private saveThenStop: SaveThenStop | null = null;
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
    this.activeJob = await this.opts.jobs.read(saved.dir).catch(() => null);
    this.activeParts = await this.opts.jobs.parts(saved.dir);
    // After a restart of the PC (or a crash) Windows may have given the PID to another
    // process: never watch, hold Generate for or kill that one.
    const started = saved.startedAt && alive(saved.pid) ? await processStart(saved.pid) : null;
    if (started !== null && Math.abs(started - saved.startedAt) > 10_000) {
      await this.finish(
        saved,
        readControl(this.controlDb(saved.dir)),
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
    const { baseModel } = await this.opts.jobs.notDone(ref);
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
   * unless `save`: then it saves a checkpoint first, so Continue picks up there (a run that isn't
   * training yet stops at once, and Stop again without `save` stops at once too). A job whose
   * job.json still says running or waiting though the runner doesn't have it (it was lost) is
   * marked stopped.
   */
  async stop(ref: JobRef, { save = false } = {}): Promise<void> {
    if (this.active?.name === ref.name) {
      if (this.stopAsked) return;
      // Step 0: still loading or caching, and save_now is only read while it trains.
      if (save && !this.saveThenStop && (this.progress?.step ?? 0) > 0) {
        this.saveThenStop = { askedAt: Date.now(), savedAt: null };
        setControlFlag(this.controlDb(this.active.dir), "save_now");
      } else if (!save || !this.saveThenStop) this.stopNow(this.active);
      this.markStopping();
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

  private stopNow(a: Active): void {
    this.saveThenStop = null;
    this.stopAsked ??= Date.now();
    setControlFlag(this.controlDb(a.dir), "stop");
  }

  /** Tell the windows the running job is stopping (and whether it saves first). */
  private markStopping(): void {
    if (!this.progress) return;
    this.progress = {
      ...this.progress,
      stopping: this.stopAsked ? "now" : this.saveThenStop ? "save" : null,
    };
    this.emitActive();
  }

  /** Save a checkpoint, or make samples, at the next step. */
  flag(name: string, what: "save_now" | "sample_now"): void {
    setControlFlag(this.controlDb(this.requireActive(name).dir), what);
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

  private controlDb(dir: string): string {
    return path.join(dir, "logs", "control.db");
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
    const concept = await this.opts.jobs.concept(job.concept);
    const parts = await this.opts.jobs.parts(ref.dir);
    const problem = settingsProblem(job.settings);
    if (problem) throw new Error(problem);
    // ai-toolkit reads the start LoRA only while the job has no checkpoint, so one moved away
    // since stops only a first start.
    const pick = job.settings.startLora;
    const startLora = !pick
      ? null
      : job.startedAt
        ? await this.opts.jobs.modelFilePath(pick, "start LoRA").catch(() => null)
        : await this.opts.jobs.modelFilePath(pick, "start LoRA");
    const logs = path.join(ref.dir, "logs");
    await fs.mkdir(logs, { recursive: true });
    const controlDb = this.controlDb(ref.dir);
    await fs.rm(controlDb, { force: true });
    createControlDb(controlDb, ref.name);
    const config = buildAitkConfig({
      name: ref.name,
      job,
      preset,
      concept,
      parts: parts
        .filter((p) => p.images > 0 && !p.dataset)
        .map((p) => ({
          path: path.join(ref.dir, "dataset", p.folder),
          repeats: p.repeats,
          images: p.images,
          settings: job.partSettings[p.name],
        })),
      jobDir: ref.dir,
      controlDb,
      startLora,
    });
    // Epochs became steps in the config (trainSteps), from the parts it trains.
    const total =
      Number(configValue(config.config.process[0] ?? {}, "train.steps")) || job.settings.steps;
    const configFile = path.join(logs, "config.json");
    await writeJsonAtomic(configFile, config);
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
      ];
    } else {
      const install = await currentTrainer(this.opts.runtimeDir);
      if (!install) throw new Error("Install the trainer first (Settings → Training).");
      command = venvPython(install, process.platform);
      args = [
        path.join(this.opts.root, "src/trainer/blombo_run.py"),
        sourceDir(install),
        configFile,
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
          AITK_JOB_ID: CONTROL_ID,
          BLOMBO_LOSS_LOG: path.join(logs, "loss_log.db"),
          CUDA_DEVICE_ORDER: "PCI_BUS_ID",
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
    this.active = {
      name: ref.name,
      dir: ref.dir,
      folderId: ref.folderId,
      profileId: ref.profileId,
      pid,
      startedAt: Date.now(),
      total,
    };
    await writeJsonAtomic(this.activeFile(), this.active);
    this.activeJob = await this.opts.jobs.patch(ref.dir, {
      status: "running",
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      trainer: this.opts.fakeTrainer
        ? null
        : { version: installFolderName(), commit: ONETRAINER_PIN.commit },
    });
    this.activeParts = parts;
    this.progress = {
      step: 0,
      totalSteps: total,
      speed: "",
      info: "Starting",
      stopping: null,
    };
    this.stopAsked = null;
    this.saveThenStop = null;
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
      const row = readControl(this.controlDb(a.dir));
      const before = JSON.stringify(this.progress);
      const wait = this.saveThenStop;
      if (row && wait) {
        if (wait.savedAt === null && !row.saveNow) wait.savedAt = row.step;
        if (saveFinished(row, wait) || Date.now() - wait.askedAt > SAVE_GRACE_MS) this.stopNow(a);
      }
      if (row)
        this.progress = {
          step: row.step,
          totalSteps: a.total,
          speed: row.speed,
          info: row.info,
          stopping: this.stopAsked ? "now" : this.saveThenStop ? "save" : null,
        };
      if (JSON.stringify(this.progress) !== before) this.emitActive();
      const outputs = await outputStamp(a.dir);
      if (this.outputs !== null && outputs !== this.outputs) this.emit("files", a);
      this.outputs = outputs;
      await this.sendLog(a);
      if (this.stopAsked && Date.now() - this.stopAsked > STOP_GRACE_MS) killTree(a.pid);
      if (!alive(a.pid)) await this.finish(a, row);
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
  private async finish(a: Active, row: ControlRow | null, lost?: string): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const done = row?.status === "completed";
    const stopped = !done && (row?.status === "stopped" || this.stopAsked !== null);
    const error =
      done || stopped
        ? null
        : lost
          ? lost
          : row?.status === "error" && row.info
            ? row.info
            : `The trainer stopped unexpectedly. Last line of logs/log.txt: ${(await lastLogLine(path.join(a.dir, "logs", "log.txt"))) ?? "(empty)"}`;
    const job = await this.opts.jobs
      .patch(a.dir, {
        status: done ? "done" : stopped ? "stopped" : "error",
        error,
        finishedAt: new Date().toISOString(),
      })
      .catch(() => null);
    this.active = null;
    this.stopAsked = null;
    this.saveThenStop = null;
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
