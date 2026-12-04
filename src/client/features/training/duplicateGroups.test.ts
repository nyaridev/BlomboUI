import type { DatasetDuplicate, DatasetImage } from "@shared/training";
import { describe, expect, it } from "vitest";
import { duplicateNote, groupDuplicates, removableCopies } from "./duplicateGroups";

const img = (file: string, width: number, height: number, bytes = 1): DatasetImage => ({
  file,
  caption: null,
  url: `/${file}`,
  thumb: `/${file}?size=320`,
  width,
  height,
  bytes,
  crop: null,
});
const pair = (kind: DatasetDuplicate["kind"], a: string, b: string): DatasetDuplicate => ({
  kind,
  a,
  b,
  score: 0.99,
});

const images = [
  img("base.png", 1024, 768),
  img("base-copy.png", 1024, 768),
  img("small.png", 512, 384),
  // The mirror image is as large and its file bigger: still not the one to keep.
  img("flip.png", 1024, 768, 2),
  img("crop-big.png", 900, 900),
  img("crop-flip.png", 400, 400),
  img("other.png", 1024, 768),
  img("x.png", 100, 100),
  img("y.png", 100, 100),
];
const pairs = [
  pair("same-picture", "small.png", "base.png"),
  pair("mirrored", "base.png", "flip.png"),
  pair("crop", "crop-big.png", "base.png"),
  pair("mirrored", "crop-flip.png", "crop-big.png"),
  pair("same-file", "x.png", "y.png"),
  pair("same-file", "base-copy.png", "base.png"),
  // A file that's gone since the check.
  pair("same-file", "gone.png", "other.png"),
];
const direct = (kind: DatasetDuplicate["kind"]) => ({ kind, alike: 0.99, source: false });

describe("duplicate groups", () => {
  const groups = groupDuplicates(pairs, images);

  it("keeps the largest picture that isn't a cut-out, each other one said against it", () => {
    expect(groups).toEqual([
      {
        keep: "base.png",
        others: [
          { file: "base-copy.png", label: "Exact copy", ...direct("same-file") },
          { file: "crop-big.png", label: "Cut out of it", ...direct("crop") },
          {
            file: "crop-flip.png",
            label: "Like crop-big.png",
            kind: null,
            alike: null,
            source: false,
          },
          { file: "flip.png", label: "Mirrored", ...direct("mirrored") },
          { file: "small.png", label: "Resized, re-saved or edited", ...direct("same-picture") },
        ],
      },
      { keep: "x.png", others: [{ file: "y.png", label: "Exact copy", ...direct("same-file") }] },
    ]);
  });

  it("keeps the one you picked, and the picture it was cut out of says so", () => {
    const picked = groupDuplicates(pairs, images, new Set(["crop-big.png"]));
    expect(picked[0]?.keep).toBe("crop-big.png");
    expect(picked[0]?.others.find((o) => o.file === "base.png")).toMatchObject({
      label: "Has it cut out",
      kind: "crop",
      source: true,
    });
  });

  it("removes every picture of a group but the one kept", () => {
    expect(removableCopies(groups)).toEqual([
      { file: "base-copy.png", keep: "base.png" },
      { file: "crop-big.png", keep: "base.png" },
      { file: "crop-flip.png", keep: "base.png" },
      { file: "flip.png", keep: "base.png" },
      { file: "small.png", keep: "base.png" },
      { file: "y.png", keep: "x.png" },
    ]);
  });

  it("says each picture's place in its group", () => {
    expect(duplicateNote(groups, "base.png")).toBe("Has 5 duplicates in the dataset");
    expect(duplicateNote(groups, "flip.png")).toBe("Mirrored: base.png");
    expect(duplicateNote(groups, "other.png")).toBeNull();
  });
});
