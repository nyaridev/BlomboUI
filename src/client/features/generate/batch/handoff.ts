/**
 * A batch set up from elsewhere (ADR-0023 M7): the Training tab's Auto caption and Dataset prep
 * open a built-in batch preset on Generate (installed first when the profile hasn't got it) with
 * a dataset's folder as the images and where results go. BatchView takes the hand-off once it
 * shows that workflow, whether it was already open or not; the user still presses Run batch.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { toast } from "@client/ui";
import { create } from "zustand";
import { openWorkflow } from "../applySettings";

export interface BatchHandoff {
  workflowId: string;
  folder: string;
  output: string;
}

export const useBatchHandoff = create<{ pending: BatchHandoff | null }>(() => ({ pending: null }));

/** Open a built-in batch preset on a folder; false when it couldn't (the toast says why). */
export async function openBatch(
  presetId: string,
  folder: string,
  output: string,
): Promise<boolean> {
  const profileId = useSession.getState().profileId;
  if (!profileId) return false;
  try {
    const list = await queryClient.fetchQuery({
      queryKey: qk.workflows(profileId),
      queryFn: api.workflows,
    });
    let id = list.find((w) => w.preset?.id === presetId)?.id;
    if (!id) {
      const installed = await api.installPreset(presetId);
      id = installed.id;
      await queryClient.invalidateQueries({ queryKey: qk.workflows(profileId) });
      toast(`Added the "${installed.name}" workflow to this profile.`, "success");
    }
    const m = await openWorkflow(profileId, id);
    if (!m) return false;
    useBatchHandoff.setState({ pending: { workflowId: m.id, folder, output } });
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
}
