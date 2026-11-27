import { describe, expect, it } from "vitest";
import { DatasetName, DatasetSettings, epochRepeats, prepDatasetName } from "./training.ts";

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
