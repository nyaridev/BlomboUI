/**
 * Switches decided before the run. An If/Else Switch whose `switch` is a value, not a link (a
 * workflow setting such as Caption images' "Use Qwen-VL captions"), is replaced by the side it
 * picks, and the nodes only the other side used are dropped. ComfyUI checks every node's class
 * before it runs anything, even on a side a switch won't take, so this way a custom node pack
 * that only the other side needs doesn't have to be installed. Pure: the graph in, changed.
 */
import { type ApiPrompt, isApiLink } from "../../../shared/workflow/graph.ts";
import { SWITCH_NODE } from "./nodes.ts";

export function foldSwitches(prompt: ApiPrompt): ApiPrompt {
  for (const id of Object.keys(prompt)) {
    const node = prompt[id];
    if (node?.class_type !== SWITCH_NODE || typeof node.inputs.switch !== "boolean") continue;
    const kept = node.inputs[node.inputs.switch ? "on_true" : "on_false"];
    const dropped = node.inputs[node.inputs.switch ? "on_false" : "on_true"];
    delete prompt[id];
    for (const other of Object.values(prompt))
      for (const [input, value] of Object.entries(other.inputs))
        if (isApiLink(value) && String(value[0]) === id) {
          if (kept === undefined) delete other.inputs[input];
          else other.inputs[input] = kept;
        }
    if (isApiLink(dropped)) dropUnused(prompt, String(dropped[0]));
  }
  return prompt;
}

/** Remove a node nothing links to any more, then whatever only it used. */
function dropUnused(prompt: ApiPrompt, id: string): void {
  const node = prompt[id];
  if (!node) return;
  const used = Object.values(prompt).some((n) =>
    Object.values(n.inputs).some((v) => isApiLink(v) && String(v[0]) === id),
  );
  if (used) return;
  delete prompt[id];
  for (const v of Object.values(node.inputs)) if (isApiLink(v)) dropUnused(prompt, String(v[0]));
}
