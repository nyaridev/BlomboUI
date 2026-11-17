// blombo-bridge (ADR-0009): BlomboUI's "Edit in ComfyUI" and "Save to Blombo".
//
// Opened from Blombo, ComfyUI's address carries ?blombo=<token>&blombo_api=<Blombo's origin>.
// The extension then loads that workflow's graph onto the canvas and shows a small bar:
// Save to Blombo (overwrite; Blombo keeps your values), Save as copy, Cancel. Each save sends
// both graphs from app.graphToPrompt(), so ComfyUI's own frontend does the conversion.
// Without a session, the Workflow menu gets "Send to Blombo", which adds the canvas to Blombo
// as a new workflow (Blombo's address comes from config.json, written when Blombo installed this).
// "Show what runs in ComfyUI" opens a view session: the graph a click sends, stages included, with
// a read-only bar (Close only). Blombo refuses saves from it too.

import { app } from "../../scripts/app.js";
import { cleanUrl, configuredApi, createClient, pickApi, readParams, toGraphs } from "./blombo-core.js";

const BAR_ID = "blombo-bridge-bar";
const here = new URL(".", import.meta.url).toString();

function toast(severity, summary, detail) {
  const manager = app.extensionManager;
  if (manager && manager.toast && typeof manager.toast.add === "function") {
    manager.toast.add({ severity, summary, detail, life: severity === "error" ? 8000 : 4500 });
    return;
  }
  // Older frontends: a plain note in the bar, or the console.
  const note = document.querySelector(`#${BAR_ID} [data-note]`);
  if (note) note.textContent = detail ? `${summary}: ${detail}` : summary;
  else console.info(`[Blombo] ${summary}${detail ? `: ${detail}` : ""}`);
}

function button(label, primary, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.style.cssText = [
    "font: inherit",
    "font-size: 12px",
    "padding: 5px 10px",
    "border-radius: 6px",
    "cursor: pointer",
    "white-space: nowrap",
    primary
      ? "background: var(--p-primary-color, #3b82f6); color: var(--p-primary-contrast-color, #fff); border: 1px solid transparent"
      : "background: transparent; color: var(--fg-color, #ddd); border: 1px solid var(--border-color, #555)",
  ].join(";");
  b.addEventListener("click", onClick);
  return b;
}

/** The bar's box, fixed at the top of the canvas. */
function makeBar(label) {
  document.getElementById(BAR_ID)?.remove();
  const bar = document.createElement("div");
  bar.id = BAR_ID;
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", label);
  bar.style.cssText = [
    "position: fixed",
    "top: 56px",
    "left: 50%",
    "transform: translateX(-50%)",
    "z-index: 10000",
    "display: flex",
    "align-items: center",
    "gap: 8px",
    "padding: 6px 8px 6px 12px",
    "border-radius: 10px",
    "font-family: system-ui, sans-serif",
    "font-size: 13px",
    "background: var(--comfy-menu-bg, #222)",
    "color: var(--fg-color, #ddd)",
    "border: 1px solid var(--border-color, #444)",
    "box-shadow: 0 6px 24px rgb(0 0 0 / 0.35)",
  ].join(";");
  return bar;
}

/** Read-only: what a click in Blombo sends, shown here. Nothing goes back. */
function showViewBar(state) {
  const bar = makeBar("What runs, from Blombo");
  const label = document.createElement("span");
  label.append("What runs for ");
  const name = document.createElement("b");
  name.textContent = state.name;
  label.append(name);
  const note = document.createElement("span");
  note.textContent = state.problems.length
    ? `View only · ${state.problems.length === 1 ? "1 thing" : `${state.problems.length} things`} missing before it can run`
    : "View only: changes here aren't saved to Blombo";
  note.title = state.problems.join("\n");
  note.style.cssText = "opacity: 0.7; font-size: 12px";
  bar.append(label, note, button("Close", false, () => bar.remove()));
  document.body.append(bar);
}

