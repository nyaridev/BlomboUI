/**
 * Settings → ComfyUI: which ComfyUI this profile uses (a managed slot, your own ComfyUI folder
 * that Blombo starts, or the address of one you run), the
 * installed slots, and installing a slot with a progress view (the owner's choice over console
 * prompts). Progress comes from the server over the live bus, so it survives a page reload.
 * The bridge row says whether blombo-bridge (Edit in ComfyUI, ADR-0009) is loaded, and installs
 * it into a ComfyUI you run yourself. Speed picks the attention a ComfyUI Blombo starts uses
 * (`profile.launch`; saving restarts it) and installs SageAttention like a custom node pack.
 * PyTorch shows the slot's CUDA build and switches it to the other one; the switch is a run of
 * the custom node installer (`NodeInstallState.build`), so its progress comes from there.
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { followTopic, useLive } from "@client/lib/live";
import {
  queryClient,
  useBridgeStatus,
  useComfySlots,
  useComfySpeed,
  useNodeInstall,
  useUpdateProfile,
} from "@client/lib/queries";
import {
  Badge,
  Button,
  Field,
  Panel,
  Segmented,
  Select,
  Spinner,
  Switch,
  TextField,
  toast,
} from "@client/ui";
import type { BridgeStatus } from "@shared/bridge";
import {
  INSTALL_STEP_LABELS,
  type InstallState,
  type NodeInstallState,
  releaseTag,
  slotForRelease,
  TORCH_BUILD_LABELS,
  TORCH_BUILDS,
  type TorchBuild,
  torchBuildOf,
} from "@shared/install";
import type { Profile } from "@shared/profile";
import {
  ATTENTION_LABELS,
  ATTENTION_MODULES,
  ATTENTIONS,
  type Attention,
  type ComfyLaunch,
  SAGE_PACK,
  VRAM_HEADROOMS,
} from "@shared/speed";
import { useEffect, useState } from "react";
import { NodesNotice } from "../generate/blocks/stages/NodesNotice";
import { FolderField } from "../profiles/FolderField";
import { OwnComfyNotice } from "../profiles/OwnComfyNotice";
import { StartupFlags } from "../profiles/StartupFlags";
import { InstallProgress } from "./InstallProgress";

type ComfyMode = Profile["comfy"]["mode"];

export function ComfyPage({ profile }: { profile: Profile | undefined }) {
  useEffect(() => followTopic("install"), []);
  const slots = useComfySlots();
  const live = useLive((s) => s.install);
  const install = live ?? slots.data?.install ?? null;
  const update = useUpdateProfile();
  const status = useLive((s) => s.comfy);

  const [mode, setMode] = useState<ComfyMode>(profile?.comfy.mode ?? "managed");
  const [slot, setSlot] = useState(
    profile?.comfy.mode === "managed" ? profile.comfy.slot : "latest",
  );
  const [dir, setDir] = useState(profile?.comfy.mode === "local" ? profile.comfy.dir : "");
  const [url, setUrl] = useState(
    profile?.comfy.mode === "external" ? profile.comfy.url : "http://127.0.0.1:8188",
  );
  useEffect(() => {
    if (!profile) return;
    const c = profile.comfy;
    setMode(c.mode);
    if (c.mode === "managed") setSlot(c.slot);
    else if (c.mode === "local") setDir(c.dir);
    else setUrl(c.url);
  }, [profile]);

  const installed = slots.data?.slots ?? [];
  const next: Profile["comfy"] =
    mode === "managed"
      ? { mode, slot }
      : mode === "local"
        ? { mode, dir: dir.trim() }
        : { mode, url: url.trim() };
  const dirty = profile && JSON.stringify(next) !== JSON.stringify(profile.comfy);
  const save = () => {
    if (!profile) return;
    update.mutate(
      { id: profile.id, body: { comfy: next } },
      {
        onSuccess: () => toast("ComfyUI choice saved", "success"),
        onError: (e) => toast(e.message, "error"),
      },
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <Field label="This profile uses" layout="left">
        <div className="flex flex-col gap-3">
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: "managed", label: "Managed install", icon: "workflow" },
              { value: "local", label: "My own ComfyUI", icon: "folder" },
              { value: "external", label: "Address", icon: "link" },
            ]}
          />
          {mode === "managed" ? (
            <div className="flex items-center gap-2">
              <Select
                value={slot}
                onChange={setSlot}
                className="w-56"
                options={[...new Set([...installed, slot])].map((s) => ({
                  value: s,
                  label: s,
                  hint: installed.includes(s) ? "installed" : "not installed",
                }))}
              />
              <span className="text-xs text-fg-3">
                Slots live in runtime/comfyui/&lt;slot&gt;/.
              </span>
            </div>
          ) : mode === "local" ? (
            <div className="flex max-w-[560px] flex-col gap-3">
              <FolderField
                value={dir}
                onChange={setDir}
                pickTitle="Choose your ComfyUI folder"
                placeholder="C:\ComfyUI_windows_portable"
                checkComfy
              />
              <OwnComfyNotice />
            </div>
          ) : (
            <TextField
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              mono
              icon="globe"
              className="w-80"
            />
          )}
          {dirty ? (
            <div>
              <Button
                variant="primary"
                loading={update.isPending}
                disabled={mode === "local" && !dir.trim()}
                onClick={save}
              >
                Use this ComfyUI
              </Button>
            </div>
          ) : status ? (
            <span className="text-xs text-fg-3">
              Now:{" "}
              {status.state === "running"
                ? `running ${status.version ?? ""} at ${status.url}`
                : (status.message ?? status.state)}
            </span>
          ) : null}
        </div>
      </Field>

      {profile && profile.comfy.mode !== "external" ? (
        <Field
          label="Speed"
          layout="left"
          hint="How this ComfyUI computes attention, the slowest part of a video. Changing it restarts ComfyUI."
        >
          <SpeedRow profile={profile} />
        </Field>
      ) : null}

      {profile ? (
        <Field
          label="Free VRAM"
          layout="left"
          hint={
            profile.comfy.mode === "external"
              ? "Blombo doesn't start this ComfyUI, so it can't pass this. If runs get slower when the prompt or size changes, start it with --vram-headroom 1 (ComfyUI 0.25 or newer) or --reserve-vram 1 (older than 0.16)."
              : "How much VRAM ComfyUI keeps free, other apps counted. Too little, and runs with a new prompt or size get up to twice as slow. Changing it restarts ComfyUI."
          }
        >
          {profile.comfy.mode === "external" ? null : <HeadroomRow profile={profile} />}
        </Field>
      ) : null}

      {profile && profile.comfy.mode !== "external" ? (
        <Field label="Startup flags" layout="left" hint="Changing them restarts ComfyUI.">
          <FlagsRow profile={profile} />
        </Field>
      ) : null}

      {profile?.comfy.mode === "managed" && installed.includes(profile.comfy.slot) ? (
        <Field
          label="PyTorch"
          layout="left"
          hint="CUDA 13.0 runs quantized models (NVFP4, INT8, SVDQuant) fast and needs NVIDIA driver 580 or newer. Switching downloads PyTorch again and restarts ComfyUI."
        >
          <TorchRow
            slot={profile.comfy.slot}
            version={slots.data?.torch[profile.comfy.slot] ?? null}
          />
        </Field>
      ) : null}

      <Field
        label="Blombo bridge"
        layout="left"
        hint="A small ComfyUI extension for Edit in ComfyUI: it opens a workflow there and adds Save to Blombo and Send to Blombo."
      >
        <BridgeRow profile={profile} />
      </Field>

      <Field
        label="Install ComfyUI"
        layout="left"
        hint="Downloads ComfyUI, a private Python and PyTorch into a new slot. Plan on about 6 GB of disk and a few minutes."
      >
        <Installer installed={installed} state={install} />
      </Field>
    </div>
  );
}

const ATTENTION_HINTS: Record<Attention, string> = {
  default: "Works everywhere",
  kitchen: "ComfyUI's own kernels",
  sage: "Fastest on RTX cards",
  flash: "Needs flash-attn in the slot",
};

/** Attention and Comfy Kitchen's Triton kernels; SageAttention installs here when it's missing. */
function SpeedRow({ profile }: { profile: Profile }) {
  const speed = useComfySpeed();
  const update = useUpdateProfile();
  const modules = speed.data?.modules ?? {};
  const has = (a: Attention) => {
    const m = ATTENTION_MODULES[a];
    return m === null || modules[m] === true;
  };
  const save = (launch: ComfyLaunch) =>
    update.mutate(
      { id: profile.id, body: { launch } },
      {
        onSuccess: () => toast("Saved. ComfyUI restarts with it.", "success"),
        onError: (e) => toast(e.message, "error"),
      },
    );
  const launch = profile.launch;
  return (
    <div className="flex max-w-[560px] flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={launch.attention}
          onChange={(attention) => save({ ...launch, attention })}
          className="w-64"
          aria-label="Attention"
          disabled={update.isPending || speed.isLoading}
          options={ATTENTIONS.map((a) => ({
            value: a,
            label: ATTENTION_LABELS[a],
            hint: has(a) ? ATTENTION_HINTS[a] : "Not installed",
            disabled: !has(a) && a !== launch.attention,
          }))}
        />
        <label className="flex items-center gap-2 text-xs text-fg-2">
          <Switch
            checked={launch.triton}
            onCheckedChange={(triton) => save({ ...launch, triton })}
            disabled={update.isPending || (!modules.triton && !launch.triton)}
            label="Triton kernels"
          />
          Triton kernels
        </label>
        {speed.isLoading ? <Spinner size={14} /> : null}
      </div>
      {!has(launch.attention) && speed.data ? (
        <span className="flex items-center gap-1.5 text-xs text-orange-ink">
          <Icon name="info" size={13} className="shrink-0" />
          {ATTENTION_LABELS[launch.attention]} isn't installed here, so ComfyUI may not start. Pick
          another one, or install it below.
        </span>
      ) : null}
      {speed.data?.managed && !has("sage") ? (
        <NodesNotice
          problem={{
            code: "missing_nodes",
            message:
              "SageAttention isn't in this ComfyUI. Install adds it and Triton (about 70 MB) and restarts ComfyUI.",
            packs: [SAGE_PACK],
          }}
        />
      ) : null}
    </div>
  );
}

