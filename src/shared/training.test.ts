import { describe, expect, it } from "vitest";
import {
  cachesLatents,
  DatasetName,
  DatasetSettings,
  epochCounts,
  epochImageCount,
  prepDatasetName,
  smallForTraining,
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

describe("epochCounts", () => {
  const by = (balance: "repeats" | "samples", samples = 100) =>
    DatasetSettings.parse({ balance, samples });
  const whole = (repeats: number) => ({ repeats, extra: 0 });

  it("keeps repeats as they are, and turns samples into repeats", () => {
    expect(epochCounts([{ images: 10, repeats: 5 }])).toEqual([whole(5)]);
    expect(
      epochCounts([
        { images: 10, repeats: 5, settings: by("repeats") },
        { images: 20, repeats: 1, settings: by("samples", 60) },
      ]),
    ).toEqual([whole(5), whole(3)]);
  });

  it("lists exactly the samples: whole repeats, then the rest", () => {
    const part = { images: 35, repeats: 1, settings: by("samples", 150) };
    expect(epochCounts([part])).toEqual([{ repeats: 4, extra: 10 }]);
    expect(epochImageCount([part], false)).toBe(150);
    // Mirrored copies of the extra ones too.
    const mirrored = { ...part, settings: { ...part.settings, mirrorCopies: true } };
    expect(epochImageCount([mirrored], false)).toBe(300);
  });

  it("scales every part up when one takes fewer than all its images, keeping the shares", () => {
    // 20 of 100 against 10 images × 10: 20 to 100, so 1 to 5.
    expect(
      epochCounts([
        { images: 100, repeats: 1, settings: by("samples", 20) },
        { images: 10, repeats: 10 },
      ]),
    ).toEqual([whole(1), whole(50)]);
    // 30 of 100 is 10 to 3: a part balanced by repeats gets the rest of its share too (333).
    expect(
      epochCounts([
        { images: 100, repeats: 1, settings: by("samples", 30) },
        { images: 10, repeats: 10 },
      ]),
    ).toEqual([whole(1), { repeats: 33, extra: 3 }]);
  });

  it("leaves an empty part alone", () => {
    expect(epochCounts([{ images: 0, repeats: 3, settings: by("samples", 5) }])).toEqual([
      whole(3),
    ]);
  });
});

describe("epochImageCount", () => {
  const part = (over: object = {}, images = 10) => ({
    images,
    repeats: 2,
    settings: DatasetSettings.parse({ repeats: 2, ...over }),
  });

  it("counts each image's copies", () => {
    expect(epochImageCount([part()], false)).toBe(20);
    expect(epochImageCount([part({ mirrorCopies: true, flipCopies: true })], false)).toBe(80);
  });

  it("leaves regularization images out, and doubles the steps an epoch takes with them", () => {
    expect(epochImageCount([part(), part({ regularization: true }, 50)], false)).toBe(40);
    // An empty regularization part changes nothing.
    expect(epochImageCount([part(), part({ regularization: true }, 0)], false)).toBe(20);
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
