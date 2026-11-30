/**
 * Settings → Trash (shared/trash.ts): the open profile's trash folder, one section per folder in
 * it. Reading it and opening it never make the folder. Empty deletes for good, and only ever
 * inside the trash: a section is one direct child folder of it, named by a request, so the name
 * must be one the trash lists before anything is removed. The gallery's trashed images also have
 * rows in the profile database, so the gallery empties its own first.
 *
 * A section's items are what was removed together. Five kinds are known by where they sit and are
 * put back by the service that owns them (`restore` in the deps): a gallery image
 * (`gallery/<id>/`, with a row), a dataset's removed image (`training/_removed/<dataset>/<id>/`),
 * a dataset (`training/_datasets/<name>/`), a training job (`training/<name>/` with a job.json)
 * and a workflow (`workflows/<id>-<time>/`). Anything else is listed as it lies, without Restore.
 * An item to restore is looked up in this listing, and a picture's path is walked name by name
 * through the folders' own listings, so a request's text never becomes a path.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { TrashEntry } from "../../shared/gallery.ts";
import { DATASET_IMAGE } from "../../shared/training.ts";
import {
  type EmptiedTrash,
  type RestoredTrash,
  TRASH_THUMB,
  type TrashItem,
  type TrashReport,
} from "../../shared/trash.ts";
import { exists } from "../lib/fsx.ts";
import { HttpError } from "../lib/http.ts";
import { ThumbCache } from "../lib/thumbs.ts";
import type { ProfileService } from "./profiles.ts";

export const TRASH_KINDS = ["gallery", "dataset-image", "dataset", "job", "workflow"] as const;
export type TrashKind = (typeof TRASH_KINDS)[number];

/** One item, as the trash lists it. */
export interface TrashUnit {
  /** Its place in the section, "/" between folders. */
  id: string;
  abs: string;
  /** What it is, when Restore can put it back. */
  kind: TrashKind | null;
  name: string;
  detail: string;
  /** Its row in the gallery's trash list (size and picture come from there). */
  row?: TrashEntry;
}

export interface TrashDeps {
  profiles: ProfileService;
  runtimeDir: string;
  /** The gallery's trashed images, as its database lists them. */
  galleryTrash: () => TrashEntry[];
  /** Deletes the gallery's trashed images and their rows. */
  emptyGallery: () => Promise<unknown>;
  /** Puts one item back; returns the name it has now. Each kind's owner does its own. */
  restore: Record<TrashKind, (unit: TrashUnit) => Promise<string>>;
}

const GALLERY = "gallery";
/** Pictures a thumbnail is made of. */
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
/** Entries looked at for an item's first picture. */
const PICTURE_SEARCH = 300;

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

async function entries(dir: string) {
  const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return list.sort((a, b) => byName(a.name, b.name));
}

/** The files under a folder (or the one file) and their bytes; links aren't followed. */
async function measure(target: string): Promise<{ files: number; bytes: number; only: string }> {
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) return { files: 0, bytes: 0, only: "" };
  if (!stat.isDirectory()) return { files: 1, bytes: stat.size, only: path.basename(target) };
  let files = 0;
  let bytes = 0;
  let only = "";
  for (const e of await entries(target)) {
    const inside = await measure(path.join(target, e.name));
    files += inside.files;
    bytes += inside.bytes;
    if (inside.files) only = inside.only;
  }
  // The name of its one file, for a folder that only wraps it.
  return { files, bytes, only: files === 1 ? only : "" };
}

/** The first picture in a folder (its own files before its folders'), or the file itself. */
async function firstPicture(target: string): Promise<string | null> {
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) return null;
  if (!stat.isDirectory()) return PICTURE.test(target) ? target : null;
  const queue = [target];
  let seen = 0;
  for (let dir = queue.shift(); dir && seen < PICTURE_SEARCH; dir = queue.shift()) {
    const list = await entries(dir);
    seen += list.length;
    const hit = list.find((e) => !e.isDirectory() && PICTURE.test(e.name));
    if (hit) return path.join(dir, hit.name);
    queue.push(...list.filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)));
  }
  return null;
}

