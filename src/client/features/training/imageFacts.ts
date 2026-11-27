/**
 * What matters about one dataset image for training, in words: its size and shape (training
 * buckets images by shape at about the job's resolution), whether it's under the training size
 * (ai-toolkit doesn't scale those up: they train smaller), its file, its caption's tags, and what
 * the duplicate check found.
 */
import { formatBytes } from "@client/lib/number";
import {
  type DatasetImage,
  type TrainingSize,
  trainedSize,
  trainingSizeText,
  underTrainingSize,
} from "@shared/training";

/** Under the dataset's training size (when it has one), as it trains (its crop, if it has one). */
export const underSize = (image: DatasetImage, size: TrainingSize | null): boolean =>
  underTrainingSize(trainedSize(image), size);

/** "512" or "512×768", for a badge. */
export const sizeBadge = (size: TrainingSize) =>
  size.mode === "exact" ? `${size.width}×${size.height}` : `${size.size}`;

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

/**
 * `duplicate`: its group's note (duplicateGroups.ts), if it's in one; `size`: the dataset's
 * training size, if it has one.
 */
export function imageFacts(
  image: DatasetImage,
  duplicate: string | null,
  size: TrainingSize | null = null,
): Fact[] {
  const facts: Fact[] = [];
  const { width: w, height: h } = trainedSize(image);
  if (w && h) {
    const mp = (w * h) / 1e6;
    if (image.crop && image.width && image.height) {
      facts.push({ label: "Size", value: `${image.width} × ${image.height} px` });
      facts.push({ label: "Cropped to", value: `${w} × ${h} px · ${mp.toFixed(1)} MP` });
    } else facts.push({ label: "Size", value: `${w} × ${h} px · ${mp.toFixed(1)} MP` });
    facts.push({ label: "Shape", value: ratioLabel(w, h) });
    if (size && underSize(image, size))
      facts.push({
        label: "Too small",
        value: `Under the training size (${trainingSizeText(size)}): ai-toolkit doesn't scale it up, so it trains at its own, smaller size`,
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
