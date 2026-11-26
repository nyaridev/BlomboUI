import { describe, expect, it } from "vitest";
import { type DropEntry, filesFromEntries } from "./dropFiles";

const file = (fullPath: string): DropEntry => ({
  isFile: true,
  isDirectory: false,
  fullPath,
  file: (ok) => ok(new File(["x"], fullPath.split("/").at(-1) ?? "")),
});

/** A folder whose reader answers in batches of `size`, then with none, like Chrome's. */
const folder = (fullPath: string, children: DropEntry[], size: number): DropEntry => ({
  isFile: false,
  isDirectory: true,
  fullPath,
  createReader: () => {
    let at = 0;
    return {
      readEntries: (ok) => {
        const batch = children.slice(at, at + size);
        at += batch.length;
        setTimeout(() => ok(batch), 0);
      },
    };
  },
});

describe("filesFromEntries", () => {
  it("walks folders batch by batch and keeps each file's path in the drop", async () => {
    const many = Array.from({ length: 250 }, (_, i) => file(`/steve/${i}.png`));
    const files = await filesFromEntries([
      file("/loose.png"),
      folder("/steve", [...many, folder("/steve/more", [file("/steve/more/a.txt")], 100)], 100),
    ]);
    expect(files).toHaveLength(252);
    expect(files[0]?.path).toBe("loose.png");
    expect(files.at(-1)?.path).toBe("steve/more/a.txt");
    expect(files.at(-1)?.file.name).toBe("a.txt");
  });
});
