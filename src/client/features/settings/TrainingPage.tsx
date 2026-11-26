/**
 * Settings → Training (ADR-0023): the LoRA trainer, ai-toolkit. BlomboUI is pinned to one
 * version (a commit) and installs it into runtime/trainers/ai-toolkit/<version>-<commit>/ with
 * a progress view, like a ComfyUI slot. Progress comes over the live bus, so it survives a
 * reload. A new version installs beside the old ones; removing old ones is up to you. Also the
 * profile's Hugging Face key, which reaches the trainer as HF_TOKEN (ADR-0023 §5).
 */
import { api } from "@client/lib/api";
import { followTopic, useLive } from "@client/lib/live";
import { qk, useHuggingFaceAccount, useTrainer } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, Field, Panel, PropertyList, Select, toast } from "@client/ui";
import {
  type CudaBuild,
  TRAINER_INSTALL_STEP_LABELS,
  type TrainerInstall,
  type TrainerInstallState,
} from "@shared/training";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiKeyAccount } from "./ApiKeyAccount";
import { PageHeader } from "./common";
import { InstallProgress } from "./InstallProgress";

type BuildChoice = "auto" | CudaBuild;

export function TrainingPage() {
  useEffect(() => followTopic("install"), []);
  const trainer = useTrainer();
  const live = useLive((s) => s.trainerInstall);
  const install = live ?? trainer.data?.install ?? null;
  const pin = trainer.data?.pin;
  const installs = trainer.data?.installs ?? [];
  const current = installs.find((i) => i.current && i.info) ?? null;
  const others = installs.filter((i) => !i.current);
  const running = install?.state === "running";

  return (
    <>
      <PageHeader title="Training" />
      <div className="flex flex-col gap-8">
        <Field
          label="Trainer"
          layout="left"
          hint="ai-toolkit trains the LoRAs. Blombo installs the version it was checked with, so an update to ai-toolkit can't break training."
        >
          {current?.info ? (
            <Panel className="p-4">
              <PropertyList
                items={[
                  { label: "ai-toolkit", value: current.info.version },
                  {
                    label: "Commit",
                    value: current.info.commit.slice(0, 7),
                    copy: current.info.commit,
                  },
                  { label: "PyTorch", value: current.info.torch ?? "unknown" },
                  {
                    label: "CUDA build",
                    value: current.info.build === "cu130" ? "CUDA 13.0" : "CUDA 12.6",
                  },
                  {
                    label: "Installed",
                    value: new Date(current.info.installedAt).toLocaleString(),
                  },
                ]}
              />
            </Panel>
          ) : (
            <span className="text-sm text-fg-3">
              {trainer.isLoading
                ? "Checking…"
                : pin
                  ? `Not installed. Install ai-toolkit ${pin.version} below to train LoRAs.`
                  : "Couldn't check the trainer."}
            </span>
          )}
        </Field>

        {!current ||
        running ||
        (install && install.state !== "idle" && install.state !== "done") ? (
          <Field
            label="Install ai-toolkit"
            layout="left"
            hint="Downloads ai-toolkit, a private Python and PyTorch for your NVIDIA GPU. Plan on about 10 GB of disk and a few minutes."
          >
            <Installer
              version={pin?.version ?? ""}
              state={install}
              hasUnfinished={installs.some((i) => i.current && !i.info)}
            />
          </Field>
        ) : null}

        {others.length ? (
          <Field
            label="Other versions"
            layout="left"
            hint="Installs of versions Blombo no longer uses. Jobs don't run on them; remove the folders when you don't need them."
          >
            <OtherInstalls installs={others} />
          </Field>
        ) : null}

        <Field
          label="Hugging Face"
          layout="left"
          hint="A base model from Hugging Face downloads on its job's first start, into the trainer's cache. Gated models need your key, from an account that accepted their terms."
        >
          <Panel className="p-4">
            <HuggingFaceKey />
          </Panel>
        </Field>
      </div>
    </>
  );
}

function HuggingFaceKey() {
  const account = useHuggingFaceAccount();
  const qc = useQueryClient();
  const profileId = useSession((s) => s.profileId);
  return (
    <ApiKeyAccount
      title="Hugging Face account"
      icon="lock"
      account={account.data}
      idle="Open models download without a key. Gated ones need one."
      label="Hugging Face key"
      help={
        <>
          Create a Read token on{" "}
          <a
            href="https://huggingface.co/settings/tokens"
            target="_blank"
            rel="noreferrer noopener"
            className="text-accent-ink hover:underline"
          >
            huggingface.co → Settings → Access Tokens
          </a>
          . It stays on this computer, in this profile's folder, and goes only to the trainer.
        </>
      }
      save={api.setHuggingFaceKey}
      remove={api.removeHuggingFaceKey}
      onChange={(next) => qc.setQueryData(qk.huggingFaceAccount(profileId), next)}
    />
  );
}

function Installer({
  version,
  state,
  hasUnfinished,
}: {
  version: string;
  state: TrainerInstallState | null;
  hasUnfinished: boolean;
}) {
  const [build, setBuild] = useState<BuildChoice>("auto");
  const [starting, setStarting] = useState(false);
  const running = state?.state === "running";

  const start = async () => {
    setStarting(true);
    try {
      useLive.setState({ trainerInstall: await api.installTrainer({ build }) });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {!running ? (
        <Panel className="flex flex-col gap-4 p-4">
          <Field label="PyTorch build" hint="Automatic asks your NVIDIA driver which one it runs">
            <Select<BuildChoice>
              value={build}
              onChange={setBuild}
              options={[
                { value: "auto", label: "Automatic", hint: "recommended" },
                { value: "cu130", label: "CUDA 13.0", hint: "RTX 50 cards need this" },
                { value: "cu126", label: "CUDA 12.6", hint: "older drivers" },
              ]}
            />
          </Field>
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              icon="download"
              loading={starting}
              onClick={() => void start()}
            >
              {hasUnfinished || state?.state === "error" || state?.state === "cancelled"
                ? "Install again"
                : `Install ai-toolkit ${version}`}
            </Button>
            <span className="text-xs text-fg-3">
              Steps that already finished are skipped, so an interrupted install picks up where it
              stopped.
            </span>
          </div>
        </Panel>
      ) : null}
      {state && state.state !== "idle" ? (
        <InstallProgress
          state={state.state}
          title={
            running
              ? `Installing ai-toolkit into "${state.folder}"`
              : state.state === "done"
                ? `ai-toolkit is installed in "${state.folder}"`
                : state.state === "error"
                  ? "The install stopped with a problem"
                  : "The install was stopped"
          }
          subtitle={
            state.build
              ? `PyTorch for ${state.build === "cu130" ? "CUDA 13.0" : "CUDA 12.6"}`
              : undefined
          }
          error={state.error}
          steps={state.steps.map((s) => ({ ...s, label: TRAINER_INSTALL_STEP_LABELS[s.id] }))}
          log={state.log}
          onStop={api.cancelTrainerInstall}
        />
      ) : null}
    </div>
  );
}

function OtherInstalls({ installs }: { installs: TrainerInstall[] }) {
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1">
        {installs.map((i) => (
          <li key={i.folder} className="flex items-center gap-2 text-sm">
            <span className="font-mono text-fg-2">{i.folder}</span>
            <span className="text-xs text-fg-3">
              {i.info ? `PyTorch ${i.info.torch ?? "?"}` : "unfinished"}
            </span>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="ghost"
        icon="folder-open"
        className="self-start"
        onClick={() => void api.revealTrainer().catch((e: Error) => toast(e.message, "error"))}
      >
        Open folder
      </Button>
    </div>
  );
}
