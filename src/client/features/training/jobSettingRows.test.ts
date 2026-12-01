import { describe, expect, it } from "vitest";
import { differsFromModel } from "./jobSettingRows";

describe("differsFromModel", () => {
  it("is false for an unset setting or one that is the model's value", () => {
    expect(differsFromModel([null], [0.01])).toBe(false);
    // A new Krea 2 job stores its type's 0.01 weight decay, which is the optimizer's own.
    expect(differsFromModel([0.01], [0.01])).toBe(false);
    expect(differsFromModel([[0.9, 0.999]], [[0.9, 0.999]])).toBe(false);
    expect(differsFromModel([null], [null])).toBe(false);
  });

  it("is true once any of them differs", () => {
    expect(differsFromModel([3], [0])).toBe(true);
    expect(differsFromModel([[0.9, 0.99]], [[0.9, 0.999]])).toBe(true);
    expect(differsFromModel([7], [null])).toBe(true);
    // Backup every: the same number in another unit.
    expect(differsFromModel([30, "STEP"], [30, "MINUTE"])).toBe(true);
    expect(differsFromModel([30, null], [30, "MINUTE"])).toBe(false);
  });
});
