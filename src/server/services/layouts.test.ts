import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConfig, parseFlags } from "../config.ts";
import { LayoutService } from "./layouts.ts";
import { ProfileService } from "./profiles.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-layouts-"));
const config = createConfig(
  parseFlags(["--data", path.join(tmp, "data"), "--runtime", path.join(tmp, "runtime")]),
);
const profiles = new ProfileService(config);
const layouts = new LayoutService({ presetsDir: config.presetsDir, profiles });
let profileId = "";

beforeAll(async () => {
  const p = await profiles.create({
    name: "Layouts",
    accent: "blue",
    theme: "blombo",
    paths: { models: "", outputs: "", wildcards: "" },
    comfy: { mode: "external", url: "http://127.0.0.1:1" },
    presets: [],
  });
  profileId = p.id;
  await profiles.open(p.id);
});

afterAll(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("layouts", () => {
  it("ships the built-in layouts with the default first", async () => {
    expect((await layouts.builtins()).map((l) => l.id)).toEqual([
      "default",
      "angles",
      "captions",
      "swap",
      "song",
      "upscale",
    ]);
  });

  const own = (layout: string | null) => ({ layout, preset: null });

  it("resolves a workflow's own layout, else the built-in default", async () => {
    expect((await layouts.resolve(own("swap"))).id).toBe("swap");
    expect((await layouts.resolve(own(null))).id).toBe("default");
    // A linked layout that's gone, or an odd id, falls back.
    expect((await layouts.resolve(own("portrait-work"))).id).toBe("default");
    expect((await layouts.resolve(own("../x"))).id).toBe("default");
  });

  it("gives a workflow installed from a preset the preset's current layout", async () => {
    // Installed before the Captions layout existed: still null in its own workflow.json.
    expect((await layouts.resolve({ layout: null, preset: { id: "caption" } })).id).toBe(
      "captions",
    );
    expect((await layouts.resolve({ layout: null, preset: { id: "upscale" } })).id).toBe("upscale");
    // The copy's own link never counts: a preset that links none shows the default.
    expect((await layouts.resolve({ layout: "swap", preset: { id: "sd15" } })).id).toBe("default");
    // A preset that's gone (or an odd id) leaves the copy's own link.
    expect((await layouts.resolve({ layout: "swap", preset: { id: "gone" } })).id).toBe("swap");
    expect((await layouts.resolve({ layout: "swap", preset: { id: "../x" } })).id).toBe("swap");
  });

  it("adopts an imported layout into the profile once, and finds it by its link", async () => {
    const base = (await layouts.builtins())[0];
    if (!base) throw new Error("no built-in layout");
    const doc = { ...base, id: "portrait-work", name: "Portrait work" };
    const id = await layouts.adopt(doc);
    expect(id).toBe("portrait-work");
    const file = path.join(profiles.dir(profileId), "layouts", "portrait-work.json");
    expect(JSON.parse(await fs.readFile(file, "utf8")).regions).toEqual(base.regions);
    expect(await layouts.adopt(doc)).toBe("portrait-work");
    // A built-in one is linked as it is; a different one with a taken name gets a free id.
    expect(await layouts.adopt(base)).toBe("default");
    const other = { ...doc, regions: { ...doc.regions, params: doc.regions.params.slice(1) } };
    expect(await layouts.adopt(other)).toBe("portrait-work-2");
    expect((await layouts.resolve(own("portrait-work"))).name).toBe("Portrait work");
    // Still a preset's copy (a .blombo of one): the preset's layout, not the one it brought.
    const imported = { layout: "portrait-work", preset: { id: "caption" } };
    expect((await layouts.resolve(imported)).id).toBe("captions");
  });
});
