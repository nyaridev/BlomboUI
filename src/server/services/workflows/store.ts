/**
 * Workflow packages on disk (ADR-0003): data/profiles/<profile>/workflows/<id>/ with
 * workflow.json (manifest), prompt.json (API graph) and graph.json (UI graph, optional).
 *
 * Value edits arrive on every slider move, so they're merged in memory and written after a
 * short quiet period (and on flush: profile switch, shutdown). Reads see the pending version.
 * Deleting moves the folder to the profile's trash. thumb.webp is the workflow's preview picture
 * (cards, the header button, .blombo bundles); replacing or clearing it moves the old one to the
 * trash too.
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { slugifyProfileName } from "../../../shared/profile.ts";
import { ApiPrompt } from "../../../shared/workflow/graph.ts";
import {
  type PatchValuesBody,
  type UpdateWorkflowBody,
  WorkflowManifest,
  type WorkflowSummary,
} from "../../../shared/workflow/manifest.ts";
import {
  exists,
  movePath,
  writeFileAtomic,
  writeJsonAtomic,
  writesSettled,
} from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import type { ProfileService } from "../profiles.ts";

const WRITE_DELAY_MS = 400;
/** The preview keeps its shape and fits in this many pixels. */
const THUMB_MAX = 768;

// No file cache: on Windows it would keep files open (see lib/thumbs.ts).
sharp.cache(false);

export type NewWorkflow = Omit<
  WorkflowManifest,
  "format" | "id" | "createdAt" | "updatedAt" | "packs" | "category"
> & {
  packs?: WorkflowManifest["packs"];
  category?: WorkflowManifest["category"];
  prompt: ApiPrompt;
  graph: unknown | null;
  /** thumb.webp bytes (a .blombo bundle's). */
  thumb?: Uint8Array | null;
};

/** What a graph saved from ComfyUI replaces (services/workflows/resync.ts made the rest). */
export interface GraphUpdate {
  prompt: ApiPrompt;
  graph: unknown;
  bindings: WorkflowManifest["bindings"];
  values: WorkflowManifest["values"];
  kind: WorkflowManifest["kind"];
}

interface Pending {
  file: string;
  manifest: WorkflowManifest;
  timer: ReturnType<typeof setTimeout>;
}

export class WorkflowService {
  private readonly profiles: ProfileService;
  private readonly pending = new Map<string, Pending>();

  constructor(profiles: ProfileService) {
    this.profiles = profiles;
  }

  root(profileId?: string): string {
    const id = profileId ?? this.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return path.join(this.profiles.dir(id), "workflows");
  }

  private dir(id: string, profileId?: string): string {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
      throw new HttpError(400, "Invalid workflow id.", "bad_id");
    return path.join(this.root(profileId), id);
  }

  private manifestFile(id: string, profileId?: string): string {
    return path.join(this.dir(id, profileId), "workflow.json");
  }

