import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GLOBAL_ROOT, nameInKind, readGlobalList } from "../../shared/global.ts";
import { createConfig, parseFlags } from "../config.ts";
import { GlobalService } from "./global.ts";
import { ModelService } from "./models.ts";
import { ProfileService } from "./profiles.ts";
import { listWildcards, loadWildcards, WildcardFolders, wildcardStats } from "./wildcards.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-global-"));
const rootA = path.join(tmp, "a-models");
const rootB = path.join(tmp, "b-models");
const config = createConfig(
  parseFlags(["--data", path.join(tmp, "data"), "--runtime", path.join(tmp, "runtime")]),
);
const profiles = new ProfileService(config);
// Wired as context.ts does.
const global = new GlobalService({
  file: path.join(config.dataDir, "global.json"),
  onChanged: () => models.invalidate(),
});
let pending: Promise<void> = Promise.resolve();
const models = new ModelService({
  profiles,
  runtimeDir: config.runtimeDir,
  onChanged: () => undefined,
  shared: () => global.models(),
  onPathsMoved: (moves) => {
    pending = global.pathsMoved(moves);
  },
  onPathsRemoved: (paths) => {
    pending = global.pathsRemoved(paths);
  },
});
let a = "";
let b = "";

async function put(root: string, rel: string, data = "x") {
  const file = path.join(root, ...rel.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
}

async function share(id: string) {
  await global.shareModel(await models.shareInfo(id), profiles.active ?? "");
}

const make = (name: string, root: string) =>
  profiles.create({
    name,
    accent: "blue",
    theme: "blombo",
    paths: { models: root, outputs: "", wildcards: "" },
    comfy: { mode: "external", url: "http://127.0.0.1:1" },
    presets: [],
  });

beforeAll(async () => {
  await put(rootA, "loras/chars/Hero.safetensors");
  await put(rootA, "loras/chars/Hero.json", JSON.stringify({ "activation text": "hero" }));
  await put(rootA, "loras/Same.safetensors");
  await put(rootA, "unet/flux/Big.gguf");
  await put(rootB, "loras/Same.safetensors");
  a = (await make("A", rootA)).id;
  b = (await make("B", rootB)).id;
});

afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

describe("shared models", () => {
  it("names a model in its kind folder", () => {
    expect(nameInKind("diffusion_models", "unet/flux/Big.gguf")).toBe("flux/Big.gguf");
    expect(nameInKind("loras", "loras/x.safetensors")).toBe("x.safetensors");
    expect(nameInKind("loras", "checkpoints/x.safetensors")).toBeNull();
  });

  it("drops a broken entry, never the whole list", () => {
    const list = readGlobalList({ models: [{ kind: "loras" }, { kind: "nope" }], wildcards: 3 });
    expect(list).toEqual({ version: 1, models: [], wildcards: [] });
  });

  it("lists a model shared in one profile in another, sidecars read where it is", async () => {
    await profiles.open(a);
    await share("loras/chars/Hero.safetensors");
    await share("unet/flux/Big.gguf");
    const own = (await models.list()).models.find((m) => m.id === "loras/chars/Hero.safetensors");
    expect(own).toMatchObject({ root: "models", shared: true });

    await profiles.open(b);
    const list = await models.list();
    const hero = list.models.find((m) => m.id === "loras/chars/Hero.safetensors");
    expect(hero).toMatchObject({
      root: GLOBAL_ROOT,
      shared: true,
      folder: "chars",
      triggerWords: ["hero"],
    });
    expect(list.models.find((m) => m.id === "unet/flux/Big.gguf")).toMatchObject({
      kind: "diffusion_models",
      folder: "flux",
    });
    expect(await global.models()).toContainEqual(
      expect.objectContaining({ name: "flux/Big.gguf", profile: a }),
    );
  });

  it("keeps a profile's own file of the same id over a shared one", async () => {
    await profiles.open(a);
    await share("loras/Same.safetensors");
    await profiles.open(b);
    const same = (await models.list()).models.find((m) => m.id === "loras/Same.safetensors");
    expect(same?.root).toBe("models");
    expect(same?.shared).toBeUndefined();
  });

  it("lets other profiles only unshare, not rename, move or trash", async () => {
    await profiles.open(b);
    await expect(models.rename("loras/chars/Hero.safetensors", "Other")).rejects.toThrow(
      /shared from another profile/,
    );
    await expect(models.remove("loras/chars/Hero.safetensors")).rejects.toThrow(
      /shared from another profile/,
    );
  });

  it("refuses a second shared model of the same name", async () => {
    await profiles.open(b);
    await expect(share("loras/Same.safetensors")).rejects.toThrow(/already called/);
  });

  it("follows the owner's rename, move and folder rename", async () => {
    await profiles.open(a);
    await models.rename("loras/chars/Hero.safetensors", "Hero2");
    await pending;
    await models.move("loras/chars/Hero2.safetensors", "people");
    await pending;
    await models.renameFolder("loras", "people", "folks");
    await pending;
    const hero = (await global.models()).find((m) => m.profile === a && m.kind === "loras");
    expect(hero).toMatchObject({
      id: "loras/folks/Hero2.safetensors",
      name: "folks/Hero2.safetensors",
      path: path.join(rootA, "loras", "folks", "Hero2.safetensors"),
    });
    await profiles.open(b);
    const list = await models.list();
    expect(list.models.some((m) => m.id === "loras/folks/Hero2.safetensors" && m.shared)).toBe(
      true,
    );
  });

  it("counts a missing file instead of listing it, and drops a trashed one", async () => {
    await profiles.open(b);
    await fs.rename(path.join(rootA, "unet"), path.join(rootA, "unet-away"));
    models.invalidate();
    let list = await models.list();
    expect(list.sharedMissing).toBe(1);
    expect(list.models.some((m) => m.id === "unet/flux/Big.gguf")).toBe(false);
    await fs.rename(path.join(rootA, "unet-away"), path.join(rootA, "unet"));

    await profiles.open(a);
    await models.remove("loras/folks/Hero2.safetensors");
    await pending;
    expect((await global.models()).map((m) => m.id)).toEqual([
      "unet/flux/Big.gguf",
      "loras/Same.safetensors",
    ]);
    await profiles.open(b);
    list = await models.list();
    expect(list.models.some((m) => m.id === "loras/folks/Hero2.safetensors")).toBe(false);
  });

  it("stops sharing from any profile", async () => {
    await profiles.open(b);
    await global.unshareModel(await models.filePath("unet/flux/Big.gguf"));
    expect((await global.models()).map((m) => m.id)).toEqual(["loras/Same.safetensors"]);
    expect((await models.list()).models.some((m) => m.id === "unet/flux/Big.gguf")).toBe(false);
  });
});

describe("shared wildcards", () => {
  const wa = path.join(tmp, "a-wildcards");
  const wb = path.join(tmp, "b-wildcards");
  let moving: Promise<void> = Promise.resolve();
  const owner = () =>
    new WildcardFolders([{ id: "main", name: "Main", path: wa }], path.join(tmp, "trash"), {
      moved: (moves) => {
        moving = global.pathsMoved(moves);
      },
      removed: (paths) => {
        moving = global.pathsRemoved(paths);
      },
    });
  const other = async () =>
    new WildcardFolders([{ id: "main", name: "Main", path: wb }], path.join(tmp, "trash"), {
      shared: await global.wildcardRoots([wb]),
    });
  const shareName = async (name: string) => {
    const found = await owner().locate(name);
    const file = path.relative(found.root, found.abs).split(path.sep).join("/");
    await global.shareWildcard({ root: found.root, file, path: found.abs }, a);
  };

  beforeAll(async () => {
    await put(wa, "outfits/fantasy.txt", ["cloak", "robe"].join("\n"));
    await put(wa, "pack.yaml", ["pack:", "  hat: [beret, cap]", ""].join("\n"));
    await put(wa, "private.txt", "secret");
    await put(wb, "outfits/fantasy.txt", "armor");
  });

  it("lists only the shared files, after the profile's own", async () => {
    await shareName("outfits/fantasy");
    await shareName("pack/hat");
    expect(await global.wildcardRoots([wa])).toEqual([]);
    const f = await other();
    const names = await listWildcards(f.roots);
    expect(names).toEqual(["outfits/fantasy", "pack/hat"]);
    expect(Object.keys(await wildcardStats(f.roots)).sort()).toEqual(names);
    const resolve = await loadWildcards(f.roots, ["__outfits/fantasy__ __pack/hat__"]);
    // B's own file wins its name; the YAML file's keys come from A.
    expect(resolve("outfits/fantasy")).toEqual(["armor"]);
    expect(resolve("pack/hat")).toEqual(["beret", "cap"]);
    expect(resolve("private")).toBeUndefined();
    expect(await f.locate("pack/hat")).toMatchObject({ own: false, folderName: "Global" });
    await expect(f.locate("private")).rejects.toThrow(/No wildcard/);
  });

  it("follows the owner's moves and trash", async () => {
    await owner().move("main/outfits/fantasy.txt", "main/outfits/epic.txt");
    await moving;
    expect((await global.get()).wildcards.map((w) => w.file).sort()).toEqual([
      "outfits/epic.txt",
      "pack.yaml",
    ]);
    await owner().remove("main/pack.yaml");
    await moving;
    expect(await listWildcards((await other()).roots)).toEqual(["outfits/epic", "outfits/fantasy"]);
    await global.unshareWildcard(path.join(wa, "outfits", "epic.txt"));
    expect(await global.wildcardRoots([wb])).toEqual([]);
  });
});
