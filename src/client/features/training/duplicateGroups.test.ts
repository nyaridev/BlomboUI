import type { DatasetDuplicate, DatasetImage } from "@shared/training";
import { describe, expect, it } from "vitest";
import { duplicateNote, groupDuplicates } from "./duplicateGroups";

const img = (file: string, width: number, height: number, bytes = 1): DatasetImage => ({
  file,
  caption: null,
  url: `/${file}`,
  thumb: `/${file}?size=320`,
  width,
  height,
  bytes,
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

describe("duplicate groups", () => {
  const groups = groupDuplicates(
    [
      pair("same-picture", "small.png", "base.png"),
      pair("mirrored", "base.png", "flip.png"),
      pair("crop", "crop-big.png", "base.png"),
      pair("mirrored", "crop-flip.png", "crop-big.png"),
      pair("same-file", "x.png", "y.png"),
      pair("same-file", "base-copy.png", "base.png"),
      // A file that's gone since the check.
      pair("same-file", "gone.png", "other.png"),
    ],
    images,
  );

  it("keeps the largest picture that isn't a cut-out, each other one said against it", () => {
    expect(groups).toEqual([
      {
        keep: "base.png",
        others: [
          { file: "base-copy.png", label: "The same file" },
          { file: "crop-big.png", label: "Cut out of it" },
          { file: "crop-flip.png", label: "Like crop-big.png" },
          { file: "flip.png", label: "Mirrored" },
          { file: "small.png", label: "The same picture" },
        ],
      },
      { keep: "x.png", others: [{ file: "y.png", label: "The same file" }] },
    ]);
  });

  it("says each picture's place in its group", () => {
    expect(duplicateNote(groups, "base.png")).toBe("Has 5 duplicates in the dataset");
    expect(duplicateNote(groups, "flip.png")).toBe("Mirrored: base.png");
    expect(duplicateNote(groups, "other.png")).toBeNull();
  });
});
