/**
 * Dropped or picked files sorted for a dataset (ADR-0023 §6): the images (PNG, JPEG, WebP), each
 * with the same-named .txt from its own folder as its caption ("steve/1.png" takes
 * "steve/1.txt", never "alex/1.txt"). Anything else, and a caption without an image, is skipped
 * and counted; system files (Thumbs.db, desktop.ini, dotfiles) are left out without a word.
 */
import type { DroppedFile } from "@client/lib/dropFiles";
import { DATASET_IMAGE } from "@shared/training";

export interface DatasetUpload {
  file: File;
  caption: File | null;
}

const CAPTION = /\.txt$/i;
const SYSTEM = /(^|\/)(\.[^/]*|thumbs\.db|desktop\.ini)$/i;
/** The path without its extension: what pairs an image with its caption. */
const key = (path: string) => path.replace(/\.[^./]+$/, "").toLowerCase();

export function pairCaptions(files: DroppedFile[]): { images: DatasetUpload[]; skipped: number } {
  const captions = new Map<string, File>();
  for (const f of files) if (CAPTION.test(f.path)) captions.set(key(f.path), f.file);
  const used = new Set<string>();
  const images: DatasetUpload[] = [];
  let skipped = 0;
  for (const f of files) {
    if (DATASET_IMAGE.test(f.path)) {
      const caption = captions.get(key(f.path)) ?? null;
      if (caption) used.add(key(f.path));
      images.push({ file: f.file, caption });
    } else if (!CAPTION.test(f.path) && !SYSTEM.test(f.path)) skipped++;
  }
  for (const k of captions.keys()) if (!used.has(k)) skipped++;
  return { images, skipped };
}
