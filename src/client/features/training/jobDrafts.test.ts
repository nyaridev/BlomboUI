import type { JobSettings } from "@shared/training";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editSettings, flushSaves, useJobDrafts } from "./jobDrafts";

// Only the settings these cases touch.
const settings = (over: Partial<JobSettings> = {}) =>
  ({ steps: 2000, rank: 16, samples: [], ...over }) as unknown as JobSettings;
const draftOf = (job: string) => useJobDrafts.getState().drafts[job];
const sample = { id: "a", prompt: "[trigger] a house" } as JobSettings["samples"][number];

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("job settings drafts", () => {
  it("keeps an edit for a form that opens before it's saved, then lets the saved job show", async () => {
    const sent: JobSettings[] = [];
    let saved!: () => void;
    const save = (next: JobSettings) => {
      sent.push(next);
      return new Promise<void>((resolve) => {
        saved = resolve;
      });
    };
    editSettings("waits_v1", settings(), { samples: [sample] }, save, () => {});
    // Waiting to be sent: a form opening now starts from the edit, not the job's old settings.
    expect(draftOf("waits_v1")?.samples).toEqual([sample]);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    // On its way: still the edit.
    expect(sent).toHaveLength(1);
    expect(draftOf("waits_v1")?.samples).toEqual([sample]);
    saved();
    await flushSaves("waits_v1");
    expect(draftOf("waits_v1")).toBeUndefined();
  });

  it("builds each change on the last one, whichever form made it, and saves them once", async () => {
    const sent: JobSettings[] = [];
    const save = async (next: JobSettings) => void sent.push(next);
    const stale = settings();
    editSettings("two_v1", stale, { samples: [sample] }, save, () => {});
    // The other form still has the job as it was: its change must not drop the sample.
    editSettings("two_v1", stale, { rank: 32 }, save, () => {});
    await flushSaves("two_v1");
    expect(sent).toEqual([settings({ samples: [sample], rank: 32 })]);
  });

  it("keeps a newer edit when the save before it comes back", async () => {
    const done: Array<() => void> = [];
    const save = () => new Promise<void>((resolve) => done.push(resolve));
    editSettings("newer_v1", settings(), { rank: 32 }, save, () => {});
    await vi.advanceTimersByTimeAsync(400);
    editSettings("newer_v1", settings(), { epochs: 50 }, save, () => {});
    done[0]?.();
    await vi.advanceTimersByTimeAsync(400);
    expect(draftOf("newer_v1")).toMatchObject({ rank: 32, epochs: 50 });
    done[1]?.();
    await flushSaves("newer_v1");
    expect(draftOf("newer_v1")).toBeUndefined();
  });

  it("drops a refused edit and says why", async () => {
    const errors: string[] = [];
    editSettings(
      "refused_v1",
      settings(),
      { rank: 32 },
      () => Promise.reject(new Error("Stop the job first.")),
      (e) => errors.push(e.message),
    );
    await flushSaves("refused_v1");
    expect(errors).toEqual(["Stop the job first."]);
    expect(draftOf("refused_v1")).toBeUndefined();
  });
});
