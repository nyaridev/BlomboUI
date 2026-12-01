/**
 * What you can do with a local model from anywhere: the model info dialog, favorites, Explorer,
 * File Info and its Civitai page, a main model's generation settings, Move to trash, and the
 * right-click menu built from them (`useModelMenu`), shared by Models → Local and the Generate
 * pickers.
 */
import { api } from "@client/lib/api";
import { useGoToView } from "@client/lib/hooks";
import { useModelMarks, useSetModelFavorite } from "@client/lib/queries";
import { type MenuEntry, toast } from "@client/ui";
import { comfyNameOf, type LocalModel, MAIN_MODEL_KINDS, modelKey } from "@shared/models";
import { create } from "zustand";
import { useFileInfoTarget } from "../fileinfo/state";
import { applyModelSettings } from "../generate/applySettings";
import { useCivitaiOpener } from "./civitai/open";
import { askRemove } from "./RemoveModelDialog";

/** Which model the info dialog shows (ModelInfoDialog, mounted in Shell). */
export const useModelInfo = create<{ id: string | null }>(() => ({ id: null }));

/** Open the model info dialog for a local model (its id: "loras/style/foo.safetensors"). */
export function openModelInfo(id: string): void {
  useModelInfo.setState({ id });
}

export function useModelActions() {
  const go = useGoToView();
  const opener = useCivitaiOpener();
  const setTarget = useFileInfoTarget((s) => s.set);
  const setFavorite = useSetModelFavorite();
  return {
    reveal: (m: LocalModel) =>
      void api.revealModel(m.id).catch((e: Error) => toast(e.message, "error")),
    fileInfo: (m: LocalModel) => {
      setTarget({ type: "model", id: m.id, name: m.name });
      go("file-info");
    },
    /** Its Civitai page leaves the app (no key Civitai accepted): the menu shows that. */
    civitaiLeaves: !opener.inApp,
    civitai: (m: LocalModel) => {
      if (!m.civitai) return;
      opener.model({ modelId: m.civitai.modelId, versionId: m.civitai.versionId, name: m.name });
    },
    favorite: (m: LocalModel, favorite: boolean) =>
      setFavorite.mutate({ kind: m.kind, name: comfyNameOf(m), favorite }),
    /** Put the model and its generation settings into Generate's workflow, then show it. */
    applySettings: (m: LocalModel) => void applyModelSettings(m).then((ok) => ok && go("generate")),
  };
}

/**
 * The right-click menu of a local model. `first` goes on top (the picker's "Use"), `file`
 * before Show in Explorer (Models → Local's Rename and Move).
 */
export function useModelMenu() {
  const actions = useModelActions();
  const favorites = useModelMarks().data?.favorites;
  return (m: LocalModel, extra: { first?: MenuEntry[]; file?: MenuEntry[] } = {}): MenuEntry[] => {
    const favorite = favorites?.includes(modelKey(m.kind, comfyNameOf(m))) ?? false;
    return [
      ...(extra.first ?? []),
      { id: "info", label: "Model info…", icon: "info", onSelect: () => openModelInfo(m.id) },
      ...(MAIN_MODEL_KINDS.includes(m.kind)
        ? [
            // Without any yet, the entry leads to where they're set.
            m.generation
              ? ({
                  id: "generation",
                  label: "Use generation settings",
                  icon: "generate",
                  onSelect: () => actions.applySettings(m),
                } satisfies MenuEntry)
              : ({
                  id: "generation",
                  label: "Set generation settings…",
                  icon: "generate",
                  onSelect: () => openModelInfo(m.id),
                } satisfies MenuEntry),
          ]
        : []),
      {
        id: "favorite",
        label: favorite ? "Remove from favorites" : "Add to favorites",
        icon: "heart",
        onSelect: () => actions.favorite(m, !favorite),
      },
      { type: "separator", id: "s1" },
      ...(extra.file ?? []),
      {
        id: "reveal",
        label: "Show in Explorer",
        icon: "folder-open",
        onSelect: () => actions.reveal(m),
      },
      {
        id: "file-info",
        label: "File info",
        icon: "file-info",
        onSelect: () => actions.fileInfo(m),
      },
      ...(m.civitai
        ? [
            {
              id: "civitai",
              label: "Open on Civitai",
              icon: actions.civitaiLeaves ? "external" : "globe",
              onSelect: () => actions.civitai(m),
            } satisfies MenuEntry,
          ]
        : []),
      { type: "separator", id: "s2" },
      {
        id: "copy",
        label: "Copy name",
        icon: "copy",
        onSelect: () =>
          void navigator.clipboard
            ?.writeText(comfyNameOf(m))
            .then(() => toast(`Copied "${comfyNameOf(m)}"`, "success")),
      },
      { type: "separator", id: "s3" },
      {
        id: "remove",
        label: "Move to trash…",
        icon: "trash",
        tone: "danger",
        onSelect: () => askRemove({ type: "model", model: m }),
      },
    ];
  };
}
