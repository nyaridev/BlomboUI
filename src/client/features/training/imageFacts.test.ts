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
  crop: null,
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
    const sq = { mode: "size", size: 512, width: 512, height: 512 } as const;
    const exact = (width: number, height: number) =>
      ({ mode: "exact", size: 512, width, height }) as const;
    expect(underSize(image({ width: 400, height: 600 }), sq)).toBe(true);
    expect(underSize(image({ width: 512, height: 600 }), sq)).toBe(false);
    expect(underSize(image({ width: 400, height: 600 }), null)).toBe(false);
    expect(underSize(image({ width: null, height: null }), sq)).toBe(false);
    // Width and height each: 600 × 700 is under 512 × 768 (too short), not under 768 × 512.
    expect(underSize(image({ width: 600, height: 700 }), exact(512, 768))).toBe(true);
    expect(underSize(image({ width: 800, height: 600 }), exact(768, 512))).toBe(false);
    // A crop counts as what trains.
    expect(underSize(image({ crop: { x: 0, y: 0, w: 400, h: 800 } }), sq)).toBe(true);
  });

  it("gives a cropped image's file size and the crop's", () => {
    const facts = imageFacts(image({ crop: { x: 0, y: 0, w: 1024, h: 1024 } }), null);
    expect(facts.slice(0, 3).map((f) => `${f.label}: ${f.value}`)).toEqual([
      "Size: 1024 × 1536 px",
      "Cropped to: 1024 × 1024 px · 1.0 MP",
      "Shape: 1:1",
    ]);
  });

  it("warns about images under the training size, missing captions and duplicates", () => {
    const facts = imageFacts(
      image({ width: 400, height: 600, caption: null }),
      "The same picture: b.jpg",
      { mode: "size", size: 512, width: 512, height: 512 },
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
