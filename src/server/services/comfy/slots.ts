/**
 * Managed ComfyUI slots: runtime/comfyui/<slot>/ holds a ComfyUI checkout and its own Python.
 *
 *   runtime/comfyui/<slot>/
 *   ├── ComfyUI/main.py
 *   ├── python_embeded/python.exe   (portable build) or python/, .venv/, venv/
 *   └── blombo/                     files Blombo writes: extra_model_paths.yaml, comfy.pid
 *
 * Installing slots (downloading ComfyUI and Torch) is installer.ts's job; this module only finds
 * what's there. A slot with blombo/installing in it is unfinished and isn't started.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { exists } from "../../lib/fsx.ts";

export interface SlotLayout {
  slot: string;
  dir: string;
  comfyDir: string;
  main: string;
  python: string;
  /** Blombo's own files for this slot. */
  stateDir: string;
  /** PyTorch build the installer put in (blombo/slot.json); null for slots made by hand. */
  torch: "cuda" | "cpu" | null;
}

export type SlotLookup = { ok: true; layout: SlotLayout } | { ok: false; reason: string };

const PYTHONS =
  process.platform === "win32"
    ? [
        "python_embeded/python.exe",
        "python_embedded/python.exe",
        "python/python.exe",
        ".venv/Scripts/python.exe",
        "venv/Scripts/python.exe",
        "ComfyUI/.venv/Scripts/python.exe",
        "ComfyUI/venv/Scripts/python.exe",
      ]
    : [
        ".venv/bin/python",
        "venv/bin/python",
        "ComfyUI/.venv/bin/python",
        "ComfyUI/venv/bin/python",
      ];

export const SLOT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function slotsRoot(runtimeDir: string): string {
  return path.join(runtimeDir, "comfyui");
}

export async function findSlot(runtimeDir: string, slot: string): Promise<SlotLookup> {
  if (!SLOT_NAME.test(slot)) return { ok: false, reason: `"${slot}" isn't a valid slot name.` };
  const dir = path.join(slotsRoot(runtimeDir), slot);
  if (!(await exists(dir)))
    return {
      ok: false,
      reason: `ComfyUI slot "${slot}" isn't installed yet. Install it in Settings → ComfyUI, or point the profile at a ComfyUI you run yourself.`,
    };
  if (await exists(path.join(dir, "blombo", "installing")))
    return {
      ok: false,
      reason: `ComfyUI slot "${slot}" isn't finished installing. Open Settings → ComfyUI to finish the install.`,
    };
  const comfyDir = path.join(dir, "ComfyUI");
  const main = path.join(comfyDir, "main.py");
  if (!(await exists(main)))
    return { ok: false, reason: `Slot "${slot}" has no ComfyUI/main.py. Reinstall the slot.` };
  for (const rel of PYTHONS) {
    const python = path.join(dir, rel);
    if (await exists(python)) {
      const stateDir = path.join(dir, "blombo");
      return {
        ok: true,
        layout: { slot, dir, comfyDir, main, python, stateDir, torch: await slotTorch(stateDir) },
      };
    }
  }
  return {
    ok: false,
    reason: `Slot "${slot}" has no Python next to ComfyUI (python_embeded, python, .venv or venv). Reinstall the slot.`,
  };
}

/** Slot name a ComfyUI in the user's own folder goes by in logs and the custom node installer. */
export const OWN_SLOT = "own";

/**
 * A ComfyUI in a folder the user picked (ComfyTarget "local"): a portable build's folder, a git
 * checkout with its venv, or the ComfyUI folder inside a portable build. Blombo starts it with
 * the Python it finds there; its own files for it (pid, extra_model_paths.yaml) go in
 * runtime/comfy-own/<hash>/, so the user's folder only gets blombo-bridge in custom_nodes/.
 */
export async function findLocal(runtimeDir: string, folder: string): Promise<SlotLookup> {
  const root = path.resolve(folder);
  let comfyDir: string | null = null;
  for (const dir of [root, path.join(root, "ComfyUI")])
    if (await exists(path.join(dir, "main.py"))) {
      comfyDir = dir;
      break;
    }
  if (!comfyDir)
    return {
      ok: false,
      reason:
        "No ComfyUI in this folder (no main.py). Pick the folder that has ComfyUI's main.py, or a portable build's folder.",
    };
  // Python sits next to ComfyUI (venv) or one level up (portable build: python_embeded/).
  for (const base of [...new Set([root, path.dirname(comfyDir), comfyDir])])
    for (const rel of PYTHONS) {
      const python = path.join(base, rel);
      if (await exists(python)) {
        const hash = createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 12);
        return {
          ok: true,
          layout: {
            slot: OWN_SLOT,
            dir: root,
            comfyDir,
            main: path.join(comfyDir, "main.py"),
            python,
            stateDir: path.join(runtimeDir, "comfy-own", hash),
            torch: null,
          },
        };
      }
    }
  return {
    ok: false,
    reason:
      "Found ComfyUI but no Python next to it (python_embeded, venv or .venv). Blombo starts ComfyUI with that Python, so pick a portable build or a ComfyUI with a virtual environment.",
  };
}

/** blombo/slot.json, written by the installer ({} when it isn't there or can't be read). */
async function slotMeta(stateDir: string): Promise<{ variant?: unknown; torch?: unknown }> {
  try {
    const meta: unknown = JSON.parse(await fs.readFile(path.join(stateDir, "slot.json"), "utf8"));
    return meta && typeof meta === "object" ? meta : {};
  } catch {
    return {};
  }
}

async function slotTorch(stateDir: string): Promise<SlotLayout["torch"]> {
  const { variant } = await slotMeta(stateDir);
  return variant === "cpu" || variant === "cuda" ? variant : null;
}

/** The PyTorch version a slot's slot.json records ("2.11.0+cu128"), or null. */
export async function slotTorchVersion(stateDir: string): Promise<string | null> {
  const { torch } = await slotMeta(stateDir);
  return typeof torch === "string" ? torch : null;
}

/** Installed slot names (folders with ComfyUI/main.py that aren't mid-install). */
export async function listSlots(runtimeDir: string): Promise<string[]> {
  const root = slotsRoot(runtimeDir);
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries)
    if (
      (await exists(path.join(root, name, "ComfyUI", "main.py"))) &&
      !(await exists(path.join(root, name, "blombo", "installing")))
    )
      out.push(name);
  return out.sort();
}
