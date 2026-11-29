/**
 * Settings → Trash (shared/trash.ts): the open profile's trash folder, one section per folder in
 * it. Reading it and opening it never make the folder. Empty deletes for good, and only ever
 * inside the trash: a section is one direct child folder of it, named by a request, so the name
 * is checked before anything is removed. The gallery's trashed images also have rows in the
 * profile database, so the gallery empties its own first.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { EmptiedTrash, TrashReport } from "../../shared/trash.ts";
import { resolveInside } from "../lib/fsx.ts";
import { HttpError } from "../lib/http.ts";
import type { ProfileService } from "./profiles.ts";

export interface TrashDeps {
  profiles: ProfileService;
  /** Deletes the gallery's trashed images and their rows. */
  emptyGallery: () => Promise<unknown>;
}

const GALLERY = "gallery";

/** The files under a folder and their bytes; links aren't followed. */
async function measure(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      const inside = await measure(abs);
      files += inside.files;
      bytes += inside.bytes;
    } else {
      files++;
      bytes += (await fs.lstat(abs).catch(() => null))?.size ?? 0;
    }
  }
  return { files, bytes };
}

export class TrashService {
  private readonly deps: TrashDeps;

  constructor(deps: TrashDeps) {
    this.deps = deps;
  }

  /** The open profile's trash folder (which may not exist). */
  private root(): string {
    const id = this.deps.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return path.join(this.deps.profiles.dir(id), "trash");
  }

  /** The trash's folders, by name. */
  private async folders(root: string): Promise<string[]> {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  }

  /** A section's folder: one real folder directly in the trash, never the trash itself or beyond. */
  private async section(root: string, name: string): Promise<string> {
    if (!name.trim() || name === "." || name === ".." || /[\\/]/.test(name))
      throw new HttpError(400, "That isn't a part of the trash.", "bad_section");
    const dir = resolveInside(root, name);
    const stat = await fs.lstat(dir).catch(() => null);
    if (path.dirname(dir) !== root || !stat?.isDirectory())
      throw new HttpError(404, "That part of the trash isn't there any more.", "no_section");
    return dir;
  }

  async report(): Promise<TrashReport> {
    const root = this.root();
    const sections: TrashReport["sections"] = [];
    for (const id of await this.folders(root)) {
      const size = await measure(path.join(root, id));
      // A folder left empty (the gallery's, once its images are restored) holds nothing.
      if (size.files) sections.push({ id, ...size });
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
}
