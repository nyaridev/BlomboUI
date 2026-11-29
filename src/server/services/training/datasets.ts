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
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { salvage } from "../../../shared/salvage.ts";
import {
  DATASET_CROPS_FILE,
  DATASET_IMAGE,
  DATASET_SETTINGS_FILE,
  DATASET_THUMB,
  DatasetCrops,
  type DatasetDetail,
  type DatasetDuplicates,
  type DatasetImage,
  DatasetName,
  DatasetSettings,
  type DuplicateCheckState,
  exportSize,
  type ImageCrop,
  type RemovedDatasetImage,
  RemovedImageId,
  SavedCrop,
  smallForTraining,
  type TrainingDataset,
  type TrainingSize,
  trainingCrop,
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
 * Changes to a dataset's crops file, one at a time per folder: each reads, changes and writes the
 * whole file, and auto-saved crops (with undo) come quickly.
 */
const cropQueues = new Map<string, Promise<unknown>>();
function inCropQueue<T>(dir: string, change: () => Promise<T>): Promise<T> {
  const run = (cropQueues.get(dir) ?? Promise.resolve()).catch(() => undefined).then(change);
  cropQueues.set(dir, run);
  void run
    .finally(() => {
      if (cropQueues.get(dir) === run) cropQueues.delete(dir);
    })
    .catch(() => undefined);
  return run;
}

const writeCrops = (dir: string, crops: DatasetCrops["crops"]) =>
  writeJsonAtomic(path.join(dir, DATASET_CROPS_FILE), { version: 1, crops });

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

/**
 * Write `src` at `target` upright, cropped to `crop` and then sized to `size` (either may be
 * null), in its own format; never over a file.
 */
async function writeTrained(
  src: string,
  target: string,
  crop: ImageCrop | null,
  size: { width: number; height: number } | null,
): Promise<void> {
  if (await exists(target)) return;
  const part = target + PART_SUFFIX;
  let image = sharp(src, { failOn: "none" }).rotate();
  if (crop) image = image.extract({ left: crop.x, top: crop.y, width: crop.w, height: crop.h });
  if (size) image = image.resize(size.width, size.height, { fit: "fill", kernel: "lanczos3" });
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

interface Check {
  state: DuplicateCheckState;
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

  urls(name: string, file: string): Pick<DatasetImage, "url" | "thumb"> {
    const url = `/api/training/datasets/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`;
    return { url, thumb: `${url}?size=${DATASET_THUMB}` };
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
        out.push({
          name: e.name,
          images: images.length,
          captioned,
          cover: images[0] ? this.urls(e.name, images[0]).thumb : null,
          repeats: (await readDatasetSettings(dir)).repeats,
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
          const bytes = (await fs.stat(abs).catch(() => null))?.size ?? 0;
          return {
            file,
            caption: await fs
              .readFile(path.join(ref.dir, `${stemOf(file)}.txt`), "utf8")
              .catch(() => null),
            ...this.urls(ref.name, file),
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
    await inCropQueue(ref.dir, async () => {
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
   * Look for duplicates in a dataset (the same file, the same picture resized or mirrored, or a
   * part of another), or join the check that's running. Null when it was stopped.
   */
  checkDuplicates(ref: DatasetRef): Promise<DatasetDuplicates | null> {
    const known = this.checks.get(ref.dir);
    if (known?.run) return known.run;
    const check: Check = {
      state: { ...NO_CHECK, running: true, result: known?.state.result ?? null },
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
        (result) => {
          check.state = { ...check.state, running: false, result: result ?? check.state.result };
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
    await inCropQueue(ref.dir, async () => {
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
      await inCropQueue(ref.dir, async () => {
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
   * Copy a dataset's images and captions into `target`, keeping what's there already. An image
   * with a crop to train with (`trainingCrop`: its own, or the Dimensions shape) is written
   * cropped, and one the training size scales (`exportSize`: up to the shorter edge, or to the
   * dimensions) written at that size (upright first, in its own format); the library keeps the
   * original.
   */
  async copyInto(
    ref: DatasetRef,
    target: string,
    size: TrainingSize | null = null,
    /** Leave out the images under `size` (and their captions) instead of scaling them up. */
    skipSmall = false,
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
      const crop = trainingCrop(shape, saved, size);
      if (skipSmall && smallForTraining({ ...shape, crop: saved }, size)) continue;
      const caption = `${stemOf(file)}.txt`;
      if (names.has(caption.toLowerCase())) await copy(caption);
      const scaled =
        shape.width && shape.height
          ? exportSize(
              crop
                ? { width: crop.w, height: crop.h }
                : (shape as { width: number; height: number }),
              size,
            )
          : null;
      if (crop || scaled) await writeTrained(src, path.join(target, file), crop, scaled);
      else await copy(file);
    }
  }
}
