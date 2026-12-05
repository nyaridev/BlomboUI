import { describe, expect, it } from "vitest";
import { folderTree, GLOBAL_TREE, globalPath, inFolder } from "./folders";

describe("folderTree", () => {
  const files = [
    "b.safetensors",
    "styles\\anime\\a.safetensors",
    "styles/z.safetensors",
    "Chars/x.pt",
  ];

  it("nests folders with recursive counts, sorted by name", () => {
    expect(folderTree(files)).toEqual([
      { path: "Chars", name: "Chars", count: 1, children: [] },
      {
        path: "styles",
        name: "styles",
        count: 2,
        children: [{ path: "styles/anime", name: "anime", count: 1, children: [] }],
      },
    ]);
  });

  it("filters by folder, subfolders included", () => {
    expect(files.filter((f) => inFolder(f, "styles"))).toEqual(files.slice(1, 3));
    expect(files.filter((f) => inFolder(f, null))).toEqual(files);
    expect(inFolder("stylesheet/a.pt", "styles")).toBe(false);
  });
});

describe("the Global section", () => {
  it("keeps shared items under one node of their own", () => {
    const shared = ["chars\\Hero.safetensors", "Top.safetensors"].map(globalPath);
    const [node, ...rest] = folderTree(shared);
    expect(rest).toEqual([]);
    expect(node).toMatchObject({ path: GLOBAL_TREE, count: 2 });
    expect(node?.children.map((c) => c.path)).toEqual([`${GLOBAL_TREE}/chars`]);
    expect(shared.filter((f) => inFolder(f, `${GLOBAL_TREE}/chars`))).toEqual([shared[0]]);
    // A profile folder named "global" is never the Global section.
    expect(inFolder("global/x.safetensors", GLOBAL_TREE)).toBe(false);
  });
});
