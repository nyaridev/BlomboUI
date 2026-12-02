import { describe, expect, it } from "vitest";
import {
  bumpExp,
  cleanNumberText,
  decimalsOf,
  formatEta,
  formatExp,
  formatPlain,
  parseNumberInput,
  snap,
} from "./number";

describe("number helpers", () => {
  it("counts step decimals", () => {
    expect(decimalsOf(1)).toBe(0);
    expect(decimalsOf(0.5)).toBe(1);
    expect(decimalsOf(0.05)).toBe(2);
    expect(decimalsOf(1e-7)).toBe(7);
  });

  it("snaps to the step grid without float noise", () => {
    expect(snap(0.1 + 0.2, 0.1, 0, 1)).toBe(0.3);
    expect(snap(7.26, 0.5, 1, 30)).toBe(7.5);
    expect(snap(99, 1, 1, 50)).toBe(50);
    // A Primitive Float's limits (±2^63) don't swallow the value.
    expect(snap(30, 0.1, -9223372036854776000, 9223372036854776000)).toBe(30);
    expect(snap(65, 8, 64, 2048)).toBe(64);
  });

  it("parses typed input, including small math", () => {
    expect(parseNumberInput("1,5")).toBe(1.5);
    expect(parseNumberInput("-0.5")).toBe(-0.5);
    expect(parseNumberInput(".5")).toBe(0.5);
    expect(parseNumberInput("7.")).toBe(7);
    expect(parseNumberInput("512*2")).toBeNull();
    expect(parseNumberInput("abc")).toBeNull();
    expect(parseNumberInput("")).toBeNull();
    expect(parseNumberInput("-")).toBeNull();
    expect(parseNumberInput(".")).toBeNull();
  });

  it("keeps only digits, one dot for decimal steps and a leading minus below zero", () => {
    expect(cleanNumberText("12 px", 0, 1)).toBe("12");
    expect(cleanNumberText("1e-4", 0, 0.0001)).toBe("14");
    expect(cleanNumberText("0,0001", 0, 0.0001)).toBe("0.0001");
    expect(cleanNumberText("1.2.3", 0, 0.1)).toBe("1.23");
    expect(cleanNumberText("1.5", 0, 1)).toBe("15");
    expect(cleanNumberText("-3", 0, 1)).toBe("3");
    expect(cleanNumberText("-3", -10, 1)).toBe("-3");
    expect(cleanNumberText("3-", -10, 1)).toBe("3");
    expect(cleanNumberText("abc", 0, 1)).toBe("");
  });
});

describe("formatEta", () => {
  it("says how long is left", () => {
    expect(formatEta(30_000, 1000)).toBe("30 s left");
    expect(formatEta(600_000, 1000)).toBe("10 min left");
    expect(formatEta(7_500_000, 1000)).toBe("2 h 5 min left");
    expect(formatEta(100, 0)).toBeNull();
  });

  it("writes small rates in e-notation and reads them back", () => {
    expect(formatExp(0.0002)).toBe("2e-4");
    expect(formatExp(0.00015)).toBe("1.5e-4");
    expect(formatExp(0.000100000000002)).toBe("1e-4");
    expect(formatExp(0.01)).toBe("1e-2");
    expect(formatExp(1)).toBeNull();
    expect(formatExp(0)).toBeNull();
    expect(formatPlain(0.0001)).toBe("0.0001");
    expect(formatPlain(0.00015)).toBe("0.00015");
    expect(formatPlain(0.000100000000002)).toBe("0.0001");
    expect(formatPlain(0.000001)).toBe("0.000001");
    expect(formatPlain(1)).toBe("1");
    expect(formatPlain(0)).toBe("0");
    expect(parseNumberInput("2e-4")).toBe(0.0002);
    expect(parseNumberInput("1.5E-4")).toBe(0.00015);
    expect(parseNumberInput("2e")).toBeNull();
    expect(cleanNumberText("1.5e-4", 0, 0.000001, true)).toBe("1.5e-4");
    expect(cleanNumberText("1E+2", 0, 1, true)).toBe("1e+2");
    expect(cleanNumberText("e-4", 0, 0.000001, true)).toBe("4");
    expect(cleanNumberText("1e-4", 0, 0.000001)).toBe("14");
  });

  it("steps e-notation by its leading digit", () => {
    expect(bumpExp(0.0002, 1, 0, 1)).toBe(0.0003);
    expect(bumpExp(0.0001, -1, 0, 1)).toBe(0.00009);
    expect(bumpExp(0.0009, 1, 0, 1)).toBe(0.001);
    expect(bumpExp(0.00015, 1, 0, 1)).toBe(0.0002);
    expect(bumpExp(0.00015, -1, 0, 1)).toBe(0.0001);
    expect(bumpExp(0.0002, 1, 0, 1, true)).toBe(0.002);
    expect(bumpExp(0, 1, 0, 1)).toBe(0.000001);
    expect(bumpExp(0.9, 1, 0, 1)).toBe(1);
  });
});
