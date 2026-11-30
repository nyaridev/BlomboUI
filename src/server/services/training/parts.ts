/**
 * Get base model (ADR-0023 §5): the parts a model preset needs, which are already here, and
 * downloads for the rest through the download queue, one part at a time.
 *
 *  - `models` parts (a model a job trains from, its text encoder, its VAE) go into the trainer's
 *    own models folder (MODELS_PATH, `models/<kind folder>/<name>`), not the profile's: training
 *    files stay out of the models the profile generates with. One already in any of the profile's
 *    models folders (same kind, same file name) counts as there, and nothing is downloaded.
 *  - `hub` parts go into the trainer's Hugging Face cache laid out as huggingface_hub keeps it
 *    (`hub/models--<owner>--<name>/snapshots/<commit>/<path>` and `refs/main`), so ai-toolkit
 *    finds each file there instead of downloading it. A repo that moves on after that gets the
 *    new commit's files downloaded by ai-toolkit on the job's start.
 *  - `aitk` parts go into ai-toolkit's own models folder (MODELS_PATH) in ComfyUI's layout,
 *    where its loaders look for them by name.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { kindFolder } from "../../../shared/downloads.ts";
import {
  type LocalFilePick,
  TRAINER_ROOT,
  type TrainingPart,
  type TrainingPartStatus,
} from "../../../shared/training.ts";
import { resolveInside, writeFileAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import type { DownloadQueue } from "../downloads.ts";
import type { ModelService } from "../models.ts";
import type { ProfileService } from "../profiles.ts";
import type { TrainingHub } from "./hub.ts";
import type { TrainingJobs } from "./jobs.ts";

/* ── paths (pure) ─────────────────────────────────────────────────────────── */

/** huggingface_hub's folder for a model repo, inside the trainer's cache (HF_HOME/hub). */
export function hubRepoFolder(repo: string): string {
  return `huggingface/hub/models--${repo.replace("/", "--")}`;
}

/** Where ai-toolkit looks for a Comfy-Org repo file (its `comfy_local_rel`), in the cache. */
export function aitkPath(file: string): string {
  const prefix = ["split_files/", "non_official/"].find((p) => file.startsWith(p));
  return `models/${prefix ? file.slice(prefix.length) : file}`;
}

/** Files a whole-repo part ("/") leaves out: readmes, licenses and pictures. */
const NOT_MODEL =
  /(^|\/)(readme\.md|license[^/]*|\.gitattributes)$|\.(md|jpe?g|png|gif|webp|mp4)$/i;

type ModelsPart = Extract<TrainingPart, { to: "models" }>;

/** A part's file name here. */
const modelsName = (part: ModelsPart) => part.name ?? part.file.split("/").at(-1) ?? part.file;

/** A model file's place in the trainer's models folder ("diffusion_models/x.safetensors"). */
const modelsId = (part: ModelsPart) => `${kindFolder(part.kind)}/${modelsName(part)}`;

/** …and in the cache, where MODELS_PATH is `models/`. */
export const modelsPath = (part: ModelsPart) => `models/${modelsId(part)}`;

/* ── the service ──────────────────────────────────────────────────────────── */

interface Planned {
  part: TrainingPart;
  sha: string;
  /** Every file it needs: repo path, size, where it goes (relative to its root). */
  files: Array<{ path: string; size: number; dest: string }>;
}

export interface PartsOptions {
  profiles: ProfileService;
  jobs: Pick<TrainingJobs, "preset">;
  hub: Pick<TrainingHub, "revision" | "tree" | "token" | "origin">;
  models: Pick<ModelService, "list">;
  downloads: Pick<DownloadQueue, "enqueue">;
  /** runtime/cache/training: HF_HOME and MODELS_PATH are inside it. */
  cacheDir: string;
}

export class TrainingParts {
  private readonly opts: PartsOptions;

  constructor(opts: PartsOptions) {
    this.opts = opts;
  }

  private active(): string {
    const id = this.opts.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return id;
  }

