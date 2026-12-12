/**
 * A fake ComfyUI for tests: the HTTP endpoints and WebSocket events Blombo uses, with no GPU.
 * Queued prompts "run" in a few milliseconds: execution_start → progress → a binary preview →
 * executed → execution_success. Import startFakeComfy() in-process, or run this file with
 * `node fake-comfy.ts --port N [--step-ms 40] [--output-directory DIR]` to stand in for a
 * managed slot's main.py. With an output directory, each run writes a small PNG there (with the
 * prompt and extra chunks, like ComfyUI's SaveImage) so the gallery can index it. With
 * `--custom-nodes DIR`, the nodes of the packs that stage packages list (in their stage.json)
 * only appear when the pack's folder is in DIR, as if ComfyUI loaded what's in custom_nodes/.
 *
 * Like ComfyUI it serves custom nodes' web folders (/extensions, /extensions/<folder>/<file>), so
 * the blombo-bridge extension can run against it: "/" is a small stand-in for ComfyUI's page
 * (fake-comfy-page/) whose /scripts/app.js has the parts of ComfyUI's `app` the bridge uses, and
 * /fake/convert turns its UI graph into an API graph with Blombo's own converter.
 * PreviewImage results are kept in memory as temp images; output nodes that return text (a
 * tagger) report some tags, so batch captioning has something to write.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { type WebSocket, WebSocketServer } from "ws";
import { ObjectInfo, UiGraph } from "../../../../shared/workflow/graph.ts";
import { GGUF_PACK, SVDQUANT_PACK } from "../../../../shared/workflow/packs.ts";
import { uiToApi } from "../../workflows/convert.ts";

export interface FakeComfy {
  url: string;
  port: number;
  /** Prompts received by POST /prompt, newest last. */
  prompts: Array<{
    prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    extra: unknown;
  }>;
  /** Images received by POST /upload/image ("subfolder/name"). */
  uploads: string[];
  /** Make the next prompt fail validation with this node error. */
  failNext: (nodeErrors: unknown) => void;
  /** Drop every WebSocket (a network hiccup); prompts keep running. */
  dropSockets: () => void;
  close: () => Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const objectInfo = fs.readFileSync(
  path.join(here, "..", "..", "workflows", "fixtures", "object_info.json"),
  "utf8",
);
const presetsDir = path.join(here, "..", "..", "..", "..", "..", "presets");
const pageDir = path.join(here, "fake-comfy-page");
/** What `/models/<kind>` lists, so the Generate pickers have something to pick and swap. */
const FAKE_MODELS: Record<string, string[]> = {
  checkpoints: ["sd15/dreamshaper_8.safetensors", "sd15/realistic_vision.safetensors"],
  loras: ["Detailer.safetensors", "noPicture_lora.safetensors", "styles/ghost_style.safetensors"],
  // The same files ControlNetLoader lists in object_info.json, as a real ComfyUI does.
  controlnet: ["controlnet-openpose-sdxl.safetensors", "control_v11p_sd15_canny.pth"],
};

/**
 * Models other profiles share (ADR-0026), as blombo-bridge adds them: the list named in the
 * bridge's blombo.json, when the slot has the bridge (`--custom-nodes`).
 */
function sharedModels(customNodesDir: string | null, kind: string): string[] {
  if (!customNodesDir) return [];
  try {
    const where = JSON.parse(
      fs.readFileSync(path.join(customNodesDir, "blombo-bridge", "blombo.json"), "utf8"),
    ) as { global?: unknown };
    if (typeof where.global !== "string") return [];
    const list = JSON.parse(fs.readFileSync(where.global, "utf8")) as {
      models?: Array<{ kind?: unknown; name?: unknown }>;
    };
    return (list.models ?? [])
      .filter((m) => m.kind === kind && typeof m.name === "string")
      .map((m) => m.name as string);
  } catch {
    return [];
  }
}