/** The floating bar shown while a Blombo workflow is open here. */
function showBar(state, client) {
  const bar = makeBar("Blombo edit session");

  const label = document.createElement("span");
  label.append("Editing ");
  const name = document.createElement("b");
  name.textContent = state.name;
  label.append(name, " from Blombo");
  const note = document.createElement("span");
  note.dataset.note = "";
  note.style.cssText = "opacity: 0.7; font-size: 12px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap";

  let busy = false;
  const run = (fn) => async () => {
    if (busy) return;
    busy = true;
    bar.style.opacity = "0.7";
    try {
      await fn();
    } catch (error) {
      toast("error", "Blombo", error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
      bar.style.opacity = "1";
    }
  };

  const save = (mode) =>
    run(async () => {
      if (!state.token) throw new Error("This edit session is closed. Open the workflow from Blombo again.");
      const graphs = toGraphs(await app.graphToPrompt());
      const result = await client.save(state.token, graphs, mode);
      state.token = result.next;
      state.name = result.name;
      name.textContent = result.name;
      note.textContent = result.message;
      toast("success", mode === "copy" ? "Saved as a copy in Blombo" : "Saved to Blombo", result.message);
    });

  bar.append(
    label,
    note,
    button("Save to Blombo", true, save("overwrite")),
    button("Save as copy", false, save("copy")),
    button("Cancel", false, run(async () => {
      if (state.token) await client.cancel(state.token).catch(() => null);
      state.token = null;
      bar.remove();
      toast("info", "Left Blombo editing", "Nothing more is sent to Blombo from this window.");
    })),
  );
  document.body.append(bar);
}

/**
 * ComfyUI calls extensions' setup, then restores its saved tabs (or opens a blank workflow) while
 * its spinner shows; a graph loaded before that ends up behind the restored one. setup can't wait
 * here itself, since ComfyUI's startup waits for setup first. Gives up waiting after 20 s.
 */
async function afterStartup() {
  const workspace = app.extensionManager;
  for (let waited = 0; workspace?.spinner && waited < 20000; waited += 50)
    await new Promise((resolve) => setTimeout(resolve, 50));
}

async function openSession(params) {
  const api = pickApi(params.api, await configuredApi(fetch, here));
  if (!api) throw new Error("This ComfyUI doesn't know where BlomboUI is. Open the workflow from Blombo again.");
  const client = createClient(api, fetch);
  // Drop the token from the address so a reload doesn't try to reuse it.
  history.replaceState(history.state, "", cleanUrl(location.href));
  const session = await client.session(params.token);
  await afterStartup();
  if (session.view) {
    await app.loadGraphData(session.graph, true, true, `${session.name} (what runs)`);
    const problems = Array.isArray(session.problems) ? session.problems : [];
    showViewBar({ name: session.name, problems });
    if (problems.length) toast("warn", "Missing before it can run", problems.join(" "));
    else toast("info", "What runs, from Blombo", `"${session.name}" with its stages, as Generate sends it.`);
    return;
  }
  await app.loadGraphData(session.graph, true, true, session.name);
  showBar({ token: params.token, name: session.name }, client);
  toast("info", "Opened from Blombo", `Edit "${session.name}", then Save to Blombo.`);
}

async function sendToBlombo() {
  const api = await configuredApi(fetch, here);
  if (!api) {
    toast("error", "Blombo", "This ComfyUI doesn't know where BlomboUI is. Install the bridge from Blombo's Settings → ComfyUI.");
    return;
  }
  try {
    const graphs = toGraphs(await app.graphToPrompt());
    const title = app.extensionManager?.workflow?.activeWorkflow?.filename;
    const result = await createClient(api, fetch).send(graphs, typeof title === "string" ? title : undefined);
    toast("success", "Sent to Blombo", result.message);
  } catch (error) {
    toast("error", "Blombo", error instanceof Error ? error.message : String(error));
  }
}

app.registerExtension({
  name: "blombo.bridge",
  commands: [
    { id: "Blombo.SendToBlombo", label: "Send to Blombo", icon: "pi pi-send", function: sendToBlombo },
  ],
  menuCommands: [{ path: ["Workflow"], commands: ["Blombo.SendToBlombo"] }],
  async setup() {
    const params = readParams(location.search);
    if (!params) return;
    // Not awaited: the session opens once ComfyUI's own startup is done (afterStartup).
    openSession(params).catch((error) =>
      toast("error", "Couldn't open the Blombo workflow", error instanceof Error ? error.message : String(error)),
    );
  },
});