/** A trashed workflow's id and name, from its manifest. */
async function workflowOf(dir: string): Promise<{ id: string; name: string } | null> {
  try {
    const m = JSON.parse(await fs.readFile(path.join(dir, "workflow.json"), "utf8"));
    return typeof m?.id === "string" && typeof m.name === "string" ? m : null;
  } catch {
    return null;
  }
}

export class TrashService {
  private readonly deps: TrashDeps;
  private readonly thumbs = new Map<string, ThumbCache>();

  constructor(deps: TrashDeps) {
    this.deps = deps;
  }

  private profileId(): string {
    const id = this.deps.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return id;
  }

  /** The open profile's trash folder (which may not exist). */
  private root(): string {
    return path.join(this.deps.profiles.dir(this.profileId()), "trash");
  }

  /** The trash's folders, by name. */
  private async folders(root: string): Promise<string[]> {
    return (await entries(root)).filter((e) => e.isDirectory()).map((e) => e.name);
  }

  /**
   * A section's folder. The name must be exactly one the trash lists, so the path is never made
   * from a request's text: "..", "a/b" and names Windows would read as another folder ("gallery.",
   * ".. ") name nothing.
   */
  private async section(root: string, name: string): Promise<string> {
    if (!(await this.folders(root)).includes(name))
      throw new HttpError(404, "That part of the trash isn't there any more.", "no_section");
    return path.join(root, name);
  }

  async report(): Promise<TrashReport> {
    const root = this.root();
    const sections: TrashReport["sections"] = [];
    for (const id of await this.folders(root)) {
      const { files, bytes } = await measure(path.join(root, id));
      // A folder left empty (the gallery's, once its images are restored) holds nothing.
      if (files) sections.push({ id, files, bytes });
    }
    return { sections };
  }

  /** The trash's folder or one section's, to show in the file manager. */
  async folder(section?: string): Promise<string> {
    const root = this.root();
    if (section !== undefined) return this.section(root, section);
    if (!(await this.folders(root)).length)
      throw new HttpError(404, "The trash is empty.", "no_trash");
    return root;
  }