/** Node class → the custom_nodes folder of the pack that provides it (stages and batch presets). */
function packClasses(): Map<string, string> {
  const out = new Map<string, string>();
  // ComfyUI-GGUF isn't listed by a package: every Blombo slot gets it (context.ts).
  for (const cls of GGUF_PACK.nodes) out.set(cls, "ComfyUI-GGUF");
  // Nor is the Krea 2 SVDQuant pack: the workflow check offers it for an SVDQuant model.
  for (const cls of SVDQUANT_PACK.nodes) out.set(cls, "Krea-2-SVDQuant-ComfyUI");
  const files = [
    ...fs
      .readdirSync(path.join(presetsDir, "stages"))
      .map((id) => path.join(presetsDir, "stages", id, "stage.json")),
    ...fs
      .readdirSync(path.join(presetsDir, "workflows"))
      .map((id) => path.join(presetsDir, "workflows", id, "workflow.json")),
  ];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as {
      packs?: Array<{ url: string; folder?: string; nodes: string[]; pip?: string[] }>;
    };
    // A pip-only pack (a wheel the nodes need) has no folder in custom_nodes.
    for (const pack of (pkg.packs ?? []).filter((p) => !p.pip?.length))
      for (const cls of pack.nodes) out.set(cls, pack.folder ?? pack.url.split("/").pop() ?? "");
  }
  return out;
}

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".wav": "audio/wav",
};

/** The extension URLs ComfyUI's page imports: every .js in a custom node's web folder. */
function extensionList(customNodesDir: string | null): string[] {
  if (!customNodesDir || !fs.existsSync(customNodesDir)) return [];
  const out: string[] = [];
  for (const folder of fs.readdirSync(customNodesDir)) {
    const web = path.join(customNodesDir, folder, "web");
    if (!fs.existsSync(web)) continue;
    for (const f of fs.readdirSync(web))
      if (f.endsWith(".js"))
        out.push(`/extensions/${encodeURIComponent(folder)}/${encodeURIComponent(f)}`);
  }
  return out;
}

/** A custom node's web file, or null (no escaping the folder). */
function extensionFile(customNodesDir: string | null, rel: string): string | null {
  if (!customNodesDir) return null;
  const [folder, ...rest] = rel.split("/").map(decodeURIComponent);
  if (!folder || rest.some((p) => p === ".." || p === "") || folder === "..") return null;
  const file = path.join(customNodesDir, folder, "web", ...rest);
  return fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
}

/** object_info without the pack nodes whose folder isn't in `customNodesDir`. */
function objectInfoFor(customNodesDir: string | null): string {
  if (!customNodesDir) return objectInfo;
  const norm = (n: string) => n.toLowerCase().replace(/_/g, "-");
  const present = new Set(
    fs.existsSync(customNodesDir) ? fs.readdirSync(customNodesDir).map(norm) : [],
  );
  const info = JSON.parse(objectInfo) as Record<string, unknown>;
  for (const [cls, folder] of packClasses()) if (!present.has(norm(folder))) delete info[cls];
  return JSON.stringify(info);
}

// 1×1 transparent PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

/**
 * A short sine tone as 16-bit mono WAV. shortcut: ComfyUI's Save Audio writes FLAC, which Node
 * can't encode; a WAV plays and indexes the same, so the fake saves that.
 */
function toneWav(seconds: number, rate = 8000): Buffer {
  const samples = Math.round(seconds * rate);
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write("WAVEfmt ", 8, "latin1");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "latin1");
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    out.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return out;
}

/** A small solid-color PNG with tEXt chunks, like ComfyUI's SaveImage writes. */
function pngWithText(
  width: number,
  height: number,
  rgb: [number, number, number],
  text: Record<string, string>,
): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.byteLength, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    ...Object.entries(text).map(([k, v]) => chunk("tEXt", Buffer.from(`${k}\0${v}`, "latin1"))),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** ComfyUI's filename_prefix date tokens. */
function expandPrefix(prefix: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return prefix
    .replace(/%year%/g, String(d.getFullYear()))
    .replace(/%month%/g, pad(d.getMonth() + 1))
    .replace(/%day%/g, pad(d.getDate()));
}

