/**
 * Training jobs on disk (ADR-0024 §3): one folder per job in the open profile's training
 * folders, named after the job.
 *
 *   <training folder>/<name>/job.json   the job's settings and last run (TrainingJobFile)
 *                           logs/       log.txt, config.json (OneTrainer's), control.json,
 *                                       status.json (the launcher's)
 *                           output/     OneTrainer's workspace: save/ (every LoRA saved),
 *                                       backup/ (what Continue loads), samples/, tensorboard/
 *                                       (the curves), config/, and the final <name>.safetensors
 *                           cache/      OneTrainer's latent and text caches
 *                           dataset/    <part>_<repeats>/ folders of images + .txt captions
 *
 * A "_" folder is never a job (the datasets library is _datasets/, `datasets`). When two
 * training folders hold a job of the same name, the higher folder wins, like models. The
 * training folders are the user's: this reads them, makes new job folders, rewrites job.json
 * and moves a deleted job to the profile's trash. Save to LoRAs adds files to the models
 * folder's loras/trained/<job>/, never replacing one.
 *
 * A part made from a library dataset waits in job.json (`datasets`) and is copied into its
 * `dataset/<part>_<repeats>/` on the job's first start (`copyIn`); until then `parts` lists it
 * with the library's counts, so Start, the epochs and the empty check see it.
 */
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { GLOBAL_ROOT, type SharedModel } from "../../../shared/global.ts";
import { folderIdFrom, mainFolder } from "../../../shared/profile.ts";
import { salvage } from "../../../shared/salvage.ts";
import {
  type AddJobPartBody,
  type BaseModel,
  type BaseModelPick,
  type CreateJobBody,
  CreateJobBody as CreateJobSchema,
  DATASET_THUMB,
  DatasetSettings,
  DEFAULT_CONCEPT,
  type JobModelBody,
  JobModelBody as JobModelSchema,
  JobName,
  type JobPart,
  type JobSettings,
  type LocalFilePick,
  MODEL_ROLES,
  type ModelRole,
  PART_PREVIEWS,
  parsePartFolder,
  partFolderName,
  pickTier,
  presetForJob,
  type ReplaceJobPartBody,
  SAMPLE_THUMB,
  SHAPE_SETTINGS,
  sameSetting,
  savedLoraFile,
  smallForTraining,
  TRAINED_LORAS,
  TRAINER_ROOT,
  type TrainingCheckpoint,
  TrainingConcept,
  TrainingJobFile,
  TrainingPreset,
  type TrainingResults,
  type TrainingSample,
} from "../../../shared/training.ts";
import {
  commitPart,
  exists,
  freePath,
  movePath,
  openPartFile,
  removePart,
  resolveInside,
  writeFileIfAbsent,
  writeJsonAtomic,
} from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import { ThumbCache } from "../../lib/thumbs.ts";
import type { ProfileService } from "../profiles.ts";
import { finalLora, startSettings } from "./config.ts";
import { countImages, imageName, readDatasetSettings, TrainingDatasets } from "./datasets.ts";
import { trainerModelsDir } from "./onetrainer.ts";
import { SettingsPresets } from "./settingspresets.ts";

/** OneTrainer's time stamps in file names (modules/util/time_util.py). */
const STAMP = String.raw`\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}`;

/** A sample's folder in output/samples/: `<index> - <prompt>` (not the EMA run's " - no-ema"). */
const SAMPLE_DIR = /^(\d+) - (?!.* - no-ema$)[^\\/]*$/;

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

/** A sample in its folder: `<job>-<time>-training-sample-<step>-<epoch>-<epoch step>.<ext>`. */
function samplePattern(name: string): RegExp {
  return new RegExp(
    `^${escapeRegex(name)}-(${STAMP})-training-sample-(\\d+)-(\\d+)-(\\d+)\\.(?:jpe?g|png)$`,
    "i",
  );
}

/** A LoRA in output/save/: `<job>-<time>-save-<step>-<epoch>-<epoch step>.safetensors`. */
function savePattern(name: string): RegExp {
  return new RegExp(
    `^${escapeRegex(name)}-(${STAMP})-save-(\\d+)-(\\d+)-(\\d+)\\.safetensors$`,
    "i",
  );
}

/** One of the job's LoRAs by its `file` (its path in output/), or null when it isn't one. */
function loraOf(
  name: string,
  file: string,
): { step: number; epoch: number; epochStep: number } | null | "final" {
  if (file === finalLora(name)) return "final";
  const [dir, base, more] = file.split("/");
  const m = dir === "save" && base && more === undefined ? savePattern(name).exec(base) : null;
  return m ? { step: Number(m[2]), epoch: Number(m[3]), epochStep: Number(m[4]) } : null;
}

/**
 * The name a job's LoRA has in the LoRAs if it was saved: the one job.json kept for it, else its
 * own, unless another of the job's files was saved under that name (a file name of `[name]` gives
 * a step's file the final one's); then it isn't saved (null).
 */
function keptName(job: TrainingJobFile, file: string): string | null {
  const own = path.basename(file);
  return job.savedLoras[file] ?? (Object.values(job.savedLoras).includes(own) ? null : own);
}

