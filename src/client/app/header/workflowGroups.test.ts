import { describe, expect, it } from "vitest";
import { favoritesOf, groupBy, groupOf, toggleFavorite } from "./workflowGroups";

const w = (id: string, family: string, category: string | null = null) => ({
  id,
  family,
  category,
});

describe("workflow groups", () => {
  it("lists a workflow under your category, else its family, groups sorted by name", () => {
    const list = [w("a", "Wan 2.2"), w("b", "SDXL"), w("c", "SDXL", "anime"), w("d", "Wan 2.2")];
    expect(groupBy(list, groupOf).map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ["anime", ["c"]],
      ["SDXL", ["b"]],
      ["Wan 2.2", ["a", "d"]],
    ]);
  });

  it("keeps favorites in the order added and drops ones that are gone", () => {
    const all = [w("a", "x"), w("b", "x"), w("c", "x")];
    expect(favoritesOf(["c", "gone", "a"], all).map((f) => f.id)).toEqual(["c", "a"]);
    expect(toggleFavorite(["c", "gone"], "b", all)).toEqual(["c", "b"]);
    expect(toggleFavorite(["c", "b"], "c", all)).toEqual(["b"]);
  });
});
