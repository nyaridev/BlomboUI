/**
 * Shared models in a profile's model list (ADR-0026). After the profile's own folders are
 * scanned, each shared file is read where it is, with its sidecars and pictures beside it. The
 * profile's own file of the same id wins; the owner's own copy is only marked shared. Files that
 * aren't there (an unplugged drive) are counted, not listed.
 */
import path from "node:path";
import type { SharedModel } from "../../shared/global.ts";
import type { LocalModel } from "../../shared/models.ts";
import type { DirListing } from "./models.ts";

interface Listed {
  abs: string;
  model: LocalModel;
}

/** Adds the shared models to `entries`; returns how many shared files are missing. */
export async function addShared<E extends Listed>(
  shared: SharedModel[],
  entries: Map<string, E>,
  list: (dir: string) => Promise<DirListing | null>,
  read: (s: SharedModel, dir: string, file: string, listing: DirListing) => Promise<E | null>,
): Promise<number> {
  if (!shared.length) return 0;
  const own = new Map<string, E>();
  for (const e of entries.values()) own.set(path.resolve(e.abs).toLowerCase(), e);
  const byDir = new Map<string, SharedModel[]>();
  for (const s of shared) {
    const dir = path.dirname(path.resolve(s.path));
    byDir.set(dir, [...(byDir.get(dir) ?? []), s]);
  }
  let missing = 0;
  for (const [dir, group] of byDir) {
    const listing = await list(dir);
    for (const s of group) {
      const mine = own.get(path.resolve(s.path).toLowerCase());
      if (mine) {
        mine.model.shared = true;
        continue;
      }
      const file = listing?.files.get(path.basename(s.path).toLowerCase());
      const entry = listing && file ? await read(s, dir, file, listing) : null;
      if (!entry) {
        missing++;
        continue;
      }
      // The profile's own file of that id wins, as a higher folder does.
      if (entries.has(entry.model.id)) continue;
      entry.model.shared = true;
      entries.set(entry.model.id, entry);
    }
  }
  return missing;
}