/** Where a job is: its folder, the training folder it's in and that folder's profile. */
export interface JobRef {
  name: string;
  dir: string;
  folderId: string;
  profileId: string;
}

/** A model's Hugging Face repo as a base model, with the repo's own text encoder and VAE. */
const hfBase = (repo: string): BaseModel => ({ kind: "hf", repo, textEncoder: null, vae: null });

/** Character and concept LoRAs need a trigger word. */
function triggerProblem(concept: TrainingConcept, triggerWord: string): void {
  if (concept.triggerRequired && !triggerWord)
    throw new HttpError(
      400,
      `${concept.label} LoRAs need a trigger word: the word that calls one up in a prompt.`,
      "trigger",
    );
}

export class TrainingJobs {
  private readonly profiles: ProfileService;
  private readonly presetsDir: string;
  private readonly runtimeDir: string;
  private readonly onLorasCopied: () => void;
  private readonly shared: () => Promise<SharedModel[]>;
  private presetCache: TrainingPreset[] | null = null;
  private conceptCache: TrainingConcept[] | null = null;
  private readonly thumbs = new Map<string, ThumbCache>();
  /** The dataset library in the training folders' _datasets/. */
  readonly datasets: TrainingDatasets;
  /** Training settings saved by name (training-presets.json). */
  readonly settingsPresets: SettingsPresets;

  constructor(opts: {
    profiles: ProfileService;
    presetsDir: string;
    runtimeDir: string;
    /** A LoRA landed in the models folder: the model list reads it again. */
    onLorasCopied?: () => void;
    /** Models shared from other profiles (ADR-0026): a pick with root `_global` is one. */
    shared?: () => Promise<SharedModel[]>;
  }) {
    this.shared = opts.shared ?? (async () => []);
    this.profiles = opts.profiles;
    this.presetsDir = opts.presetsDir;
    this.runtimeDir = opts.runtimeDir;
    this.onLorasCopied = opts.onLorasCopied ?? (() => {});
    this.datasets = new TrainingDatasets({ profiles: opts.profiles, runtimeDir: opts.runtimeDir });
    this.settingsPresets = new SettingsPresets(opts.profiles);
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
    this.presetCache = out.sort((a, b) => a.order - b.order);
    return out;
  }

  async preset(id: string): Promise<TrainingPreset> {
    const p = (await this.presets()).find((x) => x.id === id);
    if (!p) throw new HttpError(400, `There's no "${id}" training preset.`, "preset");
    return p;
  }

  private optimizerCache: Record<string, Record<string, unknown>> | null = null;

  /** OneTrainer's defaults per optimizer (presets/training/optimizers.json, ADR-0024 §4). */
  async optimizers(): Promise<Record<string, Record<string, unknown>>> {
    if (this.optimizerCache) return this.optimizerCache;
    const file = path.join(this.presetsDir, "training", "optimizers.json");
    this.optimizerCache = JSON.parse(await fs.readFile(file, "utf8")).optimizers ?? {};
    return this.optimizerCache ?? {};
  }

  async concepts(): Promise<TrainingConcept[]> {
    if (this.conceptCache) return this.conceptCache;
    const file = path.join(this.presetsDir, "training", "concepts.json");
    this.conceptCache = TrainingConcept.array().parse(JSON.parse(await fs.readFile(file, "utf8")));
    return this.conceptCache;
  }