  async list(profileId?: string): Promise<WorkflowSummary[]> {
    const root = this.root(profileId);
    let names: string[] = [];
    try {
      names = (await fs.readdir(root, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return [];
    }
    const out: WorkflowSummary[] = [];
    const owner = profileId ?? this.profiles.active;
    for (const name of names) {
      try {
        const m = await this.get(name, profileId);
        const stamp = await fs
          .stat(path.join(this.dir(m.id, profileId), "thumb.webp"))
          .then((s) => Math.round(s.mtimeMs).toString(36))
          .catch(() => null);
        out.push({
          id: m.id,
          name: m.name,
          kind: m.kind,
          family: m.family,
          category: m.category,
          tags: m.tags,
          parentId: m.parentId,
          preset: m.preset,
          updatedAt: m.updatedAt,
          // The profile is in the version: two profiles' "sdxl" mustn't share a cached picture.
          thumb: stamp ? `/api/workflows/${m.id}/thumb?v=${owner}-${stamp}` : null,
        });
      } catch {
        // A folder without a readable manifest isn't a workflow; skip it.
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(id: string, profileId?: string): Promise<WorkflowManifest> {
    const file = this.manifestFile(id, profileId);
    const pending = this.pending.get(file);
    if (pending) return pending.manifest;
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch {
      throw new HttpError(404, `Workflow "${id}" was not found.`, "workflow_missing");
    }
    return WorkflowManifest.parse(JSON.parse(text));
  }

  async prompt(id: string, profileId?: string): Promise<ApiPrompt> {
    const file = path.join(this.dir(id, profileId), "prompt.json");
    try {
      return ApiPrompt.parse(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      throw new HttpError(
        500,
        `Workflow "${id}" has no readable prompt.json. Re-import it.`,
        "bad_prompt",
      );
    }
  }

  async graph(id: string, profileId?: string): Promise<unknown | null> {
    try {
      return JSON.parse(
        await fs.readFile(path.join(this.dir(id, profileId), "graph.json"), "utf8"),
      );
    } catch {
      return null;
    }
  }

  /** thumb.webp of a package, or null. */
  async thumb(id: string, profileId?: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await fs.readFile(path.join(this.dir(id, profileId), "thumb.webp")));
    } catch {
      return null;
    }
  }

  /** Where the preview lives (served by the route), checked to exist. */
  async thumbFile(id: string): Promise<string> {
    const file = path.join(this.dir(id), "thumb.webp");
    if (!(await exists(file)))
      throw new HttpError(404, "This workflow has no preview.", "thumb_missing");
    return file;
  }

  /**
   * Make an image the workflow's preview: WebP, its own shape, at most THUMB_MAX px. The image is
   * read before anything moves, so one that can't be read leaves the old preview in place.
   */
  async setThumb(id: string, image: Uint8Array): Promise<void> {
    await this.get(id);
    let webp: Buffer;
    try {
      webp = await sharp(Buffer.from(image), { failOn: "none" })
        .rotate()
        .resize({ width: THUMB_MAX, height: THUMB_MAX, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 86 })
        .toBuffer();
    } catch {
      throw new HttpError(400, "That file isn't an image. Pick a PNG, JPEG or WebP.", "bad_image");
    }
    await this.trashThumb(id);
    await writeFileAtomic(path.join(this.dir(id), "thumb.webp"), webp);
  }

  /** Clear the preview (it moves to the profile's trash). */
  async removeThumb(id: string): Promise<void> {
    await this.get(id);
    await this.trashThumb(id);
  }

  private async trashThumb(id: string): Promise<void> {
    const file = path.join(this.dir(id), "thumb.webp");
    if (!(await exists(file))) return;
    await writesSettled(file);
    await movePath(
      file,
      path.join(this.root(), "..", "trash", "workflows", `${id}-preview-${Date.now()}.webp`),
    );
  }

  /** A free id based on a name ("Night Portrait" → "night-portrait", "night-portrait-2"…). */
  async uniqueId(name: string, profileId?: string): Promise<string> {
    const base = slugifyProfileName(name).replace(/^-+/, "") || "workflow";
    let id = base;
    for (let n = 2; await exists(this.dir(id, profileId)); n++) id = `${base}-${n}`;
    return id;
  }

  /**
   * Claim a free id by making its folder: two creates with the same name at once (two imports,
   * two "Send to Blombo") get different ids instead of writing into one folder.
   */
  private async reserveId(name: string, profileId?: string): Promise<string> {
    const base = slugifyProfileName(name).replace(/^-+/, "") || "workflow";
    await fs.mkdir(path.dirname(this.dir(base, profileId)), { recursive: true });
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      try {
        await fs.mkdir(this.dir(id, profileId));
        return id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  }

  async create(input: NewWorkflow, profileId?: string, idHint?: string): Promise<WorkflowManifest> {
    const { prompt, graph, thumb, ...rest } = input;
    const now = new Date().toISOString();
    const id = await this.reserveId(idHint ?? input.name, profileId);
    const manifest = WorkflowManifest.parse({
      ...rest,
      format: "blombo.workflow/1",
      id,
      createdAt: now,
      updatedAt: now,
    });
    const dir = this.dir(id, profileId);
    await writeJsonAtomic(path.join(dir, "prompt.json"), prompt);
    if (graph) await writeJsonAtomic(path.join(dir, "graph.json"), graph);
    if (thumb) await writeFileAtomic(path.join(dir, "thumb.webp"), thumb);
    await writeJsonAtomic(path.join(dir, "workflow.json"), manifest);
    return manifest;
  }

  /**
   * Replace the graphs of a workflow (Save to Blombo). The previous version is copied to the
   * profile's trash first, so a save that went wrong can be undone by hand.
   */
  async replaceGraphs(id: string, update: GraphUpdate): Promise<WorkflowManifest> {
    const current = await this.get(id);
    const dir = this.dir(id);
    const backup = path.join(
      this.root(),
      "..",
      "trash",
      "workflows",
      `${id}-before-edit-${Date.now()}`,
    );
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await this.flush();
    await fs.cp(dir, backup, { recursive: true });
    const next = WorkflowManifest.parse({
      ...current,
      kind: update.kind,
      bindings: update.bindings,
      values: update.values,
      updatedAt: new Date().toISOString(),
    });
    await writeJsonAtomic(path.join(dir, "prompt.json"), update.prompt);
    await writeJsonAtomic(path.join(dir, "graph.json"), update.graph);
    await this.writeNow(this.manifestFile(id), next);
    return next;
  }

  /** Merge values (debounced write). Unknown binding ids are kept: a re-sync may bring them back. */
  async patchValues(id: string, body: PatchValuesBody): Promise<WorkflowManifest> {
    const current = await this.get(id);
    const next: WorkflowManifest = {
      ...current,
      values: { ...current.values, ...body.values },
      run: { ...current.run, ...body.run },
      // A stage's settings are replaced whole (the client always sends the full object).
      stages: { ...current.stages, ...body.stages },
      updatedAt: new Date().toISOString(),
    };
    this.schedule(this.manifestFile(id), next);
    return next;
  }

  async update(id: string, body: UpdateWorkflowBody): Promise<WorkflowManifest> {
    const current = await this.get(id);
    const next = WorkflowManifest.parse({
      ...current,
      ...(body.name ? { name: body.name } : {}),
      ...(body.tags ? { tags: body.tags } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      // Filing it in a category isn't an edit: "edited 3h ago" stays.
      updatedAt: body.name || body.tags ? new Date().toISOString() : current.updatedAt,
    });
    await this.writeNow(this.manifestFile(id), next);
    return next;
  }

  async duplicate(id: string, name?: string): Promise<WorkflowManifest> {
    const source = await this.get(id);
    const copyName = name ?? `${source.name} copy`;
    return this.create(
      {
        ...source,
        name: copyName.slice(0, 80),
        parentId: source.id,
        preset: null,
        prompt: await this.prompt(id),
        graph: await this.graph(id),
        thumb: await this.thumb(id),
      },
      undefined,
      copyName,
    );
  }

  /** Move to data/profiles/<profile>/trash/workflows/ so it can be restored by hand. */
  async remove(id: string): Promise<void> {
    const dir = this.dir(id);
    if (!(await exists(dir)))
      throw new HttpError(404, `Workflow "${id}" was not found.`, "workflow_missing");
    const file = this.manifestFile(id);
    const pending = this.pending.get(file);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(file);
    }
    // A save that's already writing would recreate the folder after the move: let it finish.
    for (const name of ["workflow.json", "prompt.json", "graph.json", "thumb.webp"])
      await writesSettled(path.join(dir, name));
    const trash = path.join(this.root(), "..", "trash", "workflows", `${id}-${Date.now()}`);
    await movePath(dir, trash);
  }

  /** Put a workflow back from the profile's trash (Settings → Trash) under its id. Returns its name. */
  async untrash(dir: string): Promise<string> {
    let manifest: WorkflowManifest;
    try {
      manifest = WorkflowManifest.parse(
        JSON.parse(await fs.readFile(path.join(dir, "workflow.json"), "utf8")),
      );
    } catch {
      throw new HttpError(
        409,
        "That workflow's files can't be read, so it can't be put back. Open its folder to look.",
        "bad_workflow",
      );
    }
    const target = this.dir(manifest.id);
    if (await exists(target))
      throw new HttpError(
        409,
        `There's already a workflow with the id "${manifest.id}". Delete it, then put this one back.`,
        "exists",
      );
    await movePath(dir, target);
    return manifest.name;
  }

  /** Write every pending manifest now. */
  async flush(): Promise<void> {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) clearTimeout(p.timer);
    await Promise.all(all.map((p) => writeJsonAtomic(p.file, p.manifest)));
  }

  private schedule(file: string, manifest: WorkflowManifest): void {
    const prev = this.pending.get(file);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      const p = this.pending.get(file);
      if (p?.timer !== timer) return;
      // Reads keep getting this version until it's on disk (the file is the old one until the
      // write's rename), unless a newer one was scheduled meanwhile.
      void writeJsonAtomic(file, p.manifest)
        .catch((error) => console.error(`Could not save ${file}:`, error))
        .finally(() => {
          if (this.pending.get(file) === p) this.pending.delete(file);
        });
    }, WRITE_DELAY_MS);
    this.pending.set(file, { file, manifest, timer });
  }

  private async writeNow(file: string, manifest: WorkflowManifest): Promise<void> {
    const prev = this.pending.get(file);
    if (prev) clearTimeout(prev.timer);
    this.pending.delete(file);
    await writeJsonAtomic(file, manifest);
  }
}