/** The profile's startup flags, saved as they change. */
function FlagsRow({ profile }: { profile: Profile }) {
  const update = useUpdateProfile();
  const speed = useComfySpeed();
  return (
    <StartupFlags
      launch={profile.launch}
      known={speed.data?.flags}
      vram={speed.data?.vram ?? undefined}
      disabled={update.isPending}
      onChange={(launch) =>
        update.mutate(
          { id: profile.id, body: { launch } },
          {
            onSuccess: () => toast("Saved. ComfyUI restarts with it.", "success"),
            onError: (e) => toast(e.message, "error"),
          },
        )
      }
    />
  );
}

/** How much VRAM ComfyUI's dynamic VRAM keeps free (`--vram-headroom`). */
function HeadroomRow({ profile }: { profile: Profile }) {
  const update = useUpdateProfile();
  const speed = useComfySpeed();
  return (
    <div className="flex max-w-[560px] flex-col gap-3">
      <Select
        value={String(profile.launch.vramHeadroom)}
        onChange={(v) =>
          update.mutate(
            { id: profile.id, body: { launch: { ...profile.launch, vramHeadroom: Number(v) } } },
            {
              onSuccess: () => toast("Saved. ComfyUI restarts with it.", "success"),
              onError: (e) => toast(e.message, "error"),
            },
          )
        }
        className="w-64"
        aria-label="Free VRAM"
        disabled={update.isPending}
        options={VRAM_HEADROOMS.map((gb) => ({
          value: String(gb),
          label: gb ? `${gb} GB` : "ComfyUI's own",
          hint: gb === 1 ? "Default" : gb ? undefined : "A few hundred MB",
        }))}
      />
      {speed.data?.vram === "none" ? (
        <span className="flex items-center gap-1.5 text-xs text-orange-ink">
          <Icon name="info" size={13} className="shrink-0" />
          This ComfyUI has no flag for it (dynamic VRAM from 0.16 to 0.24 ignores --reserve-vram).
          Update it to 0.25 or newer to keep VRAM free.
        </span>
      ) : null}
    </div>
  );
}

