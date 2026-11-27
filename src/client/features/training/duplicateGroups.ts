/**
 * The duplicate check's pairs as groups: every picture linked by any pair is in one group, shown as
 * the picture to keep (the largest one that isn't itself cut out of another; on a tie the one with
 * the most plain copies, so not a mirror image; then the bigger file and the shorter name, as
 * copies tend to get a suffix) and each other one
 * with how it relates to it. One picture with five copies is one group of six, not fifteen pairs.
 */
import type { DatasetDuplicate, DatasetImage } from "@shared/training";

export interface DuplicateGroup {
  keep: string;
  others: { file: string; label: string }[];
}

const AS_COPY: Record<DatasetDuplicate["kind"], string> = {
  "same-file": "The same file",
  "same-picture": "The same picture",
  mirrored: "Mirrored",
  crop: "Cut out of it",
};

const area = (i: DatasetImage | undefined) => (i?.width ?? 0) * (i?.height ?? 0);

export function groupDuplicates(
  pairs: DatasetDuplicate[],
  images: DatasetImage[],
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
        .map((file) => {
          const direct = live.find(
            (p) => (p.a === file && p.b === keep) || (p.b === file && p.a === keep),
          );
          if (direct)
            return {
              file,
              label:
                direct.kind === "crop" && direct.a === keep
                  ? "Has it cut out"
                  : AS_COPY[direct.kind],
            };
          // Linked through another copy only.
          const via = live.find((p) => p.a === file || p.b === file) as DatasetDuplicate;
          return { file, label: `Like ${via.a === file ? via.b : via.a}` };
        });
      return { keep, others };
    })
    .sort((x, y) => x.keep.localeCompare(y.keep, undefined, { numeric: true }));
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
