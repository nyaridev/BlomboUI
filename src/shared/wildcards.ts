/**
 * Wildcard files for the Wildcard Manager. Names are what prompts reference:
 *
 *   outfits/fantasy.txt                       → __outfits/fantasy__ (one option per line)
 *   any .yaml  { outfits: { fantasy: [a, b] } } → __outfits/fantasy__ (nested keys, list leaves)
 *
 * YAML keys are global, like the common Dynamic Prompts / Impact Pack format: the file's own
 * name isn't part of the reference. A .txt file wins when both define a name.
 */
import { z } from "zod";
import { RenameChange } from "./prompt/renames.ts";

export const WILDCARD_FORMATS = ["txt", "yaml"] as const;
export type WildcardFormat = (typeof WILDCARD_FORMATS)[number];

export function wildcardFormat(path: string): WildcardFormat | null {
  const p = path.toLowerCase();
  if (p.endsWith(".txt")) return "txt";
  if (p.endsWith(".yaml") || p.endsWith(".yml")) return "yaml";
  return null;
}

/** A relative path inside the wildcards folder: forward slashes, no "..", no drive. */
export const WildcardPath = z
  .string()
  .trim()
  .min(1)
  .max(400)
  .transform((p) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
  .refine(
    (p) =>
      p.length > 0 && !p.split("/").some((part) => part === ".." || part === "" || part === "."),
    "Use a path inside the wildcards folder",
  )
  .refine((p) => !/[:*?"<>|]/.test(p), 'Use a name without : * ? " < > |');

export const WILDCARD_ENTRY_TYPES = ["file", "folder"] as const;
export const WildcardEntryType = z.enum(WILDCARD_ENTRY_TYPES);
export type WildcardEntryType = z.infer<typeof WildcardEntryType>;

export const WildcardEntry = z.object({
  path: z.string(),
  type: WildcardEntryType,
  format: z.enum(WILDCARD_FORMATS).nullable(),
  size: z.number(),
  mtime: z.number(),
});
export type WildcardEntry = z.infer<typeof WildcardEntry>;

/** The file that defines a wildcard (its .txt, or the YAML file with its key), for sorting. */
export const WildcardStat = z.object({
  ctime: z.number(),
  mtime: z.number(),
  /** The defining file's size in bytes (a YAML file holds other keys too). */
  size: z.number(),
  entries: z.number().int(),
});
export type WildcardStat = z.infer<typeof WildcardStat>;

/**
 * GET /api/wildcards: the main wildcard folder ("" when none), every name in all of them, and
 * each name's file dates, size and entry count.
 */
export const WildcardList = z.object({
  root: z.string(),
  names: z.array(z.string()),
  stats: z.record(z.string(), WildcardStat).default({}),
  /** name → the picture you set for it (its URL), for the ones that have one. */
  pictures: z.record(z.string(), z.string()).default({}),
  /** Names this profile's own shared files define (ADR-0026). */
  shared: z.array(z.string()).default([]),
  /** Names only files other profiles shared define: the pickers' Global section. */
  global: z.array(z.string()).default([]),
});
export type WildcardList = z.infer<typeof WildcardList>;

/**
 * The Wildcard Manager's tree over all of a profile's wildcard folders (main first). Entry paths
 * start with the folder's id ("main/outfits/fantasy.txt"); each folder is a top-level entry.
 */
export const WildcardTree = z.object({
  folders: z.array(
    z.object({ id: z.string(), name: z.string(), path: z.string(), exists: z.boolean() }),
  ),
  entries: z.array(WildcardEntry),
  /** Every name a prompt can reference, from .txt files and YAML keys. */
  names: z.array(z.string()),
  /** .txt files whose name a higher folder already has, so prompts never use them. */
  hidden: z.array(z.string()),
});
export type WildcardTree = z.infer<typeof WildcardTree>;

export const WildcardFile = z.object({
  path: z.string(),
  format: z.enum(WILDCARD_FORMATS),
  text: z.string(),
  mtime: z.number(),
});
export type WildcardFile = z.infer<typeof WildcardFile>;

export const SaveWildcardBody = z.object({
  path: WildcardPath,
  text: z.string().max(20 * 1024 * 1024),
  /** The mtime the editor loaded; a newer file on disk means someone else changed it. */
  baseMtime: z.number().nullable(),
  /** YAML keys renamed in this edit: pictures and favorites follow once it's saved. */
  renames: z.array(RenameChange).max(200).default([]),
});
export const CreateWildcardBody = z.object({
  path: WildcardPath,
  type: WildcardEntryType,
});
export const MoveWildcardBody = z.object({ from: WildcardPath, to: WildcardPath });
export const WildcardPathBody = z.object({ path: WildcardPath });
/** Where a picker's wildcard is defined, how many entries it has and the first few. */
export const WildcardInfo = z.object({
  name: z.string(),
  /** The defining file as the Wildcard Manager names it ("<folder id>/people/actors.txt"). */
  path: z.string(),
  format: z.enum(WILDCARD_FORMATS),
  /** The wildcards folder's name from Settings. */
  folder: z.string(),
  count: z.number().int(),
  sample: z.array(z.string()),
  /**
   * Its values by place, named by `$1(character)` in its lines (null: unnamed); a file that names
   * its values lists those with defaults ("Subject", "Level=1"). Empty: none.
   */
  params: z.array(z.string().nullable()).default([]),
  /** The names of `params` when the file names its values (`$level(Level=1)` → level); else empty. */
  names: z.array(z.string()).default([]),
});
export type WildcardInfo = z.infer<typeof WildcardInfo>;
/** How many entries Wildcard info lists. */
export const WILDCARD_SAMPLE = 8;

/** A folder the pickers list ("people/actors", without the wildcards folder's id). */
export const WildcardFolderBody = z.object({ folder: z.string().min(1).max(400) });
/** Rename a picker's wildcard ("people/actors") or folder ("people"): `name` is the new last part. */
export const RenameWildcardBody = z.object({
  name: z.string().min(1).max(400),
  folder: z.boolean().default(false),
  to: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(
      (s) => !/[\\/:*?"<>|]/.test(s) && !/^\.+$/.test(s),
      'Use a name without \\ / : * ? " < > |',
    ),
});

/** Flatten a parsed YAML document into reference name → options. */
export function flattenYamlWildcards(doc: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const walk = (node: unknown, prefix: string) => {
    if (Array.isArray(node)) {
      const lines = node
        .filter((v) => v !== null && v !== undefined && typeof v !== "object")
        .map((v) => String(v).trim())
        .filter((v) => v && !v.startsWith("#"));
      if (prefix) out.set(prefix, lines);
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const key = String(k).trim();
        if (key) walk(v, prefix ? `${prefix}/${key}` : key);
      }
      return;
    }
    if (prefix && (typeof node === "string" || typeof node === "number")) {
      // A single string leaf is one option; a block of lines is several.
      const lines = String(node)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
      out.set(prefix, lines);
    }
  };
  walk(doc, "");
  return out;
}

/** Reference name of a .txt wildcard file ("outfits/fantasy.txt" → "outfits/fantasy"). */
export function txtWildcardName(path: string): string {
  return path.replace(/\\/g, "/").replace(/\.txt$/i, "");
}
