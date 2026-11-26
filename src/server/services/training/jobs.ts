/**
 * Training jobs on disk (ADR-0023 §3): one folder per job in the open profile's training
 * folders, named after the job.
 *
 *   <training folder>/<name>/job.json   the job's settings and last run (TrainingJobFile)
 *                           logs/       log.txt, loss_log.db, control.db, config.json
 *                           output/     ai-toolkit's save root: the LoRAs, samples/
 *                           dataset/    <part>_<repeats>/ folders of images + .txt captions
 *
 * A "_" folder is never a job (the datasets library is _datasets/). When two training folders
 * hold a job of the same name, the higher folder wins, like models. The training folders are
 * the user's: this only reads them, makes new job folders and rewrites job.json.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { folderIdFrom, mainFolder } from "../../../shared/profile.ts";
import { salvage } from "../../../shared/salvage.ts";
import {
  type BaseModel,
  type BaseModelPick,
  type CreateJobBody,
  CreateJobBody as CreateJobSchema,
  type JobPart,
  parsePartFolder,
  partFolderName,
  TrainingJobFile,
  TrainingPreset,
} from "../../../shared/training.ts";
import { exists, freePath, movePath, resolveInside, writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import type { ProfileService } from "../profiles.ts";

const IMAGE = /\.(png|jpe?g|webp)$/i;

/** Where a job is: its folder, the training folder it's in and that folder's profile. */
export interface JobRef {
  name: string;
  dir: string;
  folderId: string;
  profileId: string;
}

export class TrainingJobs {
  private readonly profiles: ProfileService;
  private readonly presetsDir: string;
  private presetCache: TrainingPreset[] | null = null;

  constructor(opts: { profiles: ProfileService; presetsDir: string }) {
    this.profiles = opts.profiles;
    this.presetsDir = opts.presetsDir;
  }

  /** The open profile's training folders, the main one first. */
  async folders(): Promise<Array<{ id: string; name: string; path: string }>> {
    const id = this.profiles.active;
    if (!id) return [];
    return (await this.profiles.get(id)).folders.training;
  }

  /** Where a training folder would go: beside the main outputs folder, else in the profile. */
  async suggestedFolder(): Promise<string> {
    const id = this.profiles.active;
    if (!id) return "";
    const outputs = mainFolder(await this.profiles.get(id), "outputs");
    return outputs
      ? path.join(path.dirname(path.resolve(outputs)), "Training")
      : path.join(this.profiles.dir(id), "training");
  }

  /** Add the suggested folder as the profile's training folder (and make it). */
  async useSuggestedFolder(): Promise<void> {
    const id = this.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    const folder = await this.suggestedFolder();
    await fs.mkdir(folder, { recursive: true });
    await this.profiles.updateFolders(id, "training", (current) =>
      current.some((f) => path.resolve(f.path) === path.resolve(folder))
        ? current
        : [
            ...current,
            {
              id: folderIdFrom(
                "training",
                current.map((f) => f.id),
                "training",
              ),
              name: "Training",
              path: folder,
            },
          ],
    );
  }

  async presets(): Promise<TrainingPreset[]> {
    if (this.presetCache) return this.presetCache;
    const dir = path.join(this.presetsDir, "training", "models");
    const out: TrainingPreset[] = [];
    for (const file of (await fs.readdir(dir).catch(() => [])).sort()) {
      if (!file.endsWith(".json")) continue;
      const raw = JSON.parse(await fs.readFile(path.join(dir, file), "utf8"));
      out.push(TrainingPreset.parse(raw));
    }
    this.presetCache = out;
    return out;
  }

  async preset(id: string): Promise<TrainingPreset> {
    const p = (await this.presets()).find((x) => x.id === id);
    if (!p) throw new HttpError(400, `There's no "${id}" training preset.`, "preset");
    return p;
  }

