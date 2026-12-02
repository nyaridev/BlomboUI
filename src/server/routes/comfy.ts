import path from "node:path";
import { Hono } from "hono";
import {
  CheckComfyFolderBody,
  ComfyFileRef,
  type ComfyFolderCheck,
  type ComfyModelList,
  FreeMemoryBody,
  type SamplerLists,
} from "../../shared/comfy.ts";
import { MODEL_KINDS, type ModelKind } from "../../shared/constants.ts";
import {
  InstallBody,
  NodeInstallBody,
  type SlotsResponse,
  TorchSwitchBody,
} from "../../shared/install.ts";
import { nodeInputs } from "../../shared/workflow/graph.ts";
import { HttpError, readJson } from "../lib/http.ts";
import type { ComfyInstaller } from "../services/comfy/installer.ts";
import type { NodePackInstaller } from "../services/comfy/nodepacks.ts";
import { findLocal, listSlots, slotsRoot, slotTorchVersion } from "../services/comfy/slots.ts";
import type { ComfySupervisor } from "../services/comfy/supervisor.ts";
import { KSAMPLER } from "../services/workflows/nodes.ts";

function requireApi(supervisor: ComfySupervisor) {
  const api = supervisor.api;
  if (!api)
    throw new HttpError(
      409,
      "ComfyUI isn't running. Start it from the status menu in the header.",
      "comfy_down",
    );
  return api;
}

export function comfyRoutes(
  supervisor: ComfySupervisor,
  installer: ComfyInstaller,
  nodePacks: NodePackInstaller,
  runtimeDir: string,
) {
  const r = new Hono();

  /** Installed managed slots, each one's PyTorch, and the installer's state. */
  r.get("/slots", async (c) => {
    const slots = await listSlots(runtimeDir);
    const torch: SlotsResponse["torch"] = {};
    for (const slot of slots)
      torch[slot] = await slotTorchVersion(path.join(slotsRoot(runtimeDir), slot, "blombo"));
    const body: SlotsResponse = { slots, torch, install: installer.state() };
    return c.json(body);
  });

  /** Reinstall the profile's managed slot's PyTorch for another CUDA build (`nodes` progress). */
  r.post("/torch", async (c) => {
    const body = await readJson(c, TorchSwitchBody);
    await nodePacks.switchTorch(body.build);
    return c.json(nodePacks.state(), 202);
  });

  /** Check a folder the user picked for their own ComfyUI (read-only). */
  r.post("/check-folder", async (c) => {
    const { path } = await readJson(c, CheckComfyFolderBody);
    const lookup = await findLocal(runtimeDir, path);
    const body: ComfyFolderCheck = lookup.ok
      ? { ok: true, comfyDir: lookup.layout.comfyDir, python: lookup.layout.python }
      : { ok: false, reason: lookup.reason };
    return c.json(body);
  });

  r.post("/install", async (c) => {
    const body = await readJson(c, InstallBody);
    await installer.start(body);
    return c.json(installer.state(), 202);
  });

  r.post("/install/cancel", (c) => {
    installer.cancel();
    return c.json(installer.state());
  });

  /** Custom node packs for stages, into the profile's managed slot. */
  r.get("/nodes", (c) => c.json(nodePacks.state()));

  r.post("/nodes/install", async (c) => {
    const body = await readJson(c, NodeInstallBody);
    await nodePacks.start(body.packs);
    return c.json(nodePacks.state(), 202);
  });

  r.post("/nodes/cancel", (c) => {
    nodePacks.cancel();
    return c.json(nodePacks.state());
  });

  r.get("/", (c) => c.json(supervisor.status()));
  r.post("/start", async (c) => c.json(await supervisor.start()));
  r.post("/stop", async (c) => {
    if (supervisor.status().mode === "external")
      throw new HttpError(
        400,
        "Blombo can't stop a ComfyUI it didn't start. Stop it where it runs.",
        "external",
      );
    return c.json(await supervisor.stop());
  });
  r.post("/restart", async (c) => c.json(await supervisor.restart()));
  r.get("/logs", (c) => c.json({ lines: supervisor.logs() }));
  /** Which attention modules the ComfyUI Blombo starts can import (Settings → ComfyUI). */
  r.get("/speed", async (c) => c.json(await supervisor.speedInfo()));

  r.post("/free", async (c) => {
    const body = await readJson(c, FreeMemoryBody);
    await requireApi(supervisor).free(body.unloadModels, body.freeMemory);
    return c.json({ ok: true });
  });

  /** Forget cached node and model lists (after adding models or custom nodes). */
  r.post("/refresh", (c) => {
    supervisor.refreshObjectInfo();
    return c.json({ ok: true });
  });

  r.get("/models/:kind", async (c) => {
    const kind = c.req.param("kind");
    if (!(MODEL_KINDS as readonly string[]).includes(kind))
      throw new HttpError(400, `Unknown model kind "${kind}".`, "bad_kind");
    const api = supervisor.api;
    if (!api)
      return c.json<ComfyModelList>({ kind: kind as ModelKind, names: [], available: false });
    const names = await api.request<string[]>("GET", `/models/${kind}`).catch(() => []);
    return c.json<ComfyModelList>({
      kind: kind as ModelKind,
      names: Array.isArray(names) ? names : [],
      available: true,
    });
  });

  r.get("/samplers", async (c) => {
    const info = supervisor.api ? await supervisor.objectInfo() : null;
    const inputs = info ? nodeInputs(info[KSAMPLER]) : [];
    const options = (name: string) => inputs.find((i) => i.name === name)?.options ?? [];
    return c.json<SamplerLists>({
      samplers: options("sampler_name"),
      schedulers: options("scheduler"),
      available: Boolean(info),
    });
  });

  /** ComfyUI images through Blombo, so pages never need ComfyUI's origin. */
  r.get("/view", async (c) => {
    const parsed = ComfyFileRef.safeParse({
      filename: c.req.query("filename"),
      subfolder: c.req.query("subfolder") ?? "",
      type: c.req.query("type") ?? "output",
    });
    if (!parsed.success) throw new HttpError(400, "Missing or invalid image reference.", "bad_ref");
    const ref = parsed.data;
    if (/[\\/]|\.\./.test(ref.filename) || /\.\./.test(ref.subfolder))
      throw new HttpError(400, "Invalid image path.", "bad_ref");
    const q = new URLSearchParams({
      filename: ref.filename,
      subfolder: ref.subfolder,
      type: ref.type,
    });
    const res = await requireApi(supervisor).fetchRaw(`/view?${q.toString()}`);
    if (!res.ok || !res.body)
      throw new HttpError(404, "ComfyUI doesn't have that image anymore.", "image_missing");
    return new Response(res.body, {
      headers: {
        "content-type": res.headers.get("content-type") ?? "image/png",
        "cache-control": ref.type === "output" ? "private, max-age=86400" : "no-cache",
      },
    });
  });

  return r;
}
