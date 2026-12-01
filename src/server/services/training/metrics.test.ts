import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { downsample, readCurves } from "./metrics.ts";
import { encodeScalarEvent, parseEvents } from "./tfevents.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-curves-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

/** An event file written by torch's SummaryWriter at the pin, as OneTrainer writes its curves. */
const real = new URL("./fixtures/summarywriter.tfevents", import.meta.url);

const events = (points: Array<[string, number, number]>) =>
  Buffer.concat(
    points.map(([tag, step, value]) => encodeScalarEvent({ tag, step, value, wallTime: step })),
  );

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

  it("reads the scalars of an event file torch's SummaryWriter wrote", async () => {
    const scalars = parseEvents(await fs.readFile(real));
    expect(
      scalars.filter((s) => s.tag === "loss/train_step").map((s) => [s.step, s.value]),
    ).toEqual([
      [1, 0.25],
      [2, 0.125],
      [3, 0.0625],
    ]);
    expect(new Set(scalars.map((s) => s.tag))).toEqual(
      new Set(["loss/train_step", "smooth_loss/train_step", "lr/transformer"]),
    );
    expect(scalars.every((s) => s.wallTime > 1_700_000_000)).toBe(true);
    // What the fake trainer writes reads back the same.
    const ours = parseEvents(events([["loss/train_step", 7, 0.5]]));
    expect(ours).toEqual([{ tag: "loss/train_step", step: 7, value: 0.5, wallTime: 7 }]);
  });

  it("reads every run's curves, loss first, the later run winning a step trained again", async () => {
    const job = path.join(tmp, "job");
    expect(await readCurves(job)).toEqual([]);
    const board = path.join(job, "output", "tensorboard");
    const run = async (name: string, data: Buffer) => {
      await fs.mkdir(path.join(board, name), { recursive: true });
      await fs.writeFile(path.join(board, name, "events.out.tfevents.1.fake"), data);
    };
    await run(
      "job-2026-12-01_10-00-00",
      events([
        ["lr/unet", 1, 0.5],
        ["loss/train_step", 1, 0.5],
        ["loss/train_step", 2, 0.25],
        ["loss/train_step", 3, 0.75],
      ]),
    );
    // Continued from the backup at step 2: step 3 trained again. Its last record is still being
    // written, so it's left out.
    const second = events([
      ["loss/train_step", 3, 0.125],
      ["loss/train_step", 4, 0.0625],
    ]);
    await run("job-2026-12-01_11-00-00", second.subarray(0, second.length - 5));
    await fs.copyFile(real, path.join(board, "job-2026-12-01_09-00-00.tfevents"));
    const curves = await readCurves(job);
    expect(curves.map((c) => c.key)).toEqual(["loss/train_step", "lr/unet"]);
    expect(curves[0]?.points).toEqual([
      [1, 0.5],
      [2, 0.25],
      [3, 0.125],
    ]);
  });
});
