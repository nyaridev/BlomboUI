/**
 * The dataset library (ADR-0023 §3, §6): `_datasets/<name>/` in the training folders, each a
 * folder of images with a same-named .txt caption each. New datasets go into the main training
 * folder; when two training folders hold one of the same name, the higher wins, like jobs. A
 * job's library rows are copied into its own `dataset/<part>_<repeats>/` on its first start, so
 * editing a dataset afterwards doesn't change a job that has started.
 *
 * The training folders are the user's: this adds images and captions, rewrites captions, and
 * moves deleted images and datasets to the profile's trash. A name clash is judged by stem (the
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
  DATASET_IMAGE,
  DATASET_SETTINGS_FILE,
  DATASET_THUMB,
  type DatasetDetail,
  type DatasetDuplicates,
  type DatasetImage,
  DatasetSettings,
  type DuplicateCheckState,
  type TrainingDataset,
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

/** A plain image file name from a request, or a 400. */
function imageName(file: string): string {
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

  private urls(name: string, file: string): Pick<DatasetImage, "url" | "thumb"> {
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
    return {
      name: ref.name,
      path: ref.dir,
      images: await Promise.all(
        images.map(async (file) => {
          const abs = path.join(ref.dir, file);
          return {
            file,
            caption: await fs
              .readFile(path.join(ref.dir, `${stemOf(file)}.txt`), "utf8")
              .catch(() => null),
            ...this.urls(ref.name, file),
            ...(await trainingSize(abs)),
            bytes: (await fs.stat(abs).catch(() => null))?.size ?? 0,
          };
        }),
      ),
      settings: await readDatasetSettings(ref.dir),
    };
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

  /** Move an image and its caption to the profile's trash. */
  async trashImage(ref: DatasetRef, file: string): Promise<void> {
    const image = resolveInside(ref.dir, imageName(file));
    if (!(await exists(image)))
      throw new HttpError(404, "That image isn't in the dataset any more.", "gone");
    const trash = this.trashDir(ref);
    await fs.mkdir(trash, { recursive: true });
    await movePath(image, await freePath(path.join(trash, file)));
    const caption = path.join(ref.dir, `${stemOf(file)}.txt`);
    if (await exists(caption))
      await movePath(caption, await freePath(path.join(trash, `${stemOf(file)}.txt`)));
  }

  /** Move a whole dataset to the profile's trash; it leaves its group. */
  async trash(ref: DatasetRef): Promise<void> {
    await this.stopDuplicates(ref);
    this.checks.delete(ref.dir);
    const target = await freePath(this.trashDir(ref));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await movePath(ref.dir, target);
    await this.groups.forget(ref.name);
  }

  /** An image's file, or its thumbnail (made once, kept in runtime/cache/). */
  async imageFile(ref: DatasetRef, file: string, size: number | null): Promise<string> {
    const abs = resolveInside(ref.dir, imageName(file));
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

  /** Copy a dataset's images and captions into `target`, keeping what's there already. */
  async copyInto(ref: DatasetRef, target: string): Promise<void> {
    await fs.mkdir(target, { recursive: true });
    const files = await fs.readdir(ref.dir);
    const names = new Set(files.map((f) => f.toLowerCase()));
    for (const file of files.filter((f) => DATASET_IMAGE.test(f))) {
      const caption = `${stemOf(file)}.txt`;
      for (const f of names.has(caption.toLowerCase()) ? [file, caption] : [file])
        await fs
          .copyFile(path.join(ref.dir, f), path.join(target, f), fs.constants.COPYFILE_EXCL)
          .catch((e: NodeJS.ErrnoException) => {
            if (e.code !== "EEXIST") throw e;
          });
    }
  }
}
