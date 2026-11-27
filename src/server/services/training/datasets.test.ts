import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ProfileService } from "../profiles.ts";
import { freeImageName, LIBRARY, TrainingDatasets } from "./datasets.ts";
import { GROUPS_FILE } from "./groups.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-datasets-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
/** Just enough of the profile service: an open profile with two training folders. */
const profiles = {
  active: "p",
  dir: () => path.join(tmp, "profile"),
  get: async () => ({
    folders: {
      training: [
        { id: "main", name: "Main", path: path.join(tmp, "Main") },
        { id: "more", name: "More", path: path.join(tmp, "More") },
      ],
    },
  }),
} as unknown as ProfileService;
const datasets = new TrainingDatasets({ profiles, runtimeDir: path.join(tmp, "runtime") });
const upload = (data: Buffer) => (part: string) => fs.writeFile(part, data);

describe("the dataset library", () => {
  it("names a clash by stem, so two images never share a caption", () => {
    expect(freeImageName("a.png", ["b.png"])).toBe("a.png");
    expect(freeImageName("a.jpg", ["a.png", "a.txt"])).toBe("a (2).jpg");
    expect(freeImageName("A.webp", ["a.png", "a (2).jpg"])).toBe("A (3).webp");
    // A caption alone isn't an image: the image pairs with it.
    expect(freeImageName("c.png", ["c.txt"])).toBe("c.png");
  });

  it("adds images and captions, lists, and moves what's deleted to the trash", async () => {
    const steve = await datasets.create("steve");
    expect(steve.dir).toBe(path.join(tmp, "Main", LIBRARY, "steve"));
    await expect(datasets.create("steve")).rejects.toMatchObject({ status: 409 });

    expect(await datasets.addImage(steve, "a.png", upload(PNG))).toBe("a.png");
    const second = await datasets.addImage(steve, "a.jpg", upload(PNG));
    expect(second).toBe("a (2).jpg");
    await datasets.setCaption(steve, second, "steve, smiling");
    await expect(datasets.addImage(steve, "../x.png", upload(PNG))).rejects.toMatchObject({
      status: 400,
    });
    await expect(datasets.addImage(steve, "notes.pdf", upload(PNG))).rejects.toMatchObject({
      status: 400,
    });
    await expect(datasets.setCaption(steve, "gone.png", "x")).rejects.toMatchObject({
      status: 404,
    });
    // A failed upload leaves no part file behind.
    await expect(
      datasets.addImage(steve, "b.png", async () => {
        throw new Error("dropped");
      }),
    ).rejects.toThrow("dropped");
    expect((await fs.readdir(steve.dir)).sort()).toEqual(["a (2).jpg", "a (2).txt", "a.png"]);

    const detail = await datasets.detail(steve);
    expect(detail.images.map((i) => [i.file, i.caption])).toEqual([
      ["a (2).jpg", "steve, smiling"],
      ["a.png", null],
    ]);

    // A dataset in a lower training folder is listed; one of the same name below the main one isn't.
    await fs.mkdir(path.join(tmp, "More", LIBRARY, "alex"), { recursive: true });
    await fs.mkdir(path.join(tmp, "More", LIBRARY, "steve"), { recursive: true });
    const list = await datasets.list();
    expect(list.map((d) => [d.name, d.images, d.captioned])).toEqual([
      ["alex", 0, 0],
      ["steve", 2, 1],
    ]);
    expect(list[1]?.cover).toContain("/api/training/datasets/steve/images/");

    await datasets.trashImage(steve, "a (2).jpg");
    const trash = path.join(tmp, "profile", "trash", "training", LIBRARY);
    expect((await fs.readdir(path.join(trash, "steve"))).sort()).toEqual([
      "a (2).jpg",
      "a (2).txt",
    ]);
    expect(await fs.readdir(steve.dir)).toEqual(["a.png"]);

    await datasets.trash(await datasets.find("alex"));
    await expect(datasets.find("alex")).rejects.toMatchObject({ status: 404 });
    expect(await fs.readdir(trash)).toContain("alex");
  });

  it("keeps the list's groups in the profile, and a deleted dataset leaves its group", async () => {
    const file = path.join(tmp, "profile", GROUPS_FILE);
    // Deleting "alex" above made no file: nothing was listed.
    await expect(fs.access(file)).rejects.toThrow();
    expect(await datasets.groups.get()).toEqual({ version: 1, ungrouped: [], groups: [] });

    const anime = { id: "aaaaaaaaaaaa", name: "Anime", datasets: ["steve", "gone", "STEVE"] };
    const saved = await datasets.groups.save({ version: 1, ungrouped: ["gone"], groups: [anime] });
    // Each name once: a name in two places stays in the first.
    expect(saved).toEqual({
      version: 1,
      ungrouped: ["gone"],
      groups: [{ ...anime, datasets: ["steve"] }],
    });
    expect(await datasets.groups.get()).toEqual(saved);

    const kept = await datasets.create("kept");
    await datasets.groups.save({ ...saved, ungrouped: ["gone", "kept"] });
    await datasets.trash(kept);
    expect((await datasets.groups.get()).ungrouped).toEqual(["gone"]);

    // Hand-edited: a bad group is dropped, the rest stays.
    await fs.writeFile(
      file,
      JSON.stringify({ ungrouped: ["gone"], groups: [{ id: "bad", name: "x" }, anime] }),
    );
    expect((await datasets.groups.get()).groups.map((g) => g.name)).toEqual(["Anime"]);
  });

  it("copies a dataset into a job part, keeping what's there", async () => {
    const lib = await datasets.create("copy-me");
    await fs.writeFile(path.join(lib.dir, "x.png"), PNG);
    await fs.writeFile(path.join(lib.dir, "x.txt"), "library");
    await fs.writeFile(path.join(lib.dir, "notes.md"), "not copied");
    const part = path.join(tmp, "job", "dataset", "copy-me_5");
    await fs.mkdir(part, { recursive: true });
    await fs.writeFile(path.join(part, "x.txt"), "edited in the job");
    await datasets.copyInto(lib, part);
    expect((await fs.readdir(part)).sort()).toEqual(["x.png", "x.txt"]);
    expect(await fs.readFile(path.join(part, "x.txt"), "utf8")).toBe("edited in the job");
  });
});