/** Nodes that sample, with their step counts (a sampler's steps may live on its scheduler). */
function samplingNodes(
  prompt: FakeComfy["prompts"][number]["prompt"],
): Array<{ node: string; steps: number }> {
  const ids = Object.keys(prompt).sort((a, b) => Number(a) - Number(b));
  const out: Array<{ node: string; steps: number }> = [];
  for (const id of ids) {
    const inputs = prompt[id]?.inputs ?? {};
    let steps = Number(inputs.steps);
    if ("sigmas" in inputs && Array.isArray(inputs.sigmas))
      steps = Number(prompt[String(inputs.sigmas[0])]?.inputs.steps);
    const sampler =
      "latent_image" in inputs || ("model" in inputs && "steps" in inputs && "positive" in inputs);
    if (sampler)
      out.push({ node: id, steps: Number.isFinite(steps) && steps > 0 ? Math.min(steps, 60) : 3 });
  }
  return out;
}

export function startFakeComfy(
  port = 0,
  stepDelayMs = 5,
  outputDir: string | null = null,
  customNodesDir: string | null = null,
): Promise<FakeComfy> {
  let counter = 0;
  const sockets = new Map<string, WebSocket>();
  /** Prompts being run (for GET /queue). */
  const active = new Set<string>();
  const prompts: FakeComfy["prompts"] = [];
  const uploads: string[] = [];
  const history: Record<string, unknown> = {};
  const temps = new Map<string, Buffer>();
  let failure: unknown = null;
  let interrupted = false;

  const send = (clientId: string, type: string, data: unknown) =>
    sockets.get(clientId)?.send(JSON.stringify({ type, data }));
  const sendPreview = (clientId: string, promptId: string) => {
    const meta = Buffer.from(
      JSON.stringify({ prompt_id: promptId, node_id: "3", image_type: "image/png" }),
    );
    const head = Buffer.alloc(8);
    head.writeUInt32BE(4, 0);
    head.writeUInt32BE(meta.byteLength, 4);
    sockets.get(clientId)?.send(Buffer.concat([head, meta, PNG]));
  };

  const run = async (
    clientId: string,
    promptId: string,
    steps: number,
    job: { prompt: FakeComfy["prompts"][number]["prompt"]; extra: unknown },
  ) => {
    const wait = () => new Promise((r) => setTimeout(r, stepDelayMs));
    interrupted = false;
    active.add(promptId);
    send(clientId, "execution_start", { prompt_id: promptId });
    // Each sampling node reports its own steps, in order (stages add their own passes).
    const passes = samplingNodes(job.prompt);
    for (const [p, pass] of (passes.length ? passes : [{ node: "3", steps }]).entries()) {
      // Like ComfyUI: `executing` names each node as it starts (Blombo times stages with it).
      send(clientId, "executing", { node: pass.node, prompt_id: promptId });
      for (let i = 1; i <= pass.steps; i++) {
        await wait();
        if (interrupted) {
          active.delete(promptId);
          send(clientId, "execution_interrupted", { prompt_id: promptId, node_id: pass.node });
          return;
        }
        send(clientId, "progress", {
          value: i,
          max: pass.steps,
          prompt_id: promptId,
          node: pass.node,
        });
        if (i === 1 && p === 0) sendPreview(clientId, promptId);
      }
    }
    const info = JSON.parse(objectInfo) as Record<
      string,
      { output_node?: boolean; output?: string[] }
    >;
    const outputs: Record<string, Record<string, unknown>> = {};
    // Nodes that show text (a tagger): some tags, a little different per run.
    for (const [id, node] of Object.entries(job.prompt)) {
      const def = info[node.class_type];
      if (def?.output_node && def.output?.includes("STRING"))
        outputs[id] = { tags: [`1girl, solo, smile, outdoors, run ${++counter}`] };
    }
    // Preview nodes: a temp image, kept in memory for /view.
    for (const [id, node] of Object.entries(job.prompt)) {
      if (!Array.isArray(node.inputs.images) || "filename_prefix" in node.inputs) continue;
      const filename = `ComfyUI_temp_${promptId.slice(0, 5)}_${id}_.png`;
      temps.set(filename, pngWithText(48, 48, [(counter * 53) % 255, 200, 90], {}));
      outputs[id] = { images: [{ filename, subfolder: "", type: "temp" }] };
    }
    const saveId = Object.keys(job.prompt).find(
      (id) => "filename_prefix" in (job.prompt[id]?.inputs ?? {}),
    );
    // A save node fed audio (Save Audio) saves a song; its results go under `audio`.
    const audio = Array.isArray(job.prompt[saveId ?? ""]?.inputs.audio);
    const ext = audio ? ".wav" : ".png";
    let images = [
      { filename: `ComfyUI_${promptId.slice(0, 5)}_00001_${ext}`, subfolder: "", type: "output" },
    ];
    if (outputDir && saveId) {
      const save = job.prompt[saveId];
      const prefix = expandPrefix(String(save?.inputs.filename_prefix ?? "ComfyUI")).replace(
        /\\/g,
        "/",
      );
      const subfolder = prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "";
      const base = prefix.split("/").pop() || "ComfyUI";
      const dir = path.join(outputDir, ...subfolder.split("/").filter(Boolean));
      fs.mkdirSync(dir, { recursive: true });
      // Like ComfyUI: the next number that isn't taken in that folder.
      let filename = "";
      do {
        counter++;
        filename = `${base}_${String(counter).padStart(5, "0")}_${ext}`;
      } while (fs.existsSync(path.join(dir, filename)));
      const latent = Object.values(job.prompt).find(
        (n) => "width" in n.inputs && "height" in n.inputs,
      );
      const w = Math.max(8, Math.min(1024, Number(latent?.inputs.width ?? 64) / 8));
      const h = Math.max(8, Math.min(1024, Number(latent?.inputs.height ?? 64) / 8));
      const text: Record<string, string> = { prompt: JSON.stringify(job.prompt) };
      const extra = (job.extra as { extra_pnginfo?: Record<string, unknown> } | null)
        ?.extra_pnginfo;
      for (const [k, v] of Object.entries(extra ?? {})) text[k] = JSON.stringify(v);
      const hue = (counter * 47) % 255;
      fs.writeFileSync(
        path.join(dir, filename),
        audio ? toneWav(1 + (counter % 3)) : pngWithText(w, h, [hue, 120, 255 - hue], text),
      );
      images = [{ filename, subfolder, type: "output" }];
    }
    if (saveId || Object.keys(outputs).length === 0)
      outputs[saveId ?? "9"] = audio ? { audio: images } : { images };
    history[promptId] = { outputs, status: { status_str: "success", completed: true } };
    active.delete(promptId);
    for (const [node, output] of Object.entries(outputs))
      send(clientId, "executed", { node, output, prompt_id: promptId });
    send(clientId, "execution_success", { prompt_id: promptId });
  };

  const file = (res: http.ServerResponse, f: string) => {
    res.writeHead(200, {
      "content-type": CONTENT_TYPES[path.extname(f)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(fs.readFileSync(f));
  };

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    let body = "";
    req.on("data", (c: Buffer) => {
      body += c.toString();
    });
    req.on("end", () => {
      const p = url.pathname;
      if (p === "/system_stats")
        return json(res, 200, {
          system: { comfyui_version: "0.0.0-fake" },
          devices: [
            {
              name: "cuda:0 Fake GPU : cudaMallocAsync",
              type: "cuda",
              vram_total: 16 * 1024 ** 3,
              vram_free: 12 * 1024 ** 3,
            },
          ],
        });
      if (p === "/object_info") return json(res, 200, objectInfoFor(customNodesDir));
      if (p.startsWith("/models/"))
        return json(res, 200, [
          ...new Set([
            ...(FAKE_MODELS[p.slice("/models/".length)] ?? []),
            ...sharedModels(customNodesDir, p.slice("/models/".length)),
          ]),
        ]);
      if (p === "/prompt" && req.method === "POST") {
        const parsed = JSON.parse(body) as {
          prompt: FakeComfy["prompts"][number]["prompt"];
          client_id: string;
          extra_data: unknown;
        };
        if (failure) {
          const node_errors = failure;
          failure = null;
          return json(res, 400, {
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Prompt outputs failed validation",
            },
            node_errors,
          });
        }
        prompts.push({ prompt: parsed.prompt, extra: parsed.extra_data });
        const promptId = randomUUID();
        json(res, 200, { prompt_id: promptId, number: prompts.length, node_errors: {} });
        const sampler = Object.values(parsed.prompt).find((n) => "steps" in n.inputs);
        void run(parsed.client_id, promptId, Number(sampler?.inputs.steps ?? 3), {
          prompt: parsed.prompt,
          extra: parsed.extra_data,
        });
        return;
      }
      if (p.startsWith("/history/")) {
        const id = decodeURIComponent(p.slice("/history/".length));
        return json(res, 200, history[id] ? { [id]: history[id] } : {});
      }
      if (p === "/upload/image" && req.method === "POST") {
        // Enough of multipart for one file: its name and the subfolder field.
        const name = /filename="([^"]+)"/.exec(body)?.[1] ?? "upload.png";
        const subfolder = /name="subfolder"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? "";
        uploads.push(subfolder ? `${subfolder}/${name}` : name);
        return json(res, 200, { name, subfolder, type: "input" });
      }
      if (p === "/queue" && req.method === "GET")
        return json(res, 200, {
          queue_running: [...active].map((id, i) => [i, id, {}, {}, []]),
          queue_pending: [],
        });
      if (p === "/interrupt") {
        interrupted = true;
        return json(res, 200, {});
      }
      if (p === "/free") return json(res, 200, {});
      if (p === "/view") {
        const name = url.searchParams.get("filename") ?? "";
        const sub = url.searchParams.get("subfolder") ?? "";
        const type = url.searchParams.get("type") ?? "output";
        let bytes: Buffer = PNG;
        if (type === "temp" && temps.has(name)) bytes = temps.get(name) as Buffer;
        else if (
          type === "output" &&
          outputDir &&
          !/\.\.|[\\/]/.test(name) &&
          !sub.includes("..")
        ) {
          const file = path.join(outputDir, ...sub.split("/").filter(Boolean), name);
          if (fs.existsSync(file)) bytes = fs.readFileSync(file);
        }
        res.writeHead(200, { "content-type": "image/png" });
        return res.end(bytes);
      }
      if (p === "/" || p === "/index.html") return file(res, path.join(pageDir, "index.html"));
      if (p === "/scripts/app.js") return file(res, path.join(pageDir, "app.js"));
      if (p === "/extensions") return json(res, 200, extensionList(customNodesDir));
      if (p.startsWith("/extensions/")) {
        const f = extensionFile(customNodesDir, p.slice("/extensions/".length));
        return f ? file(res, f) : json(res, 404, { error: "not found" });
      }
      if (p === "/fake/convert" && req.method === "POST") {
        const ui = UiGraph.safeParse(JSON.parse(body || "{}"));
        if (!ui.success) return json(res, 400, { error: "not a UI graph" });
        return json(res, 200, uiToApi(ui.data, ObjectInfo.parse(JSON.parse(objectInfo))).prompt);
      }
      if (p === "/internal/logs/raw")
        return json(res, 200, { entries: [{ t: "now", m: "fake log line\n" }] });
      if (p === "/internal/logs/subscribe") return json(res, 200, {});
      json(res, 404, { error: "not found" });
    });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/ws") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const id = url.searchParams.get("clientId") ?? randomUUID();
      sockets.set(id, ws);
      ws.send(
        JSON.stringify({
          type: "status",
          data: { status: { exec_info: { queue_remaining: 0 } }, sid: id },
        }),
      );
      ws.on("close", () => sockets.delete(id));
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const actual = (server.address() as { port: number }).port;
      resolve({
        url: `http://127.0.0.1:${actual}`,
        port: actual,
        prompts,
        uploads,
        failNext: (e) => {
          failure = e;
        },
        dropSockets: () => {
          for (const ws of wss.clients) ws.terminate();
        },
        close: () =>
          new Promise<void>((done) => {
            for (const ws of wss.clients) ws.terminate();
            wss.close();
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

// Run as a stand-in for ComfyUI's main.py: node fake-comfy.ts [--port N] [--step-ms N]
// [--output-directory DIR] [--custom-nodes DIR] (other flags ignored).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name: string) => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : undefined;
  };
  console.log("Total VRAM 16384 MB (fake)");
  const fake = await startFakeComfy(
    Number(arg("--port") ?? 8188),
    Number(arg("--step-ms") ?? 5),
    arg("--output-directory") ?? null,
    arg("--custom-nodes") ?? null,
  );
  console.log(`To see the GUI go to: ${fake.url}`);
}
