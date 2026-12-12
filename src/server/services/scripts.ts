/**
 * Generate scripts (ADR-0014, shared/scripts.ts): a click with a script queues one job per cell
 * through the normal queue, as one group with the same seed. This service follows the group:
 *
 * Seeds: one for the whole group, except a seed axis's own values (-1: random, one per row or
 * column of an XY plot), a matrix line's repeats (moved on like the seed mode says) and an XY
 * plot with random seeds on. An XY plot that doesn't keep its images runs the cells as previews,
 * so only the grid is saved.
 *
 *   matrix / xy  when the last cell is done, the images are fetched from ComfyUI and put into one
 *                labeled grid (lib/grid.ts), saved in the outputs folder by day
 *                (<outputs>/<workflow>/grids/<date>/…, or the profile's grids/ without one) and shown as a
 *                finished "grid" job, so it lands on the image stage like any result
 *   thumbs       each finished image becomes that model's global picture (<model>_data/thumbs/global.jpg,
 *                modelthumbs.ts); the pictures it replaces go to the profile's trash
 *
 * Cancelling the group (Cancel, or the group's own cancel) still makes the grid of what finished.
 *
 * Batch grids: a plain click that makes more than one image (count or batch size) gets a grid of
 * them too, laid out as square as they go, when Settings → Saving → Grids says so. Every grid is
 * saved in the grids format where the grids pattern says (services/outputs.ts).
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ModelKind } from "../../shared/constants.ts";
import { mediaOf, workflowFolder } from "../../shared/gallery.ts";
import type { GenerateBody, GenerateResponse, Job, JobImage } from "../../shared/jobs.ts";
import type { ServerMessage } from "../../shared/live.ts";
import { mainFolder } from "../../shared/profile.ts";
import { randomSeed } from "../../shared/random.ts";
import { timeVars } from "../../shared/savepaths.ts";
import {
  type AxisSpec,
  planScript,
  type Script,
  ScriptError,
  type ScriptPlan,
} from "../../shared/scripts.ts";
import type { PictureSettings } from "../../shared/settings.ts";
import { bindingFor, type WorkflowManifest } from "../../shared/workflow/manifest.ts";
import { freePath, writeFileIfAbsent } from "../lib/fsx.ts";
import { composeGrid } from "../lib/grid.ts";
import { HttpError } from "../lib/http.ts";
import { encodeImage } from "../lib/saveformat.ts";
import type { ComfySupervisor } from "./comfy/supervisor.ts";
import { type JobQueue, nextSeed } from "./jobs.ts";
import { saveModelThumbs } from "./modelthumbs.ts";
import type { OutputSaver } from "./outputs.ts";
import type { ProfileService } from "./profiles.ts";

export interface ScriptDeps {
  queue: JobQueue;
  profiles: ProfileService;
  supervisor: Pick<ComfySupervisor, "api">;
  publish: (msg: ServerMessage) => void;
  /** Index a file Blombo wrote into the outputs folder (the gallery). */
  ingest?: (ref: { filename: string; subfolder: string; type: "output" }) => Promise<unknown>;
  /** The file of a local model (kind + ComfyUI name), or null when it isn't in the folder. */
  modelFile?: (kind: ModelKind, comfyName: string) => Promise<string | null>;
  /** Model pictures changed: model lists refresh. */
  onThumbs?: () => void;
  /** Grid settings and where grids go (Settings → Saving). */
  outputs?: Pick<OutputSaver, "saving" | "gridTarget">;
  /** How model pictures are saved (Settings → Models → Pictures). */
  pictures?: (profileId: string) => Promise<PictureSettings>;
}

/** A plain Generate click followed for its batch grid. */
interface Click {
  id: string;
  profileId: string;
  workflow: Pick<WorkflowManifest, "id" | "name">;
  seed: number | null;
  order: string[];
  done: Map<string, Job>;
}

/** A grid ready to save and show as a finished "grid" job. */
interface GridOut {
  png: Buffer;
  width: number;
  height: number;
}

interface Group {
  id: string;
  profileId: string;
  workflow: Pick<WorkflowManifest, "id" | "name">;
  script: Script;
  plan: ScriptPlan;
  seed: number;
  /** Cell index → its finished job. */
  done: Map<number, Job>;
  /** Thumbs: the model kind the pictures are filed under. */
  kind: "checkpoints" | "diffusion_models" | "loras" | null;
}

