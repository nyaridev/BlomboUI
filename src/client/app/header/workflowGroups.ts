/**
 * How the workflows window groups workflows: yours by your own category, else by family (Wan 2.2,
 * SDXL…); the built-ins to add by family inside each kind. Groups sort by name.
 */
import type { WorkflowSummary } from "@shared/workflow/manifest";

/** Where a workflow is listed: the category you gave it, else its family. */
export const groupOf = (w: Pick<WorkflowSummary, "category" | "family">): string =>
  w.category ?? w.family;

export interface Group<T> {
  name: string;
  items: T[];
}

/** Items grouped by `key`, the groups sorted by name (case aside), items in their own order. */
export function groupBy<T>(items: readonly T[], key: (item: T) => string): Group<T>[] {
  const byName = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const list = byName.get(name);
    if (list) list.push(item);
    else byName.set(name, [item]);
  }
  return [...byName]
    .map(([name, list]) => ({ name, items: list }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** The favorites that still exist, in the order they were added. */
export function favoritesOf<T extends { id: string }>(
  ids: readonly string[],
  all: readonly T[],
): T[] {
  return ids.flatMap((id) => all.find((w) => w.id === id) ?? []);
}

/** The favorites list with `id` added or taken out; ids of workflows that are gone are dropped. */
export function toggleFavorite(
  ids: readonly string[],
  id: string,
  all: readonly { id: string }[],
): string[] {
  const kept = favoritesOf(ids, all).map((w) => w.id);
  return kept.includes(id) ? kept.filter((x) => x !== id) : [...kept, id];
}
