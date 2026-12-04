/**
 * The Training tab's dataset list, arranged (ADR-0023 §6): the user's groups and the order of
 * datasets in and outside them, in the profile's dataset-groups.json. It's Blombo's own
 * arrangement: the dataset folders stay flat in `_datasets/`, so names and jobs never change.
 *
 * The list is shown as one flat run of rows, group headers and datasets, and a dataset belongs to
 * the nearest header above it (rows above the first header are in no group). Dragging a dataset
 * through that run reorders and regroups it at once (`groupsFromRows`).
 *
 * A stored name with no folder right now (a training folder that's away) keeps its place, unseen,
 * so the arrangement isn't lost; only deleting the dataset forgets it (`forgetDataset`).
 */
import { z } from "zod";
import type { TrainingDataset } from "./training.ts";

export const DatasetGroup = z.object({
  /** 12 hex characters (`newGroupId`). */
  id: z.string().regex(/^[0-9a-f]{12}$/),
  name: z.string().trim().min(1).max(60),
  /** Dataset folder names, in order. */
  datasets: z.array(z.string().min(1)).default([]),
});
export type DatasetGroup = z.infer<typeof DatasetGroup>;

export const DatasetGroupsFile = z.object({
  version: z.literal(1).default(1),
  /** Datasets in no group, in order; shown above the groups. */
  ungrouped: z.array(z.string().min(1)).default([]),
  groups: z.array(DatasetGroup).default([]),
});
export type DatasetGroupsFile = z.infer<typeof DatasetGroupsFile>;

/** No groups yet (no file, or still loading). */
export const NO_GROUPS: DatasetGroupsFile = { version: 1, ungrouped: [], groups: [] };

export function newGroupId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const key = (name: string) => name.toLowerCase();

/** Each name once (case-insensitively, the first place wins) and each group id once. */
export function cleanGroups(file: DatasetGroupsFile): DatasetGroupsFile {
  const seen = new Set<string>();
  const once = (names: string[]) =>
    names.filter((n) => {
      if (seen.has(key(n))) return false;
      seen.add(key(n));
      return true;
    });
  const ids = new Set<string>();
  const ungrouped = once(file.ungrouped);
  const groups = file.groups
    .filter((g) => !ids.has(g.id) && ids.add(g.id))
    .map((g) => ({ ...g, datasets: once(g.datasets) }));
  return { version: 1, ungrouped, groups };
}

/** The file without `name` (a dataset that was deleted). */
export function forgetDataset(file: DatasetGroupsFile, name: string): DatasetGroupsFile {
  const keep = (names: string[]) => names.filter((n) => key(n) !== key(name));
  return {
    ...file,
    ungrouped: keep(file.ungrouped),
    groups: file.groups.map((g) => ({ ...g, datasets: keep(g.datasets) })),
  };
}

/** A renamed dataset keeps its place, under its new name. */
export function renameInGroups(
  file: DatasetGroupsFile,
  from: string,
  to: string,
): DatasetGroupsFile {
  const swap = (names: string[]) => names.map((n) => (key(n) === key(from) ? to : n));
  return {
    ...file,
    ungrouped: swap(file.ungrouped),
    groups: file.groups.map((g) => ({ ...g, datasets: swap(g.datasets) })),
  };
}

/** `name` moved to the end of a group, or of the ungrouped ones (`groupId` null). */
export function moveDataset(
  file: DatasetGroupsFile,
  name: string,
  groupId: string | null,
): DatasetGroupsFile {
  const f = forgetDataset(file, name);
  return groupId === null
    ? { ...f, ungrouped: [...f.ungrouped, name] }
    : {
        ...f,
        groups: f.groups.map((g) =>
          g.id === groupId ? { ...g, datasets: [...g.datasets, name] } : g,
        ),
      };
}

/** The file without a group; its datasets join the end of the ungrouped ones. */
export function removeGroup(file: DatasetGroupsFile, groupId: string): DatasetGroupsFile {
  const gone = file.groups.find((g) => g.id === groupId);
  return {
    ...file,
    ungrouped: [...file.ungrouped, ...(gone?.datasets ?? [])],
    groups: file.groups.filter((g) => g.id !== groupId),
  };
}

/** A group's datasets by name, as a file browser sorts them: numbers first, `2` before `10`. */
export function sortGroup(file: DatasetGroupsFile, groupId: string): DatasetGroupsFile {
  const byName = (a: string, b: string) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  return {
    ...file,
    groups: file.groups.map((g) =>
      g.id === groupId ? { ...g, datasets: [...g.datasets].sort(byName) } : g,
    ),
  };
}

export type DatasetRow =
  | { kind: "group"; group: DatasetGroup }
  /** `dataset` is null for a stored name with no folder right now: kept, not shown. */
  | { kind: "dataset"; name: string; dataset: TrainingDataset | null };

/**
 * The flat run of rows the list shows: ungrouped datasets, then each group's header and its
 * datasets. Datasets the file doesn't name yet (new, or made outside Blombo) go at the end of
 * the ungrouped ones, in the order `datasets` has them.
 */
export function arrangeDatasets(
  file: DatasetGroupsFile,
  datasets: TrainingDataset[],
): DatasetRow[] {
  const clean = cleanGroups(file);
  const byKey = new Map(datasets.map((d) => [key(d.name), d]));
  const placed = new Set<string>();
  const row = (name: string): DatasetRow => {
    placed.add(key(name));
    const dataset = byKey.get(key(name)) ?? null;
    return { kind: "dataset", name: dataset?.name ?? name, dataset };
  };
  const rows = clean.ungrouped.map(row);
  const grouped = clean.groups.flatMap((group): DatasetRow[] => [
    { kind: "group", group },
    ...group.datasets.map(row),
  ]);
  const rest = datasets.filter((d) => !placed.has(key(d.name))).map((d) => row(d.name));
  return [...rows, ...rest, ...grouped];
}

/** The file a run of rows stands for (after a drag): each dataset in the group above it. */
export function groupsFromRows(rows: DatasetRow[]): DatasetGroupsFile {
  const ungrouped: string[] = [];
  const groups: DatasetGroup[] = [];
  let into = ungrouped;
  for (const r of rows) {
    if (r.kind === "group") {
      const group = { ...r.group, datasets: [] as string[] };
      groups.push(group);
      into = group.datasets;
    } else into.push(r.name);
  }
  return { version: 1, ungrouped, groups };
}

/**
 * Which rows a search shows: datasets whose name or group's name has the text, and the headers
 * of the groups they're in. An empty search shows every dataset whose folder is there.
 */
export function visibleRows(rows: DatasetRow[], query: string): boolean[] {
  const q = query.trim().toLowerCase();
  const shown = rows.map(() => false);
  let header = -1;
  let groupHit = false;
  for (const [i, r] of rows.entries()) {
    if (r.kind === "group") {
      header = i;
      groupHit = !q || r.group.name.toLowerCase().includes(q);
      shown[i] = groupHit;
    } else if (r.dataset && (groupHit || !q || r.name.toLowerCase().includes(q))) {
      shown[i] = true;
      if (header >= 0) shown[header] = true;
    }
  }
  return shown;
}
