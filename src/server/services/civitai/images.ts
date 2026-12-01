/**
 * The image proxy behind every Civitai picture Blombo shows: the client asks
 * /api/civitai/image?u=<url>, the server fetches the image once from Civitai's CDN, keeps it in
 * runtime/cache/civitai/images/ and serves it with immutable caching. Only Civitai's image hosts
 * may be fetched (checked at every redirect), only real image types are kept (a page is refused)
 * and a few downloads run at a time. Videos people posted come the same way, asked for as videos
 * (`get(url, true)`: only MP4 or WebM kept), so the viewer can play them.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { exists, writeFileAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import { fetchFollow, RemoteError, readLimited, sniffImage, sniffVideo } from "../../lib/remote.ts";

const PARALLEL = 6;
const MAX_BYTES = 20 * 1024 * 1024;
/** A posted video at the viewer's size; Civitai's transcodes are a few MB. */
const MAX_VIDEO = 100 * 1024 * 1024;
/** An original file added to the gallery (big PNGs). */
const MAX_ORIGINAL = 80 * 1024 * 1024;
const MISS_MS = 5 * 60_000;
const TIMEOUT_MS = 30_000;
const VIDEO_TIMEOUT_MS = 120_000;

/** Civitai's image hosts, on either site (and a fixed origin, for the fake one in checks). */
export function imageHostAllowed(url: URL, civitaiOrigin: string): boolean {
  if (url.origin === civitaiOrigin) return true;
  return (
    url.protocol === "https:" &&
    ["civitai.com", "civitai.red"].some(
      (site) => url.hostname === site || url.hostname.endsWith(`.${site}`),
    )
  );
}

export class ImageProxy {
  private readonly dir: string;
  private readonly civitaiOrigin: string;
  private readonly doFetch: typeof fetch;
  private readonly inflight = new Map<string, Promise<{ file: string; type: string }>>();
  private readonly misses = new Map<string, number>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(opts: { dir: string; civitaiOrigin: string; fetch?: typeof fetch }) {
    this.dir = opts.dir;
    this.civitaiOrigin = opts.civitaiOrigin;
    this.doFetch = opts.fetch ?? fetch;
  }

  allowed(raw: string): boolean {
    try {
      return imageHostAllowed(new URL(raw), this.civitaiOrigin);
    } catch {
      return false;
    }
  }

  private fileFor(url: string): string {
    const key = createHash("sha1").update(url).digest("hex");
    return path.join(this.dir, key.slice(0, 2), `${key}.img`);
  }

  /** The cached file for an image (or with `video`, a video) URL, fetched on first use, and its type. */
  async get(url: string, video = false): Promise<{ file: string; type: string }> {
    if (!this.allowed(url)) throw new HttpError(400, "That image isn't from Civitai.", "bad_image");
    const file = this.fileFor(url);
    const pending = this.inflight.get(file);
    if (pending) return pending;
    const job = this.load(url, file, video).finally(() => this.inflight.delete(file));
    this.inflight.set(file, job);
    return job;
  }

  /**
   * An image's original file, fetched once and not cached (it's saved in the gallery). Asked for
   * as is, so the CDN doesn't hand back a WebP of a PNG (that would lose its metadata).
   */
  async original(url: string): Promise<{ bytes: Uint8Array; type: string }> {
    if (!this.allowed(url)) throw new HttpError(400, "That image isn't from Civitai.", "bad_image");
    try {
      const res = await fetchFollow(url, {
        allow: (u) => imageHostAllowed(u, this.civitaiOrigin),
        signal: AbortSignal.timeout(120_000),
        fetch: this.doFetch,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new HttpError(404, "Civitai doesn't have that image anymore.", "no_image");
      }
      const bytes = await readLimited(res, MAX_ORIGINAL);
      const type = sniffImage(bytes);
      if (!type) throw new HttpError(415, "That isn't an image the gallery can show.", "not_image");
      return { bytes, type };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        502,
        error instanceof RemoteError ? error.message : "Couldn't download the image from Civitai.",
        "image_failed",
      );
    }
  }

  /** The image's bytes (downloads use it for a model's preview sidecar). */
  async bytes(url: string): Promise<Uint8Array> {
    return new Uint8Array(await fs.readFile((await this.get(url)).file));
  }

  private async load(
    url: string,
    file: string,
    video: boolean,
  ): Promise<{ file: string; type: string }> {
    const sniff = video ? sniffVideo : sniffImage;
    if (await exists(file)) {
      const head = new Uint8Array(16);
      const handle = await fs.open(file, "r");
      try {
        await handle.read(head, 0, 16, 0);
      } finally {
        await handle.close();
      }
      const type = sniff(head);
      if (type) return { file, type };
    }
    const missed = this.misses.get(url);
    if (missed && Date.now() - missed < MISS_MS)
      throw new HttpError(404, "That image isn't available.", "no_image");
    if (this.running >= PARALLEL) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      const res = await fetchFollow(url, {
        allow: (u) => imageHostAllowed(u, this.civitaiOrigin),
        headers: {
          accept: video ? "video/mp4,video/*;q=0.8" : "image/avif,image/webp,image/*;q=0.8",
        },
        signal: AbortSignal.timeout(video ? VIDEO_TIMEOUT_MS : TIMEOUT_MS),
        fetch: this.doFetch,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        this.misses.set(url, Date.now());
        throw new HttpError(404, "That image isn't available.", "no_image");
      }
      const data = await readLimited(res, video ? MAX_VIDEO : MAX_BYTES);
      const type = sniff(data);
      if (!type) {
        this.misses.set(url, Date.now());
        throw new HttpError(415, "That isn't an image Blombo shows.", "not_image");
      }
      await writeFileAtomic(file, data);
      return { file, type };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      this.misses.set(url, Date.now());
      throw new HttpError(
        502,
        error instanceof RemoteError ? error.message : "Couldn't load the image from Civitai.",
        "image_failed",
      );
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}
