import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ProfileService } from "./profiles.ts";
import { TrashService } from "./trash.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-trash-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const profile = path.join(tmp, "profile");
const root = path.join(profile, "trash");
const profiles = { active: "p", dir: () => profile } as unknown as ProfileService;
let galleryEmptied = 0;
const trash = new TrashService({
  profiles,
  emptyGallery: async () => {
    galleryEmptied++;
  },
});

const put = async (rel: string, text: string) => {
  const file = path.join(root, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
};

describe("the profile's trash", () => {
  it("reports nothing, and makes nothing, for a profile without a trash", async () => {
    expect(await trash.report()).toEqual({ sections: [] });
    await expect(trash.folder()).rejects.toMatchObject({ status: 404 });
    expect(await trash.empty()).toEqual({ deleted: 0 });
    await expect(fs.access(root)).rejects.toThrow();
  });

  it("lists each folder that holds files with its count and size", async () => {
    await put("gallery/a1/cat.png", "12345");
    await put("training/_removed/steve/1-abcd/1.png", "123");
    await put("training/_removed/steve/1-abcd/1.txt", "1");
    await put("workflows/night-1/workflow.json", "{}");
    await fs.mkdir(path.join(root, "wildcards"), { recursive: true });
    expect(await trash.report()).toEqual({
      sections: [
        { id: "gallery", files: 1, bytes: 5 },
        { id: "training", files: 2, bytes: 4 },
        { id: "workflows", files: 1, bytes: 2 },
      ],
    });
    expect(await trash.folder()).toBe(root);
    expect(await trash.folder("training")).toBe(path.join(root, "training"));
  });

  it("refuses a section that isn't one folder in the trash, deleting nothing", async () => {
    await fs.writeFile(path.join(profile, "settings.json"), "{}");
    await put("loose.txt", "x");
    const not = ["", " ", ".", "..", "../", ".. ", " .", "training/_removed", "training\\_removed"];
    // Windows reads these as the gallery's folder, which would skip the gallery's own emptying.
    not.push("gallery.", "gallery ", "GALLERY", "nothing", "loose.txt");
    for (const name of not) {
      await expect(trash.empty(name)).rejects.toMatchObject({ status: 404 });
      await expect(trash.folder(name)).rejects.toMatchObject({ status: 404 });
    }
    expect(galleryEmptied).toBe(0);
    expect((await trash.report()).sections.map((s) => s.id)).toEqual([
      "gallery",
      "training",
      "workflows",
    ]);
    expect(await fs.readFile(path.join(profile, "settings.json"), "utf8")).toBe("{}");
  });

  it("empties one section for good, the gallery's through the gallery", async () => {
    expect(await trash.empty("workflows")).toEqual({ deleted: 1 });
    expect(galleryEmptied).toBe(0);
    expect(await trash.empty("gallery")).toEqual({ deleted: 1 });
    expect(galleryEmptied).toBe(1);
    expect((await trash.report()).sections).toEqual([{ id: "training", files: 2, bytes: 4 }]);
  });

  it("empties everything, leaving the rest of the profile alone", async () => {
    await put("gallery/b2/dog.png", "1");
    expect(await trash.empty()).toEqual({ deleted: 3 });
    expect(galleryEmptied).toBe(2);
    expect(await trash.report()).toEqual({ sections: [] });
    expect((await fs.readdir(profile)).sort()).toEqual(["settings.json", "trash"]);
  });
});
