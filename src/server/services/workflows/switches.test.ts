import { describe, expect, it } from "vitest";
import type { ApiPrompt } from "../../../shared/workflow/graph.ts";
import { foldSwitches } from "./switches.ts";

/** An image, two captioners on it, a switch between them and a preview of the caption. */
const graph = (switchValue: unknown): ApiPrompt => ({
  "1": { class_type: "LoadImage", inputs: { image: "a.png" } },
  "2": { class_type: "Tagger", inputs: { image: ["1", 0] } },
  "3": { class_type: "Resize", inputs: { image: ["1", 0] } },
  "4": { class_type: "Captioner", inputs: { image: ["3", 0] } },
  "5": {
    class_type: "ComfySwitchNode",
    inputs: { switch: switchValue, on_false: ["2", 0], on_true: ["4", 0] },
  },
  "6": { class_type: "PreviewAny", inputs: { source: ["5", 0] } },
});

describe("foldSwitches", () => {
  it("keeps the side a switch picks and drops what only the other side used", () => {
    expect(foldSwitches(graph(false))).toEqual({
      "1": graph(false)["1"],
      "2": graph(false)["2"],
      "6": { class_type: "PreviewAny", inputs: { source: ["2", 0] } },
    });
    const on = foldSwitches(graph(true));
    expect(Object.keys(on).sort()).toEqual(["1", "3", "4", "6"]);
    expect(on["6"]?.inputs.source).toEqual(["4", 0]);
  });

  it("leaves a switch fed by a link to ComfyUI", () => {
    const linked = graph(["9", 0]);
    expect(foldSwitches(structuredClone(linked))).toEqual(linked);
  });

  it("keeps a node the dropped side shares with something else", () => {
    const g = graph(true);
    g["7"] = { class_type: "PreviewImage", inputs: { images: ["1", 0] } };
    const on = foldSwitches(g);
    expect(on["1"]).toBeDefined();
    expect(on["2"]).toBeUndefined();
  });
});
