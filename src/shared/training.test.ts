import { describe, expect, it } from "vitest";
import {
  cachesLatents,
  copyInSize,
  DatasetName,
  DatasetSettings,
  epochImageCount,
  epochRepeats,
  exportSize,
  prepDatasetName,
  trainingCrop,
  trainingResolution,
  underTrainingSize,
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

describe("epochRepeats", () => {
  const by = (balance: "repeats" | "samples", samples = 100) =>
    DatasetSettings.parse({ balance, samples });

  it("keeps repeats as they are, and turns samples into repeats", () => {
    expect(epochRepeats([{ images: 10, repeats: 5 }])).toEqual([5]);
    expect(
      epochRepeats([
        { images: 10, repeats: 5, settings: by("repeats") },
        { images: 20, repeats: 1, settings: by("samples", 60) },
      ]),
    ).toEqual([5, 3]);
  });

  it("scales every part up when one takes fewer than all its images, keeping the shares", () => {
    // 20 of 100 against 10 images × 10: 20 to 100, so 1 to 5.
    const [a, b] = epochRepeats([
      { images: 100, repeats: 1, settings: by("samples", 20) },
      { images: 10, repeats: 10 },
    ]);
    expect(a).toBe(1);
    expect(((b ?? 0) * 10) / ((a ?? 0) * 100)).toBe(5);
  });

  it("leaves an empty part alone", () => {
    expect(epochRepeats([{ images: 0, repeats: 3, settings: by("samples", 5) }])).toEqual([3]);
  });
});

describe("epochImageCount", () => {
  const part = (over: object = {}, images = 10) => ({
    images,
    repeats: 2,
    settings: DatasetSettings.parse({ repeats: 2, ...over }),
  });

  it("counts each image's copies and sizes", () => {
    expect(epochImageCount([part()], false)).toBe(20);
    expect(epochImageCount([part({ mirrorCopies: true, flipCopies: true })], false)).toBe(80);
    expect(epochImageCount([part({ moreSizes: [768, 1024] })], false)).toBe(60);
  });

  it("leaves regularization images out, and doubles the steps an epoch takes with them", () => {
    expect(epochImageCount([part(), part({ regularization: true }, 50)], false)).toBe(40);
    // An empty regularization part changes nothing.
    expect(epochImageCount([part(), part({ regularization: true }, 0)], false)).toBe(20);
  });
});

describe("copyInSize", () => {
  const at = (over: object) => DatasetSettings.parse(over);
  it("copies at the largest size a part trains at", () => {
    expect(copyInSize(at({}), 1024)).toBeNull();
    expect(copyInSize(at({ trainingSize: 768 }), 1024)?.size).toBe(768);
    expect(copyInSize(at({ trainingSize: 512, moreSizes: [768, 1024] }), 1024)?.size).toBe(1024);
    // Without its own size, the job's resolution is one of them.
    expect(copyInSize(at({ moreSizes: [768] }), 1024)?.size).toBe(1024);
    expect(copyInSize(at({ moreSizes: [1280] }), 1024)?.size).toBe(1280);
    // Dimensions cut every image to one shape: kept as they are.
    const exact = at({ trainingSize: { width: 512, height: 768 }, moreSizes: [1024] });
    expect(copyInSize(exact, 1024)).toEqual(exact.trainingSize);
  });
});

describe("cachesLatents", () => {
  it("keeps images in memory unless something changes them each step", () => {
    expect(cachesLatents(DatasetSettings.parse({}))).toBe(true);
    expect(cachesLatents(DatasetSettings.parse({ cacheLatents: false }))).toBe(false);
    expect(cachesLatents(DatasetSettings.parse({ mirrorCopies: true, flipCopies: true }))).toBe(
      true,
    );
    for (const over of [{ randomFlip: true }, { hue: 0.1 }, { randomCrop: true }])
      expect(cachesLatents(DatasetSettings.parse(over))).toBe(false);
  });
});

describe("training size", () => {
  const read = (trainingSize: unknown) => DatasetSettings.parse({ trainingSize }).trainingSize;

  it("reads every saved form", () => {
    expect(read(null)).toBeNull();
    expect(DatasetSettings.parse({}).trainingSize).toBeNull();
    expect(read(768)).toEqual({ mode: "size", size: 768, width: 768, height: 768 });
    // Older numbers were saved as squares: still one size.
    expect(read({ width: 640, height: 640 })).toMatchObject({ mode: "size", size: 640 });
    expect(read({ width: 512, height: 768 })).toEqual({
      mode: "exact",
      size: 512,
      width: 512,
      height: 768,
    });
    expect(read({ mode: "exact", size: 1024, width: 832, height: 1216 })).toMatchObject({
      mode: "exact",
      size: 1024,
    });
  });

  it("trains one size as it is, and width × height at the area that buckets to it", () => {
    expect(trainingResolution(read(768) as never)).toBe(768);
    // ai-toolkit's bucket for a 2:3 image at most 628² px is 512 × 768.
    expect(trainingResolution(read({ width: 512, height: 768 }) as never)).toBe(628);
  });

  it("cuts every image to the width × height shape, keeping a saved crop of that shape", () => {
    const exact = read({ width: 512, height: 768 });
    const one = read(512);
    const image = { width: 1000, height: 1000 };
    // No crop: the largest 2:3 box, centered.
    expect(trainingCrop(image, null, exact)).toEqual({ x: 167, y: 0, w: 667, h: 1000 });
    // A crop of that shape stays; one of another shape is refit around its center.
    const tall = { x: 10, y: 100, w: 400, h: 600 };
    expect(trainingCrop(image, tall, exact)).toEqual(tall);
    expect(trainingCrop(image, { x: 0, y: 0, w: 300, h: 300 }, exact)).toEqual({
      x: 0,
      y: 0,
      w: 667,
      h: 1000,
    });
    // A picture already that shape needs none; one size keeps the saved crop as it is.
    expect(trainingCrop({ width: 1024, height: 1536 }, null, exact)).toBeNull();
    expect(trainingCrop(image, { x: 0, y: 0, w: 300, h: 300 }, one)).toEqual({
      x: 0,
      y: 0,
      w: 300,
      h: 300,
    });
    expect(trainingCrop(image, null, one)).toBeNull();
  });

  it("scales small images up to the shorter edge, and sizes every one to the dimensions", () => {
    const short = read(512) as never;
    expect(exportSize({ width: 300, height: 450 }, short)).toEqual({ width: 512, height: 768 });
    expect(exportSize({ width: 600, height: 512 }, short)).toBeNull();
    const dims = read({ width: 512, height: 768 }) as never;
    expect(exportSize({ width: 200, height: 300 }, dims)).toEqual({ width: 512, height: 768 });
    expect(exportSize({ width: 1024, height: 1536 }, dims)).toEqual({ width: 512, height: 768 });
    expect(exportSize({ width: 512, height: 768 }, dims)).toBeNull();
    expect(exportSize({ width: 300, height: 450 }, null)).toBeNull();
  });

  it("marks under the size: the short side for one size, each side for width × height", () => {
    expect(underTrainingSize({ width: 600, height: 500 }, read(512))).toBe(true);
    expect(underTrainingSize({ width: 600, height: 520 }, read(512))).toBe(false);
    expect(underTrainingSize({ width: 600, height: 700 }, read({ width: 512, height: 768 }))).toBe(
      true,
    );
    expect(underTrainingSize({ width: 600, height: 500 }, null)).toBe(false);
  });
});
