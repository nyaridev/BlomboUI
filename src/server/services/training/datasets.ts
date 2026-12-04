/**
 * The dataset library (ADR-0023 §3, §6): `_datasets/<name>/` in the training folders, each a
 * folder of images with a same-named .txt caption each. New datasets go into the main training
 * folder; when two training folders hold one of the same name, the higher wins, like jobs. A
 * job's library rows are copied into its own `dataset/<part>_<repeats>/` on its first start, so
 * editing a dataset afterwards doesn't change a job that has started.
 *
 * The training folders are the user's: this adds images and captions, rewrites captions, and
 * moves deleted images and datasets to the profile's trash. A removed image (with its caption) gets
 * a folder of its own there, `trash/training/_removed/<dataset>/<id>/`, named by when it went, so
 * the dataset's Removed view lists them newest first and puts one back under a free name; Clear
 * deletes them for good (only from there). A name clash is judged by stem (the
 * caption's name), so `a.png` and `a.jpg` never share `a.txt`: the second becomes `a (2).jpg`.
 * Each dataset's training settings live in its folder (`DATASET_SETTINGS_FILE`), written only when
 * they're changed; a job copies only the images and captions.
 *
 * A dataset's duplicate check runs when asked (`checkDuplicates`), one per dataset at a time: its
 * progress goes out as `duplicates` events (a few a second at most), and its last answer stays
 * in memory until the server restarts. It stops when asked, when the dataset is deleted, or when
 * another profile opens.
 */
import { fork } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { salvage } from "../../../shared/salvage.ts";
import {
  DATASET_CROPS_FILE,
  DATASET_IMAGE,
  DATASET_KEPT_FILE,
  DATASET_SETTINGS_FILE,
  DATASET_THUMB,
  DatasetCrops,
  type DatasetDetail,
  type DatasetDuplicates,
  type DatasetImage,
  DatasetName,
  DatasetSettings,
  type DuplicateCheckState,
  type ImageCrop,
  KeptDuplicates,
  type RemovedDatasetImage,
  RemovedImageId,
  type RenumberedDataset,
  SavedCrop,
  smallForTraining,
  type TrainingDataset,
  withoutKept,
} from "../../../shared/training.ts";
import { Emitter } from "../../lib/emitter.ts";
import {
  commitPart,
  exists,
  freePath,
  movePath,
  PART_SUFFIX,
  removePart,
  resolveInside,
  writeFileAtomic,
  writeFileIfAbsent,
  writeJsonAtomic,
} from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import { ThumbCache } from "../../lib/thumbs.ts";
import type { ProfileService } from "../profiles.ts";
import { DuplicateCheck } from "./duplicates.ts";
import { DatasetGroups } from "./groups.ts";

/** The library's folder in a training folder (a "_" folder is never a job). */
export const LIBRARY = "_datasets";

export interface DatasetRef {
  name: string;
  dir: string;
  profileId: string;
}

const stemOf = (file: string) => file.replace(/\.[^.]+$/, "");
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** A folder's images (by name) and how many have a same-named .txt. */
export async function countImages(dir: string): Promise<{ images: string[]; captioned: number }> {
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  const names = new Set(files.map((f) => f.toLowerCase()));
  const images = files.filter((f) => DATASET_IMAGE.test(f)).sort(byName);
  const captioned = images.filter((f) => names.has(`${stemOf(f)}.txt`.toLowerCase())).length;
  return { images, captioned };
}

/** `file`, or "name (2).ext", "name (3).ext"…: the first whose stem no image in `taken` has. */
export function freeImageName(file: string, taken: string[]): string {
  const stems = new Set(
    taken.filter((f) => DATASET_IMAGE.test(f)).map((f) => stemOf(f).toLowerCase()),
  );
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? file : `${stem} (${n})${ext}`;
    if (!stems.has(stemOf(candidate).toLowerCase())) return candidate;
  }
}

/** A dataset's settings; the defaults when it has none, or for values that are bad. */
export async function readDatasetSettings(dir: string): Promise<DatasetSettings> {
  const text = await fs.readFile(path.join(dir, DATASET_SETTINGS_FILE), "utf8").catch(() => null);
  if (text === null) return DatasetSettings.parse({});
  try {
    return salvage(DatasetSettings, JSON.parse(text)).data;
  } catch {
    return DatasetSettings.parse({});
  }
}

/** An image's size as training sees it (a JPEG's EXIF rotation applied), from its header. */
async function trainingSize(
  file: string,
): Promise<{ width: number | null; height: number | null }> {
  const meta = await sharp(file, { failOn: "none" })
    .metadata()
    .catch(() => null);
  if (!meta?.width || !meta.height) return { width: null, height: null };
  return (meta.orientation ?? 1) >= 5
    ? { width: meta.height, height: meta.width }
    : { width: meta.width, height: meta.height };
}