  async concept(id: string): Promise<TrainingConcept> {
    const c = (await this.concepts()).find((x) => x.id === id);
    if (!c) throw new HttpError(400, `There's no "${id}" training concept.`, "concept");
    return c;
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

  /**
   * The job's dataset/ folders, with their repeats (from the name) and image counts, and the
   * library datasets still to copy in (with the library's counts).
   */
  async parts(dir: string): Promise<JobPart[]> {
    const root = path.join(dir, "dataset");
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const job = await this.read(dir).catch(() => null);
    const own = job?.partSettings ?? {};
    const defaults = DatasetSettings.parse({});
    const jobPath = encodeURIComponent(path.basename(dir));
    const ownPreviews = (folder: string, files: string[]) =>
      files
        .slice(0, PART_PREVIEWS)
        .map(
          (f) =>
            `/api/training/jobs/${jobPath}/parts/${encodeURIComponent(folder)}/images/${encodeURIComponent(f)}?size=${DATASET_THUMB}`,
        );
    const out: JobPart[] = [];
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith("_") || e.name.startsWith(".")) continue;
      const { images, captioned } = await countImages(path.join(root, e.name));
      const { name, repeats } = parsePartFolder(e.name);
      // Copied in before bases were kept: its own copy, so nothing shows as changed.
      const base = job?.partBases[name] ?? { ...(own[name] ?? defaults), repeats };
      out.push({
        folder: e.name,
        name,
        repeats,
        images: images.length,
        captioned,
        dataset: null,
        // Repeats are the folder's, whatever the copy says.
        settings: { ...(own[name] ?? defaults), repeats },
        own: name in own,
        base,
        previews: ownPreviews(e.name, images),
      });
    }
    for (const row of job?.datasets ?? []) {
      const found = await this.datasets.find(row.dataset).catch(() => null);
      const lib = found ? await countImages(found.dir) : null;
      // Until it's copied in, a part trains as its dataset says, unless the job has its own.
      const base = found ? await readDatasetSettings(found.dir) : defaults;
      const settings = { ...(own[row.part] ?? base), repeats: row.repeats };
      const folder = partFolderName(row.part, row.repeats);
      // Images it leaves out as it's copied in don't count (only read when some can be).
      const minSize = settings.excludeSmall ? settings.trainingSize : null;
      const images =
        found && minSize
          ? (await this.datasets.detail(found)).images.filter((i) => !smallForTraining(i, minSize))
              .length
          : (lib?.images.length ?? 0);
      const captioned = lib?.captioned ?? 0;
      const previews = (lib?.images ?? [])
        .slice(0, PART_PREVIEWS)
        .map((f) => this.datasets.urls(row.dataset, f).thumb);
      // A folder of that name made by hand gets the dataset copied into it too.
      const had = out.find((p) => p.folder === folder);
      if (had)
        Object.assign(had, {
          images: had.images + images,
          captioned: had.captioned + captioned,
          dataset: row.dataset,
          settings,
          base,
          // The folder's own images first, the dataset's after them.
          previews: [...had.previews, ...previews].slice(0, PART_PREVIEWS),
        });
      else
        out.push({
          folder,
          name: row.part,
          repeats: row.repeats,
          images,
          captioned,
          dataset: row.dataset,
          settings,
          own: row.part in own,
          base,
          previews,
        });
    }
    return out.sort((a, b) => a.folder.localeCompare(b.folder));
  }

  /**
   * Copy the library datasets still waiting into the job's dataset/ (its first start), and their
   * settings into job.json unless the job has its own: from then on it trains with them as they were.
   */
  async copyIn(ref: JobRef): Promise<void> {
    const job = await this.read(ref.dir);
    if (!job.datasets.length) return;
    const partSettings = { ...job.partSettings };
    const partBases = { ...job.partBases };
    for (const row of job.datasets) {
      const lib = await this.datasets.find(row.dataset).catch(() => {
        throw new HttpError(
          409,
          `The dataset "${row.dataset}" isn't in the library any more. Put it back, or make the job again.`,
          "no_dataset",
        );
      });
      const folder = partFolderName(row.part, row.repeats);
      // The job's own settings win; their minimum size decides what's left out. The dataset's
      // are kept beside them, for the job's resets.
      const base = await readDatasetSettings(lib.dir);
      partBases[row.part] = base;
      partSettings[row.part] ??= base;
      const settings = partSettings[row.part] as DatasetSettings;
      await this.datasets.copyInto(
        lib,
        path.join(ref.dir, "dataset", folder),
        settings.excludeSmall ? settings.trainingSize : null,
        settings.defaultCaption,
      );
    }
    await this.patch(ref.dir, { datasets: [], partSettings, partBases });
  }

  /** Jobs that still wait to copy the dataset `name` in (their first start). */
  async usingDataset(name: string): Promise<JobRef[]> {
    const out: JobRef[] = [];
    for (const ref of await this.list()) {
      const job = await this.read(ref.dir).catch(() => null);
      if (job?.datasets.some((r) => r.dataset.toLowerCase() === name.toLowerCase())) out.push(ref);
    }
    return out;
  }

  /**
   * Rename a library dataset, and the rows of jobs still to copy it in: a part named after it
   * takes the new name too (with its settings), unless the job already has a part of that name.
   * Started jobs have their own copy and keep their part names.
   */
  async renameDataset(name: string, to: string): Promise<void> {
    const ref = await this.datasets.find(name);
    const users = await this.usingDataset(ref.name);
    await this.datasets.rename(ref, to);
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    for (const job of users) {
      const file = await this.read(job.dir);
      let partSettings = file.partSettings;
      const taken = new Set(file.datasets.map((r) => r.part.toLowerCase()));
      const datasets = file.datasets.map((row) => {
        if (!same(row.dataset, ref.name)) return row;
        const part = same(row.part, ref.name) && !taken.has(to.toLowerCase()) ? to : row.part;
        if (part !== row.part && row.part in partSettings) {
          const { [row.part]: mine, ...rest } = partSettings;
          partSettings = mine ? { ...rest, [part]: mine } : rest;
        }
        return { ...row, dataset: to, part };
      });
      await this.patch(job.dir, { datasets, partSettings });
    }
  }

  /**
   * The job's own settings for the part in `folder` (by its name, so they follow a rename). New
   * repeats rename its folder (`steve_10` → `steve_20`), or change the row still to copy in. The
   * caller makes sure the job isn't running or queued.
   */
  async setPartSettings(ref: JobRef, folder: string, settings: DatasetSettings): Promise<void> {
    const job = await this.read(ref.dir);
    const part = (await this.parts(ref.dir)).find((p) => p.folder === folder);
    if (!part)
      throw new HttpError(404, `The job has no dataset part "${folder}". Reload it.`, "no_part");
    if (settings.repeats !== part.repeats) {
      const to = partFolderName(part.name, settings.repeats);
      const root = path.join(ref.dir, "dataset");
      if (await exists(path.join(root, to)))
        throw new HttpError(
          409,
          `There's already a part "${to}" in this job. Pick other repeats.`,
          "part_taken",
        );
      if (await exists(path.join(root, folder)))
        await movePath(path.join(root, folder), path.join(root, to));
    }
    await this.patch(ref.dir, {
      datasets: job.datasets.map((row) =>
        partFolderName(row.part, row.repeats) === folder
          ? { ...row, repeats: settings.repeats }
          : row,
      ),
      partSettings: { ...job.partSettings, [part.name]: settings },
      // A part copied in before bases were kept: what it had before the job first changes it.
      ...(part.dataset === null && !(part.name in job.partBases)
        ? { partBases: { ...job.partBases, [part.name]: part.base } }
        : {}),
    });
  }

  /**
   * The job, refused once it's done: a done job keeps the settings and datasets it trained with
   * (clone it to train again).
   */
  async notDone(ref: JobRef): Promise<TrainingJobFile> {
    const job = await this.read(ref.dir);
    if (job.status === "done")
      throw new HttpError(
        409,
        "This job is done and stays as it trained. Clone it to train again with other settings or datasets.",
        "job_done",
      );
    return job;
  }

  /**
   * The job's training settings. A done job keeps the ones it trained with (clone it to train
   * again), and one that has trained keeps its LoRA's shape (`SHAPE_SETTINGS`): its checkpoints
   * resume only into the same network. The caller makes sure it isn't running or queued.
   */
  async setSettings(ref: JobRef, settings: JobSettings): Promise<void> {
    const job = await this.notDone(ref);
    if (job.startedAt && SHAPE_SETTINGS.some((k) => !sameSetting(settings[k], job.settings[k])))
      throw new HttpError(
        409,
        "The LoRA's shape (type, rank, alpha, layers, start LoRA) stays once it has trained. Clone the job to change it.",
        "shape_fixed",
      );
    await this.patch(ref.dir, { settings });
  }

  /**
   * What a job that hasn't trained trains: its model, GPU memory tier, type and base model. Another
   * model, tier or type replaces its settings with that preset's, keeping its samples; the trigger
   * word and datasets stay. Once it has trained, its checkpoints belong to the model, so it's
   * refused (clone it). The caller makes sure it isn't running or queued.
   */
  async setModel(ref: JobRef, input: JobModelBody): Promise<void> {
    const body = JobModelSchema.parse(input);
    const job = await this.notDone(ref);
    if (job.startedAt)
      throw new HttpError(
        409,
        "A job that has trained keeps its model. Clone it to train another.",
        "started",
      );
    const preset = await this.preset(body.preset);
    const concept = await this.concept(body.concept);
    triggerProblem(concept, job.triggerWord);
    const tier = body.tier
      ? (preset.tiers.find((t) => t.id === body.tier) ?? null)
      : pickTier(preset.tiers, null);
    if (body.tier && !tier)
      throw new HttpError(400, `${preset.label} has no "${body.tier}" memory setting.`, "tier");
    const same = preset.id === job.preset;
    const picked = body.baseModel ? await this.resolveBase(body.baseModel, preset) : null;
    const chosen =
      picked ??
      (same
        ? job.baseModel
        : preset.hfRepo && preset.sources.includes("hf")
          ? hfBase(preset.hfRepo)
          : null);
    if (!chosen) throw new HttpError(400, `Pick a base model for ${preset.label}.`, "base");
    if (!preset.sources.includes(chosen.kind))
      throw new HttpError(
        400,
        `${preset.label} can't train from that kind of base model.`,
        "source",
      );
    // Its text encoder and VAE are the job's own, whatever the base model is, where the loader
    // takes one: a pick on its own (null is the base model's), else the one picked with the base
    // model, else the job's (another model starts without).
    const own = async (role: "textEncoder" | "vae", what: string) => {
      const pick = body[role];
      if (!preset.pick[role] || pick === null) return null;
      if (pick) return this.modelFilePath(pick, what);
      return picked?.[role] ?? (same ? job.baseModel[role] : null);
    };
    const baseModel = {
      ...chosen,
      textEncoder: await own("textEncoder", "text encoder"),
      vae: await own("vae", "VAE"),
    };
    const swapped =
      !same || (tier?.id ?? null) !== job.tier || concept.id !== job.concept || !!body.settings;
    const settings = swapped
      ? presetForJob(body.settings ?? startSettings(preset, concept, {}, tier), job)
      : job.settings;
    await this.patch(ref.dir, {
      preset: preset.id,
      concept: concept.id,
      tier: tier?.id ?? null,
      baseModel,
      settings,
    });
  }

  /** The job's trigger word, for every dataset. The caller makes sure it isn't running or queued. */
  async setTrigger(ref: JobRef, triggerWord: string): Promise<void> {
    const job = await this.notDone(ref);
    const word = triggerWord.trim();
    triggerProblem(await this.concept(job.concept), word);
    await this.patch(ref.dir, { triggerWord: word });
  }

  /**
   * Add a library dataset as a part named after it, copied in on the job's next start (`copyIn`
   * runs on every start). A part of that name already in the job is refused: `parts` would merge
   * the dataset into its folder. The caller makes sure the job isn't running or queued.
   */
  async addPart(ref: JobRef, body: AddJobPartBody): Promise<void> {
    const lib = await this.datasets.find(body.dataset);
    const job = await this.read(ref.dir);
    const name = lib.name;
    if ((await this.parts(ref.dir)).some((p) => p.name.toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, `This job already trains "${name}".`, "part_taken");
    const repeats = body.repeats ?? (await readDatasetSettings(lib.dir)).repeats;
    await this.patch(ref.dir, {
      datasets: [...job.datasets, { dataset: name, part: name, repeats }],
    });
  }

  /**
   * Take a part out of the job: a dataset still to copy in leaves the list, the job's copy in
   * dataset/ moves to the profile's trash, and the job's own settings for it go (a dataset added
   * again takes its own). The caller makes sure the job isn't running or queued.
   */
  async removePart(ref: JobRef, folder: string): Promise<void> {
    const job = await this.read(ref.dir);
    const part = (await this.parts(ref.dir)).find((p) => p.folder === folder);
    if (!part)
      throw new HttpError(404, `The job has no dataset part "${folder}". Reload it.`, "no_part");
    const copy = path.join(ref.dir, "dataset", part.folder);
    if (await exists(copy))
      await movePath(
        copy,
        await freePath(
          path.join(this.profiles.dir(ref.profileId), "trash", "training", ref.name, part.folder),
        ),
      );
    const { [part.name]: _gone, ...partSettings } = job.partSettings;
    const { [part.name]: _base, ...partBases } = job.partBases;
    await this.patch(ref.dir, {
      datasets: job.datasets.filter((row) => partFolderName(row.part, row.repeats) !== part.folder),
      partSettings,
      partBases,
    });
  }

  /**
   * Put a library dataset in the place of the part in `folder`: the part goes as `removePart`
   * takes it out, and the dataset comes in as `addPart` adds it, with the dataset's settings, or
   * (`settings` false) the part's settings and repeats as the job's own. Everything is checked
   * before the part goes. The caller makes sure the job isn't running or queued.
   */
  async replacePart(ref: JobRef, folder: string, body: ReplaceJobPartBody): Promise<void> {
    const parts = await this.parts(ref.dir);
    const part = parts.find((p) => p.folder === folder);
    if (!part)
      throw new HttpError(404, `The job has no dataset part "${folder}". Reload it.`, "no_part");
    const lib = await this.datasets.find(body.dataset);
    const name = lib.name;
    if (parts.some((p) => p !== part && p.name.toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, `This job already trains "${name}".`, "part_taken");
    const repeats = body.settings
      ? (await readDatasetSettings(lib.dir)).repeats
      : part.settings.repeats;
    await this.removePart(ref, folder);
    const job = await this.read(ref.dir);
    await this.patch(ref.dir, {
      datasets: [...job.datasets, { dataset: name, part: name, repeats }],
      ...(body.settings ? {} : { partSettings: { ...job.partSettings, [name]: part.settings } }),
    });
  }

  /** A file picked in the active profile's models folders (a start LoRA), as an absolute path. */
  async modelFilePath(file: LocalFilePick, what: string): Promise<string> {
    const id = this.profiles.active;
    return this.modelFile(id ? (await this.profiles.get(id)).folders.models : [], file, what);
  }

  private async modelFile(
    folders: Array<{ id: string; path: string }>,
    file: LocalFilePick,
    what: string,
  ): Promise<string> {
    if (file.root === GLOBAL_ROOT) {
      const shared = (await this.shared()).find((m) => m.id === file.id);
      if (!shared || !(await exists(shared.path)))
        throw new HttpError(
          400,
          `The ${what} isn't shared or isn't there any more: ${file.id}`,
          "base",
        );
      return shared.path;
    }
    // A file Get base model downloaded is in the trainer's models folder, not the profile's.
    const folder =
      file.root === TRAINER_ROOT
        ? { path: trainerModelsDir(this.runtimeDir) }
        : folders.find((f) => f.id === file.root);
    if (!folder) throw new HttpError(400, "That models folder isn't in this profile.", "base");
    const abs = resolveInside(folder.path, file.id);
    if (!(await exists(abs)))
      throw new HttpError(400, `The ${what} isn't there any more: ${file.id}`, "base");
    return abs;
  }

  /** A job's model files that aren't on disk any more (deleted, moved or renamed). */
  async missingBase({ baseModel }: Pick<TrainingJobFile, "baseModel">): Promise<ModelRole[]> {
    const files = {
      model: baseModel.kind === "local" ? baseModel.path : null,
      textEncoder: baseModel.textEncoder,
      vae: baseModel.vae,
    };
    const gone: ModelRole[] = [];
    for (const role of MODEL_ROLES) {
      const file = files[role];
      if (file && !(await exists(file))) gone.push(role);
    }
    return gone;
  }

  /** A picked local model's file in the profile's models folders, as a path job.json keeps. */
  private async resolveBase(pick: BaseModelPick, preset: TrainingPreset): Promise<BaseModel> {
    if (pick.kind === "hf") return hfBase(pick.repo);
    const id = this.profiles.active;
    const folders = id ? (await this.profiles.get(id)).folders.models : [];
    const resolve = (file: LocalFilePick, what: string) => this.modelFile(folders, file, what);
    return {
      kind: "local",
      path: await resolve(pick, "base model"),
      // Only where the preset's loader takes one.
      textEncoder:
        pick.textEncoder && preset.pick.textEncoder
          ? await resolve(pick.textEncoder, "text encoder")
          : null,
      vae: pick.vae && preset.pick.vae ? await resolve(pick.vae, "VAE") : null,
    };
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
    const from = source ? await this.read(source.dir) : null;
    const concept = await this.concept(body.concept ?? from?.concept ?? DEFAULT_CONCEPT);
    const triggerWord = body.triggerWord ?? from?.triggerWord ?? "";
    // Only here and on a change, not at Start: jobs made before concepts may have no trigger word.
    triggerProblem(concept, triggerWord);
    // A clone keeps its source's base model only for the same model preset; without one the job
    // starts from the model's Hugging Face repo (New job doesn't ask: the job's Model card does).
    const baseModel = body.baseModel
      ? await this.resolveBase(body.baseModel, preset)
      : from?.preset === preset.id
        ? from.baseModel
        : preset.hfRepo && preset.sources.includes("hf")
          ? hfBase(preset.hfRepo)
          : null;
    if (!baseModel) throw new HttpError(400, `Pick a base model for ${preset.label}.`, "base");
    if (!preset.sources.includes(baseModel.kind))
      throw new HttpError(
        400,
        `${preset.label} can't train from that kind of base model.`,
        "source",
      );
    // A clone of the same model keeps its tier; without one asked for, the smallest is safe.
    const tierId = body.tier ?? (from?.preset === preset.id ? from.tier : null);
    const tier = tierId
      ? (preset.tiers.find((t) => t.id === tierId) ?? null)
      : pickTier(preset.tiers, null);
    if (tierId && !tier)
      throw new HttpError(400, `${preset.label} has no "${tierId}" memory setting.`, "tier");
    const given = body.settings;
    const dir = path.join(main.path, body.name);
    if (await exists(dir))
      throw new HttpError(409, `${main.name} already has a "${body.name}" folder.`, "exists");
    const parts = source ? [] : body.parts;
    const names = parts.map((p) => p.name);
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    if (twice) throw new HttpError(400, `Two parts are named "${twice}".`, "parts");
    for (const p of parts) if (p.dataset) await this.datasets.find(p.dataset);
    const job = TrainingJobFile.parse({
      preset: preset.id,
      concept: concept.id,
      baseModel,
      triggerWord,
      tier: tier?.id ?? null,
      settings: startSettings(preset, concept, given, tier),
      // A clone keeps its source's dataset settings, and its library rows if it never started.
      partSettings: from?.partSettings ?? {},
      partBases: from?.partBases ?? {},
      datasets: from
        ? from.datasets
        : parts.flatMap((p) =>
            p.dataset ? [{ dataset: p.dataset, part: p.name, repeats: p.repeats }] : [],
          ),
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
    // Library parts get their folder when they're copied in; the others start empty.
    for (const p of parts)
      if (!p.dataset)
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

  /**
   * Forget the job's runs, so it starts over (Restart training): output/ (LoRAs, backups,
   * samples, curves) and logs/ (log, config) move to the profile's trash as
   * `trash/training/<job>/run <time>/`, and the job is as it was before its first start. Its
   * dataset, cache/ and settings stay. The caller makes sure it isn't running or queued.
   */
  async clearRun(ref: JobRef): Promise<void> {
    // The PC's own time, as the folder's name in the trash.
    const now = new Date();
    const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ")
      .replaceAll(":", "-");
    const gone = await freePath(
      path.join(this.profiles.dir(ref.profileId), "trash", "training", ref.name, `run ${stamp}`),
    );
    for (const sub of ["output", "logs"]) {
      const dir = path.join(ref.dir, sub);
      if (await exists(dir)) await movePath(dir, path.join(gone, sub));
      await fs.mkdir(dir, { recursive: true });
    }
    await this.patch(ref.dir, {
      status: "draft",
      error: null,
      startedAt: null,
      finishedAt: null,
      trainer: null,
      savedLoras: {},
    });
  }

  /**
   * Put a job back from the profile's trash (Settings → Trash) into the main training folder,
   * under the name its folder has there (the trash calls a second one "steve_v1 (2)"). Returns
   * its name.
   */
  async untrash(dir: string): Promise<string> {
    const name = path.basename(dir).replace(/ \(\d+\)$/, "");
    if (!JobName.safeParse(name).success)
      throw new HttpError(
        409,
        `"${path.basename(dir)}" isn't a name a job can have. Rename its folder in the trash, then put it back.`,
        "bad_name",
      );
    const [main] = await this.folders();
    if (!main)
      throw new HttpError(409, "Add a training folder first (Settings → Folders).", "no_folder");
    const target = path.join(main.path, name);
    const taken = (await this.list()).some((j) => j.name.toLowerCase() === name.toLowerCase());
    if (taken || (await exists(target)))
      throw new HttpError(
        409,
        `There's already a training job named "${name}". Rename or delete it, then put this one back.`,
        "exists",
      );
    await movePath(dir, target);
    return name;
  }

  /* ── results ──────────────────────────────────────────────────────────── */

  /**
   * The samples in output/samples/<index> - <prompt>/, the newest of each step and prompt, by
   * step then prompt. `file` is "<folder>/<file>".
   */
  async samples(ref: JobRef): Promise<TrainingSample[]> {
    const root = path.join(ref.dir, "output", "samples");
    const pattern = samplePattern(ref.name);
    const newest = new Map<string, { file: string; time: string; step: number; index: number }>();
    for (const dir of await fs.readdir(root).catch(() => [] as string[])) {
      const d = SAMPLE_DIR.exec(dir);
      if (!d) continue;
      for (const file of await fs.readdir(path.join(root, dir)).catch(() => [] as string[])) {
        const m = pattern.exec(file);
        if (!m) continue;
        const s = {
          file: `${dir}/${file}`,
          time: m[1] ?? "",
          step: Number(m[2]),
          index: Number(d[1]),
        };
        const had = newest.get(`${s.step}:${s.index}`);
        if (!had || had.time < s.time) newest.set(`${s.step}:${s.index}`, s);
      }
    }
    const base = `/api/training/jobs/${encodeURIComponent(ref.name)}/samples/`;
    return [...newest.values()]
      .sort((a, b) => a.step - b.step || a.index - b.index)
      .map((s) => ({
        file: s.file,
        step: s.step,
        index: s.index,
        url: base + encodeURIComponent(s.file),
        thumb: `${base}${encodeURIComponent(s.file)}?size=${SAMPLE_THUMB}`,
      }));
  }

  /** The newest step's first sample's thumbnail, for the job list. */
  async cover(ref: JobRef): Promise<string | null> {
    const samples = await this.samples(ref);
    const last = samples.at(-1);
    return samples.find((s) => s.step === last?.step)?.thumb ?? null;
  }

  /** The step the job's last run ended at (the launcher's status.json), or null. */
  private async lastStep(ref: JobRef): Promise<number | null> {
    const status = await fs
      .readFile(path.join(ref.dir, "logs", "status.json"), "utf8")
      .then((text) => JSON.parse(text) as { step?: unknown })
      .catch(() => null);
    return typeof status?.step === "number" ? status.step : null;
  }

  /** Whether the job's runs left weights: the final LoRA, a save or a backup (what Continue loads). */
  async hasWeights(ref: Pick<JobRef, "dir" | "name">): Promise<boolean> {
    const out = path.join(ref.dir, "output");
    if (await exists(path.join(out, finalLora(ref.name)))) return true;
    for (const sub of ["save", "backup"])
      if ((await fs.readdir(path.join(out, sub)).catch(() => [])).length) return true;
    return false;
  }

  /** Every LoRA the job saved (output/save/ and the final one), and which are saved. */
  async results(ref: JobRef): Promise<TrainingResults> {
    const loras = await this.lorasFolder(ref);
    const out = path.join(ref.dir, "output");
    const job = await this.read(ref.dir).catch(() => null);
    const nameOf = job ? await this.loraNamer(ref, job) : (file: string) => file;
    const files = [
      finalLora(ref.name),
      ...(await fs.readdir(path.join(out, "save")).catch(() => [] as string[])).map(
        (f) => `save/${f}`,
      ),
    ];
    const finalStep = await this.lastStep(ref);
    const checkpoints: TrainingCheckpoint[] = [];
    for (const file of files) {
      const lora = loraOf(ref.name, file);
      if (!lora) continue;
      const stat = await fs.stat(path.join(out, file)).catch(() => null);
      if (!stat?.isFile()) continue;
      const kept = job ? keptName(job, file) : file;
      const saved = loras && kept ? await exists(path.join(loras, kept)) : false;
      const final = lora === "final";
      checkpoints.push({
        file,
        step: final ? finalStep : lora.step,
        epoch: final ? (job?.settings.epochs ?? null) : lora.epoch,
        final,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        saved,
        savedAs: saved && kept ? kept : nameOf(file),
      });
    }
    checkpoints.sort(
      (a, b) =>
        Number(b.final) - Number(a.final) ||
        (b.step ?? 0) - (a.step ?? 0) ||
        b.modifiedAt.localeCompare(a.modifiedAt),
    );
    return {
      samples: await this.samples(ref),
      checkpoints,
      lorasFolder: loras,
    };
  }

  /** A sample's file, or its thumbnail `size` px wide (made once, kept in runtime/cache/). */
  async sampleFile(ref: JobRef, file: string, size: number | null): Promise<string> {
    const [dir, base, more] = file.split("/");
    if (
      !dir ||
      !base ||
      more !== undefined ||
      !SAMPLE_DIR.test(dir) ||
      !samplePattern(ref.name).test(base)
    )
      throw new HttpError(400, "That isn't one of the job's samples.", "file");
    const abs = resolveInside(path.join(ref.dir, "output", "samples"), path.join(dir, base));
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) throw new HttpError(404, "That sample isn't there anymore.", "gone");
    return this.fileOrThumb(ref, abs, stat, size);
  }

  /** An image in one of the job's dataset/ folders (a part's card), or its thumbnail. */
  async partImageFile(
    ref: JobRef,
    folder: string,
    file: string,
    size: number | null,
  ): Promise<string> {
    if (path.basename(folder) !== folder || folder.startsWith(".") || folder.startsWith("_"))
      throw new HttpError(400, "That isn't one of the job's dataset folders.", "folder");
    const abs = resolveInside(path.join(ref.dir, "dataset", folder), imageName(file));
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat?.isFile()) throw new HttpError(404, "That image isn't in the job's dataset.", "gone");
    return this.fileOrThumb(ref, abs, stat, size);
  }

  private fileOrThumb(
    ref: JobRef,
    abs: string,
    stat: { size: number; mtimeMs: number },
    size: number | null,
  ): Promise<string> | string {
    if (size === null) return abs;
    let cache = this.thumbs.get(ref.profileId);
    if (!cache) {
      cache = new ThumbCache(
        path.join(this.runtimeDir, "cache", ref.profileId, "thumbs", "training"),
      );
      this.thumbs.set(ref.profileId, cache);
    }
    return cache.get(abs, `${stat.size}-${stat.mtimeMs}`, size);
  }

  /** Where the job's LoRAs are saved: the main models folder's loras/trained/<job>/, or null. */
  private async lorasFolder(ref: JobRef): Promise<string | null> {
    const profile = await this.profiles.get(ref.profileId).catch(() => null);
    const models = profile ? mainFolder(profile, "models") : "";
    return models ? path.join(models, ...TRAINED_LORAS.split("/"), ref.name) : null;
  }

  /**
   * What names the job's LoRAs in the LoRAs folder (`savedLoraFile`): a saved one's step and
   * epochs are in its file name; the final one's are its run's last step and the job's epochs.
   */
  private async loraNamer(ref: JobRef, job: TrainingJobFile): Promise<(file: string) => string> {
    const pattern = job.settings.loraName;
    if (!pattern) return (file) => path.basename(file);
    const finalStep = (await this.lastStep(ref)) ?? 0;
    return (file) => {
      const lora = loraOf(ref.name, file);
      const at =
        lora === "final" || !lora
          ? { steps: finalStep, epochs: job.settings.epochs }
          : { steps: lora.step, epochs: lora.epoch };
      return savedLoraFile(pattern, path.basename(file), { name: ref.name, ...at });
    };
  }

  /**
   * Save one of the job's LoRAs into the main models folder's loras/trained/<job>/, with an A1111
   * .json (trigger word, base model) so Generate's LoRA picker knows it, under the job's file
   * name for it (`settings.loraName`), which job.json then keeps (`savedLoras`). Never replaces a
   * file: answers null when it's already saved, and refuses a name another file there has.
   */
  async copyToLoras(ref: JobRef, file: string): Promise<string | null> {
    const lora = loraOf(ref.name, file);
    if (!lora) throw new HttpError(400, `${file} isn't one of this job's LoRAs.`, "file");
    const source = resolveInside(path.join(ref.dir, "output"), file);
    if (!(await exists(source)))
      throw new HttpError(404, `${file} isn't in the job's output/ folder any more.`, "gone");
    const dir = await this.lorasFolder(ref);
    if (!dir)
      throw new HttpError(409, "Add a models folder first (Settings → Folders).", "no_models");
    const job = await this.read(ref.dir);
    const kept = keptName(job, file);
    if (kept && (await exists(path.join(dir, kept)))) return null;
    const name = (await this.loraNamer(ref, job))(file);
    // The pattern is checked when it's saved; a name still never leaves the job's folder.
    if (path.basename(name) !== name)
      throw new HttpError(
        400,
        "Change the job's file name (Settings → Saving): it can't hold a folder.",
        "name",
      );
    const target = resolveInside(dir, name);
    if (await exists(target))
      throw new HttpError(
        409,
        `There's already a ${name} in your LoRAs, saved from another of this job's files. Rename that one, or change the job's file name (Settings → Saving) so the two differ.`,
        "name_taken",
      );
    const preset = await this.preset(job.preset).catch(() => null);
    const part = await openPartFile(target, false);
    try {
      for await (const chunk of createReadStream(source)) await part.write(chunk as Buffer);
      await part.close();
      await commitPart(part.path, target);
    } catch (error) {
      await part.close().catch(() => undefined);
      await removePart(part.path).catch(() => undefined);
      throw error;
    }
    const info: Record<string, unknown> = {
      description: `Trained in BlomboUI: ${ref.name}${lora === "final" ? "" : `, step ${lora.step}`}.`,
      "sd version": preset?.label ?? "",
    };
    if (job.triggerWord) info["activation text"] = job.triggerWord;
    await writeFileIfAbsent(
      path.join(dir, `${name.replace(/\.safetensors$/i, "")}.json`),
      `${JSON.stringify(info, null, 2)}\n`,
    );
    // Read again: the runner writes job.json while the job trains.
    if (name !== path.basename(file))
      await this.patch(ref.dir, {
        savedLoras: { ...(await this.read(ref.dir)).savedLoras, [file]: name },
      });
    this.onLorasCopied();
    return name;
  }
}
