/**
 * A job's settings as edited here and not saved yet, shared by the forms that edit them
 * (JobSettingsForm, JobSampleSettings) and kept outside them. A form that opens while a save is
 * waiting or on its way starts from the edit, not from the job as the server last sent it: it
 * would show the settings from before, and its next change would save those over the edit.
 *
 * Saves go one after another, a moment after the last change. `flushSaves` sends what's waiting
 * before something replaces the settings (another model, a preset): a late save would put them
 * back.
 */
import type { JobSettings } from "@shared/training";
import { create } from "zustand";

/** By job name; a job without one shows its settings as the server has them. */
export const useJobDrafts = create<{ drafts: Record<string, JobSettings> }>(() => ({
  drafts: {},
}));

const SAVE_AFTER_MS = 400;

const saves = new Map<
  string,
  { chain: Promise<unknown>; timer?: ReturnType<typeof setTimeout>; pending: (() => void) | null }
>();

/** Forget a job's draft once it's saved (or refused), unless a newer edit replaced it. */
function drop(job: string, draft: JobSettings): void {
  useJobDrafts.setState((s) => {
    if (s.drafts[job] !== draft) return s;
    const { [job]: _, ...rest } = s.drafts;
    return { drafts: rest };
  });
}

/**
 * Change a job's settings: the forms show it at once, `save` sends it a moment later. `saved` is
 * the job's settings as the server has them, what the first edit starts from.
 */
export function editSettings(
  job: string,
  saved: JobSettings,
  patch: Partial<JobSettings>,
  save: (next: JobSettings) => Promise<unknown>,
  onError: (error: Error) => void,
): void {
  const next = { ...(useJobDrafts.getState().drafts[job] ?? saved), ...patch };
  useJobDrafts.setState((s) => ({ drafts: { ...s.drafts, [job]: next } }));
  const q = saves.get(job) ?? { chain: Promise.resolve(), pending: null };
  saves.set(job, q);
  clearTimeout(q.timer);
  q.pending = () => {
    q.pending = null;
    q.chain = q.chain.then(async () => {
      try {
        await save(next);
      } catch (e) {
        onError(e as Error);
      }
      // Saved, `save` has put the job as the server answered where the forms read it; refused,
      // they show the server's.
      drop(job, next);
    });
  };
  q.timer = setTimeout(() => q.pending?.(), SAVE_AFTER_MS);
}

/** Send the job's waiting settings save now; resolves once every save so far is done. */
export function flushSaves(job: string): Promise<unknown> {
  const q = saves.get(job);
  if (!q) return Promise.resolve();
  clearTimeout(q.timer);
  q.pending?.();
  return q.chain;
}
