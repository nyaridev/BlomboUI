import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import {
  DATASET_KEPT_FILE,
  DATASET_SETTINGS_FILE,
  type DatasetDuplicates,
  DatasetSettings,
  smallForTraining,
} from "../../../shared/training.ts";
import type { ProfileService } from "../profiles.ts";
import { freeImageName, LIBRARY, TrainingDatasets } from "./datasets.ts";
import { DuplicateCheck } from "./duplicates.ts";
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

/** A seeded random number generator (0–1). */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Value noise: seeded values `cell` pixels apart, blended smoothly in between. */
function noise(rand: () => number, w: number, h: number, cell: number) {
  const gw = Math.ceil(w / cell) + 2;
  const grid = Float32Array.from({ length: gw * (Math.ceil(h / cell) + 2) }, () => rand() - 0.5);
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const [x0, y0] = [Math.floor(x / cell), Math.floor(y / cell)];
    const [u, v] = [ease(x / cell - x0), ease(y / cell - y0)];
    const at = (i: number, j: number) => grid[(y0 + j) * gw + x0 + i] as number;
    return (
      at(0, 0) * (1 - u) * (1 - v) +
      at(1, 0) * u * (1 - v) +
      at(0, 1) * (1 - u) * v +
      at(1, 1) * u * v
    );
  };
}

/**
 * A seeded "photo", w × h: patches of color over fine detail, so any part of it looks like itself
 * only. `bend` moves its content by up to that many pixels, unevenly: another shot of the same
 * scene, where things moved and the camera didn't.
 */
