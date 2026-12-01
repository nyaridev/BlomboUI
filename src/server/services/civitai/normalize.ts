/**
 * Civitai's API answers → the shapes in shared/civitai.ts. Pure (no network, no disk), so it's
 * tested with recorded responses. Every image URL is rewritten to a sized variant behind
 * Blombo's proxy, and images from hosts the proxy won't fetch are dropped.
 */
import {
  type CivitaiCard,
  type CivitaiFile,
  type CivitaiImage,
  type CivitaiImageMeta,
  type CivitaiModel,
  type CivitaiVersion,
  civitaiImageKey,
  civitaiImageVariant,
  civitaiKind,
  civitaiVideoVariant,
  type LocalMark,
  NSFW_LEVEL,
  proxiedImage,
  proxiedVideo,
} from "../../../shared/civitai.ts";
import type { LookupInfo } from "../../../shared/models.ts";
import { blocksToText, htmlToBlocks, type RichBlock } from "../../../shared/richtext.ts";
import type { RawFile, RawImage, RawModel, RawVersion } from "./api.ts";

export const THUMB_WIDTH = 450;
export const FULL_WIDTH = 1280;
export const PREVIEW_WIDTH = 512;

export interface NormalizeContext {
  /** Whether the image proxy will fetch this URL. */
  allowed: (url: string) => boolean;
  /** Civitai's site, for links ("https://civitai.com"). */
  site: string;
  /** Local copies by model id: the version ids found in the models folder. */
  local: (modelId: number, latestVersionId: number | null) => LocalMark | null;
}

/** The images endpoint's words for the browsing levels (PG 1, PG-13 2, R 4, X 8). */
const LEVEL_WORDS: Record<string, number> = { None: 1, Soft: 2, Mature: 4, X: 8 };

export function isNsfwImage(img: RawImage): boolean {
  if (typeof img.nsfwLevel === "number") return img.nsfwLevel >= NSFW_LEVEL;
  const word = typeof img.nsfwLevel === "string" ? LEVEL_WORDS[img.nsfwLevel] : undefined;
  if (word !== undefined) return word >= NSFW_LEVEL;
  if (typeof img.nsfw === "string")
    return !["none", "false", "", "soft"].includes(img.nsfw.toLowerCase());
  return img.nsfw === true;
}

const IMAGE_SETTINGS: Array<[string, string[]]> = [
  ["Model", ["Model"]],
  ["Steps", ["steps", "Steps"]],
  ["CFG", ["cfgScale", "CFG scale"]],
  ["Sampler", ["sampler", "Sampler"]],
  ["Scheduler", ["scheduler", "Schedule type"]],
  ["Seed", ["seed", "Seed"]],
  ["Size", ["Size", "size"]],
  ["Clip skip", ["clipSkip", "Clip skip"]],
  ["Denoise", ["denoise", "Denoising strength"]],
];
const META_TEXT = 4000;

/** The generation settings a poster shared with an image, or null when there are none. */
export function imageMeta(raw: unknown): CivitaiImageMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, META_TEXT);
    }
    return null;
  };
  const settings = IMAGE_SETTINGS.flatMap(([label, keys]): Array<[string, string]> => {
    const v = pick(...keys);
    return v ? [[label, v]] : [];
  });
  const prompt = pick("prompt");
  const negative = pick("negativePrompt");
  return prompt || negative || settings.length ? { prompt, negative, settings } : null;
}

export function image(
  img: RawImage | undefined,
  ctx: Pick<NormalizeContext, "allowed">,
): CivitaiImage | null {
  if (!img?.url || !ctx.allowed(img.url)) return null;
  const video = img.type === "video" || /\.(mp4|webm|mov)(\?|$)/i.test(img.url);
  return {
    thumb: proxiedImage(civitaiImageVariant(img.url, THUMB_WIDTH, video)),
    full: proxiedImage(civitaiImageVariant(img.url, FULL_WIDTH, video)),
    width: typeof img.width === "number" ? img.width : null,
    height: typeof img.height === "number" ? img.height : null,
    nsfw: isNsfwImage(img),
    video,
    play: video ? proxiedVideo(civitaiVideoVariant(img.url, FULL_WIDTH)) : null,
    by: str(img.username),
    meta: imageMeta(img.meta),
    key: civitaiImageKey(img.url),
    id: typeof img.id === "number" ? img.id : null,
  };
}

