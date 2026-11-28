/**
 * Training settings presets: a job's settings saved by name in the profile's
 * training-presets.json, applied to a job or a new one, and exported or imported one at a time
 * as a .json file (`SettingsPresetExport`). Read with `salvage`, so a preset saved before a
 * setting changed keeps what still fits, and one that can't be read is dropped on its own.
 */
import path from "node:path";
import { z } from "zod";
import { salvage } from "../../../shared/salvage.ts";
import { slugId } from "../../../shared/settings.ts";
import {
  type SaveSettingsPresetBody,
  type SettingsPreset,
  SettingsPresetExport,
  SettingsPresetsFile,
} from "../../../shared/training.ts";
import { readJsonFile, writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import type { ProfileService } from "../profiles.ts";

const FORMAT = "blombo.training-presets/1";
const MAX = 200;

export class SettingsPresets {
  private readonly profiles: ProfileService;

  constructor(profiles: ProfileService) {
    this.profiles = profiles;
  }

  private file(): string {
    const id = this.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return path.join(this.profiles.dir(id), "training-presets.json");
  }

  async list(): Promise<SettingsPreset[]> {
    let raw: unknown;
    try {
      raw = await readJsonFile(this.file(), z.unknown(), {});
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        500,
        "training-presets.json couldn't be read. Fix or remove it in the profile folder.",
        "bad_presets",
      );
    }
    return salvage(SettingsPresetsFile, raw).data.presets;
  }

  private async write(presets: SettingsPreset[]): Promise<void> {
    if (presets.length > MAX)
      throw new HttpError(400, `That's ${MAX} presets already. Delete some first.`, "too_many");
    await writeJsonAtomic(this.file(), { format: FORMAT, presets });
  }

  /** Save as a new preset, or over the one with `id`. */
  async save(body: SaveSettingsPresetBody): Promise<SettingsPreset> {
    const list = await this.list();
    const over = body.id ? list.find((p) => p.id === body.id) : undefined;
    const preset: SettingsPreset = {
      id: over?.id ?? freeId(body.name, list),
      name: body.name.trim(),
      model: body.model ?? null,
      tier: body.tier ?? null,
      concept: body.concept ?? null,
      settings: body.settings,
      savedAt: new Date().toISOString(),
    };
    await this.write(over ? list.map((p) => (p === over ? preset : p)) : [...list, preset]);
    return preset;
  }

  async remove(id: string): Promise<void> {
    const list = await this.list();
    if (!list.some((p) => p.id === id))
      throw new HttpError(404, "That preset is already gone.", "no_preset");
    await this.write(list.filter((p) => p.id !== id));
  }

  /** The preset as an exported file, and its file name. */
  async exported(id: string): Promise<{ name: string; file: SettingsPresetExport }> {
    const p = (await this.list()).find((x) => x.id === id);
    if (!p) throw new HttpError(404, "That preset is gone.", "no_preset");
    return {
      name: `${p.id}.training-preset.json`,
      file: {
        format: "blombo.training-preset/1",
        name: p.name,
        model: p.model,
        tier: p.tier,
        concept: p.concept,
        settings: p.settings,
      },
    };
  }

  /** Add an exported file as a new preset; a name already taken gets " (2)". */
  async import(raw: unknown): Promise<SettingsPreset> {
    // salvage throws when nothing in it fits, and says "*" when it had to start over.
    let data: SettingsPresetExport | null = null;
    try {
      const read = salvage(SettingsPresetExport, raw);
      if (!read.fixed.includes("*")) data = read.data;
    } catch {}
    if (!data)
      throw new HttpError(
        400,
        "That file isn't a BlomboUI training preset. Pick a .json exported from Training presets.",
        "bad_preset",
      );
    const list = await this.list();
    const taken = new Set(list.map((p) => p.name.toLowerCase()));
    let name = data.name;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${data.name.slice(0, 74)} (${n})`;
    return this.save({ ...data, name });
  }
}

function freeId(name: string, list: SettingsPreset[]): string {
  const base = slugId(name, "preset");
  let id = base;
  for (let n = 2; list.some((p) => p.id === id); n++) id = `${base}-${n}`;
  return id;
}