/** The slot's PyTorch build, and Switch to the other one. */
function TorchRow({ slot, version }: { slot: string; version: string | null }) {
  const initial = useNodeInstall();
  const live = useLive((s) => s.nodeInstall);
  const install = live ?? initial.data ?? null;
  const [starting, setStarting] = useState(false);
  const current = torchBuildOf(version);
  const cpu = version?.endsWith("+cpu") ?? false;
  const run = install?.build && install.slot === slot && install.state !== "idle" ? install : null;

  const start = async (build: TorchBuild) => {
    setStarting(true);
    try {
      useLive.setState({ nodeInstall: await api.switchTorch(build) });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="flex max-w-[560px] flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{current ? TORCH_BUILD_LABELS[current] : cpu ? "CPU" : "Unknown"}</Badge>
        {version ? <span className="font-mono text-2xs text-fg-3">{version}</span> : null}
        {cpu
          ? null
          : TORCH_BUILDS.filter((b) => b !== current).map((b) => (
              <Button
                key={b}
                size="sm"
                icon="refresh"
                loading={starting}
                disabled={install?.state === "running"}
                onClick={() => void start(b)}
              >
                Switch to {TORCH_BUILD_LABELS[b]}
              </Button>
            ))}
      </div>
      {run ? <TorchProgress install={run} /> : null}
    </div>
  );
}

function TorchProgress({ install }: { install: NodeInstallState }) {
  const label = install.build ? TORCH_BUILD_LABELS[install.build] : "";
  return (
    <InstallProgress
      state={install.state}
      title={
        install.state === "running"
          ? `Switching "${install.slot}" to PyTorch for ${label}`
          : install.state === "done"
            ? `"${install.slot}" has PyTorch for ${label}`
            : install.state === "error"
              ? "The switch stopped with a problem"
              : "The switch was stopped"
      }
      subtitle={install.note ?? undefined}
      error={install.error}
      steps={install.steps}
      log={install.log}
      onStop={api.cancelNodeInstall}
    />
  );
}

const BRIDGE_BADGE: Record<
  BridgeStatus["state"],
  { tone: "success" | "warning" | "neutral"; icon: IconName; label: string }
> = {
  loaded: { tone: "success", icon: "check-circle", label: "Loaded" },
  outdated: { tone: "warning", icon: "refresh", label: "Out of date" },
  missing: { tone: "warning", icon: "info", label: "Not loaded" },
  unknown: { tone: "neutral", icon: "info", label: "ComfyUI is off" },
};

/** Whether ComfyUI has the bridge, and how to get it there. */
function BridgeRow({ profile }: { profile: Profile | undefined }) {
  const status = useBridgeStatus();
  const comfy = useLive((s) => s.comfy);
  const [installing, setInstalling] = useState(false);
  const external = profile?.comfy.mode === "external";
  const s = status.data;
  const badge = s ? BRIDGE_BADGE[s.state] : null;

  const install = async () => {
    const picked = await api.pickFolder("Pick your ComfyUI folder (the one with main.py)");
    if (!picked.path) return;
    setInstalling(true);
    try {
      const res = await api.installBridge(picked.path);
      toast(
        res.result === "current"
          ? `The bridge in ${res.path} is already current. Restart ComfyUI if it isn't loaded.`
          : `Bridge ${res.result} in ${res.path}. Restart ComfyUI to load it.`,
        "success",
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2">
        {badge ? (
          <Badge tone={badge.tone}>
            <Icon name={badge.icon} size={11} />
            {badge.label}
          </Badge>
        ) : (
          <Spinner size={14} />
        )}
        {s?.version ? <span className="font-mono text-2xs text-fg-3">v{s.version}</span> : null}
        <Button
          size="sm"
          variant="ghost"
          icon="refresh"
          onClick={() => void queryClient.invalidateQueries({ queryKey: ["bridge-status"] })}
        >
          Check again
        </Button>
      </div>
      <p className="max-w-[560px] text-xs text-fg-3">
        {s && s.state !== "loaded"
          ? s.message
          : external
            ? "Blombo doesn't change a ComfyUI it doesn't run, so install the bridge into yours once (and again after Blombo updates it)."
            : "Blombo adds the bridge to this ComfyUI and keeps it current every time it starts."}
      </p>
      {external ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button icon="download" loading={installing} onClick={() => void install()}>
            Install bridge…
          </Button>
          <span className="text-2xs text-fg-3">
            Copies a small folder into your ComfyUI's custom_nodes. Restart ComfyUI afterwards.
          </span>
        </div>
      ) : s && (s.state === "missing" || s.state === "outdated") && comfy?.state === "running" ? (
        <div>
          <Button icon="refresh" onClick={() => void api.comfyRestart().catch(() => undefined)}>
            Restart ComfyUI
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Installer({ installed, state }: { installed: string[]; state: InstallState | null }) {
  const [version, setVersion] = useState("latest");
  // Empty: the server names the slot after the release it installs ("latest" → "0.43.0").
  const [slot, setSlot] = useState("");
  const [torch, setTorch] = useState<"auto" | TorchBuild | "cpu">("auto");
  const [starting, setStarting] = useState(false);
  const running = state?.state === "running";
  const tag = releaseTag(version);
  const named = slot.trim() || (tag === "latest" ? "" : slotForRelease(tag));
  const slotTaken = named !== "" && installed.includes(named);

  const start = async () => {
    setStarting(true);
    try {
      const s = await api.installComfy({
        slot: slot.trim(),
        torch: torch === "cpu" ? "cpu" : "cuda",
        build: torch === "cpu" ? "auto" : torch,
        version: tag,
      });
      useLive.setState({ install: s });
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
          <div className="grid grid-cols-3 gap-3 max-lg:grid-cols-1">
            <Field label="ComfyUI version" hint="latest, or a release like 0.43.0">
              {(id) => (
                <TextField
                  id={id}
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  mono
                  placeholder="latest"
                />
              )}
            </Field>
            <Field
              label="Slot name"
              hint={slot.trim() ? undefined : "Empty: named after the version"}
              error={slotTaken ? `"${named}" is already installed` : undefined}
            >
              {(id) => (
                <TextField
                  id={id}
                  value={slot}
                  onChange={(e) => setSlot(e.target.value)}
                  mono
                  placeholder={named || "0.43.0"}
                  invalid={slotTaken}
                />
              )}
            </Field>
            <Field label="PyTorch for">
              <Select
                value={torch}
                onChange={setTorch}
                options={[
                  { value: "auto", label: "NVIDIA GPU", hint: "CUDA 13.0 or 12.8" },
                  { value: "cu130", label: "NVIDIA GPU, CUDA 13.0", hint: "driver 580+" },
                  { value: "cu128", label: "NVIDIA GPU, CUDA 12.8", hint: "older drivers" },
                  { value: "cpu", label: "CPU only", hint: "slow" },
                ]}
              />
            </Field>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              icon="download"
              loading={starting}
              disabled={slotTaken}
              onClick={() => void start()}
            >
              {state?.state === "error" || state?.state === "cancelled"
                ? "Install again"
                : "Install"}
            </Button>
            <span className="text-xs text-fg-3">
              Steps that already finished are skipped, so an interrupted install picks up where it
              stopped.
            </span>
          </div>
        </Panel>
      ) : null}
      {state && state.state !== "idle" ? <Progress state={state} /> : null}
    </div>
  );
}

function Progress({ state }: { state: InstallState }) {
  const running = state.state === "running";
  return (
    <InstallProgress
      state={state.state}
      title={
        running
          ? `Installing ComfyUI into "${state.slot}"`
          : state.state === "done"
            ? `ComfyUI ${state.version ?? ""} is installed in "${state.slot}"`
            : state.state === "error"
              ? "The install stopped with a problem"
              : "The install was stopped"
      }
      subtitle={
        state.build
          ? `PyTorch for ${TORCH_BUILD_LABELS[state.build]}`
          : state.torch
            ? `PyTorch for ${state.torch === "cuda" ? "NVIDIA GPUs" : "CPU"}`
            : undefined
      }
      error={state.error}
      steps={state.steps.map((s) => ({ ...s, label: INSTALL_STEP_LABELS[s.id] }))}
      log={state.log}
      onStop={api.cancelInstall}
    />
  );
}
