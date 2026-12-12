/**
 * The server-side job queue. Clicking Generate queues runs here; one run at a time is compiled
 * (so wildcards and seeds are fresh) and sent to ComfyUI. ComfyUI's socket events for it become
 * progress, preview frames and images on the live bus. Because the queue is on the server it
 * survives page reloads and every open window sees the same thing.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ComfyStatus } from "../../shared/comfy.ts";
import { type OutputType, outputPrefix, workflowFolder } from "../../shared/gallery.ts";
import type { BlomboImageMeta } from "../../shared/imageinfo.ts";
import {
  type GenerateBody,
  type GenerateResponse,
  type Job,
  type JobGroup,
  type JobImage,
  JobImage as JobImageSchema,
  type QueueSnapshot,
} from "../../shared/jobs.ts";
import { encodePreviewFrame, type LiveTopic, type ServerMessage } from "../../shared/live.ts";
import { comfyNameOf, type LocalModel } from "../../shared/models.ts";
import { INSTANT_LORAS, readInstantLoras } from "../../shared/prompt/instant.ts";
import { randomSeed } from "../../shared/random.ts";
import { type PathVars, timeVars } from "../../shared/savepaths.ts";
import { type ApiPrompt, nodeInputs } from "../../shared/workflow/graph.ts";
import {
  bindingFor,
  type SeedMode,
  type WorkflowManifest,
} from "../../shared/workflow/manifest.ts";
import {
  hiresSize,
  isStageFile,
  readStages,
  sourceOn,
  stageImageFiles,
} from "../../shared/workflow/stages.ts";
import { Emitter } from "../lib/emitter.ts";
import { HttpError } from "../lib/http.ts";
import { ComfyHttpError, type ComfyPreview, type ComfyWsMessage } from "./comfy/client.ts";
import type { ComfySupervisor } from "./comfy/supervisor.ts";
import type { OutputSaver } from "./outputs.ts";
import type { ProfileService } from "./profiles.ts";
import type { StageService } from "./stages.ts";
import { RunClock } from "./timing.ts";
import { loadWildcards, type WildcardRoot } from "./wildcards.ts";
import { CompileError, compile } from "./workflows/compile.ts";
import { modelsInGraph } from "./workflows/modeluse.ts";
import { LORA_LOADER, TEXT_OUTPUT_KEYS } from "./workflows/nodes.ts";
import type { WorkflowService } from "./workflows/store.ts";
import { swapSvdquant, unetFiles } from "./workflows/svdquant.ts";

export interface QueueDeps {
  /** Files other profiles shared (ADR-0026), read after the profile's own wildcards folders. */
  sharedWildcards?: (own: readonly string[]) => Promise<WildcardRoot[]>;
  supervisor: ComfySupervisor;
  workflows: WorkflowService;
  profiles: ProfileService;
  stages: StageService;
  publish: (topic: LiveTopic | null, msg: ServerMessage) => void;
  publishBinary: (topic: LiveTopic, frame: Uint8Array) => void;
  reportError: (source: "job" | "comfy", title: string, detail: string) => void;
  /** The prompts of each click, for the frequent-tags list. */
  recordPrompts?: (texts: string[]) => void;
  /** The profile's local models: instant LoRAs' trigger words, the models an image records. */
  localModels?: () => Promise<LocalModel[]>;
  /** Which of these diffusion models are Krea 2 SVDQuant files (ADR-0027). */
  svdquantFiles?: (names: string[]) => Promise<ReadonlySet<string>>;
  /** Where images are saved and what happens to them after (Settings → Saving). */
  outputs?: Pick<OutputSaver, "prefix" | "process">;
}

const loraKey = (file: string) => file.replace(/\\/g, "/").toLowerCase();

/** A file uploaded to ComfyUI's input folder right before the run, into an image binding. */
export interface RunInput {
  binding: string;
  file: string;
}

/** One run a script or the batch runner adds (see addRuns). */
export interface RunSpec {
  seed: number;
  values: Record<string, unknown>;
  group: JobGroup;
  inputs?: RunInput[];
  /** Show the images without saving them (an XY plot that keeps only its grid). */
  preview?: boolean;
  /** Stage settings of its own (a comparison's), instead of the workflow's. */
  stages?: WorkflowManifest["stages"];
  /** Save into the workflow's folder of this type instead (a long video's parts: `segments`). */
  saveAs?: OutputType;
}

interface Run {
  job: Job;
  /** The profile that was open when it was queued (its job log and errors go there). */
  profileId: string | null;
  manifest: WorkflowManifest;
  values: Record<string, unknown>;
  stages: WorkflowManifest["stages"];
  inputs: RunInput[];
  preview?: boolean;
  saveAs?: OutputType;
  clock?: RunClock;
  /** The prompts as they ran (compile's `shown`), once compiled. */
  shown?: Record<string, string>;
  /** Local models it used that had no hash yet (hashed after the run). */
  unhashed?: string[];
  /** Its save paths' placeholders, fixed when it's compiled. */
  vars?: PathVars;
  /** Images already taken in (ComfyUI reports them on the socket and again in its history). */
  seen?: Set<string>;
  /** Images being converted or copied, in order; the run finishes after them. */
  saving?: Promise<void>;
}

