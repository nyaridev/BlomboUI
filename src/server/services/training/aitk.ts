/**
 * ai-toolkit (ostris/ai-toolkit, MIT), the trainer BlomboUI runs (ADR-0023): the version it's
 * pinned to, where installs live, and the pure helpers the installer uses.
 *
 * ai-toolkit has no tags or releases, so a version is one commit. To move the pin:
 *   1. Pick the commit; copy `VERSION` from its version.py.
 *   2. Re-read its manager/spec.py: TORCH, the CUDA builds and the Windows extras below.
 *   3. Read requirements.txt and what it includes; a new `git+` line must be a GitHub repo
 *      (`flattenRequirements` turns those into archive zips, so no git is needed).
 *   4. (From M2) check ui/prisma/schema.prisma's Job table and the config keys the presets use
 *      (ui/src/app/jobs/new/jobConfig.ts) still match.
 *   5. Run the trainer tests, install it from Settings → Training, run the SD 1.5 check.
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

export const AITK_PIN = {
  version: "0.13.43",
  commit: "73c84b091dd0f5647fc6a4b59122a2efc1c8147b",
  python: "3.12",
  /** manager/spec.py's TORCH at this commit (the same on every CUDA build). */
  torch: { torch: "2.13.0", torchvision: "0.28.0", torchaudio: "2.11.0" },
  /** Installed after the requirements with --upgrade, like spec.py's Windows extra_packages. */
  windowsExtras: [
    "wheel",
    "setuptools",
    "poetry-core",
    "hf_xet",
    "torchcodec==0.15.0",
    "triton-windows>=3.7,<3.8",
  ],
} as const;

const REPO = "https://github.com/ostris/ai-toolkit";
export const PYTORCH_INDEX = "https://download.pytorch.org/whl/";

export function sourceZipUrl(commit: string = AITK_PIN.commit): string {
  return `${REPO}/archive/${commit}.zip`;
}

/** "0.13.43-73c84b0": an install's folder name, so two pins never share one. */
export function installFolderName(pin: { version: string; commit: string } = AITK_PIN): string {
  return `${pin.version}-${pin.commit.slice(0, 7)}`;
}

export function trainersRoot(runtimeDir: string): string {
  return path.join(runtimeDir, "trainers", "ai-toolkit");
}

/** The ai-toolkit checkout inside an install folder. */
export function sourceDir(installDir: string): string {
  return path.join(installDir, "ai-toolkit");
}

export function venvPython(installDir: string, platform: NodeJS.Platform): string {
  return platform === "win32"
    ? path.join(installDir, ".venv", "Scripts", "python.exe")
    : path.join(installDir, ".venv", "bin", "python");
}

/** The trainer's own models folder (`MODELS_PATH`): what Get base model downloads, by kind. */
export function trainerModelsDir(runtimeDir: string): string {
  return path.join(runtimeDir, "cache", "training", "models");
}

/** Temp files of the trainer and its installs (not the system %TEMP%). */
export function trainingTempDir(runtimeDir: string): string {
  return path.join(runtimeDir, "cache", "training", "tmp");
}

/**
 * Where the trainer's libraries keep what they download (Hugging Face models, torch hub),
 * like `slotCacheEnv` for ComfyUI: inside runtime/, never the user's home or AppData.
 * `MODELS_PATH` is where ai-toolkit saves the ComfyUI-format files it fetches by name (Wan's,
 * MOSS-Image's); unset, they'd land in the versioned install.
 */
export function trainingCacheEnv(runtimeDir: string): Record<string, string> {
  const cache = path.join(runtimeDir, "cache", "training");
  return {
    HF_HOME: path.join(cache, "huggingface"),
    MODELS_PATH: trainerModelsDir(runtimeDir),
    TORCH_HOME: path.join(cache, "torch"),
    XDG_CACHE_HOME: path.join(cache, "xdg"),
    MPLCONFIGDIR: path.join(cache, "matplotlib"),
    PIP_CACHE_DIR: path.join(cache, "pip"),
    TMP: trainingTempDir(runtimeDir),
    TEMP: trainingTempDir(runtimeDir),
    TMPDIR: trainingTempDir(runtimeDir),
  };
}

/** Every folder under runtime/trainers/ai-toolkit/, newest version first. */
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
  return out.sort((a, b) => b.folder.localeCompare(a.folder, undefined, { numeric: true }));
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
 * The CUDA build to install, by manager/spec.py's rule: cu130 when the driver runs CUDA 13
 * (or doesn't say), cu126 for CUDA 12.6–12.9 unless a Blackwell card (compute 12.x) needs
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
    error: `Your NVIDIA driver only runs CUDA ${driverCuda}, which is too old for ai-toolkit's PyTorch. Update the NVIDIA driver, then install again.`,
  };
}

const GIT_GITHUB =
  /^git\+https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?@([0-9a-f]{7,40})(?:#egg=([\w.-]+))?\s*$/i;

/**
 * requirements.txt with its `-r` includes inlined and each pinned GitHub `git+` line turned
 * into the commit's archive zip, so uv installs it without git. A `git+` line that isn't a
 * pinned GitHub commit is refused: it would need git, which BlomboUI doesn't install.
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
    if (line.startsWith("git+")) {
      const m = GIT_GITHUB.exec(line);
      if (!m)
        throw new Error(
          `ai-toolkit's requirements need git for "${line}". Move the pin to a commit without it.`,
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

/** `torch==2.13.0+cu130`…: exact pins every install pass after torch carries. */
export function torchConstraints(build: CudaBuild): string[] {
  return Object.entries(AITK_PIN.torch).map(([name, v]) => `${name}==${v}+${build}`);
}

/** Per-package wheel pages for the constrained torch pins (not a whole extra index). */
export function torchFindLinks(build: CudaBuild): string[] {
  return Object.keys(AITK_PIN.torch).flatMap((name) => [
    "--find-links",
    `${PYTORCH_INDEX}${build}/${name}/`,
  ]);
}
