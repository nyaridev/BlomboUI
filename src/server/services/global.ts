/**
 * Global (ADR-0026): the app-wide list of models and wildcard files shared with every profile,
 * data/global.json. Sharing adds an entry pointing at the file where it is; nothing moves. The
 * owner's renames, moves and trash report here (`pathsMoved`, `pathsRemoved`) so entries follow.
 * Changes are read-modify-write, so they run one at a time.
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  type GlobalList,
  nameInKind,
  readGlobalList,
  type SharedModel,
  type SharedWildcard,
} from "../../shared/global.ts";
import { writeJsonAtomic } from "../lib/fsx.ts";
import { HttpError } from "../lib/http.ts";

export interface GlobalDeps {
  /** data/global.json */
  file: string;
  /** The list changed: model and wildcard lists (and ComfyUI's) should follow. */
  onChanged: () => void;
}

/** A path compared the way Windows does (case-insensitive, resolved). */
const norm = (p: string) => path.resolve(p).toLowerCase();

/** `p` with `from` (itself or a folder above it) replaced by `to`, or null when it isn't under. */
function moved(p: string, from: string, to: string): string | null {
  const a = norm(p);
  const f = norm(from);
  if (a === f) return to;
  if (!a.startsWith(f + path.sep.toLowerCase())) return null;
  return path.join(to, path.resolve(p).slice(path.resolve(from).length + 1));
}

const toRel = (p: string) => p.split(path.sep).join("/");

export class GlobalService {
  private readonly deps: GlobalDeps;
  private cached: GlobalList | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: GlobalDeps) {
    this.deps = deps;
  }

  /** Where the list lives (the bridge reads it there). */
  get file(): string {
    return this.deps.file;
  }

  async get(): Promise<GlobalList> {
    if (this.cached) return this.cached;
    let raw: unknown = {};
    try {
      raw = JSON.parse((await fs.readFile(this.deps.file, "utf8")).replace(/^﻿/, ""));
    } catch {
      // No list yet (or unreadable): nothing is shared.
    }
    this.cached = readGlobalList(raw);
    return this.cached;
  }

  async models(): Promise<SharedModel[]> {
    return (await this.get()).models;
  }

  /**
   * The shared wildcard files as lookup roots (one per wildcards folder, only its shared files),
   * leaving out the folders in `own`: a profile already reads those whole.
   */
  async wildcardRoots(
    own: readonly string[] = [],
  ): Promise<Array<{ path: string; files: string[] }>> {
    const mine = new Set(own.filter((p) => p.trim()).map(norm));
    const roots = new Map<string, { path: string; files: string[] }>();
    for (const w of (await this.get()).wildcards) {
      if (mine.has(norm(w.root))) continue;
      const root = roots.get(norm(w.root)) ?? { path: w.root, files: [] };
      root.files.push(w.file);
      roots.set(norm(w.root), root);
    }
    return [...roots.values()];
  }

  /** The shared wildcard files in these folders (the profile's own shares), as roots. */
  async ownWildcardRoots(
    own: readonly string[],
  ): Promise<Array<{ path: string; files: string[] }>> {
    const mine = new Set(own.filter((p) => p.trim()).map(norm));
    const all = (await this.get()).wildcards.filter((w) => mine.has(norm(w.root)));
    return own
      .filter((p) => p.trim())
      .map((p) => ({
        path: p,
        files: all.filter((w) => norm(w.root) === norm(p)).map((w) => w.file),
      }))
      .filter((r) => r.files.length);
  }

  /** Share one of a profile's wildcard files (a YAML file shares every wildcard in it). */
  shareWildcard(entry: Omit<SharedWildcard, "profile" | "at">, profile: string): Promise<void> {
    return this.update((list) => {
      if (list.wildcards.some((w) => norm(w.path) === norm(entry.path))) return false;
      list.wildcards.push({ ...entry, profile, at: new Date().toISOString() });
      return true;
    });
  }

  /** Stop sharing the wildcard file at this path. */
  unshareWildcard(file: string): Promise<void> {
    return this.update((list) => {
      const before = list.wildcards.length;
      list.wildcards = list.wildcards.filter((w) => norm(w.path) !== norm(file));
      if (list.wildcards.length === before)
        throw new HttpError(404, "That wildcard isn't shared.", "not_shared");
      return true;
    });
  }

  /** Run a change on the current list; `change` returns false when it changed nothing. */
  private update(change: (list: GlobalList) => boolean): Promise<void> {
    const run = this.chain.then(async () => {
      const list = structuredClone(await this.get());
      if (!change(list)) return;
      await writeJsonAtomic(this.deps.file, list);
      this.cached = list;
      this.deps.onChanged();
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Share one of a profile's own models. Sharing it again changes nothing. */
  shareModel(model: Omit<SharedModel, "profile" | "at">, profile: string): Promise<void> {
    return this.update((list) => {
      if (list.models.some((m) => norm(m.path) === norm(model.path))) return false;
      const clash = list.models.find((m) => m.kind === model.kind && m.name === model.name);
      if (clash)
        throw new HttpError(
          409,
          `Another shared model is already called "${model.name}". Rename this one first, or stop sharing the other.`,
          "shared_clash",
        );
      list.models.push({ ...model, profile, at: new Date().toISOString() });
      return true;
    });
  }

  /** Stop sharing the model at this path. */
  unshareModel(file: string): Promise<void> {
    return this.update((list) => {
      const before = list.models.length;
      list.models = list.models.filter((m) => norm(m.path) !== norm(file));
      if (list.models.length === before)
        throw new HttpError(404, "That model isn't shared.", "not_shared");
      return true;
    });
  }

  /** Files or folders moved (renames too): entries at or under `from` follow to `to`. */
  pathsMoved(moves: Array<{ from: string; to: string }>): Promise<void> {
    return this.update((list) => {
      let changed = false;
      list.models = list.models.map((m) => {
        for (const { from, to } of moves) {
          const next = moved(m.path, from, to);
          if (!next) continue;
          const id = toRel(path.relative(m.root, next));
          const name = nameInKind(m.kind, id);
          // Moved out of its kind folder: it can't be a model of that kind anymore.
          if (!name || id.startsWith("..")) continue;
          changed = true;
          return { ...m, path: next, id, name };
        }
        return m;
      });
      list.wildcards = list.wildcards.map((w) => {
        for (const { from, to } of moves) {
          const next = moved(w.path, from, to);
          if (!next) continue;
          changed = true;
          return { ...w, path: next, file: toRel(path.relative(w.root, next)) };
        }
        return w;
      });
      return changed;
    });
  }

  /** Files or folders went to the trash: entries at or under them are dropped. */
  pathsRemoved(paths: string[]): Promise<void> {
    return this.update((list) => {
      const gone = (p: string) => paths.some((r) => moved(p, r, r) !== null);
      const models = list.models.filter((m) => !gone(m.path));
      const wildcards = list.wildcards.filter((w) => !gone(w.path));
      if (models.length === list.models.length && wildcards.length === list.wildcards.length)
        return false;
      list.models = models;
      list.wildcards = wildcards;
      return true;
    });
  }
}
