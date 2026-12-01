/**
 * OneTrainer (Nerogar/OneTrainer, AGPL-3.0), the trainer BlomboUI runs (ADR-0024): the commit
 * it's pinned to, where installs live, and the pure helpers the installer uses.
 *
 * OneTrainer has no releases, so a version is one commit. To move the pin:
 *   1. Pick the commit; copy Python's range from install.bat and torch from
 *      requirements-cuda.txt / requirements-cuda-legacy.txt below.
 *   2. Read requirements-global.txt; a new git line must be a pinned GitHub commit
 *      (`flattenRequirements` turns those into archive zips, so no git is needed).
 *   3. Re-read what the launcher (src/trainer/blombo_onetrainer.py) touches: scripts/train.py,
 *      TrainCommands, TrainCallbacks and GenericTrainer.train() / end().
 *   4. Run the trainer tests, install it from Settings → Training, run the SD 1.5 check.
 * A new pin installs into its own folder beside the old ones; nothing is replaced.
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  type CudaBuild,
  type TrainerInstall,
  TrainerInstallInfo,
} from "../../../shared/training.ts";
import { exists, readJsonFile } from "../../lib/fsx.ts";

export const ONETRAINER_PIN = {
  /** master at the owner's runs (2026-07-20, "Merge pull request #1625"). */
  commit: "4d239422775772dd149e77da407cef82b215404a",
  /** install.bat takes 3.10 up to 3.13; the owner's own install runs 3.13. */
  python: "3.13",
  /** requirements-cuda.txt (cu130) and requirements-cuda-legacy.txt (cu126) at this commit. */
  torch: { torch: "2.12.0", torchvision: "0.27.0" },
  requirements: {
    cu130: ["requirements-cuda.txt", "requirements-global.txt"],
    cu126: ["requirements-cuda-legacy.txt", "requirements-global.txt"],
  },
} as const;

const REPO = "https://github.com/Nerogar/OneTrainer";
export const PYTORCH_INDEX = "https://download.pytorch.org/whl/";

export function sourceZipUrl(commit: string = ONETRAINER_PIN.commit): string {
  return `${REPO}/archive/${commit}.zip`;
}

/** "4d239422": an install's folder name, so two pins never share one. */
export function installFolderName(pin: { commit: string } = ONETRAINER_PIN): string {
  return pin.commit.slice(0, 8);
}

export function trainersRoot(runtimeDir: string): string {
  return path.join(runtimeDir, "trainers", "onetrainer");
}

/** The OneTrainer checkout inside an install folder. */
export function sourceDir(installDir: string): string {
  return path.join(installDir, "OneTrainer");
}

export function venvPython(installDir: string, platform: NodeJS.Platform): string {
  return platform === "win32"
    ? path.join(installDir, ".venv", "Scripts", "python.exe")
    : path.join(installDir, ".venv", "bin", "python");
}

/** The trainer's own models folder: what Get base model downloads, by kind. */
export function trainerModelsDir(runtimeDir: string): string {
  return path.join(runtimeDir, "cache", "training", "models");
}

/** Temp files of the trainer and its installs (not the system %TEMP%). */
export function trainingTempDir(runtimeDir: string): string {
  return path.join(runtimeDir, "cache", "training", "tmp");
}

/**
 * Where the trainer's libraries keep what they download and build (Hugging Face models, torch
 * hub, Triton's and Inductor's kernels for `compile`), like `slotCacheEnv` for ComfyUI: inside
 * runtime/, never the user's home or AppData, and kept between runs so compiling is paid once.
 */
export function trainingCacheEnv(runtimeDir: string): Record<string, string> {
  const cache = path.join(runtimeDir, "cache", "training");
  return {
    HF_HOME: path.join(cache, "huggingface"),
    TORCH_HOME: path.join(cache, "torch"),
    TRITON_CACHE_DIR: path.join(cache, "triton"),
    TORCHINDUCTOR_CACHE_DIR: path.join(cache, "inductor"),
    XDG_CACHE_HOME: path.join(cache, "xdg"),
    MPLCONFIGDIR: path.join(cache, "matplotlib"),
    PIP_CACHE_DIR: path.join(cache, "pip"),
    TMP: trainingTempDir(runtimeDir),
    TEMP: trainingTempDir(runtimeDir),
    TMPDIR: trainingTempDir(runtimeDir),
  };
}