/** A dataset's crops; none when its file is missing or can't be read. */
async function readCrops(dir: string): Promise<DatasetCrops> {
  const text = await fs.readFile(path.join(dir, DATASET_CROPS_FILE), "utf8").catch(() => null);
  try {
    return salvage(DatasetCrops, text === null ? {} : JSON.parse(text)).data;
  } catch {
    return DatasetCrops.parse({});
  }
}

/**
 * Changes to a dataset's own files (crops, kept duplicates), one at a time per folder: each reads,
 * changes and writes a whole file, and auto-saved crops (with undo) come quickly.
 */
const datasetQueues = new Map<string, Promise<unknown>>();
function inDatasetQueue<T>(dir: string, change: () => Promise<T>): Promise<T> {
  const run = (datasetQueues.get(dir) ?? Promise.resolve()).catch(() => undefined).then(change);
  datasetQueues.set(dir, run);
  void run
    .finally(() => {
      if (datasetQueues.get(dir) === run) datasetQueues.delete(dir);
    })
    .catch(() => undefined);
  return run;
}

const writeCrops = (dir: string, crops: DatasetCrops["crops"]) =>
  writeJsonAtomic(path.join(dir, DATASET_CROPS_FILE), { version: 1, crops });

/**
 * A dataset's kept duplicates; none when its file is missing or can't be read.
 * shortcut: kept by name only, so a removed image's name taken by a new one stays kept with the
 * old one's group; remember each file's size, as crops do, if that ever shows.
 */
async function readKept(dir: string): Promise<string[][]> {
  const text = await fs.readFile(path.join(dir, DATASET_KEPT_FILE), "utf8").catch(() => null);
  try {
    return salvage(KeptDuplicates, text === null ? {} : JSON.parse(text)).data.kept;
  } catch {
    return [];
  }
}

const writeKept = (dir: string, kept: string[][]) =>
  writeJsonAtomic(path.join(dir, DATASET_KEPT_FILE), { version: 1, kept });

/** A saved crop, when it was made on this very file (same size and bytes) and still fits it. */
function cropFor(
  saved: SavedCrop | undefined,
  file: { width: number | null; height: number | null; bytes: number },
): ImageCrop | null {
  if (!saved || saved.width !== file.width || saved.height !== file.height) return null;
  if (saved.bytes !== file.bytes) return null;
  const { x, y, w, h } = saved;
  return x + w <= saved.width && y + h <= saved.height ? { x, y, w, h } : null;
}

/** A removal's crop, beside its image in the trash. */
const REMOVED_CROP = "crop.json";

/** Write `src` at `target` upright and cropped to `crop`, in its own format; never over a file. */
async function writeCropped(src: string, target: string, crop: ImageCrop): Promise<void> {
  if (await exists(target)) return;
  const part = target + PART_SUFFIX;
  const image = sharp(src, { failOn: "none" })
    .rotate()
    .extract({ left: crop.x, top: crop.y, width: crop.w, height: crop.h });
  const ext = path.extname(src).toLowerCase();
  const encoded =
    ext === ".png"
      ? image.png()
      : ext === ".webp"
        ? image.webp({ quality: 95 })
        : image.jpeg({ quality: 95, chromaSubsampling: "4:4:4" });
  try {
    await encoded.toFile(part);
    await commitPart(part, target);
  } catch (error) {
    await removePart(part).catch(() => undefined);
    throw error;
  }
}

/** A plain image file name from a request, or a 400. */
export function imageName(file: string): string {
  if (path.basename(file) !== file || !DATASET_IMAGE.test(file))
    throw new HttpError(400, "Only PNG, JPEG and WebP images go into a dataset.", "file");
  return file;
}

const NO_CHECK: DuplicateCheckState = {
  running: false,
  phase: "reading",
  done: 0,
  total: 0,
  result: null,
  error: null,
};
/** How often a running check's progress goes out. */
const PROGRESS_MS = 150;
/** Auto rename's converter, forked with a thread pool of its own (pngworker.ts says why). */
const PNG_WORKER = new URL("./pngworker.ts", import.meta.url);
/**
 * Images it writes as PNG at a time: measured on 3 MP photos, 35 ms an image at three (the most the
 * server's own four threads allow), 7.5 at sixteen, 5.6 at thirty. Capped for memory: each holds
 * its image decoded.
 */
const CONVERT_AT_ONCE = Math.max(1, Math.min(16, os.availableParallelism() - 1));
/** Auto rename's file moves at a time. */
const MOVE_AT_ONCE = 16;

