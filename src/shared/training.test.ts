import { describe, expect, it } from "vitest";
import { DatasetName, prepDatasetName } from "./training.ts";

describe("prepDatasetName", () => {
  it("names Dataset prep's new dataset after the source, next free one, always a valid name", () => {
    expect(prepDatasetName("steve", [])).toBe("steve_prep");
    expect(prepDatasetName("steve", ["Steve_prep", "steve_prep-2"])).toBe("steve_prep-3");
    const long = prepDatasetName("a".repeat(64), []);
    expect(long).toHaveLength(64);
    expect(DatasetName.safeParse(long).success).toBe(true);
  });
});
