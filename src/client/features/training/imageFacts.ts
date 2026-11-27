/**
 * What matters about one dataset image for training, in words: its size and shape (training
 * buckets images by shape and scales them to the job's resolution), whether it's small enough to
 * be scaled up, its file, its caption's tags, and what the duplicate check found.
 */
import { formatBytes } from "@client/lib/number";
import type { DatasetImage } from "@shared/training";

/** Shorter than this on its short side, an image is scaled up for 512 px training and above. */
export const SMALL_SIDE = 512;

const RATIOS: [number, number][] = [
  [1, 1],
  [4, 5],
  [5, 4],
  [3, 4],
  [4, 3],
  [2, 3],
  [3, 2],
  [9, 16],
  [16, 9],
  [1, 2],
  [2, 1],
  [9, 21],
  [21, 9],
];

/** 1024 × 1536 → "2:3"; a shape near no common ratio → "1.37:1". */
export function ratioLabel(width: number, height: number): string {
  const r = width / height;
  const near = RATIOS.find(([w, h]) => Math.abs(Math.log(r / (w / h))) < 0.015);
  if (near) return `${near[0]}:${near[1]}`;
  return r >= 1 ? `${r.toFixed(2)}:1` : `1:${(1 / r).toFixed(2)}`;
}

/** Comma-separated tags (ai-toolkit shuffles and drops these), and words. */
export function captionCounts(caption: string): { tags: number; words: number } {
  const text = caption.trim();
  if (!text) return { tags: 0, words: 0 };
  return {
    tags: text.split(",").filter((t) => t.trim()).length,
    words: text.split(/\s+/).length,
  };
}

export interface Fact {
  label: string;
  value: string;
  /** Worth a look before training. */
  warn?: boolean;
}

/** `duplicate`: its group's note (duplicateGroups.ts), if it's in one. */
export function imageFacts(image: DatasetImage, duplicate: string | null): Fact[] {
  const facts: Fact[] = [];
  const { width: w, height: h } = image;
  if (w && h) {
    facts.push({ label: "Size", value: `${w} × ${h} px · ${((w * h) / 1e6).toFixed(1)} MP` });
    facts.push({ label: "Shape", value: ratioLabel(w, h) });
    const short = Math.min(w, h);
    if (short < SMALL_SIDE)
      facts.push({
        label: "Small",
        value: `${short} px on its short side: training scales it up, so it may look soft`,
        warn: true,
      });
  } else facts.push({ label: "Size", value: "Couldn't read it", warn: true });
  const ext = image.file.split(".").pop()?.toUpperCase() ?? "";
  facts.push({
    label: "File",
    value: `${ext === "JPG" ? "JPEG" : ext} · ${formatBytes(image.bytes)}`,
  });
  const { tags, words } = captionCounts(image.caption ?? "");
  facts.push(
    tags
      ? { label: "Caption", value: `${tags} tag${tags === 1 ? "" : "s"} · ${words} words` }
      : { label: "Caption", value: "None yet", warn: true },
  );
  if (duplicate) facts.push({ label: "Duplicate", value: duplicate, warn: true });
  return facts;
}
