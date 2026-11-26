import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { downsample, readCurves } from "./metrics.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-curves-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

describe("learning curves", () => {
  it("cuts a long curve down and keeps its spikes", () => {
    const points = Array.from({ length: 10_000 }, (_, i): [number, number] => [i + 1, 1 / (i + 1)]);
    points[5000] = [5001, 50];
    const cut = downsample(points, 2000);
    expect(cut.length).toBeLessThanOrEqual(2000);
    expect(cut[0]).toEqual([1, 1]);
    expect(cut).toContainEqual([5001, 50]);
    expect(cut.map((p) => p[0])).toEqual([...cut.map((p) => p[0])].sort((a, b) => a - b));
    expect(downsample(points.slice(0, 10), 2000)).toHaveLength(10);
  });

  it("reads ai-toolkit's loss_log.db from logs/, loss first", async () => {
    const job = path.join(tmp, "job");
    expect(await readCurves(job)).toEqual([]);
    await fs.mkdir(path.join(job, "logs"), { recursive: true });
    const db = new DatabaseSync(path.join(job, "logs", "loss_log.db"));
    // ai-toolkit's tables (toolkit/logging_aitk.py at the pin).
    db.exec(`CREATE TABLE steps (step INTEGER PRIMARY KEY, wall_time REAL NOT NULL);
      CREATE TABLE metric_keys (key TEXT PRIMARY KEY, first_seen_step INTEGER, last_seen_step INTEGER);
      CREATE TABLE metrics (step INTEGER NOT NULL, key TEXT NOT NULL, value_real REAL, value_text TEXT,
        PRIMARY KEY (step, key), FOREIGN KEY (step) REFERENCES steps(step) ON DELETE CASCADE);`);
    const add = db.prepare("INSERT INTO metrics (step, key, value_real) VALUES (?, ?, ?)");
    for (const [step, loss] of [
      [1, 0.3],
      [2, 0.15],
      [3, 0.1],
    ] as Array<[number, number]>) {
      db.prepare("INSERT INTO steps VALUES (?, ?)").run(step, step);
      add.run(step, "learning_rate", 0.0001);
      add.run(step, "loss/loss", loss);
    }
    db.close();
    const curves = await readCurves(job);
    expect(curves.map((c) => c.key)).toEqual(["loss/loss", "learning_rate"]);
    expect(curves[0]?.points).toEqual([
      [1, 0.3],
      [2, 0.15],
      [3, 0.1],
    ]);
  });
});
