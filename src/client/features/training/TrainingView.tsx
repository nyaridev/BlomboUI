/**
 * The Training tab (ADR-0023), last in the header. For now it says whether the trainer
 * (ai-toolkit) is installed and sends you to Settings → Training to install it; jobs,
 * results, curves and datasets come in the next milestones.
 */
import { router } from "@client/app/router";
import { useSettingsNav } from "@client/features/settings/nav";
import { useTrainer } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, EmptyState, Spinner } from "@client/ui";

function openTrainingSettings(): void {
  const profileId = useSession.getState().profileId;
  useSettingsNav.getState().go("training");
  if (profileId)
    void router.navigate({ to: "/p/$profileId/$view", params: { profileId, view: "settings" } });
}

export function TrainingView() {
  const trainer = useTrainer();
  const installed = trainer.data?.installs.some((i) => i.current && i.info) ?? false;
  if (trainer.isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner size={20} />
      </div>
    );
  return (
    <div className="grid h-full place-items-center">
      {installed ? (
        <EmptyState
          icon="activity"
          title="No training jobs yet"
          text={`ai-toolkit ${trainer.data?.pin.version ?? ""} is installed. Creating and running jobs comes next.`}
          action={
            <Button variant="ghost" icon="settings" onClick={openTrainingSettings}>
              Training settings
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon="activity"
          title="Install the trainer to train LoRAs"
          text="Blombo trains LoRAs with ai-toolkit. Install it once from Settings → Training; it needs an NVIDIA GPU."
          action={
            <Button variant="primary" icon="download" onClick={openTrainingSettings}>
              Set up training
            </Button>
          }
        />
      )}
    </div>
  );
}