/** One image Auto rename moves: its name, its new name, the name it passes through. */
interface Move {
  file: string;
  to: string;
  temp: string;
  convert: boolean;
  caption: string | undefined;
}

/** Run `work` on every item, at most `limit` at a time. */
async function eachAtOnce<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++] as T);
    }),
  );
}

/**
 * Write each `[from, to]` upright as a PNG, in the converter process. Resolves the first job (in
 * order) that couldn't be converted, or -1, once the converter has closed every file.
 */
function writePngs(jobs: [string, string][]): Promise<number> {
  if (!jobs.length) return Promise.resolve(-1);
  return new Promise((resolve, reject) => {
    let failed: number | null | undefined;
    const child = fork(fileURLToPath(PNG_WORKER), [], {
      execArgv: [],
      env: { ...process.env, UV_THREADPOOL_SIZE: String(CONVERT_AT_ONCE + 2) },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    child.once("message", (answer) => {
      failed = (answer as { failed: number | null }).failed;
    });
    child.once("error", reject);
    child.once("exit", () => {
      if (failed === undefined)
        reject(
          new HttpError(500, "Converting the images stopped halfway. Rename again.", "convert"),
        );
      else resolve(failed ?? -1);
    });
    child.send({ jobs, parallel: CONVERT_AT_ONCE });
  });
}

interface Check {
  /** `found` without the pairs kept together (`withoutKept`). */
  state: DuplicateCheckState;
  /** The last answer, as the check found it. */
  found: DatasetDuplicates | null;
  run: Promise<DatasetDuplicates | null> | null;
  stop: boolean;
}

type Events = {
  /** A dataset's duplicate check moved on, finished or stopped. */
  duplicates: (name: string, state: DuplicateCheckState) => void;
};

export class TrainingDatasets extends Emitter<Events> {
  private readonly profiles: ProfileService;
  private readonly runtimeDir: string;
  private readonly thumbs = new Map<string, ThumbCache>();
  /** The list's groups and order, in the profile. */
  readonly groups: DatasetGroups;
  private readonly duplicateCheck = new DuplicateCheck();
  /** Duplicate checks by dataset folder. */
  private readonly checks = new Map<string, Check>();
  /** Dataset folders an Auto rename is at work in. */
  private readonly renumbering = new Set<string>();

  constructor(opts: { profiles: ProfileService; runtimeDir: string }) {
    super();
    this.profiles = opts.profiles;
    this.runtimeDir = opts.runtimeDir;
    this.groups = new DatasetGroups({ profiles: opts.profiles });
  }

  private async libraries(): Promise<string[]> {
    const id = this.profiles.active;
    if (!id) return [];
    return (await this.profiles.get(id)).folders.training.map((f) => path.join(f.path, LIBRARY));
  }

  /** `version` (the file's size and time) keeps a page from showing a name's last picture. */
  urls(name: string, file: string, version?: string): Pick<DatasetImage, "url" | "thumb"> {
    const url = `/api/training/datasets/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`;
    const v = version ? `v=${version}` : "";
    return { url: v ? `${url}?${v}` : url, thumb: `${url}?size=${DATASET_THUMB}${v && `&${v}`}` };
  }

  async list(): Promise<TrainingDataset[]> {
    const seen = new Set<string>();
    const out: TrainingDataset[] = [];
    for (const root of await this.libraries()) {
      for (const e of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
        const key = e.name.toLowerCase();
        if (!e.isDirectory() || e.name.startsWith(".") || seen.has(key)) continue;
        seen.add(key);
        const dir = path.join(root, e.name);
        const { images, captioned } = await countImages(dir);
        const settings = await readDatasetSettings(dir);
        out.push({
          name: e.name,
          images: images.length,
          captioned,
          cover: images[0] ? this.urls(e.name, images[0]).thumb : null,
          repeats: settings.repeats,
          samples: settings.balance === "samples" ? settings.samples : null,
        });
      }
    }
    return out.sort((a, b) => byName(a.name, b.name));
  }

  async find(name: string): Promise<DatasetRef> {
    for (const root of await this.libraries()) {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      const hit = entries.find(
        (e) => e.isDirectory() && e.name.toLowerCase() === name.toLowerCase(),
      );
      if (hit)
        return {
          name: hit.name,
          dir: path.join(root, hit.name),
          profileId: this.profiles.active ?? "",
        };
    }
    throw new HttpError(404, `There's no dataset "${name}" in the library.`, "no_dataset");
  }

  async create(name: string): Promise<DatasetRef> {
    const [main] = await this.libraries();
    if (!main)
      throw new HttpError(409, "Add a training folder first (Settings → Folders).", "no_folder");
    if (
      await this.find(name).then(
        () => true,
        () => false,
      )
    )
      throw new HttpError(409, `There's already a dataset named "${name}".`, "exists");
    const dir = path.join(main, name);
    await fs.mkdir(dir, { recursive: true });
    return { name, dir, profileId: this.profiles.active ?? "" };
  }

  async detail(ref: DatasetRef): Promise<DatasetDetail> {
    const { images } = await countImages(ref.dir);
    const { crops } = await readCrops(ref.dir);
    return {
      name: ref.name,
      path: ref.dir,
      images: await Promise.all(
        images.map(async (file) => {
          const abs = path.join(ref.dir, file);
          const size = await trainingSize(abs);
          const stat = await fs.stat(abs).catch(() => null);
          const bytes = stat?.size ?? 0;
          return {
            file,
            caption: await fs
              .readFile(path.join(ref.dir, `${stemOf(file)}.txt`), "utf8")
              .catch(() => null),
            ...this.urls(ref.name, file, stat ? `${stat.size}-${Math.round(stat.mtimeMs)}` : ""),
            ...size,
            bytes,
            crop: cropFor(crops[file], { ...size, bytes }),
          };
        }),
      ),
      settings: await readDatasetSettings(ref.dir),
      removed: (await this.removalIds(ref)).length,
    };
  }

  /**
   * Set an image's crop (on the picture as training sees it, upright), or drop it with null. It's
   * kept with the file's size and bytes, so another file under that name is never cropped by it.
   */
  async setCrop(ref: DatasetRef, file: string, crop: ImageCrop | null): Promise<void> {
    const abs = resolveInside(ref.dir, imageName(file));
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) throw new HttpError(404, "That image isn't in the dataset any more.", "gone");
    const { width, height } = await trainingSize(abs);
    if (crop && (!width || !height || crop.x + crop.w > width || crop.y + crop.h > height))
      throw new HttpError(400, "That crop doesn't fit the picture. Draw it again.", "bad_crop");
    await inDatasetQueue(ref.dir, async () => {
      const { crops } = await readCrops(ref.dir);
      const { [file]: _old, ...rest } = crops;
      if (crop && width && height) rest[file] = { ...crop, width, height, bytes: stat.size };
      await writeCrops(ref.dir, rest);
    });
  }

  /** Save a dataset's settings into its folder. */
  async saveSettings(ref: DatasetRef, settings: DatasetSettings): Promise<DatasetSettings> {
    const clean = DatasetSettings.parse(settings);
    await writeJsonAtomic(path.join(ref.dir, DATASET_SETTINGS_FILE), clean);
    return clean;
  }

  /** A dataset's duplicate check: running or not, and its last answer. */
  duplicateState(ref: DatasetRef): DuplicateCheckState {
    return this.checks.get(ref.dir)?.state ?? NO_CHECK;
  }

  /**
   * Look for duplicates in a dataset (the same file, the same picture resized, edited or
   * mirrored, or a part of another), or join the check that's running. Null when it was stopped.
   */
  checkDuplicates(ref: DatasetRef): Promise<DatasetDuplicates | null> {
    const known = this.checks.get(ref.dir);
    if (known?.run) return known.run;
    const check: Check = {
      state: { ...NO_CHECK, running: true, result: known?.state.result ?? null },
      found: known?.found ?? null,
      run: null,
      stop: false,
    };
    this.checks.set(ref.dir, check);
    const profile = this.profiles.active;
    let sent = 0;
    let sentPhase = check.state.phase;
    const send = (force = false) => {
      // A new stage always goes out, or its bar would wait for its first throttled update.
      const fresh = check.state.phase !== sentPhase;
      if (!force && !fresh && performance.now() - sent < PROGRESS_MS) return;
      sent = performance.now();
      sentPhase = check.state.phase;
      this.emit("duplicates", ref.name, check.state);
    };
    send(true);
    check.run = (async () => {
      const { images } = await countImages(ref.dir);
      return this.duplicateCheck.check(ref.dir, images, {
        progress: (p) => {
          check.state = { ...check.state, ...p };
          send();
        },
        stopped: () => check.stop || this.profiles.active !== profile,
      });
    })()
      .then(
        async (result) => {
          if (result) check.found = result;
          const kept = check.found ? await readKept(ref.dir) : [];
          check.state = {
            ...check.state,
            running: false,
            result: check.found && withoutKept(check.found, kept),
          };
          return result;
        },
        (e: Error) => {
          check.state = { ...check.state, running: false, error: e.message };
          return null;
        },
      )
      .finally(() => {
        check.run = null;
        send(true);
      });
    return check.run;
  }

  /**
   * Keep a duplicate group's pictures together (a group's Keep all), or stop (its Undo): pairs
   * among `files` leave the check's answer, now and in later checks.
   */
  async keepDuplicates(
    ref: DatasetRef,
    files: string[],
    keep: boolean,
  ): Promise<DuplicateCheckState> {
    const set = new Set(files.map(imageName));
    const same = (s: string[]) => s.length === set.size && s.every((f) => set.has(f));
    const kept = await inDatasetQueue(ref.dir, async () => {
      const others = (await readKept(ref.dir)).filter((s) => !same(s));
      const next = keep ? [...others, [...set].sort(byName)] : others;
      await writeKept(ref.dir, next);
      return next;
    });
    const check = this.checks.get(ref.dir);
    if (check?.found) {
      check.state = { ...check.state, result: withoutKept(check.found, kept) };
      this.emit("duplicates", ref.name, check.state);
    }
    return this.duplicateState(ref);
  }

  /** Stop a dataset's duplicate check, once it has stopped (within a moment); the last answer stays. */
  async stopDuplicates(ref: DatasetRef): Promise<void> {
    const check = this.checks.get(ref.dir);
    if (!check) return;
    check.stop = true;
    await check.run;
  }

  /**
   * Add an uploaded image under a free name; `write` streams the request into the part file it's
   * given. Returns the name it got, which its caption takes.
   */
  async addImage(
    ref: DatasetRef,
    file: string,
    write: (part: string) => Promise<unknown>,
  ): Promise<string> {
    const name = freeImageName(imageName(file), await fs.readdir(ref.dir).catch(() => []));
    const target = resolveInside(ref.dir, name);
    const part = target + PART_SUFFIX;
    try {
      await write(part);
      return path.basename(await commitPart(part, target));
    } catch (error) {
      await removePart(part).catch(() => undefined);
      throw error;
    }
  }

  /** Write an image's caption, `<its name>.txt`, replacing the one it had. */
  async setCaption(ref: DatasetRef, file: string, text: string): Promise<void> {
    if (!(await exists(resolveInside(ref.dir, imageName(file)))))
      throw new HttpError(404, "That image isn't in the dataset any more.", "gone");
    await writeFileAtomic(resolveInside(ref.dir, `${stemOf(file)}.txt`), text);
  }

  private trashDir(ref: DatasetRef): string {
    return path.join(this.profiles.dir(ref.profileId), "trash", "training", LIBRARY, ref.name);
  }

  /** Where a dataset's removed images wait, one folder per removal. */
  private removedDir(ref: DatasetRef): string {
    return path.join(this.profiles.dir(ref.profileId), "trash", "training", "_removed", ref.name);
  }

  /** The removals' ids, newest first. */
  private async removalIds(ref: DatasetRef): Promise<string[]> {
    const names = await fs.readdir(this.removedDir(ref)).catch(() => [] as string[]);
    return names
      .filter((n) => RemovedImageId.safeParse(n).success)
      .sort()
      .reverse();
  }

  /** A removal's folder and the image in it; 404 when it's gone. */
  private async removal(ref: DatasetRef, id: string): Promise<{ dir: string; file: string }> {
    if (!RemovedImageId.safeParse(id).success)
      throw new HttpError(400, "That isn't a removed image's id.", "bad_id");
    const dir = path.join(this.removedDir(ref), id);
    const file = (await fs.readdir(dir).catch(() => [] as string[])).find((f) =>
      DATASET_IMAGE.test(f),
    );
    if (!file) throw new HttpError(404, "That image isn't in Removed any more.", "gone");
    return { dir, file };
  }

  /** Move an image and its caption to the dataset's Removed view; returns the removal's id. */
  async trashImage(ref: DatasetRef, file: string): Promise<string> {
    const image = resolveInside(ref.dir, imageName(file));
    if (!(await exists(image)))
      throw new HttpError(404, "That image isn't in the dataset any more.", "gone");
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
    const dir = path.join(this.removedDir(ref), id);
    await fs.mkdir(dir, { recursive: true });
    const name = path.basename(image);
    await movePath(image, path.join(dir, name));
    const caption = path.join(ref.dir, `${stemOf(name)}.txt`);
    if (await exists(caption)) await movePath(caption, path.join(dir, `${stemOf(name)}.txt`));
    // Its crop goes along, and comes back with it.
    await inDatasetQueue(ref.dir, async () => {
      const { crops } = await readCrops(ref.dir);
      const { [name]: crop, ...rest } = crops;
      if (!crop) return;
      await writeJsonAtomic(path.join(dir, REMOVED_CROP), crop);
      await writeCrops(ref.dir, rest);
    });
    return id;
  }

  /** The dataset's removed images, newest first. */
  async removed(ref: DatasetRef): Promise<RemovedDatasetImage[]> {
    const out: RemovedDatasetImage[] = [];
    for (const id of await this.removalIds(ref)) {
      const found = await this.removal(ref, id).catch(() => null);
      if (!found) continue;
      const url = `/api/training/datasets/${encodeURIComponent(ref.name)}/removed/${id}/image`;
      out.push({
        id,
        file: found.file,
        caption: await fs
          .readFile(path.join(found.dir, `${stemOf(found.file)}.txt`), "utf8")
          .catch(() => null),
        removedAt: Number(id.slice(0, 13)),
        url,
        thumb: `${url}?size=${DATASET_THUMB}`,
      });
    }
    return out;
  }

  /** Put a removed image (and its caption) back, under a free name; returns the name it got. */
  async restore(ref: DatasetRef, id: string): Promise<string> {
    const { dir, file } = await this.removal(ref, id);
    const name = freeImageName(file, await fs.readdir(ref.dir).catch(() => []));
    const caption = path.join(dir, `${stemOf(file)}.txt`);
    if (await exists(caption))
      await movePath(caption, resolveInside(ref.dir, `${stemOf(name)}.txt`));
    await movePath(path.join(dir, file), resolveInside(ref.dir, name));
    const cropFile = path.join(dir, REMOVED_CROP);
    const crop = await fs
      .readFile(cropFile, "utf8")
      .then((t) => SavedCrop.parse(JSON.parse(t)))
      .catch(() => null);
    if (crop)
      await inDatasetQueue(ref.dir, async () => {
        const { crops } = await readCrops(ref.dir);
        await writeCrops(ref.dir, { ...crops, [name]: crop });
      });
    await fs.rm(cropFile, { force: true });
    // Its folder is empty now (unless something else was put in it).
    await fs.rmdir(dir).catch(() => undefined);
    return name;
  }

  /** Delete removed images for good: one, or all of the dataset's. Returns how many. */
  async clearRemoved(ref: DatasetRef, id?: string): Promise<number> {
    if (id) await this.removal(ref, id); // 404 for one that's gone
    const ids = id ? [id] : await this.removalIds(ref);
    for (const one of ids)
      await fs.rm(path.join(this.removedDir(ref), one), { recursive: true, force: true });
    return ids.length;
  }

  /** A removed image's file, or its thumbnail. */
  async removedFile(ref: DatasetRef, id: string, size: number | null): Promise<string> {
    const { dir, file } = await this.removal(ref, id);
    return this.fileOrThumb(ref, path.join(dir, file), size);
  }

  /**
   * Auto rename: the images become 1.png, 2.png… in the order they show, their captions along.
   * JPEG and WebP images are written again as PNG (upright) and their originals deleted for good,
   * which the dialog says (the owner's choice: only the PNGs stay). A caption that had no image but
   * a number's name isn't the renamed image's: it moves to the profile's trash
   * (`trash/training/_renamed/<dataset>/<run>/`). Crops follow their images; the duplicate check's
   * answer names files, so it goes.
   * Images pass through `renaming-…` names (two images may swap names), which are images too: one
   * that stops halfway leaves a dataset that works, and running it again finishes.
   *
   * shortcut: one request, no progress or stop (measured: 1.5 s for 200 three-megapixel JPEGs); make
   * it a background task on the live bus, like the duplicate check, if that gets too long.
   */
  async renumber(ref: DatasetRef): Promise<RenumberedDataset> {
    if (this.renumbering.has(ref.dir))
      throw new HttpError(409, "This dataset is being renamed. Wait for it to finish.", "busy");
    // Before the first await: two requests at once never both get past the check.
    this.renumbering.add(ref.dir);
    try {
      return await this.renumberNow(ref);
    } finally {
      this.renumbering.delete(ref.dir);
    }
  }

  private async renumberNow(ref: DatasetRef): Promise<RenumberedDataset> {
    const at = (name: string) => path.join(ref.dir, name);
    const files = await fs.readdir(ref.dir);
    const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
    const run = `renaming-${Date.now()}`;
    const images = files
      .filter((f) => DATASET_IMAGE.test(f))
      .sort(byName)
      .map(
        (file, i): Move => ({
          file,
          to: `${i + 1}.png`,
          temp: `${run}-${i + 1}`,
          convert: path.extname(file).toLowerCase() !== ".png",
          caption: byLower.get(`${stemOf(file)}.txt`.toLowerCase()),
        }),
      );
    const moves = images.filter((m) => m.file !== m.to);
    if (!moves.length) return { renamed: 0, converted: 0 };
    const converts = moves.filter((m) => m.convert);
    const part = (m: { temp: string }) => at(`${m.temp}.png${PART_SUFFIX}`);
    const trash = path.join(
      this.profiles.dir(ref.profileId),
      "trash",
      "training",
      "_renamed",
      ref.name,
      run,
    );

    try {
      await this.stopDuplicates(ref);
      this.checks.delete(ref.dir);
      this.emit("duplicates", ref.name, NO_CHECK);

      // The slow part that can fail comes first, while every file still has its name.
      const failed = converts[await writePngs(converts.map((m) => [at(m.file), part(m)]))];
      if (failed)
        throw new HttpError(
          422,
          `${failed.file} can't be read as an image. Remove it, then rename again.`,
          "bad_image",
        );

      // A caption two images share (a.png, a.webp) goes with the first and is copied for the
      // other; one an image that keeps its name has stays where it is. Copies first, while each
      // caption is still in its place.
      const kept = new Set(
        images.flatMap((m) => (m.file === m.to && m.caption ? [m.caption] : [])),
      );
      const owners = new Map<string, Move>();
      for (const m of moves)
        if (m.caption && !kept.has(m.caption) && !owners.has(m.caption)) owners.set(m.caption, m);
      await eachAtOnce(moves, MOVE_AT_ONCE, async (m) => {
        if (m.caption && owners.get(m.caption) !== m)
          await fs.copyFile(at(m.caption), at(`${m.temp}.txt`), fs.constants.COPYFILE_EXCL);
      });
      /** The converted originals' sizes: a crop is kept for the file it was made on. */
      const was = new Map<string, number>();
      await eachAtOnce(moves, MOVE_AT_ONCE, async (m) => {
        if (m.caption && owners.get(m.caption) === m)
          await movePath(at(m.caption), at(`${m.temp}.txt`));
        if (m.convert) {
          await movePath(part(m), at(`${m.temp}.png`));
          was.set(m.file, (await fs.stat(at(m.file))).size);
          // Only once its PNG is in the folder.
          await fs.rm(at(m.file), { maxRetries: 5, retryDelay: 50 });
        } else await movePath(at(m.file), at(`${m.temp}.png`));
      });

      // A caption without an image under a name an image now takes isn't that image's.
      const taken = new Set(moves.map((m) => `${stemOf(m.to)}.txt`));
      const orphans = (await fs.readdir(ref.dir)).filter((f) => taken.has(f.toLowerCase()));
      if (orphans.length) await fs.mkdir(trash, { recursive: true });
      await eachAtOnce(orphans, MOVE_AT_ONCE, (f) => movePath(at(f), path.join(trash, f)));

      await eachAtOnce(moves, MOVE_AT_ONCE, async (m) => {
        await movePath(at(`${m.temp}.png`), at(m.to));
        if (m.caption) await movePath(at(`${m.temp}.txt`), at(`${stemOf(m.to)}.txt`));
      });

      await inDatasetQueue(ref.dir, async () => {
        const { crops } = await readCrops(ref.dir);
        const from = new Map(moves.map((m) => [m.file, m]));
        const targets = new Set(moves.map((m) => m.to));
        if (!Object.keys(crops).some((k) => from.has(k) || targets.has(k))) return;
        const next: DatasetCrops["crops"] = {};
        for (const [file, saved] of Object.entries(crops)) {
          const m = from.get(file);
          if (!m) {
            // One left under a name an image now takes was another file's.
            if (!targets.has(file)) next[file] = saved;
          } else if (!m.convert) next[m.to] = saved;
          // A crop made on the original holds for its PNG: the same picture, upright.
          else if (saved.bytes === was.get(m.file))
            next[m.to] = { ...saved, bytes: (await fs.stat(at(m.to))).size };
        }
        await writeCrops(ref.dir, next);
      });
      // Kept duplicates follow their images, as crops do.
      await inDatasetQueue(ref.dir, async () => {
        const kept = await readKept(ref.dir);
        if (!kept.length) return;
        const from = new Map(moves.map((m) => [m.file, m.to]));
        const targets = new Set(from.values());
        const named = (f: string) => from.get(f) ?? (targets.has(f) ? [] : f);
        await writeKept(
          ref.dir,
          kept.map((s) => s.flatMap(named)).filter((s) => s.length > 1),
        );
      });
      return { renamed: moves.length, converted: converts.length };
    } finally {
      await Promise.all(converts.map((m) => removePart(part(m)).catch(() => undefined)));
    }
  }

  /**
   * Rename a dataset's folder (in the training folder it's in); its removed images and its place
   * in the groups follow, and a running duplicate check stops. Jobs follow in
   * TrainingJobs.renameDataset.
   */
  async rename(ref: DatasetRef, to: string): Promise<DatasetRef> {
    const valid = DatasetName.safeParse(to);
    if (!valid.success)
      throw new HttpError(400, valid.error.issues[0]?.message ?? "That name won't do.", "bad_name");
    if (to === ref.name) return ref;
    const taken = await this.find(to).then(
      () => true,
      () => false,
    );
    if (taken) throw new HttpError(409, `There's already a dataset named "${to}".`, "exists");
    await this.stopDuplicates(ref);
    this.checks.delete(ref.dir);
    const next = { ...ref, name: to, dir: path.join(path.dirname(ref.dir), to) };
    await movePath(ref.dir, next.dir);
    if (await exists(this.removedDir(ref)))
      await movePath(this.removedDir(ref), this.removedDir(next));
    await this.groups.rename(ref.name, to);
    return next;
  }

  /** Move a whole dataset to the profile's trash; it leaves its group. */
  async trash(ref: DatasetRef): Promise<void> {
    await this.stopDuplicates(ref);
    this.checks.delete(ref.dir);
    const target = await freePath(this.trashDir(ref));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await movePath(ref.dir, target);
    // Its removed images go with it, so a new dataset of that name starts with none.
    if (await exists(this.removedDir(ref)))
      await movePath(this.removedDir(ref), path.join(target, "_removed"));
    await this.groups.forget(ref.name);
  }

  /**
   * Put a dataset back from the profile's trash (Settings → Trash) into the main library, under
   * the name its folder has there (the trash calls a second one "steve (2)"). The removed images
   * that went with it go back to its Removed view. Returns its name.
   */
  async untrash(dir: string): Promise<string> {
    const name = path.basename(dir).replace(/ \(\d+\)$/, "");
    if (!DatasetName.safeParse(name).success)
      throw new HttpError(
        409,
        `"${path.basename(dir)}" isn't a name a dataset can have. Rename its folder in the trash, then put it back.`,
        "bad_name",
      );
    const [main] = await this.libraries();
    if (!main)
      throw new HttpError(409, "Add a training folder first (Settings → Folders).", "no_folder");
    const taken = await this.find(name).then(
      () => true,
      () => false,
    );
    if (taken)
      throw new HttpError(
        409,
        `There's already a dataset named "${name}". Rename or delete it, then put this one back.`,
        "exists",
      );
    const ref = { name, dir: path.join(main, name), profileId: this.profiles.active ?? "" };
    const removed = path.join(dir, "_removed");
    if ((await exists(removed)) && !(await exists(this.removedDir(ref)))) {
      await fs.mkdir(path.dirname(this.removedDir(ref)), { recursive: true });
      await movePath(removed, this.removedDir(ref));
    }
    await fs.mkdir(main, { recursive: true });
    await movePath(dir, ref.dir);
    return name;
  }

  /** An image's file, or its thumbnail (made once, kept in runtime/cache/). */
  async imageFile(ref: DatasetRef, file: string, size: number | null): Promise<string> {
    return this.fileOrThumb(ref, resolveInside(ref.dir, imageName(file)), size);
  }

  private async fileOrThumb(ref: DatasetRef, abs: string, size: number | null): Promise<string> {
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) throw new HttpError(404, "That image isn't in the dataset any more.", "gone");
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

  /**
   * Copy a dataset's images and captions into `target`, keeping what's there already, leaving out
   * the images under `minSize` (and their captions). An image with a crop is written cropped
   * (upright first, in its own format), never scaled: OneTrainer fits each one to its bucket at the
   * job's resolution. An image without a caption gets `defaultCaption` as one, when there's one
   * (OneTrainer reads captions only from .txt files). The library keeps the original.
   */
  async copyInto(
    ref: DatasetRef,
    target: string,
    minSize: number | null = null,
    defaultCaption = "",
  ): Promise<void> {
    await fs.mkdir(target, { recursive: true });
    const files = await fs.readdir(ref.dir);
    const names = new Set(files.map((f) => f.toLowerCase()));
    const { crops } = await readCrops(ref.dir);
    const copy = (f: string) =>
      fs
        .copyFile(path.join(ref.dir, f), path.join(target, f), fs.constants.COPYFILE_EXCL)
        .catch((e: NodeJS.ErrnoException) => {
          if (e.code !== "EEXIST") throw e;
        });
    for (const file of files.filter((f) => DATASET_IMAGE.test(f))) {
      const src = path.join(ref.dir, file);
      const shape = await trainingSize(src);
      const saved = crops[file]
        ? cropFor(crops[file], { ...shape, bytes: (await fs.stat(src)).size })
        : null;
      if (smallForTraining({ ...shape, crop: saved }, minSize)) continue;
      const caption = `${stemOf(file)}.txt`;
      if (names.has(caption.toLowerCase())) await copy(caption);
      else if (defaultCaption.trim())
        await writeFileIfAbsent(path.join(target, caption), defaultCaption.trim());
      if (saved) await writeCropped(src, path.join(target, file), saved);
      else await copy(file);
    }
  }
}
