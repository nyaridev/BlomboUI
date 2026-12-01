import { DatasetSettings, type TrainingJob } from "@shared/training";
import { describe, expect, it } from "vitest";
import {
  epochImages,
  everyText,
  jobDate,
  jobGroups,
  jobSteps,
  lengthText,
  newestFirst,
} from "./jobFacts";

const job = (over: { createdAt?: string; name?: string; samples?: number; status?: string } = {}) =>
  ({
    name: over.name ?? "a",
    folderId: "main",
    progress: null,
    job: {
      createdAt: over.createdAt ?? "2026-11-27T10:00:00.000Z",
      status: over.status ?? "draft",
      settings: { epochs: 3, batchSize: 4 },
    },
    parts: [
      {
        folder: "a_10",
        name: "a",
        repeats: 10,
        images: 10,
        captioned: 10,
        dataset: null,
        own: true,
        settings: DatasetSettings.parse(
          over.samples
            ? { repeats: 10, balance: "samples", samples: over.samples }
            : { repeats: 10 },
        ),
      },
    ],
  }) as unknown as TrainingJob;

describe("job facts", () => {
  it("counts an epoch's images by repeats or samples, and its steps a batch each", () => {
    expect(epochImages(job())).toBe(100);
    expect(epochImages(job({ samples: 30 }))).toBe(30);
    // 100 images at batch 4: 25 steps an epoch, 3 epochs.
    expect(jobSteps(job())).toBe(75);
    expect(jobSteps(job({ samples: 30 }))).toBe(21);
    expect(lengthText(job())).toBe("3 epochs · about 75 steps");
  });

  it("words how often something happens", () => {
    expect(everyText(1, "EPOCH")).toBe("every epoch");
    expect(everyText(250, "STEP")).toBe("every 250 steps");
    expect(everyText(30, "MINUTE")).toBe("every 30 minutes");
    expect(everyText(1, "NEVER")).toBe("never");
  });

  it("puts the newest job first and dates it", () => {
    const list = [
      job({ name: "old", createdAt: "2026-11-01T10:00:00.000Z" }),
      job({ name: "new" }),
    ];
    expect(list.sort(newestFirst).map((j) => j.name)).toEqual(["new", "old"]);
    const now = new Date("2026-11-27");
    expect(jobDate("2025-01-02T10:00:00.000Z", { now })).toMatch(/2025/);
    expect(jobDate("2026-01-02T10:00:00.000Z", { now })).not.toMatch(/2026/);
    expect(jobDate("2026-01-02T10:00:00.000Z", { now, time: false })).not.toMatch(/\d:\d/);
    expect(jobDate("not a date")).toBe("");
  });

  it("groups jobs by state: training on top, then waiting, not started, failed, stopped, done; each newest first, empty ones left out", () => {
    const list = [
      job({ name: "done-old", status: "done", createdAt: "2026-11-01T10:00:00.000Z" }),
      job({ name: "draft", status: "draft" }),
      job({ name: "done-new", status: "done" }),
      job({ name: "failed", status: "error" }),
      job({ name: "stopped", status: "stopped", createdAt: "2026-11-02T10:00:00.000Z" }),
      job({ name: "waiting", status: "queued" }),
      job({ name: "training", status: "running" }),
    ];
    const groups = jobGroups(list);
    expect(groups.map((g) => [g.id, g.label, g.jobs.map((j) => j.name)])).toEqual([
      ["running", null, ["training"]],
      ["queued", "Waiting", ["waiting"]],
      ["new", "Not started", ["draft"]],
      ["error", "Failed", ["failed"]],
      ["stopped", "Stopped", ["stopped"]],
      ["done", "Done", ["done-new", "done-old"]],
    ]);
    expect(jobGroups([job({ status: "done" })]).map((g) => g.id)).toEqual(["done"]);
  });
});
