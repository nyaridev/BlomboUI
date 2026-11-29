import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import type { TrashEntry } from "../../shared/gallery.ts";
import type { ProfileService } from "./profiles.ts";
import { TrainingDatasets } from "./training/datasets.ts";
import { TrainingJobs } from "./training/jobs.ts";
import { TrashService, type TrashUnit } from "./trash.ts";
import { WorkflowService } from "./workflows/store.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-trash-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const profile = path.join(tmp, "profile");
const root = path.join(profile, "trash");
const training = path.join(tmp, "training");
const profiles = {
  active: "p",
  dir: () => profile,
  get: async () => ({ folders: { training: [{ id: "main", name: "Main", path: training }] } }),
} as unknown as ProfileService;
const runtimeDir = path.join(tmp, "runtime");
const datasets = new TrainingDatasets({ profiles, runtimeDir });
const jobs = new TrainingJobs({ profiles, presetsDir: path.join(tmp, "presets"), runtimeDir });
const workflows = new WorkflowService(profiles);

let galleryEmptied = 0;
let galleryRows: TrashEntry[] = [];
const restoredImages: string[] = [];
const trash = new TrashService({
  profiles,
  runtimeDir,
  galleryTrash: () => galleryRows,
  emptyGallery: async () => {
    galleryEmptied++;
  },
  restore: {
    gallery: async (unit: TrashUnit) => {
      restoredImages.push(path.basename(unit.abs));
      return unit.name;
    },
    "dataset-image": async (unit) =>
      datasets.restore(
        await datasets.find(path.basename(path.dirname(unit.abs))),
        path.basename(unit.abs),
      ),
    dataset: (unit) => datasets.untrash(unit.abs),
    job: (unit) => jobs.untrash(unit.abs),
    workflow: (unit) => workflows.untrash(unit.abs),
  },
});