/** The remote URL of a version's first image at preview size (the model's picture, modelthumbs.ts). */
export function previewSource(
  version: RawVersion | undefined,
  allowed: (u: string) => boolean,
): string | null {
  const img = version?.images?.find((i) => i.url && allowed(i.url));
  if (!img?.url) return null;
  const video = img.type === "video" || /\.(mp4|webm|mov)(\?|$)/i.test(img.url);
  return civitaiImageVariant(img.url, PREVIEW_WIDTH, video);
}

/** Description HTML → blocks; images only when the proxy may fetch them. */
export function description(
  html: string | null | undefined,
  ctx: Pick<NormalizeContext, "allowed" | "site">,
): RichBlock[] {
  if (!html) return [];
  return htmlToBlocks(html, ctx.site).flatMap((b): RichBlock[] => {
    if (b.t !== "img") return [b];
    if (!ctx.allowed(b.src)) return [];
    return [
      {
        ...b,
        src: proxiedImage(civitaiImageVariant(b.src, 1024, false)),
        small: proxiedImage(civitaiImageVariant(b.src, THUMB_WIDTH, false)),
      },
    ];
  });
}

/** The first image to show for a card: the shown version's first, then the others'. */
function coverImage(
  model: RawModel,
  shown: RawVersion | undefined,
  ctx: NormalizeContext,
): CivitaiImage | null {
  const versions = model.modelVersions ?? [];
  for (const v of shown ? [shown, ...versions.filter((x) => x !== shown)] : versions)
    for (const img of v.images ?? []) {
      const out = image(img, ctx);
      if (out) return out;
    }
  return null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * A model as a card, showing its newest version, or with a base model filter its newest version
 * on one of those base models (the one the search matched), so the badge, picture and the tab
 * it opens agree with the filter.
 */
export function card(
  model: RawModel,
  ctx: NormalizeContext,
  baseModels: readonly string[] = [],
): CivitaiCard {
  const versions = model.modelVersions ?? [];
  const latest =
    (baseModels.length
      ? versions.find((v) => v.baseModel && baseModels.includes(v.baseModel))
      : undefined) ?? versions[0];
  return {
    id: model.id,
    name: str(model.name) ?? `Model ${model.id}`,
    type: str(model.type) ?? "Other",
    kind: civitaiKind(model.type ?? ""),
    creator: str(model.creator?.username),
    nsfw: model.nsfw === true,
    baseModel: str(latest?.baseModel),
    downloads: num(model.stats?.downloadCount),
    likes: num(model.stats?.thumbsUpCount ?? model.stats?.favoriteCount),
    image: coverImage(model, latest, ctx),
    versionId: latest?.id ?? null,
    publishedAt: str(latest?.publishedAt) ?? str(latest?.createdAt),
    local: ctx.local(model.id, latest?.id ?? null),
  };
}

export function file(f: RawFile): CivitaiFile {
  const pickle = f.pickleScanResult;
  const virus = f.virusScanResult;
  const scanned = pickle !== undefined && pickle !== "Pending" && virus !== "Pending";
  return {
    id: num(f.id),
    name: str(f.name) ?? "model.safetensors",
    size: typeof f.sizeKB === "number" ? Math.round(f.sizeKB * 1024) : null,
    type: str(f.type) ?? "Model",
    format: str(f.metadata?.format),
    fp: str(f.metadata?.fp),
    primary: f.primary === true,
    safe: scanned ? pickle === "Success" && (virus === undefined || virus === "Success") : null,
    sha256: str(f.hashes?.SHA256)?.toUpperCase() ?? null,
  };
}

export function version(v: RawVersion, ctx: NormalizeContext): CivitaiVersion {
  return {
    id: v.id,
    name: str(v.name) ?? `Version ${v.id}`,
    baseModel: str(v.baseModel),
    publishedAt: str(v.publishedAt) ?? str(v.createdAt),
    trainedWords: (v.trainedWords ?? [])
      .map((w) => (typeof w === "string" ? w.trim() : ""))
      .filter(Boolean),
    description: description(v.description, ctx),
    downloads: num(v.stats?.downloadCount),
    files: (v.files ?? []).filter((f) => typeof f.id === "number").map(file),
    images: (v.images ?? []).map((i) => image(i, ctx)).filter((i): i is CivitaiImage => i !== null),
    earlyAccess:
      v.availability === "EarlyAccess" ||
      (typeof v.earlyAccessEndsAt === "string" && Date.parse(v.earlyAccessEndsAt) > Date.now()),
  };
}

/** A model's creator picture at avatar size, through the proxy (null when there's none). */
export function creatorImage(raw: RawModel, ctx: Pick<NormalizeContext, "allowed">): string | null {
  const url = str(raw.creator?.image);
  return url && ctx.allowed(url) ? proxiedImage(civitaiImageVariant(url, 96, false)) : null;
}

export function model(raw: RawModel, ctx: NormalizeContext): CivitaiModel {
  const c = card(raw, ctx);
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    kind: c.kind,
    creator: c.creator,
    creatorImage: creatorImage(raw, ctx),
    tags: (raw.tags ?? []).filter((t): t is string => typeof t === "string"),
    nsfw: c.nsfw,
    downloads: c.downloads,
    likes: c.likes,
    description: description(raw.description, ctx),
    versions: (raw.modelVersions ?? []).map((v) => version(v, ctx)),
    url: `${ctx.site}/models/${raw.id}`,
    local: c.local,
  };
}

