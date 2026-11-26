import { describe, expect, it } from "vitest";
import { formatStep, formatValue, logTicks, nearestIndex, niceTicks, smooth } from "./chartMath";

describe("chart math", () => {
  it("smooths like TensorBoard: raw at 0, a flat line stays flat", () => {
    expect(smooth([1, 5, 2], 0)).toEqual([1, 5, 2]);
    for (const v of smooth([3, 3, 3, 3], 0.9)) expect(v).toBeCloseTo(3);
    const s = smooth([0, 10, 0, 10, 0, 10], 0.6);
    expect(Math.max(...s.slice(2)) - Math.min(...s.slice(2))).toBeLessThan(10);
  });

  it("picks round ticks", () => {
    expect(niceTicks(0, 1, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(niceTicks(1, 2000, 4)).toEqual([500, 1000, 1500, 2000]);
    expect(niceTicks(0.0123, 0.0871, 3)).toEqual([0.02, 0.04, 0.06, 0.08]);
    expect(logTicks(0.00001, 0.02)).toEqual([0.00001, 0.0001, 0.001, 0.01]);
    expect(logTicks(0.012, 0.09)).toEqual([0.02, 0.05]);
  });

  it("labels values and steps", () => {
    expect(formatValue(0.0001)).toBe("1.0e-4");
    expect(formatValue(0.05321)).toBe("0.0532");
    expect(formatValue(12.345)).toBe("12.3");
    expect(formatStep(1234)).toBe("1,234");
    expect(formatStep(12000)).toBe("12K");
  });

  it("finds the nearest point", () => {
    const xs = [1, 5, 10, 20];
    expect(nearestIndex(xs, 0)).toBe(0);
    expect(nearestIndex(xs, 7)).toBe(1);
    expect(nearestIndex(xs, 8)).toBe(2);
    expect(nearestIndex(xs, 99)).toBe(3);
    expect(nearestIndex([], 3)).toBe(-1);
  });
});