/** What a run is queued with besides its workflow and seed. */
interface RunExtra {
  values?: Record<string, unknown>;
  group?: JobGroup;
  inputs?: RunInput[];
  stages?: WorkflowManifest["stages"];
  preview?: boolean;
  saveAs?: OutputType;
}

/** What a finished job ran with, for the job log ("Run again", usage stats). */
export interface RunContext {
  /** The profile the run belongs to. */
  profileId: string | null;
  manifest: WorkflowManifest;
  values: Record<string, unknown>;
  stages: WorkflowManifest["stages"];
  /** The prompts as they ran (wildcards resolved, instant LoRAs' tags in), by binding id. */
  shown?: Record<string, string>;
  /** Local model ids it used that had no hash yet. */
  unhashed?: string[];
  /** Its save paths' placeholders (where a stopped run's images move). */
  vars?: PathVars;
}

type QueueEvents = {
  /** A job was taken off the queue to run. */
  started: (job: Job) => void;
  /** A job left the queue for good (done, error, interrupted or cancelled). */
  finished: (job: Job, context: RunContext | null) => void;
};

/** Where uploaded batch inputs go in ComfyUI's input folder. */
const INPUT_SUBFOLDER = "blombo/batch";

/** A run's input file couldn't be read or uploaded: that run fails, the others go on. */
class InputError extends Error {}

const KEEP_FINISHED = 40;

export function nextSeed(mode: SeedMode, base: number, i: number): number {
  if (mode === "random") return randomSeed();
  if (mode === "increment") return base + i;
  if (mode === "decrement") return Math.max(0, base - i);
  return base;
}