  /** Delete a section's files for good, or every section's. Returns how many files went. */
  async empty(section?: string): Promise<EmptiedTrash> {
    const root = this.root();
    const dirs =
      section === undefined
        ? (await this.folders(root)).map((name) => path.join(root, name))
        : [await this.section(root, section)];
    let deleted = 0;
    for (const dir of dirs) {
      deleted += (await measure(dir)).files;
      if (path.basename(dir).toLowerCase() === GALLERY) await this.deps.emptyGallery();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
    return { deleted };
  }

  /* ── items ───────────────────────────────────────────────────────────── */

  /** A section's items, each with what it is when its place says so. Listings only: no sizes. */
  private async units(root: string, section: string): Promise<TrashUnit[]> {
    const dir = await this.section(root, section);
    const unit = (id: string, more: Partial<TrashUnit> = {}): TrashUnit => ({
      id,
      abs: path.join(dir, ...id.split("/")),
      kind: null,
      name: id.split("/").pop() ?? id,
      detail: "",
      ...more,
    });
    const children = await entries(dir);
    const folders = async (...rel: string[]) =>
      (await entries(path.join(dir, ...rel))).filter((e) => e.isDirectory()).map((e) => e.name);

    if (section === GALLERY) {
      const rows = new Map(this.deps.galleryTrash().map((t) => [t.id, t]));
      return children
        .map((e) => {
          const row = e.isDirectory() ? rows.get(e.name) : undefined;
          return row ? unit(e.name, { kind: "gallery", name: row.name, row }) : unit(e.name);
        })
        .sort((a, b) => (b.row?.trashedAt ?? 0) - (a.row?.trashedAt ?? 0));
    }

    if (section === "training") {
      const out: TrashUnit[] = [];
      for (const e of children) {
        if (e.isDirectory() && e.name === "_removed") {
          // One folder per removal, newest first within a dataset (their names start with the time).
          for (const dataset of await folders("_removed"))
            for (const id of (await folders("_removed", dataset)).reverse()) {
              const files = await entries(path.join(dir, "_removed", dataset, id));
              out.push(
                unit(`_removed/${dataset}/${id}`, {
                  kind: "dataset-image",
                  name: files.find((f) => DATASET_IMAGE.test(f.name))?.name ?? id,
                  detail: `Removed from ${dataset}`,
                }),
              );
            }
        } else if (e.isDirectory() && e.name === "_datasets") {
          for (const name of await folders("_datasets"))
            out.push(unit(`_datasets/${name}`, { kind: "dataset", detail: "Dataset" }));
        } else if (
          e.isDirectory() &&
          !e.name.startsWith("_") &&
          // Without one it only holds parts removed from a job, or its earlier runs (Restart
          // training: `run <time>/`).
          (await exists(path.join(dir, e.name, "job.json")))
        ) {
          out.push(unit(e.name, { kind: "job", detail: "Training job" }));
        } else out.push(unit(e.name));
      }
      return out;
    }

    if (section === "workflows") {
      const out: TrashUnit[] = [];
      for (const e of children) {
        const m = e.isDirectory() ? await workflowOf(path.join(dir, e.name)) : null;
        if (!m) out.push(unit(e.name));
        // "<id>-<time>" is the workflow as it was removed; "<id>-before-edit-<time>" a copy
        // made before a save from ComfyUI, which isn't the workflow.
        else if (e.name.startsWith(`${m.id}-`) && /^\d+$/.test(e.name.slice(m.id.length + 1)))
          out.push(unit(e.name, { kind: "workflow", name: m.name, detail: "Workflow" }));
        else out.push(unit(e.name, { name: m.name, detail: "Before an edit in ComfyUI" }));
      }
      return out;
    }

    return children.map((e) => unit(e.name));
  }

  /** A section's items with their sizes and pictures. */
  async items(section: string): Promise<TrashItem[]> {
    const root = this.root();
    const out: TrashItem[] = [];
    for (const u of await this.units(root, section)) {
      if (u.row) {
        out.push({
          id: u.id,
          name: u.name,
          detail: "",
          files: 1,
          bytes: u.row.size,
          thumb: u.row.thumb,
          restorable: true,
        });
        continue;
      }
      const size = await measure(u.abs);
      if (!size.files) continue;
      const picture = await firstPicture(u.abs);
      const stat = picture ? await fs.stat(picture).catch(() => null) : null;
      const query = new URLSearchParams({ section, item: u.id });
      out.push({
        id: u.id,
        // A folder named by a time that wraps one file is that file.
        name: u.kind || !size.only ? u.name : size.only,
        detail: u.detail,
        files: size.files,
        bytes: size.bytes,
        thumb: stat ? `/api/trash/thumb?${query}&v=${stat.size}-${Math.round(stat.mtimeMs)}` : null,
        restorable: u.kind !== null,
      });
    }
    return out;
  }

  /**
   * An item's thumbnail. Its path is walked one name at a time, each found in the folder's own
   * listing, so it can only ever be something in that section.
   */
  async thumbFile(section: string, item: string): Promise<string> {
    const profileId = this.profileId();
    let target = await this.section(this.root(), section);
    for (const part of item.split("/")) {
      if (!(await fs.readdir(target).catch(() => [] as string[])).includes(part))
        throw new HttpError(404, "That isn't in the trash any more.", "no_item");
      target = path.join(target, part);
    }
    const picture = await firstPicture(target);
    const stat = picture ? await fs.stat(picture).catch(() => null) : null;
    if (!picture || !stat) throw new HttpError(404, "That has no picture.", "no_picture");
    let cache = this.thumbs.get(profileId);
    if (!cache) {
      cache = new ThumbCache(
        path.join(this.deps.runtimeDir, "cache", profileId, "thumbs", "trash"),
      );
      this.thumbs.set(profileId, cache);
    }
    return cache.get(picture, `${stat.size}-${stat.mtimeMs}`, TRASH_THUMB);
  }

  /** Put one item back where it was. Its kind and folder come from the trash's own listing. */
  async restore(section: string, item: string): Promise<RestoredTrash> {
    const unit = (await this.units(this.root(), section)).find((u) => u.id === item);
    if (!unit) throw new HttpError(404, "That isn't in the trash any more.", "no_item");
    if (!unit.kind)
      throw new HttpError(
        409,
        "Blombo doesn't know where that was. Open its folder and move it back by hand.",
        "not_restorable",
      );
    return { name: await this.deps.restore[unit.kind](unit) };
  }
}
