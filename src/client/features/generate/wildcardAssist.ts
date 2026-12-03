/**
 * Wildcard values in the prompt editor. A wildcard whose lines use `$1(character)` completes as
 * `__name(character | color)__` with each value a Tab stop (CodeMirror snippet fields), and the
 * text cursor inside the values shows which one it's on. A file that names its values
 * (`$level(Level=1)`) completes with commas and only up to its last required value, so a default
 * is never typed in as a value; the hint lists them all ("Subject, Level=1") and follows
 * `name: value` by name. What a wildcard takes comes from Wildcard info (`params`, `names`),
 * cached under its query key so `wildcards.changed` refreshes it.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { snippet } from "@codemirror/autocomplete";
import { StateEffect, StateField } from "@codemirror/state";
import {
  type EditorView,
  showTooltip,
  type Tooltip,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { wildcardArgAt } from "@shared/prompt/wildcards";

interface Params {
  /** By place: labels or null ("Level=1" for a named value with a default). */
  params: Array<string | null>;
  /** The named values' names, by place; empty for `$1` values. */
  names: string[];
}

/** A wildcard's values; empty when it takes none or isn't found. */
function paramsOf(name: string): Promise<Params> {
  return queryClient
    .fetchQuery({
      queryKey: qk.wildcardInfo(useSession.getState().profileId, name),
      queryFn: () => api.wildcardInfo(name),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    })
    .then((info) => ({ params: info.params, names: info.names }))
    .catch(() => ({ params: [], names: [] }));
}

/** A named value's Tab stops: every value up to the last required one, defaults as they are. */
function namedFields(params: Array<string | null>): string {
  // "Level=1": the label, then its default.
  const fallbacks = params.map((p) => (p?.includes("=") ? p.slice(p.indexOf("=") + 1) : null));
  const last = fallbacks.findLastIndex((f) => f === null);
  return params
    .slice(0, last + 1)
    .map((p, i) => `\${${i + 1}:${labelOf(fallbacks[i] ?? p, i)}}`)
    .join(", ");
}

/** What a value is called: its label, else a, b, c… (snippet syntax characters left out). */
function labelOf(label: string | null, i: number): string {
  return label?.replace(/[{}$#\\]/g, "").trim() || String.fromCharCode(97 + (i % 26));
}

/**
 * After a wildcard suggestion went in as `__name__`, turn it into `__name(a | b)__` with the
 * first value selected, when the wildcard takes values and nothing changed meanwhile.
 */
export async function addWildcardValues(
  view: EditorView,
  from: number,
  ref: string,
  inserted: number,
  name: string,
): Promise<void> {
  if (/[{}$#]/.test(name)) return;
  const { params, names } = await paramsOf(name);
  const to = from + ref.length;
  const sel = view.state.selection.main;
  const fields = names.length
    ? namedFields(params)
    : params.map((p, i) => `\${${i + 1}:${labelOf(p, i)}}`).join(" | ");
  if (
    !fields ||
    !view.dom.isConnected ||
    view.state.sliceDoc(from, to) !== ref ||
    !sel.empty ||
    sel.head !== from + inserted
  )
    return;
  snippet(`__${name}(${fields})__\${0}`)(view, null, from, to);
}

const setHint = StateEffect.define<Tooltip | null>();

const hintField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHint)) return e.value;
    return value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
  },
  provide: (f) => showTooltip.from(f),
});

function hintDom(name: string, { params, names }: Params, index: number): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "cm-wc-hint";
  dom.append(`${name}(`);
  params.forEach((p, i) => {
    if (i) dom.append(names.length ? ", " : " | ");
    const span = document.createElement("span");
    span.textContent = labelOf(p, i);
    if (i === index) span.className = "cm-wc-hint-on";
    dom.append(span);
  });
  dom.append(")");
  return dom;
}

/** The value the text cursor is on, named above the call while the editor has focus. */
const hintPlugin = ViewPlugin.fromClass(
  class {
    key = "";
    constructor(view: EditorView) {
      this.check(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.focusChanged) this.check(u.view);
    }
    check(view: EditorView) {
      // A selected value (a snippet field) counts too: the hint follows the selection's head.
      const head = view.state.selection.main.head;
      const at = view.hasFocus ? wildcardArgAt(view.state.doc.toString(), head) : null;
      // Named values read with commas: which one the cursor is on, and its name if it has one.
      const value = at ? at.call.seps.filter((s) => s < head).length : 0;
      const named = at?.call.values[value]?.key;
      const key = at ? `${at.call.from}:${at.call.name}:${at.index}:${value}:${named ?? ""}` : "";
      if (key === this.key) return;
      this.key = key;
      // Views can't dispatch while updating; the lookup is async anyway.
      void (at ? paramsOf(at.call.name) : Promise.resolve({ params: [], names: [] })).then((p) => {
        if (this.key !== key || !view.dom.isConnected) return;
        const index = !p.names.length ? (at?.index ?? 0) : named ? p.names.indexOf(named) : value;
        const tip: Tooltip | null =
          at && p.params.length
            ? {
                pos: at.call.from,
                above: true,
                create: () => ({ dom: hintDom(at.call.name, p, index) }),
              }
            : null;
        if (tip || view.state.field(hintField)) view.dispatch({ effects: setHint.of(tip) });
      });
    }
  },
);

/** The hint and its look. */
export const wildcardHint = [hintField, hintPlugin];