const KEEP_GRIDS = 60;
const pad = (n: number) => String(n).padStart(2, "0");

/** The image a job made that's worth keeping (outputs before previews). */
function mainImage(job: Job): JobImage | null {
  return job.images.find((i) => i.type === "output") ?? job.images[0] ?? null;
}

export class ScriptService {
  private readonly deps: ScriptDeps;
  private readonly groups = new Map<string, Group>();
  /** Grid id → file, for /api/scripts/grids/:id. */
  private readonly grids = new Map<string, string>();
  /** Job id → the click it belongs to (batch grids). */
  private readonly clicks = new Map<string, Click>();

  constructor(deps: ScriptDeps) {
    this.deps = deps;
    deps.queue.on("finished", (job) => void this.onFinished(job));
  }

  async run(body: GenerateBody): Promise<GenerateResponse> {
    if (!body.script) throw new HttpError(400, "No script to run.", "no_script");
    const profileId = this.deps.profiles.active;
    if (!profileId) throw new HttpError(409, "Open a profile first.", "no_profile");
    const saved = await this.deps.queue.saveClick(body);
    if (saved.kind !== "generate")
      throw new HttpError(400, "Scripts run generate workflows.", "not_generate");
    let plan: ScriptPlan;
    try {
      plan = planScript(body.script, saved.bindings, saved.values);
    } catch (error) {
      if (error instanceof ScriptError) throw new HttpError(400, error.message, "bad_script");
      throw error;
    }
    // One seed for every cell, so only what's compared changes.
    const seed = saved.run.seedMode === "random" ? randomSeed() : this.deps.queue.baseSeed(saved);
    const seedId = bindingFor(saved.bindings, "sampler.seed")?.id;
    // A -1 on an XY plot's seed axis is one random seed for its whole row or column.
    const xy = body.script.kind === "xy" ? body.script : null;
    const seedAxis = (axis: AxisSpec | null | undefined) =>
      axis?.type === "binding" && axis.binding === seedId;
    const picked = new Map<number, number>();
    const randomFor = (cell: ScriptPlan["cells"][number]): number => {
      const at = seedAxis(xy?.x) ? cell.col : seedAxis(xy?.y) ? cell.row : null;
      if (at === null) return randomSeed();
      const seed = picked.get(at) ?? randomSeed();
      picked.set(at, seed);
      return seed;
    };
    const cellSeed = (cell: ScriptPlan["cells"][number]): number => {
      const own = seedId !== undefined ? Number(cell.overrides[seedId]) : Number.NaN;
      if (Number.isFinite(own)) return own < 0 ? randomFor(cell) : own;
      if (plan.randomSeeds) return randomSeed();
      return cell.repeat ? nextSeed(saved.run.seedMode, seed, cell.repeat) : seed;
    };
    const group: Group = {
      id: randomUUID(),
      profileId,
      workflow: { id: saved.id, name: saved.name },
      script: body.script,
      plan,
      seed,
      done: new Map(),
      kind: this.thumbKind(body.script, saved),
    };
    this.groups.set(group.id, group);
    const jobs = this.deps.queue.addRuns(
      saved,
      plan.cells.map((cell, index) => {
        return {
          seed: cellSeed(cell),
          values: { ...saved.values, ...cell.overrides },
          preview: !plan.keepImages,
          group: {
            id: group.id,
            kind: plan.kind,
            title: plan.title,
            index,
            total: plan.cells.length,
            label: cell.label,
          },
        };
      }),
    );
    return { jobs, values: {} };
  }

  /** Follow a plain click's runs, to put their images in a batch grid once they're all done. */
  followClick(jobs: Job[]): void {
    const profileId = this.deps.profiles.active;
    const first = jobs[0];
    if (!profileId || !first) return;
    const click: Click = {
      id: randomUUID(),
      profileId,
      workflow: { id: first.workflowId, name: first.workflowName },
      seed: first.seed,
      order: jobs.map((j) => j.id),
      done: new Map(),
    };
    for (const j of jobs) this.clicks.set(j.id, click);
  }

