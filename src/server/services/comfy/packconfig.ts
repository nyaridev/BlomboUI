/**
 * Before one of Blombo's own slots starts, merges `presets/packs/*.json` (PackConfig) into the
 * files they name in installed packs' folders, so ComfyUI loads them with the pack. Only Blombo's
 * entries are replaced; the user's own entries and other keys stay. A pack that isn't installed
 * is skipped, and a file that isn't valid JSON is left alone (the note says so).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { PackConfig } from "../../../shared/workflow/packs.ts";
import { writeJsonAtomic } from "../../lib/fsx.ts";
import { findPackDir } from "./nodepacks.ts";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export async function readPackConfigs(presetsDir: string): Promise<PackConfig[]> {
  const dir = path.join(presetsDir, "packs");
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const out: PackConfig[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort())
    out.push(PackConfig.parse(JSON.parse(await fs.readFile(path.join(dir, name), "utf8"))));
  return out;
}

/** Returns a line for ComfyUI's log when a file changed or couldn't be, else null. */
export async function applyPackConfigs(
  customNodes: string,
  configs: PackConfig[],
): Promise<string | null> {
  const notes: string[] = [];
  for (const config of configs) {
    const dir = await findPackDir(customNodes, config.folder);
    if (!dir) continue;
    const file = path.join(dir, config.file);
    let data: Json = {};
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (!isObject(parsed)) throw new Error("not an object");
      data = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        notes.push(`${config.folder}/${config.file} isn't valid JSON, so Blombo left it as it is.`);
        continue;
      }
    }
    let changed = false;
    for (const [section, entries] of Object.entries(config.merge)) {
      const current = isObject(data[section]) ? (data[section] as Json) : {};
      for (const [key, entry] of Object.entries(entries)) {
        if (JSON.stringify(current[key]) === JSON.stringify(entry)) continue;
        current[key] = entry;
        changed = true;
      }
      data[section] = current;
    }
    if (!changed) continue;
    await writeJsonAtomic(file, data);
    notes.push(`Blombo's entries updated in ${config.folder}/${config.file}.`);
  }
  return notes.join(" ") || null;
}
