/**
 * Which choices of a node that downloads its own models (Qwen-VL, JoyCaption, WD14, SeedVR2) are
 * already in the ComfyUI folder, so a dropdown can show them apart. Read-only; anything it can't
 * read (a pack that isn't installed, a folder that isn't there) counts as not downloaded.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { ApiPrompt } from "../../../shared/workflow/graph.ts";
import type { Binding, DownloadedChoices } from "../../../shared/workflow/manifest.ts";
import { type ChoiceFiles, SELF_DOWNLOADING } from "../workflows/nodes.ts";

/** Binding id → its choices whose files are in `comfyDir`; only bindings of such nodes. */
export async function downloadedChoices(
  comfyDir: string,
  prompt: ApiPrompt,
  bindings: Binding[],
): Promise<DownloadedChoices> {
  const out: DownloadedChoices = {};
  const lists = new Map<string, Promise<Set<string>>>();
  for (const b of bindings) {
    const node = prompt[b.node];
    const spec = node ? SELF_DOWNLOADING[node.class_type] : undefined;
    if (!spec || spec.input !== b.input || !b.options?.length) continue;
    out[b.id] = await present(comfyDir, spec.files, b.options, lists);
  }
  return out;
}

async function present(
  comfyDir: string,
  files: ChoiceFiles,
  options: string[],
  lists: Map<string, Promise<Set<string>>>,
): Promise<string[]> {
  const dir = path.join(comfyDir, files.dir);
  if (files.kind === "anywhere") {
    const key = `anywhere:${dir}`;
    if (!lists.has(key)) lists.set(key, namesBelow(dir));
    const names = await (lists.get(key) as Promise<Set<string>>);
    // The pack names a clashing file "<file> (<repo>)".
    return options.filter((o) => names.has(o.replace(/\s+\([^)]*\)$/, "").toLowerCase()));
  }
  const names = await namesIn(dir);
  if (files.kind === "named")
    return options.filter((o) => files.ext.every((e) => names.has(`${o}${e}`.toLowerCase())));
  const catalog = await readCatalog(comfyDir, files.lists, files.key);
  return options.filter((o) => {
    const file = catalog.get(o)?.split("/").pop();
    return !!file && names.has(file.toLowerCase());
  });
}

/** File names directly in `dir`, lower-cased (Windows doesn't care about case). */
async function namesIn(dir: string): Promise<Set<string>> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));
}

/** File names anywhere below `dir`, skipping download caches (unfinished files live there). */
async function namesBelow(dir: string): Promise<Set<string>> {
  const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  const names = new Set<string>();
  for (const e of entries) {
    if (!e.isFile()) continue;
    const rel = path.relative(dir, e.parentPath);
    if (rel.split(path.sep).includes(".cache")) continue;
    names.add(e.name.toLowerCase());
  }
  return names;
}

/** Choice → its `name` from the pack's JSON files; later files win, as the pack merges them. */
async function readCatalog(
  comfyDir: string,
  lists: string[],
  key: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const rel of lists) {
    const data = await fs
      .readFile(path.join(comfyDir, rel), "utf8")
      .then((t) => JSON.parse(t) as Record<string, unknown>)
      .catch(() => null);
    const entries = data?.[key];
    if (!entries || typeof entries !== "object") continue;
    for (const [choice, entry] of Object.entries(entries)) {
      const name = (entry as { name?: unknown } | null)?.name;
      if (typeof name === "string") out.set(choice, name);
    }
  }
  return out;
}
