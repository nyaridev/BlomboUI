import type { DatasetImage } from "@shared/training";
import { describe, expect, it } from "vitest";
import { captionCounts, imageFacts, ratioLabel, underSize } from "./imageFacts";

const image = (over: Partial<DatasetImage> = {}): DatasetImage => ({
  file: "a.jpg",
  caption: "steve, smiling, outdoors",
  url: "/a",
  thumb: "/a?size=320",
  width: 1024,
  height: 1536,
  bytes: 2_500_000,
  ...over,
});

describe("dataset image facts", () => {
  it("names common shapes and spells out the rest", () => {
    expect(ratioLabel(1024, 1536)).toBe("2:3");
    expect(ratioLabel(1920, 1080)).toBe("16:9");
    expect(ratioLabel(1000, 730)).toBe("1.37:1");
    expect(ratioLabel(730, 1000)).toBe("1:1.37");
  });

  it("counts a caption's tags and words", () => {
    expect(captionCounts("steve, smiling ,, outdoors")).toEqual({ tags: 3, words: 4 });
    expect(captionCounts("  ")).toEqual({ tags: 0, words: 0 });
  });

  it("marks an image under the training size only when the dataset has one", () => {
    expect(underSize(image({ width: 400, height: 600 }), 512)).toBe(true);
    expect(underSize(image({ width: 512, height: 600 }), 512)).toBe(false);
    expect(underSize(image({ width: 400, height: 600 }), null)).toBe(false);
    expect(underSize(image({ width: null, height: null }), 512)).toBe(false);
  });

  it("warns about images under the training size, missing captions and duplicates", () => {
    const facts = imageFacts(
      image({ width: 400, height: 600, caption: null }),
      "The same picture: b.jpg",
      512,
    );
    expect(facts.filter((f) => f.warn).map((f) => f.label)).toEqual([
      "Too small",
      "Caption",
      "Duplicate",
    ]);
    expect(facts.find((f) => f.label === "File")?.value).toBe("JPEG · 2.4 MB");
    expect(imageFacts(image(), null).some((f) => f.warn)).toBe(false);
  });
});