  /** The grid image file for a grid job's URL. */
  gridFile(id: string): string {
    const file = this.grids.get(id);
    if (!file)
      throw new HttpError(
        404,
        "That grid isn't around anymore. Find it in the gallery.",
        "no_grid",
      );
    return file;
  }

  private thumbKind(script: Script, manifest: WorkflowManifest): Group["kind"] {
    if (script.kind !== "thumbs") return null;
    if (script.target === "lora") return "loras";
    const kind = manifest.bindings.find((b) => b.id === script.binding)?.modelKind;
    return kind === "diffusion_models" ? "diffusion_models" : "checkpoints";
  }

  private async imageBytes(image: JobImage): Promise<Uint8Array | null> {
    const api = this.deps.supervisor.api;
    if (!api) return null;
    const q = new URLSearchParams({
      filename: image.filename,
      subfolder: image.subfolder,
      type: image.type,
    });
    try {
      const res = await api.fetchRaw(`/view?${q.toString()}`);
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }

  private async onClickFinished(click: Click, job: Job): Promise<void> {
    this.clicks.delete(job.id);
    click.done.set(job.id, job);
    if (click.done.size < click.order.length) return;
    try {
      await this.batchGrids(click);
    } catch (error) {
      console.error("Batch grid failed:", error);
    }
  }

  /** The click's images as grids of at most `maxImages`, when the settings ask for them. */
  private async batchGrids(click: Click): Promise<void> {
    const opts = this.deps.outputs ? (await this.deps.outputs.saving(click.profileId)).grids : null;
    if (!opts?.batch) return;
    const jobs = click.order.flatMap((id) => click.done.get(id) ?? []);
    const stopped = jobs.some((j) => j.state === "cancelled" || j.state === "interrupted");
    if (stopped && !opts.onCancel) return;
    const images = jobs.flatMap((j) =>
      j.state === "done" || (j.state === "interrupted" && opts.includeInterrupted)
        ? j.images.filter((i) => i.type === "output" && mediaOf(i.filename) === "image")
        : [],
    );
    if (images.length < 2) return;
    for (let at = 0; at < images.length; at += opts.maxImages) {
      const bytes: Uint8Array[] = [];
      for (const image of images.slice(at, at + opts.maxImages)) {
        const b = await this.imageBytes(image);
        if (b) bytes.push(b);
      }
      if (bytes.length < 2) continue;
      // As square as they go: 64 make 8 × 8, 10 make 4 × 3.
      const cols = Math.ceil(Math.sqrt(bytes.length));
      const grid = await composeGrid({
        images: bytes,
        cols,
        rows: Math.ceil(bytes.length / cols),
        colLabels: [],
        rowLabels: [],
        skipEmpty: true,
      });
      await this.saveGrid(click.profileId, click.workflow, click.seed, grid, {
        kind: "batch",
        title: `Batch of ${bytes.length}`,
        groupId: click.id,
      });
    }
  }

  private async onFinished(job: Job): Promise<void> {
    const click = this.clicks.get(job.id);
    if (click) return this.onClickFinished(click, job);
    const g = job.group ? this.groups.get(job.group.id) : undefined;
    if (!g || !job.group) return;
    g.done.set(job.group.index, job);
    try {
      if (g.script.kind === "thumbs" && job.state === "done") await this.saveThumb(g, job);
      if (g.done.size < g.plan.cells.length) return;
      this.groups.delete(g.id);
      if (g.plan.grid) await this.makeGrid(g);
    } catch (error) {
      console.error("Script follow-up failed:", error);
      this.deps.publish({
        t: "error",
        error: {
          id: randomUUID(),
          at: Date.now(),
          source: "job",
          title: `${g.plan.title}: couldn't finish`,
          detail: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private async saveThumb(g: Group, job: Job): Promise<void> {
    const cell = g.plan.cells[job.group?.index ?? -1];
    const image = mainImage(job);
    if (!cell?.model || !image || !g.kind || g.script.kind !== "thumbs") return;
    const file = await this.deps.modelFile?.(g.kind, cell.model);
    if (!file) throw new Error(`${cell.model} isn't in the models folder anymore.`);
    const bytes = await this.imageBytes(image);
    if (!bytes) return;
    await saveModelThumbs(file, bytes, {
      replace: true,
      trashDir: path.join(this.deps.profiles.dir(g.profileId), "trash", "model-pictures"),
      pictures: await this.deps.pictures?.(g.profileId),
    });
    this.deps.onThumbs?.();
  }

  private async makeGrid(g: Group): Promise<void> {
    const images: Array<Uint8Array | null> = [];
    for (let i = 0; i < g.plan.cells.length; i++) {
      const job = g.done.get(i);
      const image = job?.state === "done" ? mainImage(job) : null;
      images.push(image ? await this.imageBytes(image) : null);
    }
    if (images.every((i) => i === null)) return;
    const grid = await composeGrid({
      images,
      cols: g.plan.cols,
      rows: g.plan.rows,
      colLabels: g.plan.colLabels,
      rowLabels: g.plan.rowLabels,
      captions: g.plan.captions,
      margin: g.plan.margin,
      title: g.plan.legend ? `${g.workflow.name} · ${g.plan.title} · seed ${g.seed}` : undefined,
    });
    await this.saveGrid(g.profileId, g.workflow, g.seed, grid, {
      kind: g.plan.kind,
      title: g.plan.title,
      groupId: g.id,
    });
  }

  /** Where a grid goes without the output saver (tests): the old layout. */
  private async legacyGridTarget(
    profileId: string,
    workflow: Pick<WorkflowManifest, "id" | "name">,
    kind: string,
  ): Promise<{ file: string; subfolder: string | null }> {
    const now = new Date();
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const profile = await this.deps.profiles.find(profileId);
    const outputs = profile ? mainFolder(profile, "outputs").trim() : "";
    const subfolder = `${workflowFolder(workflow.name, workflow.id)}/grids/${day}`;
    const dir = outputs
      ? path.join(outputs, ...subfolder.split("/"))
      : path.join(this.deps.profiles.dir(profileId), "grids", day);
    const file = await freePath(path.join(dir, `${kind}-${stamp}.png`));
    return { file, subfolder: outputs ? subfolder : null };
  }

  /** Save a grid (format and place from Settings → Saving) and show it as a finished job. */
  private async saveGrid(
    profileId: string,
    workflow: Pick<WorkflowManifest, "id" | "name">,
    seed: number | null,
    grid: GridOut,
    info: { kind: string; title: string; groupId: string },
  ): Promise<void> {
    const now = new Date();
    const outputs = this.deps.outputs;
    const opts = outputs ? (await outputs.saving(profileId)).grids : null;
    const format = opts?.format ?? "png";
    const data =
      format === "png" ? grid.png : await encodeImage(grid.png, format, opts?.quality ?? 90);
    const vars = {
      ...timeVars(now),
      workflow: workflowFolder(workflow.name, workflow.id),
      seed,
      kind: info.kind,
      width: grid.width,
      height: grid.height,
    };
    const { file, subfolder } = outputs
      ? await outputs.gridTarget(profileId, vars, format)
      : await this.legacyGridTarget(profileId, workflow, info.kind);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileIfAbsent(file, data);
    if (subfolder !== null)
      void this.deps
        .ingest?.({ filename: path.basename(file), subfolder, type: "output" })
        .catch(() => undefined);

    const id = randomUUID();
    this.grids.set(id, file);
    if (this.grids.size > KEEP_GRIDS) {
      const oldest = this.grids.keys().next().value;
      if (oldest) this.grids.delete(oldest);
    }
    const at = now.toISOString();
    this.deps.queue.addFinished({
      id,
      seq: 0,
      workflowId: workflow.id,
      workflowName: workflow.name,
      state: "done",
      seed,
      width: grid.width,
      height: grid.height,
      segments: [],
      createdAt: at,
      startedAt: at,
      finishedAt: at,
      progress: { value: 1, max: 1, node: null, overall: 1, segment: 0, rate: null },
      images: [],
      texts: [],
      error: null,
      promptId: null,
      group: {
        id: info.groupId,
        kind: "grid",
        title: info.title,
        index: 0,
        total: 1,
        label: info.title,
      },
      file: { url: `/api/scripts/grids/${id}`, path: file, width: grid.width, height: grid.height },
      timings: [],
    });
  }
}
