import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Download } from "../../shared/downloads.ts";
import { FAKE_HF_KEY, FAKE_KEY } from "./civitai/fixtures/fake-civitai.ts";
import { type Online, setupOnline, waitFor } from "./civitai/fixtures/setup.ts";
import { onSite, unpackModels } from "./downloads.ts";

let o: Online;
beforeAll(async () => {
  o = await setupOnline({ fileKb: 256 });
});
afterAll(() => o.close());

const q = () => o.services.downloads;
const finished = (id: string) =>
  waitFor(() => {
    const d = q()
      .snapshot()
      .items.find((i) => i.id === id);
    return d && ["done", "error", "cancelled", "paused"].includes(d.state) ? d : null;
  });
const abs = (rel: string) => path.join(o.models, ...rel.split("/"));

describe("Civitai downloads", () => {
  it("plans the destination from the settings", async () => {
    const body = { source: "civitai", modelId: 1001, versionId: 10011 } as const;
    await o.services.settings.update(o.profileId, {
      civitai: { downloads: { folderBy: ["baseModel", "creator"] } },
    });
    // By default: the model's name after a prefix made from the author, not saved by a plan.
    const plan = await q().plan(body);
    expect(plan.kindFolder).toBe("loras");
    expect(plan.folder).toBe("SDXL 1.0/pixelsmith");
    expect(plan.file).toBe("pxlsmt_Cinematic Lighting 1.safetensors");
    expect(plan.blocked).toBeNull();
    expect(plan.installed).toBeNull();
    expect((await o.services.settings.get(o.profileId)).civitai.downloads.aliases).toEqual([]);

    // Your own prefix wins; no prefix and Civitai's name when you say so.
    await o.services.settings.update(o.profileId, {
      civitai: { downloads: { aliases: [{ from: "PixelSmith", to: "pxs" }] } },
    });
    expect((await q().plan(body)).file).toBe("pxs_Cinematic Lighting 1.safetensors");
    // A name typed in the download dialog replaces it, made safe, the extension kept.
    expect((await q().plan({ ...body, name: "my: light" })).file).toBe("my light.safetensors");
    expect((await q().plan({ ...body, name: "lit.safetensors" })).file).toBe("lit.safetensors");
    expect((await q().plan({ ...body, name: "??" })).file).toBe(
      "pxs_Cinematic Lighting 1.safetensors",
    );
    await o.services.settings.update(o.profileId, {
      civitai: { downloads: { prefix: false, naming: "original" } },
    });
    expect((await q().plan(body)).file).toBe("Cinematic_Lighting_v1.safetensors");
    await o.services.settings.update(o.profileId, {
      civitai: { downloads: { prefix: true, naming: "model", aliases: [] } },
    });
  });

  it("plans a file into the folder its own type names", async () => {
    // Model 1014 is an SD 1.5 Checkpoint; its newest version also has a VAE file.
    const body = { source: "civitai", modelId: 1014, versionId: 10142 } as const;
    expect((await q().plan(body)).kindFolder).toBe("checkpoints");
    expect((await q().plan({ ...body, fileId: 101422 })).kindFolder).toBe("vae");
    // Model 1004 is a Flux.1 D Checkpoint: it loads as a diffusion model.
    const flux = { source: "civitai", modelId: 1004, versionId: 10041 } as const;
    expect((await q().plan(flux)).kindFolder).toBe("diffusion_models");
    expect((await q().plan({ ...flux, kind: "checkpoints" })).kindFolder).toBe("checkpoints");
    // The download pop-up's pick still wins.
    expect((await q().plan({ ...body, fileId: 101422, kind: "loras" })).kindFolder).toBe("loras");
  });

  it("downloads, checks the hash, saves sidecars and marks the model installed", async () => {
    const d = await q().enqueue({ source: "civitai", modelId: 1001, versionId: 10011 });
    // The author's new prefix is kept for their next downloads.
    expect((await o.services.settings.get(o.profileId)).civitai.downloads.aliases).toEqual([
      { from: "pixelsmith", to: "pxlsmt" },
    ]);
    const done = await finished(d.id);
    expect(done.state).toBe("done");
    expect(done.dest).toBe("loras/SDXL 1.0/pixelsmith/pxlsmt_Cinematic Lighting 1.safetensors");
    const file = abs(done.dest);
    expect(new Uint8Array(await fs.readFile(file))).toEqual(o.fake.bytesOf(100111));
    const stem = file.replace(/\.safetensors$/, "");
    const info = JSON.parse(await fs.readFile(`${stem}.civitai.info`, "utf8"));
    expect(info).toMatchObject({
      id: 10011,
      modelId: 1001,
      model: { name: "Cinematic Lighting 1" },
    });
    for (const pic of ["thumbs/global.jpg", "thumbs/global_raw.png"])
      expect((await fs.stat(path.join(`${stem}_data`, pic))).size).toBeGreaterThan(100);
    // The redirect to storage never carries the key, and nothing is left half-written.
    expect(o.fake.requests.some((r) => r.path.startsWith("/blobs/") && r.auth)).toBe(false);
    expect(await fs.readdir(path.dirname(file))).not.toContain(
      "pxlsmt_Cinematic Lighting 1.safetensors.part",
    );
    const list = await o.services.models.list();
    expect(list.models.find((m) => m.id === done.dest)?.civitai).toMatchObject({
      modelId: 1001,
      versionId: 10011,
    });
    const page = await o.services.civitai.model(1001);
    expect(page.local?.versions).toContain(10011);
    expect(o.messages.some((m) => m.t === "models.changed")).toBe(true);
  });

  it("unpacks a zipped model: it takes the zip's name and gets its sidecars", async () => {
    // Model 1009 is an Upscaler; the fake ships those as a zip with a folder and a readme.
    const d = await finished(
      (await q().enqueue({ source: "civitai", modelId: 1009, versionId: 10091 })).id,
    );
    expect(d.state).toBe("done");
    expect(d.dest).toBe("upscale_models/SD 1.5/nightowl/nghtwl_Retro Fog 9.pth");
    const file = abs(d.dest);
    expect((await fs.stat(file)).size).toBe((256 + 48) * 1024);
    const names = await fs.readdir(path.dirname(file));
    expect(names.filter((n) => /\.(zip|part|txt)$/.test(n))).toEqual([]);
    expect(names).toContain(path.basename(file).replace(/\.pth$/, ".civitai.info"));
    const list = await o.services.models.list();
    expect(list.models.find((m) => m.id === d.dest)?.civitai).toMatchObject({
      modelId: 1009,
      versionId: 10091,
    });
  });

  it("unpacks several models under their own names, and keeps a zip with none", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-unzip-"));
    try {
      const zip = path.join(dir, "pack.zip.part");
      await fs.writeFile(
        zip,
        zipSync({
          "a/face.pt": strToU8("face"),
          "b\\hand.pt": strToU8("hand"),
          "c/face.pt": strToU8("face 2"),
          "bad:name.pt": strToU8("x"),
          "notes.txt": strToU8("readme"),
        }),
      );
      const files = await unpackModels(zip, path.join(dir, "pack.zip"));
      expect(files?.map((f) => path.basename(f.path))).toEqual([
        "face.pt",
        "hand.pt",
        "face (2).pt",
      ]);
      expect(await fs.readFile(path.join(dir, "face (2).pt"), "utf8")).toBe("face 2");
      expect(files?.[1]?.sha256).toBe(
        createHash("sha256").update("hand").digest("hex").toUpperCase(),
      );
      await fs.writeFile(zip, zipSync({ "notes.txt": strToU8("readme") }));
      expect(await unpackModels(zip, path.join(dir, "pack.zip"))).toBeNull();
      expect((await fs.readdir(dir)).filter((n) => n.endsWith(".part"))).toEqual(["pack.zip.part"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("never overwrites: a taken name gets a free one", async () => {
    await o.services.settings.update(o.profileId, { civitai: { downloads: { folderBy: [] } } });
    const plan = await q().plan({ source: "civitai", modelId: 1011, versionId: 10111 });
    await fs.mkdir(path.dirname(plan.path), { recursive: true });
    await fs.writeFile(plan.path, "someone else's file");
    expect((await q().plan({ source: "civitai", modelId: 1011, versionId: 10111 })).nameTaken).toBe(
      true,
    );
    const d = await finished(
      (await q().enqueue({ source: "civitai", modelId: 1011, versionId: 10111 })).id,
    );
    expect(d.state).toBe("done");
    expect(d.dest).toMatch(/ \(2\)\.safetensors$/);
    expect(await fs.readFile(plan.path, "utf8")).toBe("someone else's file");
  });

  it("resumes a dropped download with a range request", async () => {
    const fileId = 100211; // model 1002, v1.0
    o.fake.failOnce(fileId);
    const d = await q().enqueue({ source: "civitai", modelId: 1002, versionId: 10021 });
    const failed = await finished(d.id);
    expect(failed.state).toBe("error");
    expect(failed.error).toMatch(/Resume/);
    await q().resume(d.id);
    const done = await waitFor(() => {
      const x = q()
        .snapshot()
        .items.find((i) => i.id === d.id);
      return x?.state === "done" ? x : null;
    });
    expect(o.fake.requests.some((r) => r.path === `/blobs/${fileId}` && r.range)).toBe(true);
    expect(new Uint8Array(await fs.readFile(abs(done.dest)))).toEqual(o.fake.bytesOf(fileId));
  });

  it("asks for the API key on early-access files and uses it once set", async () => {
    const d = await q().enqueue({ source: "civitai", modelId: 1003, versionId: 10033 });
    const failed = await finished(d.id);
    expect(failed.state).toBe("error");
    expect(failed.error).toMatch(/needs your API key/);
    // A key Civitai doesn't take: its "log in" answer says so, not "early access".
    await o.services.civitai.setKey("WRONG_KEY", false);
    await q().resume(d.id);
    expect((await finished(d.id)).error).toMatch(/didn't take your API key/);
    await o.services.civitai.setKey(FAKE_KEY, false);
    await q().resume(d.id);
    const done = await waitFor(() => {
      const x = q()
        .snapshot()
        .items.find((i) => i.id === d.id);
      return x?.state === "done" ? x : null;
    });
    expect(done.state).toBe("done");
    expect(
      q()
        .snapshot()
        .items.find((i) => i.id === d.id)?.error,
    ).toBeNull();
    await o.services.civitai.removeKey();
  });

  it("refuses duplicates and types it can't place", async () => {
    await expect(
      q().plan({ source: "civitai", modelId: 1010, versionId: 10101 }),
    ).resolves.toMatchObject({
      blocked: expect.stringMatching(/Pick a folder/),
    });
    const ok = await q().plan({
      source: "civitai",
      modelId: 1010,
      versionId: 10101,
      kind: "checkpoints",
    });
    expect(ok.blocked).toBeNull();
  });

  it("queues a file once when it's asked for twice at the same moment", async () => {
    const body = { source: "civitai", modelId: 1005, versionId: 10051 } as const;
    const results = await Promise.allSettled([q().enqueue(body), q().enqueue(body)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "queued" });
    const ok = results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{
      id: string;
    }>;
    await q().cancel(ok.value.id);
    await finished(ok.value.id);
  });

  it("cancels, removing the partial file", async () => {
    const d = await q().enqueue({ source: "civitai", modelId: 1005, versionId: 10052 });
    await q().cancel(d.id);
    const out = await finished(d.id);
    expect(out.state).toBe("cancelled");
    const part = `${abs(out.dest)}.part`;
    await expect(fs.stat(part)).rejects.toThrow();
  });

  it("keeps a history and restores unfinished downloads as paused", async () => {
    const page = q().history(0, 50);
    expect(page.total).toBeGreaterThanOrEqual(5);
    expect(page.items.some((i: Download) => i.state === "done")).toBe(true);
    // An unfinished row from an earlier run comes back paused.
    o.services.dbs
      .get(o.profileId)
      .db.prepare(
        `INSERT INTO downloads (id, source, name, dest, kind, size, received, state, error, created_at,
           started_at, finished_at, model_id, version_id, entry_id, thumb, job)
         VALUES ('old-one', 'civitai', 'Old', 'loras/old.safetensors', 'loras', 10, 0, 'running', NULL,
           1, NULL, NULL, 1006, 10061, NULL, NULL, '{"url":"x","civitaiAuth":true}')`,
      )
      .run();
    q().restore(o.profileId);
    expect(
      q()
        .snapshot()
        .items.find((i) => i.id === "old-one")?.state,
    ).toBe("paused");
  });

  it("removes one finished download from the history and keeps its file", async () => {
    const done = q()
      .history(0, 100)
      .items.find((i: Download) => i.state === "done");
    if (!done) throw new Error("no finished download");
    await q().removeRecord(done.id);
    expect(
      q()
        .history(0, 100)
        .items.some((i) => i.id === done.id),
    ).toBe(false);
    expect(
      q()
        .snapshot()
        .items.some((i) => i.id === done.id),
    ).toBe(false);
    await fs.access(abs(done.dest));
    await expect(q().removeRecord(done.id)).rejects.toThrow(/isn't in the history/);
    // One that's still waiting has to be cancelled first.
    await expect(q().removeRecord("old-one")).rejects.toThrow(/Cancel it first/);
  });
});

describe("Manager installs", () => {
  it("installs a catalog entry into its ComfyUI folder", async () => {
    const catalog = await o.services.catalog.catalog();
    const entry = catalog.entries.find((e) => e.filename === "face_yolo_fake.pt");
    expect(entry).toMatchObject({
      folder: "ultralytics/bbox",
      kind: "ultralytics",
      installed: false,
    });
    // The download pop-up can change the subfolder and the name; the kind folder and extension stay.
    const moved = await q().plan({
      source: "manager",
      entryId: entry?.id ?? "",
      folder: "faces",
      name: "my: face",
    });
    expect([moved.kindFolder, moved.folder, moved.file]).toEqual([
      "ultralytics",
      "faces",
      "my face.pt",
    ]);
    const d = await finished(
      (await q().enqueue({ source: "manager", entryId: entry?.id ?? "" })).id,
    );
    expect(d.state).toBe("done");
    expect(d.dest).toBe("ultralytics/bbox/face_yolo_fake.pt");
    expect(
      (await o.services.catalog.catalog()).entries.find((e) => e.id === entry?.id)?.installed,
    ).toBe(true);
    await expect(q().enqueue({ source: "manager", entryId: entry?.id ?? "" })).rejects.toThrow(
      /already installed/,
    );
  });

  it("explains gated files and custom node folders", async () => {
    const { entries } = await o.services.catalog.catalog();
    const gated = entries.find((e) => e.filename === "gated_model.safetensors");
    const d = await finished(
      (await q().enqueue({ source: "manager", entryId: gated?.id ?? "" })).id,
    );
    expect(d.error).toMatch(/login/);
    const custom = entries.find((e) => e.filename === "node_model.safetensors");
    expect(custom?.folder).toBeNull();
    expect((await q().plan({ source: "manager", entryId: custom?.id ?? "" })).blocked).toMatch(
      /ComfyUI Manager/,
    );
  });
});

describe("Hugging Face links", () => {
  it("sends the profile's key with a workflow's link to a gated repo, and only there", async () => {
    // A gated repo's file, pinned to the commit the fake Hugging Face names for it.
    const sha = createHash("sha1").update("krea/Krea-2-Raw").digest("hex");
    const link = {
      source: "url",
      url: `${o.fake.url}/krea/Krea-2-Raw/resolve/${sha}/model_index.json`,
      file: "gated_index.json",
      kind: "diffusion_models",
    } as const;
    const refused = await finished((await q().enqueue(link)).id);
    expect(refused.error).toMatch(/needs your key/);
    await o.services.profiles.updateSecrets(o.profileId, {
      huggingface: { key: FAKE_HF_KEY, username: null, checkedAt: null },
    });
    await q().resume(refused.id);
    expect((await finished(refused.id)).state).toBe("done");
    const fetched = o.fake.requests.filter((r) => r.path.endsWith("/model_index.json"));
    expect(fetched.at(-1)?.auth).toBe(`Bearer ${FAKE_HF_KEY}`);
  });
});

describe("onSite", () => {
  it("asks the profile's Civitai site for a link on the other one", () => {
    const link = "https://civitai.com/api/download/models/5?fileId=6";
    expect(onSite(link, "https://civitai.red")).toBe(
      "https://civitai.red/api/download/models/5?fileId=6",
    );
    expect(onSite(link, "https://civitai.com")).toBe(link);
    // Other hosts (a Hugging Face link, the fake Civitai) stay as they are.
    expect(onSite("https://huggingface.co/a/b.safetensors", "https://civitai.red")).toBe(
      "https://huggingface.co/a/b.safetensors",
    );
    expect(onSite(link, "http://127.0.0.1:8298")).toBe(link);
  });
});