function photo(seed: number, w = 320, h = 240, bend = 0) {
  const rand = seeded(seed);
  const colors = [0, 1, 2].map(() => noise(rand, w + 40, h + 40, 40));
  const fine = noise(rand, w + 40, h + 40, 7);
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = x + 20 + bend * Math.sin(y / 23 + seed);
      const sy = y + 20 + bend * Math.sin(x / 29 + 2 * seed);
      const detail = 120 * fine(sx, sy);
      for (let k = 0; k < 3; k++) {
        const v = 128 + 260 * (colors[k] as (x: number, y: number) => number)(sx, sy) + detail;
        px[(y * w + x) * 3 + k] = Math.max(0, Math.min(255, v));
      }
    }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } });
}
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

    // Removed images wait in the dataset's Removed view, newest first, each with its caption.
    const older = await datasets.trashImage(steve, "a (2).jpg");
    await new Promise((r) => setTimeout(r, 5));
    const newer = await datasets.trashImage(steve, "a.png");
    expect(await fs.readdir(steve.dir)).toEqual([]);
    expect((await datasets.detail(steve)).removed).toBe(2);
    const removed = await datasets.removed(steve);
    expect(removed.map((r) => [r.id, r.file, r.caption])).toEqual([
      [newer, "a.png", null],
      [older, "a (2).jpg", "steve, smiling"],
    ]);
    expect(await fs.stat(await datasets.removedFile(steve, older, null))).toBeTruthy();
    // Put back under a free name (its caption follows); one that's gone, or a bad id, is refused.
    await fs.writeFile(path.join(steve.dir, "a (2).png"), PNG);
    expect(await datasets.restore(steve, older)).toBe("a (2) (2).jpg");
    expect((await fs.readdir(steve.dir)).sort()).toEqual([
      "a (2) (2).jpg",
      "a (2) (2).txt",
      "a (2).png",
    ]);
    await expect(datasets.restore(steve, older)).rejects.toMatchObject({ status: 404 });
    await expect(datasets.restore(steve, "../../x")).rejects.toMatchObject({ status: 400 });
    // Clear deletes for good, only what's in Removed.
    expect(await datasets.clearRemoved(steve)).toBe(1);
    expect(await datasets.removed(steve)).toEqual([]);

    const trash = path.join(tmp, "profile", "trash", "training", LIBRARY);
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

  it("keeps a dataset's settings in its folder, defaults for what's missing or bad", async () => {
    const ref = await datasets.create("with-settings");
    expect((await datasets.detail(ref)).settings).toEqual(DatasetSettings.parse({}));
    // Nothing is written until they change.
    expect(await fs.readdir(ref.dir)).toEqual([]);
    await datasets.saveSettings(ref, DatasetSettings.parse({ repeats: 4, hue: 0.1 }));
    expect((await datasets.detail(ref)).settings).toMatchObject({ repeats: 4, hue: 0.1 });
    expect((await datasets.list()).find((d) => d.name === "with-settings")?.repeats).toBe(4);
    // Hand-edited: a value out of range is clamped, one that isn't a number goes back to its
    // default, and the rest stays.
    const file = path.join(ref.dir, DATASET_SETTINGS_FILE);
    await fs.writeFile(file, JSON.stringify({ repeats: -5, rotate: "lots", randomFlip: true }));
    expect((await datasets.detail(ref)).settings).toMatchObject({
      repeats: 1,
      rotate: 0,
      randomFlip: true,
    });
    await fs.writeFile(file, "{ not json");
    expect((await datasets.detail(ref)).settings).toEqual(DatasetSettings.parse({}));
  });

  it("finds copies, mirror images and cut-outs, forgets files that are gone, and finds a new copy", async () => {
    const ref = await datasets.create("dupes");
    await photo(1).png().toFile(path.join(ref.dir, "base.png"));
    await fs.copyFile(path.join(ref.dir, "base.png"), path.join(ref.dir, "copy.png"));
    await photo(1).flop().jpeg({ quality: 60 }).toFile(path.join(ref.dir, "flipped.jpg"));
    await photo(1)
      .extract({ left: 80, top: 40, width: 140, height: 140 })
      .resize(300)
      .png()
      .toFile(path.join(ref.dir, "face.png"));
    await photo(2).png().toFile(path.join(ref.dir, "other.png"));
    // A cut-out between the sizes the search steps through, and a copy trimmed at one edge.
    await photo(3).png().toFile(path.join(ref.dir, "wide.png"));
    await photo(3)
      .extract({ left: 150, top: 30, width: 157, height: 157 })
      .png()
      .toFile(path.join(ref.dir, "wide-part.png"));
    await photo(3)
      .extract({ left: 0, top: 0, width: 310, height: 240 })
      .jpeg({ quality: 80 })
      .toFile(path.join(ref.dir, "wide-trimmed.jpg"));
    // Trimmed top and bottom (another shape) and resized; trimmed evenly all round (the same shape).
    await photo(3)
      .extract({ left: 0, top: 12, width: 320, height: 216 })
      .resize(400)
      .jpeg({ quality: 70 })
      .toFile(path.join(ref.dir, "wide-band.jpg"));
    await photo(3)
      .extract({ left: 6, top: 5, width: 308, height: 230 })
      .resize(500)
      .jpeg({ quality: 85 })
      .toFile(path.join(ref.dir, "wide-inset.jpg"));

    const progress: string[] = [];
    const off = datasets.on("duplicates", (name, state) => {
      if (name === "dupes") progress.push(state.running ? state.phase : "done");
    });
    const found = (await datasets.checkDuplicates(ref)) as DatasetDuplicates;
    off();
    expect(found.files).toHaveLength(10);
    expect(progress[0]).toBe("reading");
    expect(progress.at(-1)).toBe("done");
    expect(datasets.duplicateState(ref)).toMatchObject({ running: false, result: found });
    // Which of a symmetric pair is `a` depends on which file was read first; a crop's `a` is the part.
    const has = (kind: string, x: string, y: string) =>
      found.duplicates.some(
        (d) =>
          d.kind === kind &&
          ((d.a === x && d.b === y) || (kind !== "crop" && d.a === y && d.b === x)),
      );
    expect(has("same-file", "base.png", "copy.png")).toBe(true);
    expect(has("mirrored", "base.png", "flipped.jpg")).toBe(true);
    expect(has("mirrored", "copy.png", "flipped.jpg")).toBe(true);
    expect(has("crop", "face.png", "base.png")).toBe(true);
    expect(has("crop", "wide-part.png", "wide.png")).toBe(true);
    // A trimmed copy is a copy (Remove all takes it), not a cut-out.
    expect(has("same-picture", "wide.png", "wide-trimmed.jpg")).toBe(true);
    expect(has("same-picture", "wide.png", "wide-band.jpg")).toBe(true);
    expect(has("same-picture", "wide.png", "wide-inset.jpg")).toBe(true);
    expect(found.duplicates.some((d) => d.a === "other.png" || d.b === "other.png")).toBe(false);

    await datasets.trashImage(ref, "copy.png");
    const again = (await datasets.checkDuplicates(ref)) as DatasetDuplicates;
    expect(again.files).toHaveLength(9);
    expect(again.duplicates.some((d) => d.a === "copy.png" || d.b === "copy.png")).toBe(false);

    // A copy added since: only it is read and looked up, and the answer is the same as checking
    // the folder from scratch.
    await photo(2).resize(200).jpeg({ quality: 80 }).toFile(path.join(ref.dir, "a-small.jpg"));
    const added = (await datasets.checkDuplicates(ref)) as DatasetDuplicates;
    expect(added.duplicates).toContainEqual(
      expect.objectContaining({ a: "a-small.jpg", b: "other.png" }),
    );
    const fresh = await new DuplicateCheck().check(ref.dir, added.files);
    expect(fresh?.duplicates).toEqual(added.duplicates);
  });

  it("tells another shot of the scene from an edited or regraded copy", async () => {
    const ref = await datasets.create("alike");
    const at = (file: string) => path.join(ref.dir, file);
    await photo(7).png().toFile(at("base.png"));
    // The same scene, its things moved by a few pixels here and there: another shot.
    await photo(7, 320, 240, 6).png().toFile(at("moved.png"));
    // Darker and grayer: brightness and color don't count.
    await photo(7)
      .modulate({ brightness: 0.5, saturation: 0.6 })
      .jpeg({ quality: 75 })
      .toFile(at("dark.jpg"));
    // A third of it painted over with something else (a new hairdo, say).
    const patch = await photo(8, 110, 240).png().toBuffer();
    await photo(7)
      .composite([{ input: patch, left: 210, top: 0 }])
      .png()
      .toFile(at("edited.png"));

    const found = (await datasets.checkDuplicates(ref)) as DatasetDuplicates;
    expect(found.files).toHaveLength(4);
    const pairs = found.duplicates.map((d) => `${d.kind} ${[d.a, d.b].sort().join(" ")}`);
    expect(pairs.sort()).toEqual([
      "same-picture base.png dark.jpg",
      "same-picture base.png edited.png",
      "same-picture dark.jpg edited.png",
    ]);
  });

  it("finds a half-size copy and a picture that's a mirrored panel of a collage", async () => {
    const ref = await datasets.create("collage");
    const at = (file: string) => path.join(ref.dir, file);
    await photo(9).png().toFile(at("base.png"));
    await photo(9).resize(160).jpeg({ quality: 70 }).toFile(at("small.jpg"));
    await photo(10).png().toFile(at("beside.png"));
    const panels = [
      { input: await photo(9).flop().png().toBuffer(), left: 0, top: 0 },
      { input: await photo(10).png().toBuffer(), left: 320, top: 0 },
    ];
    await sharp({ create: { width: 640, height: 240, channels: 3, background: "#ffffff" } })
      .composite(panels)
      .jpeg({ quality: 85 })
      .toFile(at("collage.jpg"));

    const found = (await datasets.checkDuplicates(ref)) as DatasetDuplicates;
    const pairs = found.duplicates.map((d) => `${d.kind} ${d.a} ${d.b}`);
    expect(pairs.sort()).toEqual([
      "crop base.png collage.jpg",
      "crop beside.png collage.jpg",
      "crop small.jpg collage.jpg",
      "same-picture base.png small.jpg",
    ]);
  });

  it("stops a check when asked, keeping the last answer", async () => {
    const ref = await datasets.find("alike");
    const before = datasets.duplicateState(ref).result;
    await fs.copyFile(path.join(ref.dir, "base.png"), path.join(ref.dir, "base-copy.png"));
    const run = datasets.checkDuplicates(ref);
    // Asking again joins the running check.
    expect(datasets.checkDuplicates(ref)).toBe(run);
    await datasets.stopDuplicates(ref);
    expect(await run).toBeNull();
    expect(datasets.duplicateState(ref)).toMatchObject({ running: false, result: before });
  });

  it("keeps a group's pictures together in later checks, undoes it, and renames them along", async () => {
    const ref = await datasets.create("kept");
    await photo(1).png().toFile(path.join(ref.dir, "base.png"));
    await fs.copyFile(path.join(ref.dir, "base.png"), path.join(ref.dir, "copy.png"));
    await photo(2).png().toFile(path.join(ref.dir, "other.png"));
    await photo(2).resize(200).jpeg({ quality: 80 }).toFile(path.join(ref.dir, "small.jpg"));
    await datasets.checkDuplicates(ref);
    const pairs = () =>
      (datasets.duplicateState(ref).result?.duplicates ?? []).map((d) => [d.a, d.b].sort());
    expect(pairs()).toContainEqual(["base.png", "copy.png"]);

    const kept = await datasets.keepDuplicates(ref, ["copy.png", "base.png"], true);
    expect(kept.result?.duplicates.map((d) => [d.a, d.b].sort())).toEqual([
      ["other.png", "small.jpg"],
    ]);
    await datasets.checkDuplicates(ref);
    expect(pairs()).toEqual([["other.png", "small.jpg"]]);

    await datasets.keepDuplicates(ref, ["base.png", "copy.png"], false);
    expect(pairs()).toContainEqual(["base.png", "copy.png"]);

    await datasets.keepDuplicates(ref, ["base.png", "copy.png"], true);
    await datasets.renumber(ref);
    const saved = JSON.parse(await fs.readFile(path.join(ref.dir, DATASET_KEPT_FILE), "utf8"));
    expect(saved.kept).toEqual([["1.png", "2.png"]]);
    await datasets.checkDuplicates(ref);
    expect(pairs()).toEqual([["3.png", "4.png"]]);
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

  it("keeps a crop beside the image and copies it in cropped, upright, the original untouched", async () => {
    const lib = await datasets.create("crops");
    const noise = (w: number, h: number) => {
      const rand = seeded(w * h);
      return Buffer.from(Array.from({ length: w * h * 3 }, () => Math.floor(rand() * 256)));
    };
    // 400 × 300 stored, turned to 300 × 400 by its EXIF orientation (6).
    const turned = await sharp(noise(400, 300), { raw: { width: 400, height: 300, channels: 3 } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    await fs.writeFile(path.join(lib.dir, "t.jpg"), turned);
    const flat = await sharp(noise(200, 100), { raw: { width: 200, height: 100, channels: 3 } })
      .png()
      .toBuffer();
    await fs.writeFile(path.join(lib.dir, "p.png"), flat);

    // The crop is in the upright picture: 300 wide, 400 tall.
    await expect(
      datasets.setCrop(lib, "t.jpg", { x: 0, y: 0, w: 301, h: 100 }),
    ).rejects.toMatchObject({ status: 400 });
    await datasets.setCrop(lib, "t.jpg", { x: 50, y: 100, w: 200, h: 250 });
    await datasets.setCrop(lib, "p.png", { x: 10, y: 10, w: 64, h: 64 });
    const detail = await datasets.detail(lib);
    const crops = Object.fromEntries(detail.images.map((i) => [i.file, i.crop]));
    expect(crops).toEqual({
      "p.png": { x: 10, y: 10, w: 64, h: 64 },
      "t.jpg": { x: 50, y: 100, w: 200, h: 250 },
    });

    const part = path.join(tmp, "job-crops");
    await datasets.copyInto(lib, part);
    const out = await sharp(path.join(part, "t.jpg")).metadata();
    expect([out.width, out.height, out.orientation ?? 1]).toEqual([200, 250, 1]);
    expect((await sharp(path.join(part, "p.png")).metadata()).format).toBe("png");
    expect(await fs.readFile(path.join(lib.dir, "t.jpg"))).toEqual(turned);

    // Removed and put back, its crop comes along; dropped with null, it copies in whole.
    const id = await datasets.trashImage(lib, "p.png");
    expect((await datasets.detail(lib)).images.map((i) => i.file)).toEqual(["t.jpg"]);
    expect(await datasets.restore(lib, id)).toBe("p.png");
    expect((await datasets.detail(lib)).images.find((i) => i.file === "p.png")?.crop).toEqual({
      x: 10,
      y: 10,
      w: 64,
      h: 64,
    });
    await datasets.setCrop(lib, "p.png", null);
    expect((await datasets.detail(lib)).images.find((i) => i.file === "p.png")?.crop).toBeNull();

    // Another file under a cropped name isn't cropped by it.
    await fs.writeFile(path.join(lib.dir, "t.jpg"), flat);
    expect((await datasets.detail(lib)).images.find((i) => i.file === "t.jpg")?.crop).toBeNull();
    const again = path.join(tmp, "job-crops-2");
    await datasets.copyInto(lib, again);
    expect(await fs.readFile(path.join(again, "t.jpg"))).toEqual(flat);
  });

  it("copies images in at their own size, leaving out the ones under a minimum size", async () => {
    const lib = await datasets.create("small");
    const solid = (w: number, h: number) =>
      sharp({ create: { width: w, height: h, channels: 3, background: "#808080" } })
        .png()
        .toBuffer();
    await fs.writeFile(path.join(lib.dir, "wide.png"), await solid(400, 200));
    await fs.writeFile(path.join(lib.dir, "kept.png"), await solid(400, 400));
    await fs.writeFile(path.join(lib.dir, "kept.txt"), "a cat");
    await fs.writeFile(path.join(lib.dir, "square.png"), await solid(300, 300));
    await datasets.setCrop(lib, "kept.png", { x: 0, y: 0, w: 100, h: 100 });
    const sizeOf = async (dir: string, f: string) => {
      const m = await sharp(path.join(dir, f)).metadata();
      return `${m.width}x${m.height}`;
    };
    // No minimum: every image goes in, never scaled (OneTrainer fits them to the job's resolution).
    const all = path.join(tmp, "job-all");
    await datasets.copyInto(lib, all);
    expect(await sizeOf(all, "wide.png")).toBe("400x200");
    expect(await sizeOf(all, "kept.png")).toBe("100x100");
    expect(await sizeOf(all, "square.png")).toBe("300x300");
    // A minimum: the ones under it (the saved crop's size counts) stay out, captions with them.
    const skip = path.join(tmp, "job-skip");
    await datasets.copyInto(lib, skip, 256);
    expect(await fs.readdir(skip)).toEqual(["square.png"]);
    // The count the client shows is the same images.
    const { images } = await datasets.detail(lib);
    expect(
      images
        .filter((i) => smallForTraining(i, 256))
        .map((i) => i.file)
        .sort(),
    ).toEqual(["kept.png", "wide.png"]);
  });

  it("renames the images to 1.png, 2.png…, converting to PNG, captions and crops along", async () => {
    const lib = await datasets.create("numbers");
    const at = (f: string) => path.join(lib.dir, f);
    const solid = (w: number, h: number, background: string) =>
      sharp({ create: { width: w, height: h, channels: 3, background } });
    const two = await solid(40, 30, "#ff0000").png().toBuffer();
    const ten = await solid(50, 30, "#00ff00").png().toBuffer();
    // 400 × 300 stored, upright 300 × 400.
    const turned = await solid(400, 300, "#0000ff")
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const webp = await solid(20, 20, "#ffffff").webp().toBuffer();
    // In the order they show: 2.png, 10.png, a.jpg, b.webp. 10.png takes 2.png's name.
    await fs.writeFile(at("2.png"), two);
    await fs.writeFile(at("2.txt"), "two");
    await fs.writeFile(at("10.png"), ten);
    await fs.writeFile(at("a.jpg"), turned);
    await fs.writeFile(at("A.TXT"), "a");
    await fs.writeFile(at("b.webp"), webp);
    // A caption without an image, under the name b.webp gets.
    await fs.writeFile(at("4.txt"), "nobody's");
    await datasets.setCrop(lib, "2.png", { x: 0, y: 0, w: 20, h: 20 });
    await datasets.setCrop(lib, "a.jpg", { x: 50, y: 100, w: 200, h: 250 });
    await datasets.checkDuplicates(lib);
    expect(datasets.duplicateState(lib).result).not.toBeNull();
    const told: unknown[] = [];
    const off = datasets.on("duplicates", (name, state) => told.push([name, state.result]));

    expect(await datasets.renumber(lib)).toEqual({ renamed: 4, converted: 2 });
    off();
    expect((await fs.readdir(lib.dir)).filter((f) => !f.startsWith("blombo")).sort()).toEqual([
      "1.png",
      "1.txt",
      "2.png",
      "3.png",
      "3.txt",
      "4.png",
    ]);
    // PNGs are only renamed; the others are written as PNG, upright.
    expect(await fs.readFile(at("1.png"))).toEqual(two);
    expect(await fs.readFile(at("2.png"))).toEqual(ten);
    const three = await sharp(at("3.png")).metadata();
    expect([three.format, three.width, three.height, three.orientation ?? 1]).toEqual([
      "png",
      300,
      400,
      1,
    ]);
    expect(await fs.readFile(at("1.txt"), "utf8")).toBe("two");
    expect(await fs.readFile(at("3.txt"), "utf8")).toBe("a");

    // The originals are gone for good; only the caption that was nobody's is in the trash.
    const trash = path.join(tmp, "profile", "trash", "training", "_renamed", "numbers");
    const [run] = await fs.readdir(trash);
    expect(await fs.readdir(path.join(trash, run as string))).toEqual(["4.txt"]);

    const detail = await datasets.detail(lib);
    expect(Object.fromEntries(detail.images.map((i) => [i.file, i.crop]))).toEqual({
      "1.png": { x: 0, y: 0, w: 20, h: 20 },
      "2.png": null,
      "3.png": { x: 50, y: 100, w: 200, h: 250 },
      "4.png": null,
    });
    // A name's new picture has a new address.
    expect(detail.images[1]?.url).toMatch(/\/2\.png\?v=\d+-\d+$/);
    expect(detail.images[1]?.thumb).toMatch(/\/2\.png\?size=320&v=\d+-\d+$/);
    // The check's answer named the old files.
    expect(datasets.duplicateState(lib).result).toBeNull();
    expect(told).toEqual([["numbers", null]]);

    // Already numbered: nothing to do, and nothing touched.
    const before = await fs.stat(at("3.png"));
    expect(await datasets.renumber(lib)).toEqual({ renamed: 0, converted: 0 });
    expect((await fs.stat(at("3.png"))).mtimeMs).toBe(before.mtimeMs);
    expect(await fs.readdir(trash)).toEqual([run]);
  });

  it("gives each of two images that shared a caption its own when renaming", async () => {
    const lib = await datasets.create("shared-caption");
    const at = (f: string) => path.join(lib.dir, f);
    await fs.writeFile(at("1.png"), PNG);
    await fs.writeFile(at("1.txt"), "both");
    await sharp(PNG).webp().toFile(at("1.webp"));
    // 1.png keeps its name; 1.webp becomes 2.png. A second request meanwhile is refused.
    const first = datasets.renumber(lib);
    await expect(datasets.renumber(lib)).rejects.toMatchObject({ status: 409 });
    expect(await first).toEqual({ renamed: 1, converted: 1 });
    expect((await fs.readdir(lib.dir)).sort()).toEqual(["1.png", "1.txt", "2.png", "2.txt"]);
    expect(await fs.readFile(at("2.txt"), "utf8")).toBe("both");
  });

  it("renames nothing when an image can't be read", async () => {
    const lib = await datasets.create("broken");
    await fs.writeFile(path.join(lib.dir, "ok.png"), PNG);
    await fs.writeFile(path.join(lib.dir, "bad.jpg"), "not a picture");
    await expect(datasets.renumber(lib)).rejects.toMatchObject({ status: 422 });
    expect((await fs.readdir(lib.dir)).sort()).toEqual(["bad.jpg", "ok.png"]);
  });
});
