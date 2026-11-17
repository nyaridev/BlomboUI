import { describe, expect, it } from "vitest";
import type { Binding } from "./manifest.ts";
import { whenHolds } from "./manifest.ts";

const bindings = [
  { id: "n2.switch", node: "2", input: "switch", type: "bool", label: "Captioner" },
  { id: "n3.model", node: "3", input: "model", type: "enum", label: "Model" },
] as Binding[];

describe("whenHolds", () => {
  it("shows a block on its side of a switch, and an unset switch is off", () => {
    const qwen = { bind: "id:n2.switch", is: true };
    const tags = { bind: "id:n2.switch", is: false };
    expect(whenHolds(qwen, bindings, { "n2.switch": true })).toBe(true);
    expect(whenHolds(tags, bindings, { "n2.switch": true })).toBe(false);
    expect(whenHolds(tags, bindings, {})).toBe(true);
    expect(whenHolds(qwen, bindings, {})).toBe(false);
  });

  it("matches a picked option, and holds with no condition", () => {
    const moat = { bind: "id:n3.model", is: "moat" };
    expect(whenHolds(moat, bindings, { "n3.model": "moat" })).toBe(true);
    expect(whenHolds(moat, bindings, { "n3.model": "vit" })).toBe(false);
    expect(whenHolds({ bind: "id:n9.x", is: "moat" }, bindings, {})).toBe(false);
    expect(whenHolds(undefined, bindings, {})).toBe(true);
  });
});
