/**
 * The duplicate check's pairs as groups: every picture linked by any pair is in one group, shown as
 * the picture to keep and each other one with how it relates to it. The one to keep is the one
 * you picked (Keep), else the best copy: the largest that isn't itself cut out of another; on
 * a tie the one with the most plain copies, so not a mirror image; then the bigger file (less
 * compressed) and the shorter name, as copies tend to get a suffix. One picture with five copies is
 * one group of six, not fifteen pairs.
 */
import type { DatasetDuplicate, DatasetImage, DuplicateKind } from "@shared/training";

export interface DuplicateOther {
  file: string;
  label: string;
  /** How it relates to the one kept; null when it's linked only through another copy. */
  kind: DuplicateKind | null;
  /** How alike it is to the one kept (0–1), when they were compared. */
  alike: number | null;
  /** It's the larger picture the one kept was cut out of. */
  source: boolean;
}

export interface DuplicateGroup {
  keep: string;
  others: DuplicateOther[];
}

const AS_COPY: Record<DuplicateKind, string> = {
  "same-file": "Exact copy",
  "same-picture": "Resized, re-saved or edited",
  mirrored: "Mirrored",
  crop: "Cut out of it",
};

const area = (i: DatasetImage | undefined) => (i?.width ?? 0) * (i?.height ?? 0);

export function groupDuplicates(
  pairs: DatasetDuplicate[],
  images: DatasetImage[],
  prefer: ReadonlySet<string> = new Set(),
): DuplicateGroup[] {
  const byFile = new Map(images.map((i) => [i.file, i]));
  const live = pairs.filter((p) => byFile.has(p.a) && byFile.has(p.b));
  // Union-find over the pairs.
  const parent = new Map<string, string>();
  const root = (f: string): string => {
    const p = parent.get(f) ?? f;
    if (p === f) return f;
    const r = root(p);
    parent.set(f, r);
    return r;
  };
  for (const p of live) parent.set(root(p.a), root(p.b));
  const members = new Map<string, string[]>();
  for (const f of new Set(live.flatMap((p) => [p.a, p.b]))) {
    const r = root(f);
    members.set(r, [...(members.get(r) ?? []), f]);
  }
  const parts = new Set(live.filter((p) => p.kind === "crop").map((p) => p.a));
  /** Plain copies (the same file or picture, not mirrored or cut) each picture has. */
  const copies = new Map<string, number>();
  for (const p of live)
    if (p.kind === "same-file" || p.kind === "same-picture")
      for (const f of [p.a, p.b]) copies.set(f, (copies.get(f) ?? 0) + 1);

  return [...members.values()]
    .map((files) => {
      const keep = [...files].sort(
        (x, y) =>
          Number(prefer.has(y)) - Number(prefer.has(x)) ||
          Number(parts.has(x)) - Number(parts.has(y)) ||
          area(byFile.get(y)) - area(byFile.get(x)) ||
          (copies.get(y) ?? 0) - (copies.get(x) ?? 0) ||
          (byFile.get(y)?.bytes ?? 0) - (byFile.get(x)?.bytes ?? 0) ||
          x.length - y.length ||
          x.localeCompare(y, undefined, { numeric: true }),
      )[0] as string;
      const others = files
        .filter((f) => f !== keep)
        .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))
        .map((file): DuplicateOther => {
          const direct = live.find(
            (p) => (p.a === file && p.b === keep) || (p.b === file && p.a === keep),
          );
          if (direct) {
            const source = direct.kind === "crop" && direct.a === keep;
            return {
              file,
              label: source ? "Has it cut out" : AS_COPY[direct.kind],
              kind: direct.kind,
              alike: direct.score,
              source,
            };
          }
          // Linked through another copy only.
          const via = live.find((p) => p.a === file || p.b === file) as DatasetDuplicate;
          return {
            file,
            label: `Like ${via.a === file ? via.b : via.a}`,
            kind: null,
            alike: null,
            source: false,
          };
        });
      return { keep, others };
    })
    .sort((x, y) => x.keep.localeCompare(y.keep, undefined, { numeric: true }));
}

/**
 * What Remove all duplicates moves to the trash: the plain copies of each picture kept (exact,
 * resized, edited or mirrored). Cut-outs stay, since a close-up can be worth keeping, and so do
 * pictures linked to the one kept only through another copy, as one wrong pair could link two
 * groups.
 */
export function removableCopies(groups: DuplicateGroup[]): { file: string; keep: string }[] {
  return groups.flatMap((g) =>
    g.others
      .filter((o) => o.kind !== null && o.kind !== "crop")
      .map((o) => ({ file: o.file, keep: g.keep })),
  );
}

/** What a picture's group says about it: for the one dataset view and the grid's mark. */
export function duplicateNote(groups: DuplicateGroup[], file: string): string | null {
  for (const g of groups) {
    if (g.keep === file)
      return `Has ${g.others.length} duplicate${g.others.length === 1 ? "" : "s"} in the dataset`;
    const other = g.others.find((o) => o.file === file);
    if (other) return `${other.label}: ${g.keep}`;
  }
  return null;
}