/** The primary model file of a version (what "Download" gets). */
export function primaryFile(v: RawVersion): RawFile | undefined {
  const files = (v.files ?? []).filter((f) => typeof f.id === "number");
  return (
    files.find((f) => f.primary) ??
    files.find((f) => f.type === "Model") ??
    files.find((f) => /\.(safetensors|sft|gguf)$/i.test(f.name ?? "")) ??
    files[0]
  );
}

/**
 * What a lookup by hash (or a finished download) tells about a local file. `model` is the full
 * model when known; a by-hash answer has only `version.model` (name, type, nsfw).
 */
export function lookupInfo(
  v: RawVersion,
  ctx: Pick<NormalizeContext, "allowed" | "site">,
  full?: RawModel,
): LookupInfo | null {
  const modelId = v.modelId ?? full?.id;
  if (typeof modelId !== "number") return null;
  const first = (v.images ?? []).find((i) => i.url && ctx.allowed(i.url));
  const img = image(first, ctx);
  const desc = description(full?.description ?? v.description, ctx);
  return {
    modelId,
    versionId: v.id,
    name: str(full?.name) ?? str(v.model?.name) ?? str(v.name) ?? `Model ${modelId}`,
    version: str(v.name),
    type: str(full?.type) ?? str(v.model?.type),
    baseModel: str(v.baseModel),
    trainedWords: (v.trainedWords ?? [])
      .map((w) => (typeof w === "string" ? w.trim() : ""))
      .filter(Boolean),
    creator: str(full?.creator?.username),
    image: img?.thumb ?? null,
    description: desc.length ? blocksToText(desc).slice(0, 4000) : null,
  };
}

/**
 * The .civitai.info saved next to a download: the version as Civitai describes it, plus the
 * model's name, type, description and creator, the layout other tools read too.
 */
export function infoSidecar(raw: RawModel, v: RawVersion): Record<string, unknown> {
  return {
    ...v,
    modelId: raw.id,
    model: {
      name: raw.name,
      type: raw.type,
      nsfw: raw.nsfw,
      poi: (v.model as { poi?: boolean } | undefined)?.poi ?? false,
      description: raw.description ?? null,
      tags: raw.tags ?? [],
    },
    creator: raw.creator ?? null,
  };
}
