import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiPrompt, ObjectInfo } from "../../shared/workflow/graph.ts";
import { type NodePack, SVDQUANT_PACK } from "../../shared/workflow/packs.ts";
import { parseNodeMap } from "./nodemap.ts";
import { WorkflowCheck, type WorkflowCheckDeps } from "./workflowcheck.ts";

const prompt: ApiPrompt = {
  "1": { class_type: "MappedNode", inputs: {} },
  "2": { class_type: "Mystery", inputs: {} },
  "3": { class_type: "Loader", inputs: { model_name: "linked.pth" } },
};
const graph = {
  nodes: [
    {
      id: 3,
      type: "Loader",
      properties: {
        models: [
          {
            name: "linked.pth",
            url: "https://huggingface.co/o/r/resolve/main/linked.pth",
            directory: "upscale_models",
          },
        ],
      },
    },
  ],
};
const info = {
  Loader: { input: { required: { model_name: [["other.pth"]] } }, output: [] },
} as unknown as ObjectInfo;

function make(
  saved: { bindings: unknown[]; values: Record<string, unknown> } = { bindings: [], values: {} },
  workflow: { prompt: ApiPrompt; graph: unknown; info: ObjectInfo } = { prompt, graph, info },
  entries: unknown[] = [],
  extra: Partial<WorkflowCheckDeps> = {},
) {
  const installs: { urls: string[]; confirmed: NodePack[] }[] = [];
  const downloads: unknown[] = [];
  const deps = {
    workflows: {
      get: async () => saved,
      prompt: async () => workflow.prompt,
      graph: async () => workflow.graph,
    },
    supervisor: { objectInfo: async () => workflow.info },
    installer: {
      start: async (urls: string[], confirmed: NodePack[]) => {
        installs.push({ urls, confirmed });
      },
    },
    downloads: { enqueue: async (b: unknown) => downloads.push(b) },
    catalog: { catalog: async () => ({ entries }) },
    nodeMap: {
      entries: async () =>
        parseNodeMap({ "https://github.com/m/mapped": [["MappedNode"], { title_aux: "Mapped" }] }),
    },
    known: async () => [],
    huggingface: null,
    ...extra,
  } as unknown as WorkflowCheckDeps;
  return { check: new WorkflowCheck(deps), installs, downloads };
}

describe("WorkflowCheck", () => {
  it("installs only packs the check found, and a typed repo only for unknown classes", async () => {
    const { check, installs } = make();
    await expect(
      check.install("w", { packs: ["https://github.com/evil/pack"] }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      check.install("w", { repo: { url: "https://github.com/me/mine", nodes: ["MappedNode"] } }),
    ).rejects.toMatchObject({ status: 409 });
    await check.install("w", {
      packs: ["https://github.com/m/mapped"],
      repo: { url: "https://github.com/me/mine", nodes: ["Mystery"] },
    });
    expect(installs).toEqual([
      {
        urls: ["https://github.com/m/mapped", "https://github.com/me/mine"],
        confirmed: [
          { name: "Mapped", url: "https://github.com/m/mapped", nodes: ["MappedNode"] },
          { name: "mine", url: "https://github.com/me/mine", nodes: ["Mystery"] },
        ],
      },
    ]);
  });

  it("checks the models you picked, not the ones the graph was saved with", async () => {
    const bindings = [{ id: "up", node: "3", input: "model_name", type: "model" }];
    // The graph names linked.pth; you picked other.pth, which ComfyUI has.
    const picked = make({ bindings, values: { up: "other.pth" } });
    expect((await picked.check.check("w")).models).toEqual([]);
    // A pick on screen that isn't saved yet wins over the saved one.
    const unsaved = make({ bindings, values: { up: "linked.pth" } });
    expect((await unsaved.check.check("w", { up: "other.pth" })).models).toEqual([]);
    expect((await unsaved.check.check("w")).models.map((m) => m.file)).toEqual(["linked.pth"]);
  });

  it("offers the Krea 2 SVDQuant pack for an SVDQuant diffusion model, as a run swaps loaders", async () => {
    const unet: ApiPrompt = {
      "1": { class_type: "UNETLoader", inputs: { unet_name: "krea.safetensors" } },
    };
    const unetInfo = {
      UNETLoader: { input: { required: { unet_name: [["krea.safetensors"]] } }, output: ["MODEL"] },
    } as unknown as ObjectInfo;
    const check = (svdquant: string[]) =>
      make({ bindings: [], values: {} }, { prompt: unet, graph: null, info: unetInfo }, [], {
        known: async () => [SVDQUANT_PACK],
        svdquantFiles: async () => new Set(svdquant),
      }).check.check("w");
    expect((await check(["krea.safetensors"])).packs.map((p) => p.url)).toEqual([
      SVDQUANT_PACK.url,
    ]);
    expect((await check([])).packs).toEqual([]);
  });

  it("checks only the side a switch picks", async () => {
    const read = (file: string) =>
      JSON.parse(fs.readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8"));
    const manifest = read("presets/workflows/upscale/workflow.json");
    // A ComfyUI without the SeedVR2 pack.
    const seedvr2 = ["SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel", "SeedVR2VideoUpscaler"];
    const info = read("src/server/services/workflows/fixtures/object_info.json");
    for (const name of seedvr2) delete info[name];
    const { check } = make(manifest, {
      prompt: read("presets/workflows/upscale/prompt.json"),
      graph: read("presets/workflows/upscale/graph.json"),
      info,
    });
    // An upscale model (ComfyUI has 4x-UltraSharp): the pack isn't needed.
    expect(await check.check("w")).toMatchObject({ packs: [], unknownNodes: [], models: [] });
    const picked = await check.check("w", { "n2.switch": true });
    expect([...picked.unknownNodes, ...picked.packs.flatMap((p) => p.nodes)].sort()).toEqual(
      seedvr2,
    );
  });

  it("downloads only a file the check offers, from the address it found", async () => {
    const { check, downloads } = make();
    await expect(check.download("w", "other.pth")).rejects.toMatchObject({ status: 409 });
    await check.download("w", "linked.pth");
    expect(downloads).toEqual([
      {
        source: "url",
        url: "https://huggingface.co/o/r/resolve/main/linked.pth",
        file: "linked.pth",
        kind: "upscale_models",
      },
    ]);
  });

  it("downloads a catalog file into the folder the workflow names it in", async () => {
    const entry = { id: "e1", filename: "linked.pth", kind: "upscale_models", size: 1, host: "h" };
    for (const [file, folder] of [
      ["linked.pth", ""],
      ["sub/linked.pth", "sub"],
    ] as const) {
      const { check, downloads } = make(
        undefined,
        { prompt: { "3": { class_type: "Loader", inputs: { model_name: file } } }, graph, info },
        [entry],
      );
      await check.download("w", file);
      // Not the catalog's own subfolder ("upscale_models/x"): the workflow wouldn't find it there.
      expect(downloads).toEqual([{ source: "manager", entryId: "e1", folder }]);
    }
  });
});
