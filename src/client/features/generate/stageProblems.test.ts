import { StageSettings, type StageStatus } from "@shared/workflow/stages";
import { describe, expect, it } from "vitest";
import { blockingProblems } from "./stageProblems";

const status = (stage: StageStatus["stage"], units: Array<string | undefined>): StageStatus => ({
  stage,
  package: null,
  family: "checkpoint",
  choices: {},
  problems: units.map((unit) => ({
    code: "pick_model",
    message: `pick for ${unit ?? "all"}`,
    ...(unit ? { unit } : {}),
  })),
});

describe("blockingProblems", () => {
  it("counts the first pass only when it isn't text to image", () => {
    const off = StageSettings.parse({});
    const on = StageSettings.parse({ source: { mode: "img2img" } });
    expect(blockingProblems(status("source", [undefined]), off)).toEqual([]);
    expect(blockingProblems(status("source", [undefined]), on)).toHaveLength(1);
  });

  it("counts a stage only while it's on, and only its units that are on", () => {
    const units = [
      { id: "a", name: "A", enabled: true },
      { id: "b", name: "B", enabled: false },
    ];
    const s = status("controlnet", [undefined, "a", "b"]);
    const off = StageSettings.parse({ controlnet: { enabled: false, units } });
    const on = StageSettings.parse({ controlnet: { enabled: true, units } });
    expect(blockingProblems(s, off)).toEqual([]);
    expect(blockingProblems(s, on).map((p) => p.message)).toEqual(["pick for all", "pick for a"]);
  });
});
