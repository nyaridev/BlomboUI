/**
 * Training tab UI state that outlives the view (it unmounts when you leave the tab): Jobs or
 * Datasets, the picked job and dataset, each job's tab and each dataset's view, the Results tab's
 * view, the side lists' folded groups, and Stop's save choice. Names are only
 * unique within a profile, so a profile switch starts over.
 */
import { onProfileSwitch } from "@client/lib/session";
import { create } from "zustand";

export type TrainingMode = "jobs" | "datasets";
export type JobTab = "training" | "results" | "curves" | "log";
export type DatasetView = "grid" | "one" | "duplicates" | "removed";
/** The Results tab's views: how samples are made, the sample pictures, the LoRAs. */
export type ResultsView = "settings" | "samples" | "loras";

interface TrainingUi {
  mode: TrainingMode;
  job: string | null;
  dataset: string | null;
  /** By job name. */
  jobTabs: Record<string, JobTab>;
  /** By dataset name: its view and the one-by-one view's image. */
  datasetViews: Record<string, { view: DatasetView; at: number }>;
  /** Folded groups in the side lists: "datasets:<group id>", "jobs:<group id>". */
  collapsed: Record<string, boolean>;
  toggleGroup: (key: string) => void;
  /** The Results tab's view once one is picked, for every job (until then: ResultsTab). */
  resultsView: ResultsView | null;
  setResultsView: (view: ResultsView) => void;
  /** The job settings' Advanced settings are open (kept across jobs and profiles). */
  advancedOpen: boolean;
  setAdvancedOpen: (open: boolean) => void;
  /** Stop's "Save the training state first" (kept across profiles). */
  saveOnStop: boolean;
  setSaveOnStop: (save: boolean) => void;
  setMode: (mode: TrainingMode) => void;
  setJob: (name: string | null) => void;
  setDataset: (name: string | null) => void;
  setJobTab: (name: string, tab: JobTab) => void;
  setDatasetView: (name: string, view: Partial<{ view: DatasetView; at: number }>) => void;
  /** A dataset was renamed: what's kept for it follows. */
  renamedDataset: (from: string, to: string) => void;
}

const START = {
  mode: "jobs",
  job: null,
  dataset: null,
  jobTabs: {},
  datasetViews: {},
  collapsed: {},
} as const;

export const useTrainingUi = create<TrainingUi>((set) => ({
  ...START,
  saveOnStop: true,
  advancedOpen: false,
  resultsView: null,
  setResultsView: (resultsView) => set({ resultsView }),
  setSaveOnStop: (saveOnStop) => set({ saveOnStop }),
  setAdvancedOpen: (advancedOpen) => set({ advancedOpen }),
  toggleGroup: (key) => set((s) => ({ collapsed: { ...s.collapsed, [key]: !s.collapsed[key] } })),
  setMode: (mode) => set({ mode }),
  setJob: (job) => set({ job }),
  setDataset: (dataset) => set({ dataset }),
  setJobTab: (name, tab) => set((s) => ({ jobTabs: { ...s.jobTabs, [name]: tab } })),
  setDatasetView: (name, view) =>
    set((s) => ({
      datasetViews: {
        ...s.datasetViews,
        [name]: { view: "grid", at: 0, ...s.datasetViews[name], ...view },
      },
    })),
  renamedDataset: (from, to) =>
    set((s) => {
      const { [from]: kept, ...views } = s.datasetViews;
      return {
        dataset: s.dataset === from ? to : s.dataset,
        datasetViews: kept ? { ...views, [to]: kept } : views,
      };
    }),
}));

onProfileSwitch(() => useTrainingUi.setState(START));