  /** Every part of a preset and how much of it is here. */
  async status(presetId: string): Promise<TrainingPartStatus[]> {
    const profileId = this.active();
    const preset = await this.opts.jobs.preset(presetId);
    const key = await this.opts.hub.token(profileId);
    const local = await this.opts.models.list().then(
      (l) => l.models,
      () => [],
    );
    return Promise.all(
      preset.parts.map(async (part): Promise<TrainingPartStatus> => {
        // In the profile's models already: used from there, nothing to download.
        const found =
          part.to === "models"
            ? (local.find(
                (m) =>
                  m.kind === part.kind && m.file.toLowerCase() === modelsName(part).toLowerCase(),
              ) ?? null)
            : null;
        const downloaded =
          part.to === "models" && !found && (await this.present(modelsPath(part)))
            ? ({ root: TRAINER_ROOT, id: modelsId(part) } satisfies LocalFilePick)
            : null;
        const base = {
          label: part.label,
          to: part.to,
          role: part.to === "models" ? part.role : null,
          repo: part.repo,
          dest:
            part.to === "models"
              ? (found?.id ?? modelsPath(part))
              : part.to === "hub"
                ? hubRepoFolder(part.repo)
                : aitkPath(part.file),
          found: found ? ({ root: found.root, id: found.id } satisfies LocalFilePick) : downloaded,
        };
        let planned: Planned;
        try {
          planned = await this.plan(part, key);
        } catch (error) {
          return {
            ...base,
            size: null,
            have: found?.size ?? 0,
            files: 1,
            missing: found || downloaded ? 0 : 1,
            error: (error as Error).message,
          };
        }
        if (found) {
          const size = planned.files.reduce((n, f) => n + f.size, 0);
          return { ...base, size, have: size, files: 1, missing: 0, error: null };
        }
        let have = 0;
        let missing = 0;
        for (const f of planned.files)
          if (await this.present(f.dest)) have += f.size;
          else missing++;
        return {
          ...base,
          size: planned.files.reduce((n, f) => n + f.size, 0),
          have,
          files: planned.files.length,
          missing,
          error: null,
        };
      }),
    );
  }

  /** Queue a part's missing files; how many were queued. */
  async download(presetId: string, index: number): Promise<number> {
    const profileId = this.active();
    const preset = await this.opts.jobs.preset(presetId);
    const part = preset.parts[index];
    if (!part) throw new HttpError(404, "That part isn't in the preset.", "no_part");
    const planned = await this.plan(part, await this.opts.hub.token(profileId));
    if (part.to === "hub")
      // Where huggingface_hub reads `main`'s commit when it can't ask (and the folder's marker).
      await writeFileAtomic(
        path.join(this.opts.cacheDir, hubRepoFolder(part.repo), "refs", "main"),
        planned.sha,
      );
    let queued = 0;
    for (const f of planned.files) {
      if (await this.present(f.dest)) continue;
      const url = `${this.opts.hub.origin}/${part.repo}/resolve/${planned.sha}/${f.path
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
      try {
        await this.opts.downloads.enqueue({
          source: "url",
          url,
          file: part.to === "models" ? modelsName(part) : (f.path.split("/").at(-1) ?? f.path),
          kind: null,
          label: part.to === "hub" ? `${part.label} · ${f.path}` : part.label,
          training: f.dest,
          hfAuth: true,
        });
        queued++;
      } catch (error) {
        // Already queued or already there: nothing to add.
        const code = (error as HttpError).code;
        if (code !== "queued" && code !== "installed") throw error;
      }
    }
    return queued;
  }

  /** The repo's current commit and the part's files at it. */
  private async plan(part: TrainingPart, key: string | null): Promise<Planned> {
    const hub = this.opts.hub;
    const sha = await hub.revision(part.repo, key);
    const fileIn = async (file: string) => {
      const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
      const hit = (await hub.tree(part.repo, sha, folder, false, key)).find((f) => f.path === file);
      if (!hit) throw new HttpError(502, `${file} isn't in ${part.repo} any more.`, "hf_list");
      return hit;
    };
    if (part.to === "models") {
      const f = await fileIn(part.file);
      return { part, sha, files: [{ ...f, dest: modelsPath(part) }] };
    }
    if (part.to === "aitk") {
      const f = await fileIn(part.file);
      return { part, sha, files: [{ ...f, dest: aitkPath(part.file) }] };
    }
    const files = new Map<string, { path: string; size: number }>();
    for (const inc of part.include) {
      const found =
        inc === "/"
          ? (await hub.tree(part.repo, sha, "", true, key)).filter((f) => !NOT_MODEL.test(f.path))
          : inc.endsWith("/")
            ? await hub.tree(part.repo, sha, inc.slice(0, -1), true, key)
            : [await fileIn(inc)];
      for (const f of found) files.set(f.path, f);
    }
    const snapshot = `${hubRepoFolder(part.repo)}/snapshots/${sha}`;
    return {
      part,
      sha,
      files: [...files.values()].map((f) => ({ ...f, dest: `${snapshot}/${f.path}` })),
    };
  }

  /** Whether a planned file is already in its place in the cache. */
  private async present(dest: string): Promise<boolean> {
    return fs.stat(resolveInside(this.opts.cacheDir, dest)).then(
      (s) => s.isFile(),
      () => false,
    );
  }
}