  /** Every job in the open profile's training folders. */
  async list(): Promise<JobRef[]> {
    const profileId = this.profiles.active ?? "";
    const seen = new Set<string>();
    const out: JobRef[] = [];
    for (const folder of await this.folders()) {
      const entries = await fs.readdir(folder.path, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const key = e.name.toLowerCase();
        if (!e.isDirectory() || e.name.startsWith("_") || seen.has(key)) continue;
        const dir = path.join(folder.path, e.name);
        if (!(await exists(path.join(dir, "job.json")))) continue;
        seen.add(key);
        out.push({ name: e.name, dir, folderId: folder.id, profileId });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  async find(name: string): Promise<JobRef> {
    const job = (await this.list()).find((j) => j.name.toLowerCase() === name.toLowerCase());
    if (!job) throw new HttpError(404, `There's no training job "${name}".`, "no_job");
    return job;
  }

  async read(dir: string): Promise<TrainingJobFile> {
    const text = await fs.readFile(path.join(dir, "job.json"), "utf8");
    try {
      const { data, fixed } = salvage(TrainingJobFile, JSON.parse(text));
      if (!fixed.includes("*")) return data;
    } catch {
      // Not JSON, or nothing in it to keep (salvage throws when required fields are gone).
    }
    throw new HttpError(
      422,
      `${path.basename(dir)}/job.json can't be read. Fix it, or make the job again.`,
      "bad_job",
    );
  }

  /** Read-modify-write job.json. */
  async patch(dir: string, patch: Partial<TrainingJobFile>): Promise<TrainingJobFile> {
    const next = TrainingJobFile.parse({ ...(await this.read(dir)), ...patch });
    await writeJsonAtomic(path.join(dir, "job.json"), next);
    return next;
  }

  /** The job's dataset/ folders, with their repeats (from the name) and image counts. */
  async parts(dir: string): Promise<JobPart[]> {
    const root = path.join(dir, "dataset");
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const out: JobPart[] = [];
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith("_") || e.name.startsWith(".")) continue;
      const files = await fs.readdir(path.join(root, e.name)).catch(() => [] as string[]);
      const names = new Set(files.map((f) => f.toLowerCase()));
      const images = files.filter((f) => IMAGE.test(f));
      const captioned = images.filter((f) =>
        names.has(`${f.replace(/\.[^.]+$/, "")}.txt`.toLowerCase()),
      ).length;
      out.push({ folder: e.name, ...parsePartFolder(e.name), images: images.length, captioned });
    }
    return out.sort((a, b) => a.folder.localeCompare(b.folder));
  }

  /** A picked local model's file in the profile's models folders, as a path job.json keeps. */
  private async resolveBase(pick: BaseModelPick): Promise<BaseModel> {
    if (pick.kind === "hf") return pick;
    const id = this.profiles.active;
    const folder = id
      ? (await this.profiles.get(id)).folders.models.find((f) => f.id === pick.root)
      : undefined;
    if (!folder) throw new HttpError(400, "That models folder isn't in this profile.", "base");
    const file = resolveInside(folder.path, pick.id);
    if (!(await exists(file)))
      throw new HttpError(400, `The base model isn't there any more: ${pick.id}`, "base");
    return { kind: "local", path: file };
  }

  /**
   * Make a job folder with its logs/, output/ and dataset part folders. A clone copies its
   * source's dataset/ folders instead (only those: not its LoRAs, logs or samples).
   */
  async create(input: CreateJobBody): Promise<JobRef> {
    const body = CreateJobSchema.parse(input);
    const [main] = await this.folders();
    if (!main)
      throw new HttpError(409, "Add a training folder first (Settings → Folders).", "no_folder");
    if ((await this.list()).some((j) => j.name.toLowerCase() === body.name))
      throw new HttpError(409, `There's already a job named "${body.name}".`, "exists");
    const preset = await this.preset(body.preset);
    const source = body.cloneOf ? await this.find(body.cloneOf) : null;
    const baseModel = body.baseModel
      ? await this.resolveBase(body.baseModel)
      : source
        ? (await this.read(source.dir)).baseModel
        : null;
    if (!baseModel) throw new HttpError(400, "Pick a base model.", "base");
    if (!preset.sources.includes(baseModel.kind))
      throw new HttpError(
        400,
        `${preset.label} can't train from that kind of base model.`,
        "source",
      );
    const dir = path.join(main.path, body.name);
    if (await exists(dir))
      throw new HttpError(409, `${main.name} already has a "${body.name}" folder.`, "exists");
    const job = TrainingJobFile.parse({
      preset: preset.id,
      baseModel,
      triggerWord: body.triggerWord,
      settings: { ...preset.defaults, ...body.settings },
      createdAt: new Date().toISOString(),
    });
    for (const sub of ["logs", "output"]) await fs.mkdir(path.join(dir, sub), { recursive: true });
    if (source && (await exists(path.join(source.dir, "dataset"))))
      await fs.cp(path.join(source.dir, "dataset"), path.join(dir, "dataset"), {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
    await fs.mkdir(path.join(dir, "dataset"), { recursive: true });
    if (!source)
      for (const p of body.parts)
        await fs.mkdir(path.join(dir, "dataset", partFolderName(p.name, p.repeats)), {
          recursive: true,
        });
    await writeJsonAtomic(path.join(dir, "job.json"), job);
    return { name: body.name, dir, folderId: main.id, profileId: this.profiles.active ?? "" };
  }

  /** Move a job's whole folder to its profile's trash (the caller makes sure it isn't running). */
  async trash(ref: JobRef): Promise<void> {
    const target = await freePath(
      path.join(this.profiles.dir(ref.profileId), "trash", "training", ref.name),
    );
    await movePath(ref.dir, target);
  }
}
