/**
 * Move to trash for a local model or a models folder, from the pickers' and Models → Local's
 * right-click menus: asks first, then the server moves it (a model with its sidecars and
 * pictures) into the profile's trash, trash/models/. Mounted once in Shell, opened with
 * `askRemove`.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { Button, Dialog, toast } from "@client/ui";
import type { ModelKind } from "@shared/constants";
import type { LocalModel } from "@shared/models";
import { useState } from "react";
import { create } from "zustand";

export type RemoveTarget = { onRemoved?: () => void } & (
  | { type: "model"; model: LocalModel }
  /** `folder` below the kind folder; `root` the profile models folder it's in. */
  | { type: "folder"; kind: ModelKind; folder: string; root?: string; models: number }
);

const useRemoval = create<{ target: RemoveTarget | null }>(() => ({ target: null }));

export const askRemove = (target: RemoveTarget): void => useRemoval.setState({ target });

export function RemoveModelDialog() {
  const target = useRemoval((s) => s.target);
  const [busy, setBusy] = useState(false);
  const close = () => useRemoval.setState({ target: null });
  const name =
    target?.type === "model" ? target.model.file : (target?.folder.split("/").pop() ?? "");

  const remove = async (t: RemoveTarget) => {
    setBusy(true);
    try {
      if (t.type === "model") await api.removeModel(t.model.id);
      else await api.removeModelFolder(t.kind, t.folder, t.root);
      void queryClient.invalidateQueries({ queryKey: ["local-models"] });
      void queryClient.invalidateQueries({ queryKey: qk.modelsAll });
      close();
      t.onRemoved?.();
      toast(`Moved "${name}" to the profile's trash.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(o) => !o && close()}
      title={`Move "${name}" to trash?`}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="danger"
            icon="trash"
            loading={busy}
            onClick={() => target && void remove(target)}
          >
            Move to trash
          </Button>
        </>
      }
    >
      <p className="font-mono text-sm break-all text-fg-2">
        {target?.type === "model"
          ? target.model.id
          : target
            ? `${target.folder} · ${target.models} ${target.models === 1 ? "model" : "models"}`
            : null}
      </p>
      {target?.type === "model" && target.model.shared ? (
        <p className="mt-3 text-sm text-warning">
          It's shared with every profile: they lose it too.
        </p>
      ) : null}
    </Dialog>
  );
}
