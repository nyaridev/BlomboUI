import type { DroppedFile } from "@client/lib/dropFiles";
import { describe, expect, it } from "vitest";
import { pairCaptions } from "./datasetFiles";

const dropped = (path: string): DroppedFile => ({
  file: new File([path], path.split("/").at(-1) ?? ""),
  path,
});

describe("pairCaptions", () => {
  it("pairs each image with the caption in its own folder and counts the rest", () => {
    const { images, skipped } = pairCaptions(
      [
        "a.png",
        "a.txt",
        "a.jpg",
        "steve/1.png",
        "steve/1.txt",
        "alex/1.png",
        "alex/1.TXT",
        "nocaption.webp",
        "orphan.txt",
        "notes.pdf",
        "steve/Thumbs.db",
        ".DS_Store",
      ].map(dropped),
    );
    const pairs = images.map((i) => [i.file.name, i.caption?.name ?? null]);
    expect(pairs).toEqual([
      ["a.png", "a.txt"],
      // Two images with one stem share the caption; the dataset names the second "a (2).jpg".
      ["a.jpg", "a.txt"],
      ["1.png", "1.txt"],
      ["1.png", "1.TXT"],
      ["nocaption.webp", null],
    ]);
    expect(images[2]?.caption).not.toBe(images[3]?.caption);
    // notes.pdf and orphan.txt; system files go unmentioned.
    expect(skipped).toBe(2);
  });
});
