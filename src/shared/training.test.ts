import { describe, expect, it } from "vitest";
import {
  checkLoraName,
  DatasetName,
  DatasetSettings,
  datasetCounts,
  epochImageCount,
  JobSettings,
  prepDatasetName,
  savedLoraFile,
  smallForTraining,
  withoutKept,
} from "./training.ts";

describe("prepDatasetName", () => {
  it("names Dataset prep's new dataset after the source, next free one, always a valid name", () => {
    expect(prepDatasetName("steve", [])).toBe("steve_prep");
    expect(prepDatasetName("steve", ["Steve_prep", "steve_prep-2"])).toBe("steve_prep-3");
    const long = prepDatasetName("a".repeat(64), []);
    expect(long).toHaveLength(64);
    expect(DatasetName.safeParse(long).success).toBe(true);
  });
});

describe("a saved LoRA's file name", () => {
  it("takes file names with [name], [steps] and [epochs], and nothing that leaves the folder", () => {
    for (const ok of ["mychar", "[name]-e[epochs]-s[steps]", "my char v1.2", "a.safetensors"])
      expect(checkLoraName(ok)).toBeNull();
    for (const bad of [
      "",
      "  ",
      "../up",
      "a/b",
      "a\\b",
      "c:evil",
      "what?",
      ".hidden",
      "ends.",
      "nul",
      "COM1.v2",
      "[step]",
      "[Name]",
      "open[",
      "x".repeat(121),
    ])
      expect(checkLoraName(bad), bad).not.toBeNull();
    expect(JobSettings.shape.loraName.safeParse("a/b").success).toBe(false);
    expect(JobSettings.shape.loraName.parse(" [name]_[steps] ")).toBe("[name]_[steps]");
  });

  it("fills the pattern in, or keeps the file's own name without one", () => {
    const vars = { name: "steve_v1", steps: 250, epochs: 2 };
    const file = "save/steve_v1-2026-12-01_10-00-00-save-250-2-0.safetensors";
    expect(savedLoraFile(null, file, vars)).toBe(file);
    expect(savedLoraFile("[name]-e[epochs]-s[steps]", file, vars)).toBe(
      "steve_v1-e2-s250.safetensors",
    );
    expect(savedLoraFile("mine.safetensors", file, vars)).toBe("mine.safetensors");
  });
});

describe("datasetCounts", () => {
  it("shows repeats, or samples when balanced by samples", () => {
    expect(datasetCounts({ images: 4, repeats: 25, samples: null })).toBe("4 images · 25 repeats");
    expect(datasetCounts({ images: 1, repeats: 10, samples: 200 })).toBe("1 image · 200 samples");
    expect(datasetCounts({ images: 0, repeats: 10, samples: 200 })).toBe("No images yet");
  });
});

describe("epochImageCount", () => {
  it("counts each part's images times its repeats, or its samples", () => {
    const part = (over: object, images = 10) => ({
      images,
      repeats: 2,
      settings: DatasetSettings.parse({ repeats: 2, ...over }),
    });
    expect(epochImageCount([part({})])).toBe(20);
    expect(epochImageCount([part({}), part({ balance: "samples", samples: 200 }, 35)])).toBe(220);
    expect(
      epochImageCount([
        { images: 0, repeats: 5 },
        { images: 3, repeats: 5 },
      ]),
    ).toBe(15);
  });
});

describe("minimum size", () => {
  const read = (trainingSize: unknown) => DatasetSettings.parse({ trainingSize }).trainingSize;

  it("reads every saved form as a shorter edge", () => {
    expect(read(null)).toBeNull();
    expect(DatasetSettings.parse({}).trainingSize).toBeNull();
    expect(read(768)).toBe(768);
    // From when it was the size a dataset trained at: one size, or a width and a height.
    expect(read({ mode: "size", size: 640, width: 512, height: 512 })).toBe(640);
    expect(read({ width: 640, height: 640 })).toBe(640);
    expect(read({ width: 512, height: 768 })).toBe(512);
    expect(read({ mode: "exact", size: 1024, width: 832, height: 1216 })).toBe(832);
  });

  it("marks an image whose shorter edge, or its crop's, is under it", () => {
    expect(smallForTraining({ width: 600, height: 500 }, 512)).toBe(true);
    expect(smallForTraining({ width: 600, height: 520 }, 512)).toBe(false);
    expect(
      smallForTraining({ width: 1000, height: 1000, crop: { x: 0, y: 0, w: 300, h: 300 } }, 512),
    ).toBe(true);
    expect(smallForTraining({ width: 100, height: 100 }, null)).toBe(false);
    expect(smallForTraining({ width: null, height: null }, 512)).toBe(false);
  });
});

describe("withoutKept", () => {
  it("leaves out only pairs that one kept set holds both of", () => {
    const pair = (a: string, b: string) => ({ kind: "same-picture" as const, a, b, score: 1 });
    const found = {
      files: ["a.png", "b.png", "c.png", "d.png"],
      duplicates: [pair("a.png", "b.png"), pair("b.png", "c.png"), pair("c.png", "d.png")],
      seconds: 1,
    };
    const shown = withoutKept(found, [
      ["a.png", "b.png"],
      ["c.png", "x.png"],
    ]);
    expect(shown.duplicates.map((d) => [d.a, d.b])).toEqual([
      ["b.png", "c.png"],
      ["c.png", "d.png"],
    ]);
  });
});
