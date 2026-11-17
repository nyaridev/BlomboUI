import { describe, expect, it } from "vitest";
import { type BatchItem, type BatchRun, followedItem } from "./batch.ts";

const run = (...states: BatchItem["state"][]): BatchRun => ({
  id: "r",
  profileId: "p",
  workflowId: "caption",
  workflowName: "Caption images",
  state: "running",
  sourceLabel: "3 files",
  output: "D:/out",
  startedAt: "2026-11-17T00:00:00.000Z",
  finishedAt: null,
  error: null,
  items: states.map((state, index) => ({
    index,
    name: `${index}.png`,
    jobId: null,
    state,
    progress: 0,
    outputs: [],
    text: null,
    error: null,
  })),
});

describe("followedItem", () => {
  it("shows the running file, else the last one finished, else the first", () => {
    expect(followedItem(run("done", "running", "queued"))).toBe(1);
    expect(followedItem(run("done", "error", "cancelled"))).toBe(1);
    expect(followedItem(run("skipped", "done", "done"))).toBe(2);
    expect(followedItem(run("queued", "queued"))).toBe(0);
  });
});
