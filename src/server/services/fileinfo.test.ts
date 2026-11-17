import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { realPng } from "../lib/test-images.ts";
import { fileInfoRoutes } from "../routes/fileinfo.ts";
import { inspectBytes } from "./fileinfo.ts";
import { findLoras } from "./workflows/summary.ts";

const graph = await fs.readFile(
  new URL("./workflows/fixtures/sd15-api.json", import.meta.url),
  "utf8",
);
const rgthree = JSON.parse(
  await fs.readFile(new URL("./workflows/fixtures/rgthree-lora-api.json", import.meta.url), "utf8"),
);

describe("File Info", () => {
  it("hashes an uploaded model as it streams in", async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 251);
    const app = fileInfoRoutes({} as never, {} as never);
    const res = await app.request("/hash", { method: "POST", body: bytes });
    const sha = createHash("sha256").update(bytes).digest("hex").toUpperCase();
    expect(await res.json()).toEqual({ sha256: sha, autov2: sha.slice(0, 10) });
  });

  it("shows a ComfyUI image's settings, nodes and chunks", async () => {
    const info = await inspectBytes(
      await realPng(10, 12, { prompt: graph, workflow: '{"nodes":[]}' }),
      "x.png",
    );
    expect(info.kind).toBe("image");
    expect(info.image?.summary).toMatchObject({
      source: "comfy",
      steps: 25,
      model: "dreamshaper_8",
    });
    expect(info.image?.hasWorkflow).toBe(true);
    expect(info.image?.comfy?.find((n) => n.id === "3")).toMatchObject({
      type: "KSampler",
      title: "KSampler",
    });
    // links to other nodes aren't shown as values
    expect(info.image?.comfy?.find((n) => n.id === "3")?.inputs.map(([k]) => k)).not.toContain(
      "model",
    );
    expect(info.image?.chunks.map((c) => c.key).sort()).toEqual(["prompt", "workflow"]);
  });

  it("reads a safetensors header from just its first bytes", async () => {
    const json = new TextEncoder().encode(
      JSON.stringify({ __metadata__: { ss_network_dim: "8" } }),
    );
    const bytes = new Uint8Array(8 + json.byteLength);
    new DataView(bytes.buffer).setBigUint64(0, BigInt(json.byteLength), true);
    bytes.set(json, 8);
    const info = await inspectBytes(bytes, "lora.safetensors");
    expect(info.kind).toBe("safetensors");
    expect(info.safetensors?.training.dim).toBe("8");
    const cut = await inspectBytes(bytes.subarray(0, 12), "lora.safetensors");
    expect(cut.error).toMatch(/cut off/);
  });

  it("explains files it can't read", async () => {
    const info = await inspectBytes(new TextEncoder().encode("hello"), "notes.txt");
    expect(info.kind).toBe("unknown");
    expect(info.error).toMatch(/MP4 and MOV videos/);
  });

  it("reads a video's settings from its header, and a GIF's size", async () => {
    const enc = new TextEncoder();
    const u32 = (n: number) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n);
      return b;
    };
    const box = (type: string, ...body: Uint8Array[]): Uint8Array => {
      const size = 8 + body.reduce((n, b) => n + b.byteLength, 0);
      const out = new Uint8Array(size);
      out.set(u32(size));
      out.set(
        Uint8Array.from(type, (c) => c.charCodeAt(0)),
        4,
      );
      let at = 8;
      for (const b of body) {
        out.set(b, at);
        at += b.byteLength;
      }
      return out;
    };
    const comment = JSON.stringify({ prompt: graph });
    const ilst = box("ilst", box("©cmt", box("data", u32(1), u32(0), enc.encode(comment))));
    const meta = box("meta", new Uint8Array(4), box("hdlr", new Uint8Array(24)), ilst);
    const mvhd = box("mvhd", new Uint8Array(4), u32(0), u32(0), u32(1000), u32(3000));
    const tkhd = box("tkhd", new Uint8Array(76), u32(832 * 65536), u32(480 * 65536));
    const mp4 = box("ftyp", enc.encode("isom"), u32(0));
    const moov = box("moov", mvhd, box("trak", tkhd), box("udta", meta));
    const video = new Uint8Array(mp4.byteLength + moov.byteLength);
    video.set(mp4);
    video.set(moov, mp4.byteLength);
    const info = await inspectBytes(video, "swap.mp4");
    expect(info.kind).toBe("image");
    expect(info.image).toMatchObject({
      format: "mp4",
      media: "video",
      duration: 3,
      width: 832,
      height: 480,
    });
    expect(info.image?.summary).toMatchObject({ source: "comfy", model: "dreamshaper_8" });

    const gif = await sharp({
      create: { width: 6, height: 4, channels: 3, background: "#ff0000" },
    })
      .gif()
      .toBuffer();
    const g = await inspectBytes(new Uint8Array(gif), "loop.gif");
    expect(g.image).toMatchObject({ format: "gif", media: "image", width: 6, height: 4 });
  });

  it("finds LoRAs in loader nodes and rgthree stacks", () => {
    const loras = findLoras(rgthree);
    expect(loras.length).toBeGreaterThan(0);
    for (const l of loras) expect(l.name).not.toMatch(/\.safetensors$/);
  });
});
