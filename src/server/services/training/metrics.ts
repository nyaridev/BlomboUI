/**
 * The learning curves (ADR-0024 §3) from OneTrainer's TensorBoard event files: each start of the
 * job writes output/tensorboard/<job>-<time>/events.out.tfevents.*, with a point per step for
 * `loss/train_step`, `smooth_loss/train_step` and `lr/<part>`. The files are read in the order
 * they were made, so where a Continue trained steps again (from the last backup) the later run's
 * values win. A file the trainer is still writing is read up to its last whole record.
 *
 * Each metric is cut to about MAX_POINTS points for the chart: the lowest and the highest value
 * of each bucket of steps, so a spike never disappears.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { CurveSeries } from "../../../shared/training.ts";
import { parseEvents } from "./tfevents.ts";

export const MAX_POINTS = 2000;

type Point = [number, number];

/** At most about `max` points: each bucket's lowest and highest, in step order. */
export function downsample(points: Point[], max = MAX_POINTS): Point[] {
  if (points.length <= max) return points;
  const buckets = Math.max(1, Math.floor(max / 2));
  const size = points.length / buckets;
  const out: Point[] = [];
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * size);
    const to = Math.min(points.length, Math.floor((b + 1) * size));
    let lo = from;
    let hi = from;
    for (let i = from + 1; i < to; i++) {
      const v = (points[i] as Point)[1];
      if (v < (points[lo] as Point)[1]) lo = i;
      if (v > (points[hi] as Point)[1]) hi = i;
    }
    for (const i of lo === hi ? [lo] : [Math.min(lo, hi), Math.max(lo, hi)])
      out.push(points[i] as Point);
  }
  return out;
}

/** The job's event files, oldest run first (their folders are named by start time). */
async function eventFiles(jobDir: string): Promise<string[]> {
  const root = path.join(jobDir, "output", "tensorboard");
  const out: string[] = [];
  for (const run of (await fs.readdir(root).catch(() => [] as string[])).sort()) {
    const files = await fs.readdir(path.join(root, run)).catch(() => [] as string[]);
    for (const f of files.filter((f) => f.startsWith("events.out.tfevents.")).sort())
      out.push(path.join(root, run, f));
  }
  return out;
}

/** The job's curves, loss first; none before the trainer has logged a step. */
export async function readCurves(jobDir: string): Promise<CurveSeries[]> {
  const byTag = new Map<string, Map<number, number>>();
  for (const file of await eventFiles(jobDir)) {
    const data = await fs.readFile(file).catch(() => null);
    if (!data) continue;
    for (const s of parseEvents(data)) {
      if (!Number.isFinite(s.value)) continue;
      const points = byTag.get(s.tag) ?? new Map<number, number>();
      byTag.set(s.tag, points);
      points.set(s.step, s.value);
    }
  }
  const lossFirst = (key: string) => (key.startsWith("loss") ? 0 : key.includes("loss") ? 1 : 2);
  return [...byTag.keys()]
    .sort((a, b) => lossFirst(a) - lossFirst(b) || a.localeCompare(b))
    .map((key) => ({
      key,
      points: downsample([...(byTag.get(key) as Map<number, number>)].sort((a, b) => a[0] - b[0])),
    }));
}
