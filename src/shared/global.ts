/**
 * Global (ADR-0026): models and wildcard files shared with every profile by their exact path.
 * The list is data/global.json, owned by services/global.ts. Sharing adds an entry and never
 * moves the file; every profile lists shared items after its own folders, and ComfyUI loads
 * shared models through blombo-bridge (global_models.py reads `models` from the same file).
 */
import { z } from "zod";
import { MODEL_KINDS, type ModelKind } from "./constants.ts";
import { MODEL_FOLDERS } from "./models.ts";
import { ProfileId } from "./profile.ts";

/** The `root` a shared model from another profile lists under (folder ids can't start with "_"). */
export const GLOBAL_ROOT = "_global";

export const SharedModel = z.object({
  kind: z.enum(MODEL_KINDS),
  /** The owner's models folder. */
  root: z.string().min(1),
  /** Its id in that folder ("loras/characters/x.safetensors"). */
  id: z.string().min(1),
  /** ComfyUI's name for it in its kind folder ("characters/x.safetensors"). */
  name: z.string().min(1),
  /** The file. */
  path: z.string().min(1),
  /** The profile that shared it. */
  profile: ProfileId,
  at: z.string(),
});
export type SharedModel = z.infer<typeof SharedModel>;

export const SharedWildcard = z.object({
  /** The owner's wildcards folder. */
  root: z.string().min(1),
  /** The file in that folder ("outfits/fantasy.txt"). */
  file: z.string().min(1),
  path: z.string().min(1),
  profile: ProfileId,
  at: z.string(),
});
export type SharedWildcard = z.infer<typeof SharedWildcard>;

export const GlobalList = z.object({
  version: z.literal(1).default(1),
  models: z.array(SharedModel).default([]),
  wildcards: z.array(SharedWildcard).default([]),
});
export type GlobalList = z.infer<typeof GlobalList>;

/** Share or stop sharing a model of the active profile's list, by its id there. */
export const SharedModelBody = z.object({ id: z.string().trim().min(1).max(1000) });

/** Share or stop sharing the file that defines a wildcard, by the wildcard's name. */
export const SharedWildcardBody = z.object({ name: z.string().trim().min(1).max(400) });

/** The file a wildcard share or unshare changed (a YAML file holds every wildcard in it). */
export interface SharedWildcardResult {
  /** In its wildcards folder ("outfits/fantasy.txt"). */
  file: string;
  format: "txt" | "yaml";
}

/**
 * A model's ComfyUI name from its id: the id without its kind folder
 * ("unet/flux/x.gguf" → "flux/x.gguf"); null when the id isn't inside one of the kind's folders.
 */
export function nameInKind(kind: ModelKind, id: string): string | null {
  const rel = id.replace(/\\/g, "/");
  const folder = MODEL_FOLDERS[kind]
    .filter((f) => rel.toLowerCase().startsWith(`${f.toLowerCase()}/`))
    .sort((a, b) => b.length - a.length)[0];
  return folder ? rel.slice(folder.length + 1) || null : null;
}

/**
 * Read global.json leniently: a broken entry is dropped, never the whole list (the file is
 * hand-editable and shared by every profile).
 */
export function readGlobalList(raw: unknown): GlobalList {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const keep = <T>(schema: z.ZodType<T>, items: unknown): T[] =>
    (Array.isArray(items) ? items : []).flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  return {
    version: 1,
    models: keep(SharedModel, obj.models),
    wildcards: keep(SharedWildcard, obj.wildcards),
  };
}