function toSeed(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** ComfyUI's validation errors, rewritten with the workflow's own labels. */
export function describeComfyError(error: unknown, manifest: WorkflowManifest): string {
  if (error instanceof CompileError) return error.message;
  if (!(error instanceof ComfyHttpError))
    return error instanceof Error ? error.message : String(error);
  type NodeError = {
    type?: string;
    message?: string;
    details?: string;
    extra_info?: { input_name?: string; received_value?: unknown };
  };
  const body = error.body as {
    error?: { message?: string; details?: string };
    node_errors?: Record<string, { errors?: NodeError[]; class_type?: string }>;
  } | null;
  const parts: string[] = [];
  for (const [node, entry] of Object.entries(body?.node_errors ?? {})) {
    for (const e of entry.errors ?? []) {
      const input = e.extra_info?.input_name;
      const b = manifest.bindings.find((x) => x.node === node && x.input === input);
      if (e.type === "value_not_in_list" && b?.type === "model")
        parts.push(
          `"${String(e.extra_info?.received_value ?? "")}" isn't in your ${b.modelKind ?? "models"} folder. Pick another ${b.label.toLowerCase()}.`,
        );
      else
        parts.push(
          `${b?.label ?? `${entry.class_type ?? "Node"} ${node}${input ? ` (${input})` : ""}`}: ${e.details || e.message}`,
        );
    }
  }
  if (parts.length) return parts.slice(0, 3).join(" ");
  if (body?.error?.message)
    return `${body.error.message}${body.error.details ? `: ${body.error.details}` : ""}`;
  return error.message;
}

/** Strings a node showed: a tagger's "tags", a captioner's "text" (see TEXT_OUTPUT_KEYS). */
export function outputTexts(output: unknown): string[] {
  if (!output || typeof output !== "object") return [];
  const out: string[] = [];
  for (const key of TEXT_OUTPUT_KEYS) {
    const v = (output as Record<string, unknown>)[key];
    const list = Array.isArray(v) ? v.flat() : typeof v === "string" ? [v] : [];
    for (const s of list) if (typeof s === "string" && s.trim()) out.push(s.trim());
  }
  return out;
}

export class JobQueue extends Emitter<QueueEvents> {
  private readonly deps: QueueDeps;
  private queued: Run[] = [];
  private active: Run | null = null;
  private finished: Job[] = [];
  /** The running run while the ComfyUI connection is down (checked again on reconnect). */
  private reconnecting: Run | null = null;
  private seq = 0;
  private loop: { workflowId: string; seedMode: SeedMode; next: number } | null = null;
  private submitting = false;
  /** Socket events that arrived before /prompt answered with the prompt id. */
  private early: ComfyWsMessage[] = [];

  constructor(deps: QueueDeps) {
    super();
    this.deps = deps;
    deps.supervisor.on("message", (m) => this.onMessage(m));
    deps.supervisor.on("preview", (p) => this.onPreview(p));
    deps.supervisor.on("status", (s) => this.onStatus(s));
  }

  snapshot(): QueueSnapshot {
    const live = [...(this.active ? [this.active.job] : []), ...this.queued.map((r) => r.job)];
    return {
      jobs: [...live, ...this.finished],
      loop: this.loop !== null,
      waiting:
        this.queued.length > 0 &&
        !this.active &&
        (!this.deps.supervisor.isRunning || !!this.holdRuns?.()),
      held: this.queued.length > 0 && !this.active && !!this.holdRuns?.(),
    };
  }

  private publishQueue(): void {
    this.deps.publish("jobs", { t: "queue", queue: this.snapshot() });
  }

  /* ── commands ───────────────────────────────────────────────────────────── */

  /** Save what the click carried (values, run settings, stages) and return the workflow. */
  async saveClick(body: GenerateBody): Promise<WorkflowManifest> {
    return this.deps.workflows.patchValues(body.workflowId, {
      values: body.values,
      run: {
        ...(body.script ? {} : { count: body.count }),
        ...(body.seedMode ? { seedMode: body.seedMode } : {}),
      },
      ...(body.stages ? { stages: body.stages } : {}),
    });
  }

  /** The seed a click starts from (the workflow's seed, or a random one). */
  baseSeed(manifest: WorkflowManifest): number {
    const seedBinding = bindingFor(manifest.bindings, "sampler.seed");
    return toSeed(seedBinding ? manifest.values[seedBinding.id] : null) ?? randomSeed();
  }

  async enqueue(body: GenerateBody): Promise<GenerateResponse> {
    const saved = await this.saveClick(body);
    if (saved.kind !== "generate")
      throw new HttpError(
        400,
        "Batch workflows run from the batch runner, not the Generate button.",
        "not_generate",
      );
    const mode = saved.run.seedMode;
    const seedBinding = bindingFor(saved.bindings, "sampler.seed");
    const base = this.baseSeed(saved);
    const jobs: Job[] = [];
    for (let i = 0; i < body.count; i++) jobs.push(this.add(saved, nextSeed(mode, base, i)));
    this.deps.recordPrompts?.(
      saved.bindings
        .filter((b) => b.role === "prompt.positive")
        .map((b) => saved.values[b.id])
        .filter((v): v is string => typeof v === "string"),
    );

    const values: Record<string, unknown> = {};
    if (seedBinding && (mode === "increment" || mode === "decrement")) {
      values[seedBinding.id] = nextSeed(mode, base, body.count);
      await this.deps.workflows.patchValues(saved.id, { values });
    }
    this.loop = body.loop
      ? { workflowId: saved.id, seedMode: mode, next: nextSeed(mode, base, body.count) }
      : this.loop;
    this.prepareComfy();
    this.publishQueue();
    void this.pump();
    return { jobs, values };
  }

  /**
   * Queue runs that belong together (a script's cells, a batch's files). Each has its own values
   * and seed; the group says which click it came from, and `finished` events report each one.
   */
  addRuns(manifest: WorkflowManifest, runs: RunSpec[]): Job[] {
    const jobs = runs.map((r) =>
      this.add(manifest, r.seed, {
        values: r.values,
        group: r.group,
        inputs: r.inputs ?? [],
        preview: r.preview,
        saveAs: r.saveAs,
        ...(r.stages ? { stages: r.stages } : {}),
      }),
    );
    this.prepareComfy();
    this.publishQueue();
    void this.pump();
    return jobs;
  }

  /** Run a logged job again: its values, stages and seed, as one new run. */
  rerun(
    manifest: WorkflowManifest,
    values: Record<string, unknown>,
    stages: WorkflowManifest["stages"] | null,
    seed: number | null,
  ): Job {
    if (manifest.kind !== "generate")
      throw new HttpError(400, "Batch runs start from the batch runner.", "not_generate");
    const job = this.add(manifest, seed ?? this.baseSeed(manifest), {
      values: { ...manifest.values, ...values },
      ...(stages ? { stages } : {}),
    });
    this.prepareComfy();
    this.publishQueue();
    void this.pump();
    return job;
  }

  /** Put a finished job Blombo made itself (a script's grid) into the list. */
  addFinished(job: Job): void {
    this.finished.unshift(job);
    if (this.finished.length > KEEP_FINISHED) this.finished.length = KEEP_FINISHED;
    this.publishQueue();
  }

  /** Stop a script's or a batch's runs: drop the queued ones, interrupt the running one. */
  async cancelGroup(groupId: string): Promise<void> {
    const mine = this.queued.filter((r) => r.job.group?.id === groupId);
    this.queued = this.queued.filter((r) => r.job.group?.id !== groupId);
    for (const run of mine) this.retire(run.job, "cancelled");
    this.publishQueue();
    if (this.active?.job.group?.id === groupId) await this.interrupt();
  }

  setLoop(on: boolean): void {
    if (!on) this.loop = null;
    this.publishQueue();
  }

  /** Stop the running image; queued runs continue. */
  async interrupt(): Promise<void> {
    const run = this.active;
    if (!run) return;
    const api = this.deps.supervisor.api;
    if (api && run.job.promptId) {
      // Waiting in ComfyUI's queue (an external ComfyUI busy with something else): delete it;
      // running: interrupt it.
      await api.deleteQueued([run.job.promptId]).catch(() => undefined);
      await api.interrupt(run.job.promptId).catch(() => api.interrupt());
    } else this.finish(run, "interrupted");
  }

  /** Stop the running image, drop everything queued and stop looping. */
  async cancelAll(): Promise<void> {
    this.loop = null;
    for (const run of this.queued) this.retire(run.job, "cancelled");
    this.queued = [];
    this.publishQueue();
    await this.interrupt();
  }

  async cancel(id: string): Promise<void> {
    if (this.active?.job.id === id) return this.interrupt();
    const run = this.queued.find((r) => r.job.id === id);
    if (run) {
      this.queued = this.queued.filter((r) => r !== run);
      this.retire(run.job, "cancelled");
    } else {
      this.finished = this.finished.filter((j) => j.id !== id);
    }
    this.publishQueue();
  }

  /**
   * Put the waiting runs in this order. The running one isn't in `queued`, so it never moves;
   * waiting runs the list leaves out (queued meanwhile) keep their order after the listed ones.
   */
  reorder(ids: string[]): void {
    const at = new Map(ids.map((id, i) => [id, i]));
    const rank = (r: Run) => at.get(r.job.id) ?? ids.length;
    this.queued = this.queued.toSorted((a, b) => rank(a) - rank(b));
    this.publishQueue();
  }

  /** Profile switch: nothing from the previous profile keeps running. */
  async reset(): Promise<void> {
    await this.cancelAll();
    this.finished = [];
    this.publishQueue();
  }

  /* ── running ────────────────────────────────────────────────────────────── */

  private add(manifest: WorkflowManifest, seed: number, extra: RunExtra = {}): Job {
    const run = this.makeRun(manifest, seed, extra);
    this.queued.push(run);
    return run.job;
  }

  /** A run with its job, not queued yet. */
  private makeRun(manifest: WorkflowManifest, seed: number, extra: RunExtra = {}): Run {
    const values = extra.values ?? manifest.values;
    const width = bindingFor(manifest.bindings, "latent.width");
    const height = bindingFor(manifest.bindings, "latent.height");
    const hasSeed = Boolean(bindingFor(manifest.bindings, "sampler.seed"));
    const w = width ? num(values[width.id]) : null;
    const h = height ? num(values[height.id]) : null;
    // With Hires fix on, the image comes out at the Hires size.
    const stages = extra.stages ?? manifest.stages;
    const hires = readStages(stages).hires;
    const size = hires.enabled
      ? hiresSize(hires, w !== null && h !== null ? { width: w, height: h } : null)
      : null;
    const job: Job = {
      id: randomUUID(),
      seq: ++this.seq,
      workflowId: manifest.id,
      workflowName: manifest.name,
      state: "queued",
      seed: hasSeed ? seed : null,
      width: size?.width ?? w,
      height: size?.height ?? h,
      segments: [{ id: "base", label: "Sampling", nodes: [] }],
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      progress: { value: 0, max: 1, node: null, overall: 0, segment: 0, rate: null },
      images: [],
      texts: [],
      error: null,
      promptId: null,
      group: extra.group ?? null,
      file: null,
      timings: [],
    };
    return {
      job,
      profileId: this.deps.profiles.active,
      manifest,
      values: { ...values },
      stages: structuredClone(stages),
      inputs: extra.inputs ?? [],
      ...(extra.preview ? { preview: true } : {}),
      ...(extra.saveAs ? { saveAs: extra.saveAs } : {}),
    };
  }

  /** Upload a run's input files into ComfyUI and point their bindings at them. */
  private async uploadInputs(run: Run): Promise<void> {
    const api = this.deps.supervisor.api;
    if (!api || !run.inputs.length) return;
    for (const input of run.inputs) {
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await fs.readFile(input.file));
      } catch {
        throw new InputError(`Couldn't read ${input.file}. Was it moved or deleted?`);
      }
      // Named by content, so running the same file again reuses ComfyUI's copy.
      const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
      const ext = path.extname(input.file).toLowerCase() || ".png";
      try {
        const res = await api.uploadImage(bytes, `${hash}${ext}`, INPUT_SUBFOLDER);
        run.values[input.binding] = res.subfolder ? `${res.subfolder}/${res.name}` : res.name;
      } catch (error) {
        throw new InputError(
          `ComfyUI didn't take ${path.basename(input.file)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * True while an installer has ComfyUI stopped on purpose (custom nodes or the slot being
   * installed): runs wait in the queue instead of starting it mid-install. Set in context.ts.
   */
  holdComfy: (() => boolean) | null = null;

  /**
   * True while LoRA training has the GPU (ADR-0023 §2): runs wait in the queue instead of
   * starting next to it. Set in context.ts, which calls `resume()` when training lets go.
   */
  holdRuns: (() => boolean) | null = null;

  /** A run is on ComfyUI right now (training waits for it before taking the GPU). */
  get busy(): boolean {
    return this.active !== null;
  }

  /** Start waiting runs again once what held them (`holdRuns`) lets go. */
  resume(): void {
    void this.pump();
  }

  /** A managed ComfyUI that's stopped or crashed starts when there's work for it. */
  private prepareComfy(): void {
    if (this.holdComfy?.()) return;
    const s = this.deps.supervisor.status();
    if (s.mode === "managed" && (s.state === "stopped" || s.state === "crashed"))
      void this.deps.supervisor.start();
  }

  private async pump(): Promise<void> {
    if (this.active || this.submitting) return;
    if (this.holdRuns?.()) {
      this.publishQueue();
      return;
    }
    if (this.queued.length === 0) {
      await this.continueLoop();
      if (this.queued.length === 0) return;
    }
    const api = this.deps.supervisor.api;
    if (!api || !this.deps.supervisor.isRunning) {
      const s = this.deps.supervisor.status();
      if (s.state === "missing") {
        for (const run of this.queued)
          this.retire(run.job, "error", s.message ?? "ComfyUI isn't installed.");
        this.queued = [];
      }
      this.publishQueue();
      return;
    }
    const run = this.queued.shift();
    if (!run) return;
    this.submitting = true;
    this.active = run;
    this.early = [];
    run.job.state = "running";
    run.job.startedAt = new Date().toISOString();
    run.clock = new RunClock(run.job.segments, Date.now());
    this.publishQueue();
    this.emit("started", run.job);
    // Cancel or a profile switch can end this run during any await below: stop there.
    const gone = () => this.active !== run || this.deps.profiles.active !== run.profileId;
    try {
      await this.uploadInputs(run);
      if (gone()) return;
      const built = await this.compileRun(run, gone);
      if (!built || gone()) return;
      const { compiled, local } = built;
      run.job.segments = compiled.segments;
      run.shown = compiled.shown;
      const models = modelsInGraph(compiled.prompt, local);
      run.unhashed = local
        .filter(
          (m) => !m.sha256 && models.some((u) => u.kind === m.kind && u.name === comfyNameOf(m)),
        )
        .map((m) => m.id);
      run.clock?.setSegments(compiled.segments);
      const res = await api.queuePrompt(compiled.prompt, {
        preview_method: "auto",
        extra_pnginfo: {
          blombo: {
            workflow: run.job.workflowId,
            name: run.job.workflowName,
            seed: run.job.seed,
            values: run.values,
            // What the gallery and File info show: the prompt as it ran (the LoRAs are in the graph).
            prompts: compiled.shown,
            models,
          } satisfies BlomboImageMeta,
        },
      });
      if (gone()) {
        // Cancelled while ComfyUI was taking it: take it back out.
        await api.deleteQueued([res.prompt_id]).catch(() => undefined);
        await api.interrupt(res.prompt_id).catch(() => undefined);
        return;
      }
      run.job.promptId = res.prompt_id;
      this.publishQueue();
      const early = this.early;
      this.early = [];
      for (const msg of early) this.onMessage(msg);
    } catch (error) {
      if (gone()) return;
      const message = describeComfyError(error, run.manifest);
      this.finish(run, "error", message);
      // The same mistake would fail every queued run of this workflow; stop them too.
      if (error instanceof CompileError || error instanceof ComfyHttpError) {
        for (const r of this.queued.filter((q) => q.job.workflowId === run.job.workflowId))
          this.retire(r.job, "cancelled");
        this.queued = this.queued.filter((q) => q.job.workflowId !== run.job.workflowId);
        this.loop = null;
        this.publishQueue();
      }
    } finally {
      this.submitting = false;
      // A run that ended while this one was being submitted couldn't start the next one.
      if (!this.active) void this.pump();
    }
  }

  private async continueLoop(): Promise<void> {
    const loop = this.loop;
    if (!loop) return;
    try {
      const manifest = await this.deps.workflows.get(loop.workflowId);
      const seed = loop.seedMode === "random" ? randomSeed() : loop.next;
      loop.next = nextSeed(loop.seedMode, loop.next, 1);
      this.add(manifest, seed);
    } catch {
      this.loop = null;
    }
  }

  private retire(
    job: Job,
    state: Job["state"],
    error: string | null = null,
    run: Run | null = null,
  ): void {
    job.state = state;
    job.error = error;
    job.finishedAt = new Date().toISOString();
    this.finished.unshift(job);
    if (this.finished.length > KEEP_FINISHED) this.finished.length = KEEP_FINISHED;
    const emit = () =>
      this.emit(
        "finished",
        job,
        run
          ? {
              profileId: run.profileId,
              manifest: run.manifest,
              values: run.values,
              stages: run.stages,
              shown: run.shown,
              unhashed: run.unhashed,
              vars: run.vars,
            }
          : null,
      );
    // Listeners (the job log, grids, the interrupted move) see the images as saved.
    if (run?.saving) void run.saving.then(emit);
    else emit();
  }

  private finish(
    run: Run,
    state: "done" | "error" | "interrupted",
    error: string | null = null,
  ): void {
    if (this.active !== run) return;
    this.active = null;
    if (this.reconnecting === run) this.reconnecting = null;
    if (state === "done") run.job.progress = { ...run.job.progress, overall: 1 };
    if (run.clock) run.job.timings = run.clock.finish(Date.now());
    this.retire(run.job, state, error, run);
    // A batch lists its own failures per file; everything else goes to the error list.
    if (state === "error" && error && run.job.group?.kind !== "batch")
      this.deps.reportError("job", `${run.job.workflowName} failed`, error);
    this.publishQueue();
    void this.pump();
  }

  private addImage(run: Run, image: JobImage): void {
    const key = `${image.type}:${image.subfolder}/${image.filename}`;
    run.seen ??= new Set();
    if (run.seen.has(key)) return;
    run.seen.add(key);
    const outputs = this.deps.outputs;
    const take = (saved: JobImage) => {
      run.job.images.push(saved);
      this.deps.publish("jobs", { t: "job.image", jobId: run.job.id, image: saved });
    };
    // A Load Video node shows the file it read; that's not something the run made.
    if (image.type === "input") return;
    if (!outputs || !run.profileId || image.type !== "output") {
      take(image);
      return;
    }
    // Converted or copied first (Settings → Saving), in the order ComfyUI reported them.
    const profileId = run.profileId;
    run.saving = (run.saving ?? Promise.resolve())
      .then(() => outputs.process(profileId, run.vars ?? {}, image))
      .catch((error) => {
        console.warn("Couldn't convert or copy a saved image:", error);
        return image;
      })
      .then((saved) => {
        take(saved);
        this.publishQueue();
      });
  }

  /**
   * A run's graph as it goes to ComfyUI: values, wildcards, LoRAs, stages spliced in, uploaded
   * stage images, seed and save path. Null when `gone()` turns true on the way (cancelled).
   */
  private async compileRun(
    run: Run,
    gone: () => boolean,
    report?: (message: string) => void,
  ): Promise<{ compiled: ReturnType<typeof compile>; local: LocalModel[] } | null> {
    const prompt = await this.deps.workflows.prompt(run.job.workflowId);
    if (gone()) return null;
    const info = await this.deps.supervisor.objectInfo();
    const loraFiles = info
      ? (nodeInputs(info[LORA_LOADER]).find((i) => i.name === "lora_name")?.options ?? null)
      : null;
    const profile = this.deps.profiles.active
      ? await this.deps.profiles.find(this.deps.profiles.active)
      : null;
    const texts = run.manifest.bindings
      .filter((b) => b.type === "prompt")
      .map((b) => String(run.values[b.id] ?? prompt[b.node]?.inputs[b.input] ?? ""));
    const stages = readStages(run.stages);
    // Stage prompts of their own may use wildcards too.
    for (const s of [stages.hires, ...stages.adetailer.units])
      for (const field of ["prompt", "negative"] as const)
        if (s.unlinked.includes(field)) texts.push(s[field]);
    const own = profile?.folders.wildcards.map((f) => f.path) ?? [];
    const shared = (await this.deps.sharedWildcards?.(own)) ?? [];
    const wildcards = await loadWildcards([...own, ...shared], texts);
    const source = sourceOn(stages.source);
    const anyStage =
      source ||
      stages.hires.enabled ||
      stages.adetailer.enabled ||
      stages.controlnet.enabled ||
      stages.smooth.enabled;
    const controlFiles = stageImageFiles(stages);
    // The workflow's own picture, video and audio inputs that are files kept with the stage files.
    const inputFiles = run.manifest.bindings.flatMap((b) => {
      const v = run.values[b.id];
      return (b.type === "image" || b.type === "video" || b.type === "audio") && isStageFile(v)
        ? [{ id: b.id, file: v }]
        : [];
    });
    const instant = readInstantLoras(run.values[INSTANT_LORAS]);
    const local = this.deps.localModels ? await this.deps.localModels().catch(() => []) : [];
    const byFile = new Map(
      local.filter((m) => m.kind === "loras").map((m) => [loraKey(comfyNameOf(m)), m]),
    );
    run.vars = this.pathVars(run);
    const folder = workflowFolder(run.job.workflowName, run.job.workflowId);
    const filenamePrefix = run.saveAs
      ? outputPrefix(folder, run.saveAs)
      : this.deps.outputs && run.profileId
        ? await this.deps.outputs.prefix(run.profileId, run.vars)
        : outputPrefix(folder, "images");
    const files = [...controlFiles, ...inputFiles.map((f) => f.file)];
    const uploaded = files.length ? await this.deps.stages.upload(files) : {};
    const values = { ...run.values };
    for (const f of inputFiles) values[f.id] = uploaded[f.file] ?? f.file;
    if (gone()) return null;
    const compiled = compile({
      manifest: run.manifest,
      prompt,
      values,
      seed: run.job.seed ?? randomSeed(),
      wildcards,
      loraFiles,
      // <workflow>/images/<day>/blombo_00001_.png by default (Settings → Saving).
      filenamePrefix,
      // A long video's earlier parts: the next part reads them (saved near lossless, compile.ts).
      carried: run.saveAs === "segments",
      preview: run.preview,
      stages,
      stagePackages: anyStage ? await this.deps.stages.packages() : [],
      stageImages: uploaded,
      objectInfo: info,
      instant,
      triggersFor: (file) => {
        const m = byFile.get(loraKey(file));
        return m ? { words: m.triggerWords, at: m.triggerAt } : null;
      },
      ...(report ? { report } : {}),
    });
    // Krea 2 SVDQuant files load through their pack's loaders (svdquant.ts).
    const names = unetFiles(compiled.prompt);
    const svdquant =
      names.length && this.deps.svdquantFiles ? await this.deps.svdquantFiles(names) : null;
    const problem = svdquant?.size ? swapSvdquant(compiled.prompt, svdquant, info) : null;
    if (problem) {
      if (!report) throw new CompileError(problem);
      report(problem);
    }
    return { compiled, local };
  }

  /**
   * Show what runs (ADR-0009): the graph a click would send right now, with the given values and
   * stage settings, compiled exactly like a run but not queued and not saved. Stage images are
   * uploaded, so the graph also runs as is in ComfyUI. What would stop a run (a missing image,
   * model, LoRA or wildcard) doesn't stop the view: it comes back in `problems`.
   */
  async compileView(
    workflowId: string,
    values: Record<string, unknown>,
    stages?: WorkflowManifest["stages"],
  ): Promise<{ prompt: ApiPrompt; name: string; problems: string[] }> {
    const manifest = await this.deps.workflows.get(workflowId);
    const merged = { ...manifest.values, ...values };
    const run = this.makeRun(manifest, this.baseSeed({ ...manifest, values: merged }), {
      values: merged,
      ...(stages ? { stages } : {}),
    });
    try {
      const problems: string[] = [];
      const report = (message: string) => {
        if (!problems.includes(message)) problems.push(message);
      };
      const built = await this.compileRun(run, () => false, report);
      if (!built) throw new HttpError(409, "The workflow changed. Try again.", "gone");
      return { prompt: built.compiled.prompt, name: manifest.name, problems };
    } catch (error) {
      if (error instanceof CompileError) throw new HttpError(400, error.message, "compile");
      throw error;
    }
  }

  /** The placeholders of a run's save paths (shared/savepaths.ts), as of now. */
  private pathVars(run: Run): PathVars {
    const binding =
      bindingFor(run.manifest.bindings, "model.checkpoint") ??
      bindingFor(run.manifest.bindings, "model.unet");
    const model = String((binding && run.values[binding.id]) ?? "")
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/\.[^.]+$/, "");
    return {
      ...timeVars(new Date()),
      workflow: workflowFolder(run.job.workflowName, run.job.workflowId),
      seed: run.job.seed,
      width: run.job.width,
      height: run.job.height,
      model: model ?? "",
    };
  }

  private async collectHistory(run: Run): Promise<void> {
    const api = this.deps.supervisor.api;
    if (!api || !run.job.promptId) return;
    try {
      const entry = (await api.history(run.job.promptId))[run.job.promptId];
      const texts: string[] = [];
      for (const [node, out] of Object.entries(entry?.outputs ?? {})) {
        for (const img of [...(out.images ?? []), ...(out.audio ?? [])]) {
          const parsed = JobImageSchema.safeParse({ ...img, node });
          if (parsed.success) this.addImage(run, parsed.data);
        }
        texts.push(...outputTexts(out));
      }
      // History has every node's output; prefer it to what the socket said.
      if (texts.length) run.job.texts = texts;
    } catch {
      // Images seen over the socket are enough.
    }
  }

  /* ── ComfyUI events ─────────────────────────────────────────────────────── */

  private onMessage(msg: ComfyWsMessage): void {
    const run = this.active;
    if (!run) return;
    if (run.job.promptId === null) {
      if (this.submitting) this.early.push(msg);
      return;
    }
    const pid = msg.data.prompt_id;
    if (typeof pid === "string" && pid !== run.job.promptId) return;
    if (pid === undefined && msg.type !== "executing") return;
    const d = msg.data;
    switch (msg.type) {
      case "progress": {
        const node = d.node === null || d.node === undefined ? null : String(d.node);
        const value = Number(d.value) || 0;
        const max = Math.max(1, Number(d.max) || 1);
        const segments = run.job.segments;
        const prev = run.job.progress;
        // The part of the run this node belongs to; an unknown node stays in the current one.
        const found = node === null ? -1 : segments.findIndex((s) => s.nodes.includes(node));
        const segment = found >= 0 ? found : prev.segment;
        const rate = run.clock?.progress(node, value, Date.now()) ?? null;
        // Steps of a node that isn't one of the run's samplers (SAM 3 tracking a video's frames)
        // don't move the bar: it would reach the end before sampling starts.
        if (found < 0 && node !== null && segments.some((s) => s.nodes.length > 0)) break;
        const n = Math.max(1, segments.length);
        // A detailer runs its steps once per face: never let the bar go backwards.
        const overall = Math.min(
          0.99,
          Math.max(segment === prev.segment ? prev.overall : 0, (segment + value / max) / n),
        );
        run.job.progress = { value, max, node, overall, segment, rate };
        this.deps.publish("jobs", {
          t: "job.progress",
          jobId: run.job.id,
          seq: run.job.seq,
          progress: run.job.progress,
        });
        break;
      }
      case "executed": {
        const output = d.output as { images?: unknown[]; audio?: unknown[] } | null | undefined;
        run.job.texts.push(...outputTexts(output));
        // Save Audio reports its files as `audio`; they're results like images and videos.
        for (const img of [...(output?.images ?? []), ...(output?.audio ?? [])]) {
          const parsed = JobImageSchema.safeParse({
            ...(img as object),
            node: String(d.node ?? ""),
          });
          if (parsed.success) this.addImage(run, parsed.data);
        }
        break;
      }
      case "execution_success":
        void this.collectHistory(run).then(() => this.finish(run, "done"));
        break;
      case "executing":
        if (d.node !== null && d.node !== undefined)
          run.clock?.executing(String(d.node), Date.now());
        // Older ComfyUI signals the end with `executing` for node null.
        if (d.node === null && pid === run.job.promptId)
          void this.collectHistory(run).then(() => this.finish(run, "done"));
        break;
      case "execution_error": {
        const node = d.node_type ? `${String(d.node_type)}: ` : "";
        this.finish(
          run,
          "error",
          `${node}${String(d.exception_message ?? "ComfyUI reported an error.").trim()}`,
        );
        break;
      }
      case "execution_interrupted":
        this.finish(run, "interrupted");
        break;
    }
  }

  /** After a reconnect: did the running prompt finish, is it still going, or is it gone? */
  private async recover(run: Run): Promise<void> {
    const api = this.deps.supervisor.api;
    const promptId = run.job.promptId;
    if (!api || !promptId || this.active !== run) return;
    try {
      const entry = (await api.history(promptId))[promptId];
      if (this.active !== run) return;
      if (entry) {
        await this.collectHistory(run);
        if (entry.status?.status_str === "error")
          this.finish(run, "error", "ComfyUI reported an error for this image. Check its log.");
        else this.finish(run, "done");
        return;
      }
      if ((await api.queue()).has(promptId)) return; // still running: its events resume
    } catch {
      // ComfyUI answered the socket but not these: treat the image as lost.
    }
    this.finish(run, "error", "ComfyUI lost this image while Blombo reconnected. Try again.");
  }

  private onPreview(p: ComfyPreview): void {
    const run = this.active;
    if (!run?.job.promptId) return;
    if (p.promptId && p.promptId !== run.job.promptId) return;
    this.deps.publishBinary("jobs", encodePreviewFrame(run.job.seq, p.kind, p.image));
  }

  private onStatus(status: ComfyStatus): void {
    const run = this.active;
    if (status.state === "running") {
      if (run && this.reconnecting === run) {
        this.reconnecting = null;
        void this.recover(run);
      }
      void this.pump();
      return;
    }
    if (run && !this.submitting) {
      // Only the connection dropped (the supervisor reconnects with the same client id, so
      // ComfyUI's events come back): keep the run and see where it is once connected.
      if (run.job.promptId && (status.state === "starting" || status.state === "unreachable")) {
        this.reconnecting = run;
        this.publishQueue();
        return;
      }
      this.finish(
        run,
        "error",
        "ComfyUI stopped while this image was generating. Restart it and try again.",
      );
    }
    if (status.state === "missing" && this.queued.length) void this.pump();
    else this.publishQueue();
  }
}
