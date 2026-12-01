import { describe, expect, it } from "vitest";
import { readInstantLoras, withTriggers } from "./instant.ts";

describe("readInstantLoras", () => {
  it("keeps valid entries and drops broken ones", () => {
    expect(
      readInstantLoras([
        { name: "style/ink", strength: 0.8 },
        { name: "", strength: 1 },
        { name: "detail" },
        "x",
      ]),
    ).toEqual([{ name: "style/ink", strength: 0.8 }]);
    expect(readInstantLoras(undefined)).toEqual([]);
  });
});

describe("withTriggers", () => {
  it("puts words at the start and the end", () => {
    expect(withTriggers("a cat, sitting", ["ink style"], ["lineart, mono"])).toBe(
      "ink style, a cat, sitting, lineart, mono",
    );
  });
  it("skips empty parts and stray commas", () => {
    expect(withTriggers("a cat,", [], [""])).toBe("a cat");
    expect(withTriggers("", ["ink"], [])).toBe("ink");
    expect(withTriggers("a cat", [], [])).toBe("a cat");
  });
  it("leaves out words the prompt already has, keeping the others", () => {
    expect(withTriggers("Ink Style, a cat", ["ink style"], [])).toBe("Ink Style, a cat");
    expect(withTriggers("a cat, mono", [], ["lineart, mono"])).toBe("a cat, mono, lineart");
    expect(withTriggers("(ink_style:1.2), a cat", ["ink style, sketch"], [])).toBe(
      "sketch, (ink_style:1.2), a cat",
    );
  });
  it("matches whole words only", () => {
    expect(withTriggers("pink hair", ["ink"], [])).toBe("ink, pink hair");
  });
  it("adds a word two LoRAs share once", () => {
    expect(withTriggers("a cat", ["ink"], ["ink, mono"])).toBe("ink, a cat, mono");
  });
});