/** Every folder under runtime/trainers/onetrainer/, newest first. */
export async function listTrainerInstalls(runtimeDir: string): Promise<TrainerInstall[]> {
  const root = trainersRoot(runtimeDir);
  let names: string[];
  try {
    names = (await fs.readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  const current = installFolderName();
  const out: TrainerInstall[] = [];
  for (const folder of names) {
    const dir = path.join(root, folder);
    const unfinished = await exists(path.join(dir, "blombo", "installing"));
    const info = unfinished
      ? null
      : await readJsonFile(
          path.join(dir, "blombo", "install.json"),
          TrainerInstallInfo.nullable(),
          null,
        ).catch(() => null);
    out.push({ folder, info, current: folder === current });
  }
  // The current pin first, then the rest by when they were installed.
  return out.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      (b.info?.installedAt ?? "").localeCompare(a.info?.installedAt ?? ""),
  );
}

/** The pinned install's folder when it's finished, else null. */
export async function currentTrainer(runtimeDir: string): Promise<string | null> {
  const dir = path.join(trainersRoot(runtimeDir), installFolderName());
  if (await exists(path.join(dir, "blombo", "installing"))) return null;
  return (await exists(path.join(dir, "blombo", "install.json"))) ? dir : null;
}

/* ── pure helpers ──────────────────────────────────────────────────────────── */

/**
 * The driver's CUDA version from `nvidia-smi`'s header, or null: "CUDA Version: 13.0", or
 * "CUDA UMD Version: 13.4" on newer drivers.
 */
export function parseDriverCuda(text: string): string | null {
  return /CUDA (?:UMD )?Version:\s*([\d.]+)/i.exec(text)?.[1] ?? null;
}

/**
 * The CUDA build to install: cu130 when the driver runs CUDA 13 (or doesn't say), cu126 (the
 * pin's legacy requirements) for CUDA 12.6–12.9 unless a Blackwell card (compute 12.x) needs
 * cu130, else no build at all.
 */
export function pickCudaBuild(
  driverCuda: string | null,
  computeCaps: number[],
): { build: CudaBuild; note: string | null } | { error: string } {
  if (!driverCuda) return { build: "cu130", note: null };
  const [major = 0, minor = 0] = driverCuda.split(".").map(Number);
  const v = major * 100 + minor;
  if (v >= 1300) return { build: "cu130", note: null };
  if (v >= 1206) {
    if (computeCaps.some((c) => c >= 12))
      return {
        error: `Your NVIDIA driver only runs CUDA ${driverCuda}, and RTX 50 cards need the CUDA 13 build. Update the NVIDIA driver (580 or newer), then install again.`,
      };
    return {
      build: "cu126",
      note: `Your NVIDIA driver runs CUDA ${driverCuda}, so the CUDA 12.6 build is installed. Updating the driver is recommended.`,
    };
  }
  return {
    error: `Your NVIDIA driver only runs CUDA ${driverCuda}, which is too old for OneTrainer's PyTorch. Update the NVIDIA driver, then install again.`,
  };
}

const GIT_GITHUB =
  /^(?:(?:-e|--editable)\s+)?git\+https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?@([0-9a-f]{7,40})(?:#egg=([\w.-]+))?\s*$/i;

/**
 * A requirements file with its `-r` includes inlined, each pinned GitHub `git+` line (editable
 * or not) turned into the commit's archive zip, so uv installs it without git, and index lines
 * left out: torch comes from its own wheel pages (`torchFindLinks`), and an extra index would
 * let uv take other packages from PyTorch's. A `git+` line that isn't a pinned GitHub commit is
 * refused: it would need git, which BlomboUI doesn't install.
 */
export async function flattenRequirements(
  file: string,
  read: (file: string) => Promise<string>,
  seen: Set<string> = new Set(),
): Promise<string> {
  const key = path.resolve(file).toLowerCase();
  if (seen.has(key)) return "";
  seen.add(key);
  const out: string[] = [];
  for (const raw of (await read(file)).split(/\r?\n/)) {
    const line = raw.trim();
    const include = /^(?:-r|--requirement)\s+(.+)$/.exec(line);
    if (include?.[1]) {
      out.push(await flattenRequirements(path.join(path.dirname(file), include[1]), read, seen));
      continue;
    }
    if (/^--(?:extra-)?index-url\b/.test(line)) continue;
    if (/^(?:(?:-e|--editable)\s+)?git\+/.test(line)) {
      const m = GIT_GITHUB.exec(line);
      if (!m)
        throw new Error(
          `OneTrainer's requirements need git for "${line}". Move the pin to a commit without it.`,
        );
      const [, owner, repo, sha, egg] = m;
      const url = `https://github.com/${owner}/${repo}/archive/${sha}.zip`;
      out.push(egg ? `${egg} @ ${url}` : url);
      continue;
    }
    out.push(raw);
  }
  return out.join("\n");
}

/**
 * A version for each package installed from a GitHub archive (`<name> @ …/archive/<sha>.zip`):
 * the archive has no git metadata, so a setuptools-scm package (mgds) can't work out its own
 * and the build fails. `0.0.0+g<sha>` says which commit it is.
 */
export function scmVersionEnv(requirements: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const m of requirements.matchAll(
    /^([\w.-]+) @ https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/archive\/([0-9a-f]+)\.zip\s*$/gim,
  )) {
    const [, name = "", sha = ""] = m;
    env[`SETUPTOOLS_SCM_PRETEND_VERSION_FOR_${name.toUpperCase().replace(/[-.]/g, "_")}`] =
      `0.0.0+g${sha}`;
  }
  return env;
}

/** `torch==2.12.0+cu130`…: exact pins every install pass after torch carries. */
export function torchConstraints(build: CudaBuild): string[] {
  return Object.entries(ONETRAINER_PIN.torch).map(([name, v]) => `${name}==${v}+${build}`);
}

/** Per-package wheel pages for the constrained torch pins (not a whole extra index). */
export function torchFindLinks(build: CudaBuild): string[] {
  return Object.keys(ONETRAINER_PIN.torch).flatMap((name) => [
    "--find-links",
    `${PYTORCH_INDEX}${build}/${name}/`,
  ]);
}
