/**
 * Generate UI state, split in small stores so a slider only re-renders itself:
 *  - useValues:  the active workflow's values (binding id → value), run settings and stage
 *                settings. Edits save into the workflow in the background (debounced PATCH);
 *                there are no templates.
 *  - useLayout:  the layout document the params column shows. Each workflow has its own
 *                (manifest.layout, ADR-0005); there's no layout editing in the app.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { onProfileSwitch, useSession } from "@client/lib/session";
import { toast } from "@client/ui";
import type { LayoutDocument } from "@shared/layout/schema";
import type {
  RunSettings,
  StagesRecord,
  WorkflowDetail,
  WorkflowManifest,
} from "@shared/workflow/manifest";
import { readStages, type StageSettings } from "@shared/workflow/stages";
import type { z } from "zod";
import { create } from "zustand";

/* ── values ──────────────────────────────────────────────────────────────── */

type StagesPatch = z.infer<typeof StagesRecord>;

interface ValuesState {
  workflowId: string | null;
  values: Record<string, unknown>;
  run: RunSettings;
  stages: StageSettings;
  /** Show a workflow's saved values (only when switching workflows, so edits aren't lost). */
  load: (manifest: WorkflowManifest) => void;
  /**
   * Take the saved values of the open workflow again (it was saved from ComfyUI). The server's
   * copy is newer, so unsaved edits of this workflow are dropped.
   */
  reload: (manifest: WorkflowManifest) => void;
  setValue: (id: string, value: unknown) => void;
  setRun: (patch: Partial<RunSettings>) => void;
  /** Replace one stage's settings (saved like values). */
  setStage: <K extends keyof StageSettings>(key: K, value: StageSettings[K]) => void;
  /** Values the server changed (the next seed after a run); not saved again. */
  merge: (values: Record<string, unknown>) => void;
}

const SAVE_DELAY_MS = 400;
let pending: {
  workflowId: string;
  values: Record<string, unknown>;
  run: Partial<RunSettings>;
  stages: StagesPatch;
} | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

async function save(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const batch = pending;
  pending = null;
  if (!batch) return;
  try {
    const saved = await api.patchValues(batch.workflowId, {
      values: batch.values,
      run: batch.run,
      ...(Object.keys(batch.stages).length ? { stages: batch.stages } : {}),
    });
    // Keep the cached workflow current without replacing its live choices and layout.
    const profileId = useSession.getState().profileId;
    const key = qk.workflow(profileId, batch.workflowId);
    // A batch workflow's needs follow its values (a switch picks which custom nodes run).
    void queryClient.invalidateQueries({ queryKey: qk.batchCheck(profileId, batch.workflowId) });
    queryClient.setQueryData<WorkflowDetail>(key, (old) =>
      old
        ? {
            ...old,
            values: saved.values,
            run: saved.run,
            stages: saved.stages,
            updatedAt: saved.updatedAt,
          }
        : old,
    );
  } catch (error) {
    toast(`Couldn't save the change: ${error instanceof Error ? error.message : error}`, "error");
  }
}

function queueSave(
  workflowId: string,
  values: Record<string, unknown>,
  run: Partial<RunSettings>,
  stages: StagesPatch = {},
) {
  if (pending && pending.workflowId !== workflowId) void save();
  pending = pending
    ? {
        workflowId,
        values: { ...pending.values, ...values },
        run: { ...pending.run, ...run },
        stages: { ...pending.stages, ...stages },
      }
    : { workflowId, values, run, stages };
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), SAVE_DELAY_MS);
}

/** Drop the queued save: the Generate request carries the same values. */
export function takePendingSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  pending = null;
}

export const useValues = create<ValuesState>((set, get) => ({
  workflowId: null,
  values: {},
  run: { seedMode: "random", count: 1 },
  stages: readStages({}),
  load: (m) => {
    if (get().workflowId === m.id) return;
    if (pending) void save();
    set({
      workflowId: m.id,
      values: { ...m.values },
      run: { ...m.run },
      stages: readStages(m.stages),
    });
  },
  reload: (m) => {
    if (get().workflowId !== m.id) return;
    if (pending?.workflowId === m.id) {
      pending = null;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
    }
    set({ values: { ...m.values }, run: { ...m.run }, stages: readStages(m.stages) });
  },
  setValue: (id, value) => {
    const wf = get().workflowId;
    set((s) => ({ values: { ...s.values, [id]: value } }));
    if (wf) queueSave(wf, { [id]: value }, {});
  },
  setRun: (patch) => {
    const wf = get().workflowId;
    set((s) => ({ run: { ...s.run, ...patch } }));
    if (wf) queueSave(wf, {}, patch);
  },
  setStage: (key, value) => {
    const wf = get().workflowId;
    set((s) => ({ stages: { ...s.stages, [key]: value } }));
    if (wf) queueSave(wf, {}, {}, { [key]: value as unknown as Record<string, unknown> });
  },
  merge: (values) => set((s) => ({ values: { ...s.values, ...values } })),
}));

// Another profile can have a workflow with the same id (a built-in preset): send what's
// pending to the profile it belongs to, then forget what's on screen so the next one loads.
onProfileSwitch(async () => {
  await save();
  useValues.setState({ workflowId: null });
});

export function useValue<T>(id: string): [T, (v: T) => void] {
  const value = useValues((s) => s.values[id]) as T;
  const setValue = useValues((s) => s.setValue);
  return [value, (v: T) => setValue(id, v)];
}

/** One stage's settings and a setter that merges a patch into them. */
export function useStage<K extends keyof StageSettings>(
  key: K,
): [StageSettings[K], (patch: Partial<StageSettings[K]>) => void] {
  const value = useValues((s) => s.stages[key]);
  const setStage = useValues((s) => s.setStage);
  return [value, (patch) => setStage(key, { ...useValues.getState().stages[key], ...patch })];
}

/* ── layout ──────────────────────────────────────────────────────────────── */

/** The layout document the params column shows: the workflow's own (null until one loads). */
export const useLayout = create<{
  doc: LayoutDocument | null;
  show: (detail: WorkflowDetail) => void;
}>((set) => ({
  doc: null,
  show: (detail) => set({ doc: detail.layoutDoc }),
}));
