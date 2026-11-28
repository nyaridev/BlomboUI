import { DatasetSettings, type TrainingJob } from "@shared/training";
import { describe, expect, it } from "vitest";
import {
  epochImages,
  epochsLabel,
  epochsText,
  jobDate,
  jobEpochs,
  jobGroups,
  newestFirst,
  roundEpochs,
} from "./jobFacts";

const job = (over: { createdAt?: string; name?: string; mirror?: boolean; status?: string } = {}) =>
  ({
    name: over.name ?? "a",
    folderId: "main",
    progress: null,
    job: {
      createdAt: over.createdAt ?? "2026-11-27T10:00:00.000Z",
      status: over.status ?? "draft",
      settings: { steps: 300, batchSize: 1, gradientAccumulation: null, epochs: null },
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
        settings: DatasetSettings.parse({ repeats: 10, mirrorCopies: over.mirror ?? false }),
      },
    ],
  }) as unknown as TrainingJob;

describe("job facts", () => {
  it("counts an epoch's images, mirrored copies twice", () => {
    expect(epochImages(job(), false)).toBe(100);
    expect(epochImages(job({ mirror: true }), false)).toBe(200);
    expect(jobEpochs(job(), false)).toBe(3);
  });

  it("rounds epochs and words them", () => {
    expect(roundEpochs(3.27)).toBe(3.3);
    expect(roundEpochs(12.4)).toBe(12);
    expect(epochsLabel(1)).toBe("about 1 epoch");
    expect(epochsText(12.4)).toBe("12 epochs");
    expect(epochsLabel(0.25)).toBe("about 0.3 epochs");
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

  it("groups jobs: worked on, not started, done; each newest first, empty ones left out", () => {
    const list = [
      job({ name: "done-old", status: "done", createdAt: "2026-11-01T10:00:00.000Z" }),
      job({ name: "draft", status: "draft" }),
      job({ name: "done-new", status: "done" }),
      job({ name: "failed", status: "error" }),
      job({ name: "stopped", status: "stopped", createdAt: "2026-11-02T10:00:00.000Z" }),
    ];
    expect(jobGroups(list).map((g) => [g.id, g.jobs.map((j) => j.name)])).toEqual([
      ["active", ["failed"]],
      ["new", ["draft"]],
      ["stopped", ["stopped"]],
      ["done", ["done-new", "done-old"]],
    ]);
    expect(jobGroups([job({ status: "done" })]).map((g) => g.id)).toEqual(["done"]);
  });
});