const put = async (rel: string, data: string | Buffer) => {
  const file = path.join(root, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
};
const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#336699" } })
  .png()
  .toBuffer();
const row = (id: string, name: string): TrashEntry => ({
  id,
  library: "outputs",
  path: `day/${name}`,
  name,
  width: 8,
  height: 6,
  size: 5,
  trashedAt: 1,
  thumb: `/api/gallery/trash/${id}/thumb`,
});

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
      await expect(trash.items(name)).rejects.toMatchObject({ status: 404 });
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

describe("the trash's items", () => {
  it("lists a section's items as they lie, a folder that wraps one file by that file", async () => {
    await put("model-pictures/mx1/global.png", png);
    await put("model-pictures/mx2/global.jpg", "not a picture");
    await put("model-pictures/mx2/global_raw.png", png);
    const items = await trash.items("model-pictures");
    expect(items.map((i) => [i.id, i.name, i.files, i.restorable])).toEqual([
      ["mx1", "global.png", 1, false],
      ["mx2", "mx2", 2, false],
    ]);
    // A picture's address names the item and carries the file's size and time.
    expect(items[0]?.thumb).toMatch(
      /^\/api\/trash\/thumb\?section=model-pictures&item=mx1&v=\d+-\d+$/,
    );
    const thumb = await trash.thumbFile("model-pictures", "mx1");
    expect(thumb.startsWith(path.join(runtimeDir, "cache", "p", "thumbs", "trash"))).toBe(true);
    expect((await sharp(thumb).metadata()).format).toBe("webp");
    await expect(trash.restore("model-pictures", "mx1")).rejects.toMatchObject({ status: 409 });
  });

  it("only serves a picture of something the section lists", async () => {
    await fs.writeFile(path.join(profile, "secret.png"), png);
    for (const item of ["..", "../secret.png", "mx1/../../secret.png", "mx1/", "", "nope", "mx1."])
      await expect(trash.thumbFile("model-pictures", item)).rejects.toMatchObject({ status: 404 });
    await expect(trash.thumbFile("..", "secret.png")).rejects.toMatchObject({ status: 404 });
  });

  it("lists gallery images from the gallery's rows and restores through the gallery", async () => {
    await put("gallery/g1/cat.png", png);
    await put("gallery/g2/stray.png", png);
    galleryRows = [row("g1", "cat.png")];
    const items = await trash.items("gallery");
    expect(items.map((i) => [i.id, i.name, i.thumb, i.restorable])).toEqual([
      ["g1", "cat.png", "/api/gallery/trash/g1/thumb", true],
      // Without a row the gallery can't put it back.
      ["g2", "stray.png", expect.stringContaining("item=g2"), false],
    ]);
    expect(await trash.restore("gallery", "g1")).toEqual({ name: "cat.png" });
    expect(restoredImages).toEqual(["g1"]);
    for (const item of ["g2", "..", "g1/../g1", "g1.", "G1", "nope"]) {
      const status = item === "g2" ? 409 : 404;
      await expect(trash.restore("gallery", item)).rejects.toMatchObject({ status });
    }
    expect(restoredImages).toEqual(["g1"]);
  });

  it("puts back a dataset with its removed images, then one of those images", async () => {
    const steve = await datasets.create("steve");
    await fs.writeFile(path.join(steve.dir, "a.png"), png);
    await fs.writeFile(path.join(steve.dir, "b.png"), png);
    await fs.writeFile(path.join(steve.dir, "b.txt"), "b");
    const removal = await datasets.trashImage(steve, "b.png");
    await datasets.trash(steve);
    await expect(datasets.find("steve")).rejects.toMatchObject({ status: 404 });

    const listed = await trash.items("training");
    expect(listed.map((i) => [i.id, i.detail, i.restorable])).toEqual([
      ["_datasets/steve", "Dataset", true],
    ]);
    expect(listed[0]?.thumb).toContain("item=_datasets%2Fsteve");
    expect(await trash.restore("training", "_datasets/steve")).toEqual({ name: "steve" });
    const back = await datasets.find("steve");
    expect((await datasets.detail(back)).images.map((i) => i.file)).toEqual(["a.png"]);
    expect(await fs.readdir(back.dir)).toEqual(["a.png"]);

    // Its removed image is in the trash again, under the dataset, and goes back from there.
    expect((await trash.items("training")).map((i) => [i.id, i.name, i.detail])).toEqual([
      [`_removed/steve/${removal}`, "b.png", "Removed from steve"],
    ]);
    expect(await trash.restore("training", `_removed/steve/${removal}`)).toEqual({
      name: "b.png",
    });
    expect((await fs.readdir(back.dir)).sort()).toEqual(["a.png", "b.png", "b.txt"]);
    expect(await trash.items("training")).toEqual([]);
  });

  it('refuses a dataset whose name is taken, and reads the trash\'s "(2)" as the name', async () => {
    const taken = await datasets.find("steve");
    await datasets.trash(taken);
    const second = await datasets.create("steve");
    await fs.writeFile(path.join(second.dir, "c.png"), png);
    await datasets.trash(second);
    expect((await trash.items("training")).map((i) => i.id)).toEqual([
      "_datasets/steve",
      "_datasets/steve (2)",
    ]);
    expect(await trash.restore("training", "_datasets/steve (2)")).toEqual({ name: "steve" });
    expect(await fs.readdir((await datasets.find("steve")).dir)).toEqual(["c.png"]);
    // The first one's name is taken now: it stays in the trash, whole.
    await expect(trash.restore("training", "_datasets/steve")).rejects.toMatchObject({
      status: 409,
    });
    expect(await fs.readdir(path.join(root, "training", "_datasets", "steve"))).toEqual(
      expect.arrayContaining(["a.png", "b.png", "b.txt"]),
    );
    await put("training/_datasets/Bad Name/x.png", png);
    await expect(trash.restore("training", "_datasets/Bad Name")).rejects.toMatchObject({
      status: 409,
    });
  });

  it("puts back a training job, but not a folder of parts removed from one", async () => {
    await put("training/steve_v1/job.json", "{}");
    await put("training/steve_v1/output/samples/1.png", png);
    await put("training/other_v1/steve_10/a.png", png);
    const items = (await trash.items("training")).filter((i) => !i.id.startsWith("_"));
    expect(items.map((i) => [i.id, i.detail, i.restorable])).toEqual([
      ["other_v1", "", false],
      ["steve_v1", "Training job", true],
    ]);
    expect(await trash.restore("training", "steve_v1")).toEqual({ name: "steve_v1" });
    expect(await fs.readdir(path.join(training, "steve_v1"))).toEqual(["job.json", "output"]);
    // A job of that name is there now.
    await put("training/steve_v1 (2)/job.json", "{}");
    await expect(trash.restore("training", "steve_v1 (2)")).rejects.toMatchObject({ status: 409 });
    await expect(trash.restore("training", "other_v1")).rejects.toMatchObject({ status: 409 });
  });

  it("puts back a workflow under its id, not a copy made before an edit", async () => {
    const manifest = await workflows.create({
      name: "Night Portrait",
      kind: "generate",
      bindings: [],
      prompt: {},
      graph: null,
      thumb: null,
    } as never);
    await workflows.remove(manifest.id);
    const folder = (await fs.readdir(path.join(root, "workflows")))[0] as string;
    await fs.cp(
      path.join(root, "workflows", folder),
      path.join(root, "workflows", `${manifest.id}-before-edit-5`),
      { recursive: true },
    );
    const items = await trash.items("workflows");
    expect(items.map((i) => [i.id, i.name, i.detail, i.restorable])).toEqual([
      [folder, "Night Portrait", "Workflow", true],
      [`${manifest.id}-before-edit-5`, "Night Portrait", "Before an edit in ComfyUI", false],
    ]);
    expect(await trash.restore("workflows", folder)).toEqual({ name: "Night Portrait" });
    expect((await workflows.get(manifest.id)).name).toBe("Night Portrait");
    // The id is taken now.
    await fs.cp(
      path.join(root, "workflows", `${manifest.id}-before-edit-5`),
      path.join(root, "workflows", `${manifest.id}-7`),
      { recursive: true },
    );
    await expect(trash.restore("workflows", `${manifest.id}-7`)).rejects.toMatchObject({
      status: 409,
    });
  });
});
