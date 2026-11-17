/**
 * File Info: readable sections for an image's embedded metadata (A1111 parameters, ComfyUI
 * prompt and workflow chunks, Blombo's own chunk), the same text in a video or audio file
 * (headers only, `lib/mediameta.ts`) and a safetensors file's header. Works on uploaded bytes and
 * on files Blombo already knows (gallery images, local models). Read-only.
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { ComfyNodeInfo, FileInfo, ImageFileInfo } from "../../shared/fileinfo.ts";
import { mediaOf } from "../../shared/gallery.ts";
import { parseA1111 } from "../../shared/imageinfo.ts";
import { headerLength, parseSafetensorsHeader } from "../../shared/safetensors.ts";
import { isApiLink } from "../../shared/workflow/graph.ts";
import { type ImageHead, readImageHead, readImageHeadBytes } from "../lib/imagemeta.ts";
import { type MediaHead, readMediaBytes, readMediaHead } from "../lib/mediameta.ts";
import { parseMeta, promptGraph } from "./gallery/meta.ts";
import { readSafetensorsHeader } from "./models.ts";

const CHUNK_PREVIEW = 4000;

const TAKES =
  "File Info reads PNG, WebP, JPEG and GIF images, MP4 and MOV videos, FLAC, WAV, MP3 and OGG audio, and .safetensors models.";

function imageInfo(head: Omit<ImageHead, "format">, format: string): ImageFileInfo {
  const meta = parseMeta(head.text);
  const graph = promptGraph(head.text);
  const comfy: ComfyNodeInfo[] | null = graph
    ? Object.entries(graph)
        .sort(([a], [b]) => Number(a) - Number(b) || a.localeCompare(b))
        .map(([id, node]) => ({
          id,
          type: node.class_type,
          title: node._meta?.title?.trim() || node.class_type,
          inputs: Object.entries(node.inputs ?? {}).filter(([, v]) => !isApiLink(v)),
        }))
    : null;
  const a1111 = head.text.parameters ? parseA1111(head.text.parameters) : null;
  return {
    format,
    media: "image",
    duration: null,
    width: head.width,
    height: head.height,
    summary: meta.summary,
    settings: meta.settings,
    a1111,
    comfy,
    hasWorkflow: meta.hasWorkflow,
    blombo: meta.blombo,
    chunks: Object.entries(head.text).map(([key, text]) => ({
      key,
      length: text.length,
      text: text.length > CHUNK_PREVIEW ? `${text.slice(0, CHUNK_PREVIEW)}…` : text,
    })),
  };
}

function base(name: string, size: number): FileInfo {
  return {
    name,
    size,
    modified: null,
    kind: "unknown",
    image: null,
    safetensors: null,
    origin: null,
    error: null,
  };
}

/** Videos and audio by extension (a ProRes .mov is a video too, though the gallery skips it). */
function mediaKind(name: string) {
  return /\.mov$/i.test(name) ? "video" : mediaOf(name);
}

/** A video's or audio file's header, shown like an image's metadata. */
function mediaInfo(head: MediaHead, name: string, media: "video" | "audio"): ImageFileInfo {
  const format = path.extname(name).slice(1).toLowerCase();
  return { ...imageInfo(head, format), media, duration: head.duration };
}

/** A GIF has no text Blombo reads: its size and whether it moves (sharp reads the header). */
async function gifInfo(input: string | Uint8Array): Promise<ImageFileInfo> {
  const meta = await sharp(input, { failOn: "none", animated: true }).metadata();
  const height = meta.pageHeight ?? meta.height ?? null;
  const info = imageInfo({ width: meta.width ?? null, height, text: {} }, "gif");
  return { ...info, media: (meta.pages ?? 1) > 1 ? "animated" : "image" };
}

/** Inspect an uploaded file's bytes. */
export async function inspectBytes(bytes: Uint8Array, name: string): Promise<FileInfo> {
  const info = base(name, bytes.byteLength);
  if (/\.(safetensors|sft)$/i.test(name)) {
    info.kind = "safetensors";
    const n = headerLength(bytes.subarray(0, 8));
    if (n === null || 8 + n > bytes.byteLength) {
      info.error = "This doesn't look like a safetensors file (its header is missing or cut off).";
      return info;
    }
    try {
      info.safetensors = parseSafetensorsHeader(new TextDecoder().decode(bytes.subarray(8, 8 + n)));
    } catch {
      info.error = "The safetensors header isn't valid JSON.";
    }
    return info;
  }
  const media = mediaKind(name);
  if (media === "video" || media === "audio") {
    const at = async (pos: number, length: number) =>
      bytes.subarray(pos, Math.min(bytes.byteLength, pos + length));
    info.kind = "image";
    info.image = mediaInfo(await readMediaBytes(at, bytes.byteLength), name, media);
    return info;
  }
  const head = await readImageHeadBytes(bytes);
  if (head.format === "other") {
    if (/\.gif$/i.test(name)) {
      info.kind = "image";
      info.image = await gifInfo(bytes);
    } else info.error = TAKES;
    return info;
  }
  info.kind = "image";
  info.image = imageInfo(head, head.format);
  return info;
}

/** Inspect a file on disk that Blombo found itself (a gallery image or a local model). */
export async function inspectPath(
  file: string,
  origin: NonNullable<FileInfo["origin"]>,
): Promise<FileInfo> {
  const stat = await fs.stat(file);
  const info = { ...base(path.basename(file), stat.size), modified: stat.mtimeMs, origin };
  if (/\.(safetensors|sft)$/i.test(file)) {
    info.kind = "safetensors";
    try {
      info.safetensors = await readSafetensorsHeader(file);
    } catch (error) {
      info.error = `Couldn't read the header: ${error instanceof Error ? error.message : error}`;
    }
    return info;
  }
  const media = mediaKind(file);
  if (media === "video" || media === "audio") {
    info.kind = "image";
    info.image = mediaInfo(await readMediaHead(file), file, media);
    return info;
  }
  const head = await readImageHead(file);
  if (head.format === "other") {
    if (/\.gif$/i.test(file)) {
      info.kind = "image";
      info.image = await gifInfo(file);
    } else info.error = "This kind of file has no readable metadata.";
    return info;
  }
  info.kind = "image";
  info.image = imageInfo(head, head.format);
  return info;
}
