/**
 * The learning curves (ADR-0023 §6) from ai-toolkit's loss_log.db, whose `metrics` table holds
 * one value per step and key ("loss/loss", "learning_rate"). It's opened read-only with a busy
 * timeout, since the trainer writes it while it runs. BlomboUI's launcher puts it in logs/; a
 * run whose patch didn't take leaves it in output/, so that's read too.
 *
 * Each metric is cut to about MAX_POINTS points for the chart: the lowest and the highest value
 * of each bucket of steps, so a spike never disappears.
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CurveSeries } from "../../../shared/training.ts";
import { exists } from "../../lib/fsx.ts";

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

/** The job's curves, loss first; none before the trainer has logged a step. */
export async function readCurves(jobDir: string): Promise<CurveSeries[]> {
  for (const file of [
    path.join(jobDir, "logs", "loss_log.db"),
    path.join(jobDir, "output", "loss_log.db"),
  ]) {
    if (!(await exists(file))) continue;
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try {
      const keys = (
        db.prepare("SELECT DISTINCT key FROM metrics").all() as Array<{ key: string }>
      ).map((r) => r.key);
      keys.sort(
        (a, b) =>
          Number(!a.startsWith("loss")) - Number(!b.startsWith("loss")) || a.localeCompare(b),
      );
      const rows = db.prepare(
        "SELECT step, value_real AS v FROM metrics WHERE key = ? AND value_real IS NOT NULL ORDER BY step",
      );
      return keys.map((key) => ({
        key,
        points: downsample(
          (rows.all(key) as Array<{ step: number; v: number }>).map(
            (r): Point => [Number(r.step), Number(r.v)],
          ),
        ),
      }));
    } catch {
      // Not made yet (the trainer creates its tables on the first step).
      return [];
    } finally {
      db.close();
    }
  }
  return [];
}
