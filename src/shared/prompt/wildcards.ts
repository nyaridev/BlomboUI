/**
 * Wildcard and choice expansion, seeded so an image's seed reproduces its prompt.
 *
 *   __path/name__              a random line from <wildcards>/path/name.txt
 *   __path/name(a | b)__       the same, with values: the line's $1 becomes "a", $2 "b"
 *   __path/name(a, level: 2)__ values by place and by name, for a file that names them
 *   {red|blue|green}           one of the options
 *
 * In a wildcard's lines, `$1` or `$1(character)` stands for the call's first value; the part in
 * parentheses names it for autocomplete and the cursor hint. A line passes values on only by
 * writing them: `__wall/branch/forest($1)__` gives forest the value; `__wall/branch/forest__`
 * gives it none.
 *
 * Named values: a file declares `$level(Level=1)` (a default) or `$subject(Subject)` (required)
 * anywhere in its lines; the order they first appear is their place. A declaration also inserts
 * the value, and `$level` alone does too, anywhere in the file: in text, in a nested call's
 * values and in its path (`__k2/pose/$focus__`, where a value with "/" reaches a subfolder).
 * Calls name them in any order, after the values by place: `(a woman, 2, style: goth)`. `(*)`
 * passes on everything the file got, `(*, scene: barn)` with changes. A value that is `3:5`
 * becomes one number when the call is made, and the callee and everything it passes on see that
 * number. Values travel as data: one that lands in a nested call is never read as syntax again.
 *
 * Commas separate values only where the new reading applies: the called file names its values,
 * or the call passes `*` or `name: value`. Otherwise a call reads as it always did (values split
 * at "|" only), so old prompts give the same text.
 *
 * Picked lines may contain more wildcards or choices; expansion repeats up to a depth limit so
 * a wildcard that includes itself can't loop forever. Reading files is the caller's job
 * (`resolve`), which keeps this module pure. `scanWildcards` is the one parser of the syntax:
 * the highlighter, autocomplete, renames and weights all use it.
 */

export interface WildcardResolver {
  (name: string): readonly string[] | undefined;
  /** What's directly inside a folder, files and folders ("k2/style" → any, asian…), if known. */
  list?: (folder: string) => readonly string[];
}

export interface ExpandResult {
  text: string;
  /** Wildcards that were expanded, in first-use order. */
  used: string[];
  /** Wildcards the resolver didn't know. Their text is left as typed. */
  missing: string[];
  /** Placeholders that got no value ("__wall__ $1 (character)"). Their text is left as typed. */
  unfilled: string[];
  /** Named values that don't fit ("k2/solo: missing subject"). A run stops on them. */
  errors: string[];
}

/** One value of a wildcard call, trimmed, with its offsets. */
export interface WildcardArg {
  from: number;
  to: number;
  text: string;
  /** In `values`: the name of a named value (`level: 2` → "level"); the offsets are its value's. */
  key?: string;
}

/** One `__name__` or `__name(a | b)__` in a text, with offsets. */
export interface WildcardCall {
  from: number;
  to: number;
  name: string;
  nameFrom: number;
  nameTo: number;
  /** Offsets of the "(" and ")" around the values; null for a call without them. */
  open: number | null;
  close: number | null;
  /** The values as they always read: split at "|" only. */
  args: WildcardArg[];
  /** Offsets of the "|" between values. */
  bars: number[];
  /**
   * The values in the new reading: split at "|", else at commas outside quotes, braces and
   * parentheses; `name: value` keyed, a part without a name joined to the named value before it,
   * and `"…"` quotes taken off.
   */
  values: WildcardArg[];
  /** Offsets of the separators between `values`. */
  seps: number[];
}

/** No prompt needs more than this; a self-referencing wildcard would otherwise explode. */
export const MAX_EXPANDED_CHARS = 50_000;
/** How deep wildcards may call wildcards: a pack that passes values on goes a dozen levels deep. */
export const MAX_WILDCARD_DEPTH = 30;
/** An innermost {…|…} group: no nested braces inside. */
const CHOICE = /\{([^{}]*\|[^{}]*)\}/g;
/** A value that is only a placeholder, `$1` or `$1(character)`: it passes the caller's value on. */
const PASSED = /^\$([1-9]\d?)(?:\([^()\n]*\))?$/;
/** `$name` or `$1`. A name never takes in "__", which ends the call it's in. */
const REF = /\$([A-Za-z](?:[A-Za-z0-9]|_(?!_))*|[1-9]\d?)/g;
/** A named value's start: an identifier, a colon and a space. */
const NAMED = /^([A-Za-z_]\w*):\s/;
/** Before a quote that starts a value: spaces and maybe a name. */
const QUOTE_START = /^\s*(?:[A-Za-z_]\w*:\s+)?$/;
/** A value that is a range of whole numbers, `3:5`. */
const RANGE = /^(-?\d+)\s*:\s*(-?\d+)$/;
const SPACE = /\s/;
/** A value passed on, as a token in text that's still being expanded (private-use characters). */
const VALUE_TOKEN = /\uE000(\d+)\uE001/g;
const ONLY_VALUE_TOKEN = /^\uE000(\d+)\uE001$/;
/** Which file's values a call was written in, put in front of the call's name. */
const SCOPE_TOKEN = /\uE002(\d+)\uE003/g;
const LEADING_SCOPE_TOKEN = /^\uE002(\d+)\uE003/;

/**
 * Every wildcard call in `text`, left to right, not overlapping. A name starts after "__" with
 * anything but "_", "(" or a space and ends at the next "__"; "(" starts the values when a ")"
 * at the same depth, right before "__", closes them (else it's part of the name, as before).
 * Values split at "|" outside parentheses and braces; "\(" and "\|" are escapes, kept as typed.
 */
export function scanWildcards(text: string): WildcardCall[] {
  const out: WildcardCall[] = [];
  let i = text.indexOf("__");
  while (i !== -1) {
    const call = callAt(text, i);
    if (call) out.push(call);
    i = text.indexOf("__", call ? call.to : i + 1);
  }
  return out;
}

function callAt(text: string, at: number): WildcardCall | null {
  const s = at + 2;
  const first = text[s];
  if (first === undefined || first === "_" || first === "(" || SPACE.test(first)) return null;
  for (let j = s; j < text.length; j++) {
    const ch = text[j] as string;
    if (SPACE.test(ch)) return null;
    if (ch === "_" && text[j + 1] === "_")
      return {
        from: at,
        to: j + 2,
        name: text.slice(s, j),
        nameFrom: s,
        nameTo: j,
        open: null,
        close: null,
        args: [],
        bars: [],
        values: [],
        seps: [],
      };
    if (ch === "(") {
      const call = withArgs(text, at, s, j);
      if (call) return call;
    }
  }
  return null;
}

function withArgs(text: string, at: number, s: number, open: number): WildcardCall | null {
  let parens = 0;
  let braces = 0;
  const bars: number[] = [];
  for (let k = open + 1; k < text.length; k++) {
    const ch = text[k];
    if (ch === "\\") {
      k++;
      continue;
    }
    if (ch === "\n") return null;
    if (ch === "(") parens++;
    else if (ch === "{") braces++;
    else if (ch === "}") braces = Math.max(0, braces - 1);
    else if (ch === "|" && parens === 0 && braces === 0) bars.push(k);
    else if (ch === ")") {
      if (parens > 0) {
        parens--;
        continue;
      }
      if (!text.startsWith("__", k + 1)) return null;
      const edges = [open, ...bars, k];
      const args: WildcardArg[] = [];
      for (let n = 0; n + 1 < edges.length; n++) {
        let a = (edges[n] as number) + 1;
        let b = edges[n + 1] as number;
        while (a < b && SPACE.test(text[a] as string)) a++;
        while (b > a && SPACE.test(text[b - 1] as string)) b--;
        args.push({ from: a, to: b, text: text.slice(a, b) });
      }
      return {
        from: at,
        to: k + 3,
        name: text.slice(s, open),
        nameFrom: s,
        nameTo: open,
        open,
        close: k,
        args,
        bars,
        ...readValues(text, open, k, bars),
      };
    }
  }
  return null;
}

/** The new reading of the values between "(" at `open` and ")" at `close` (see `values`). */
function readValues(
  text: string,
  open: number,
  close: number,
  bars: number[],
): { values: WildcardArg[]; seps: number[] } {
  let found = bars;
  if (!bars.length) {
    found = [];
    let parens = 0;
    let braces = 0;
    let start = open + 1;
    for (let k = start; k < close; k++) {
      const ch = text[k];
      if (ch === "\\") k++;
      else if (ch === "(") parens++;
      else if (ch === ")") parens = Math.max(0, parens - 1);
      else if (ch === "{") braces++;
      else if (ch === "}") braces = Math.max(0, braces - 1);
      else if (ch === '"' && QUOTE_START.test(text.slice(start, k))) {
        // A quoted value keeps its commas; a quote with no partner is only a character.
        for (let q = k + 1; q < close; q++) {
          if (text[q] === "\\") q++;
          else if (text[q] === '"') {
            k = q;
            break;
          }
        }
      } else if (ch === "," && !parens && !braces) {
        found.push(k);
        start = k + 1;
      }
    }
  }
  const edges = [open, ...found, close];
  const values: WildcardArg[] = [];
  const seps: number[] = [];
  for (let n = 0; n + 1 < edges.length; n++) {
    let a = (edges[n] as number) + 1;
    let b = edges[n + 1] as number;
    while (a < b && SPACE.test(text[a] as string)) a++;
    while (b > a && SPACE.test(text[b - 1] as string)) b--;
    const named = NAMED.exec(text.slice(a, b));
    const last = values.at(-1);
    if (named) {
      a += named[0].length;
      while (a < b && SPACE.test(text[a] as string)) a++;
      values.push({ from: a, to: b, text: text.slice(a, b), key: named[1] });
    } else if (last?.key !== undefined) {
      // After a named value, a part without a name is more of it: "subject: a woman, red hair".
      last.to = b;
      last.text = text.slice(last.from, b);
      continue;
    } else values.push({ from: a, to: b, text: text.slice(a, b) });
    if (n) seps.push(edges[n] as number);
  }
  for (const v of values)
    if (v.text.length >= 2 && v.text.startsWith('"') && v.text.endsWith('"')) {
      v.from++;
      v.to--;
      v.text = text.slice(v.from, v.to);
    }
  return { values, seps };
}

/** Calls in `text` and, inside their values, the calls there too (offsets in `text`). */
export function allWildcardCalls(text: string, offset = 0): WildcardCall[] {
  const out: WildcardCall[] = [];
  for (const c of scanWildcards(text)) {
    out.push(shift(c, offset));
    for (const a of c.args) out.push(...allWildcardCalls(a.text, offset + a.from));
  }
  return out;
}

function shift(c: WildcardCall, by: number): WildcardCall {
  if (!by) return c;
  return {
    ...c,
    from: c.from + by,
    to: c.to + by,
    nameFrom: c.nameFrom + by,
    nameTo: c.nameTo + by,
    open: c.open === null ? null : c.open + by,
    close: c.close === null ? null : c.close + by,
    args: c.args.map((a) => ({ ...a, from: a.from + by, to: a.to + by })),
    bars: c.bars.map((b) => b + by),
    values: c.values.map((a) => ({ ...a, from: a.from + by, to: a.to + by })),
    seps: c.seps.map((b) => b + by),
  };
}

/** The innermost call whose values hold `pos`, and which value (0-based), or null. */
export function wildcardArgAt(
  text: string,
  pos: number,
): { call: WildcardCall; index: number } | null {
  let best: { call: WildcardCall; index: number } | null = null;
  for (const call of allWildcardCalls(text)) {
    if (call.open === null || call.close === null || pos <= call.open || pos > call.close) continue;
    if (best && call.open < (best.call.open as number)) continue;
    best = { call, index: call.bars.filter((b) => b < pos).length };
  }
  return best;
}

/** `split("|")` that keeps a wildcard call's values together, so `{x|__w(a | b)__}` has 2. */
function splitChoice(body: string): string[] {
  const calls = scanWildcards(body);
  if (!calls.some((c) => c.bars.length)) return body.split("|");
  const inCall = (i: number) => calls.some((c) => c.open !== null && i > c.open && i < c.to);
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i <= body.length; i++) {
    if (i < body.length && (body[i] !== "|" || inCall(i))) continue;
    out.push(body.slice(start, i));
    start = i + 1;
  }
  return out;
}

/** A file's named value, from `$level(Level=1)`: name, label and default (null: required). */
export interface WildcardParam {
  name: string;
  label: string;
  default: string | null;
}

/** A `$name` or `$1` in a line; `label` is what its parentheses hold (never in a path). */
interface Ref {
  from: number;
  to: number;
  name: string;
  numbered: boolean;
  label: string | null;
}

function lineRefs(line: string): Ref[] {
  if (!line.includes("$")) return [];
  // In a call's path a value is always bare: parentheses after it are the call's values.
  const paths = allWildcardCalls(line).map((c) => [c.nameFrom, c.nameTo] as const);
  const out: Ref[] = [];
  for (const m of line.matchAll(REF)) {
    // Inside the parentheses of the ref before it: "$b" in "$a(A=$b)" is that one's label.
    if (m.index < (out.at(-1)?.to ?? 0)) continue;
    const name = m[1] as string;
    let to = m.index + m[0].length;
    let label: string | null = null;
    if (line[to] === "(" && !paths.some(([a, b]) => m.index >= a && m.index < b)) {
      const close = line.indexOf(")", to);
      const body = close === -1 ? "" : line.slice(to + 1, close);
      if (close !== -1 && !/[(\n]/.test(body)) {
        label = body;
        to = close + 1;
      }
    }
    out.push({ from: m.index, to, name, numbered: /^\d/.test(name), label });
  }
  return out;
}

/** The named values a file's lines declare, in the order they first appear. */
export function declaredParams(lines: readonly string[]): WildcardParam[] {
  const out = new Map<string, WildcardParam>();
  for (const line of lines)
    for (const r of lineRefs(line)) {
      if (r.numbered || r.label === null) continue;
      const eq = r.label.indexOf("=");
      const label = (eq === -1 ? r.label : r.label.slice(0, eq)).trim();
      const fallback = eq === -1 ? null : r.label.slice(eq + 1).trim();
      const had = out.get(r.name);
      if (!had) out.set(r.name, { name: r.name, label, default: fallback });
      else {
        had.label ||= label;
        had.default ??= fallback;
      }
    }
  return [...out.values()];
}

/** What's directly inside `folder` among wildcard names: files and folders, sorted. */
export function wildcardChildren(names: Iterable<string>, folder: string): string[] {
  const prefix = folder ? `${folder.replace(/\/+$/, "")}/` : "";
  const out = new Set<string>();
  for (const n of names)
    if (n.startsWith(prefix) && n.length > prefix.length)
      out.add(n.slice(prefix.length).split("/")[0] as string);
  return [...out].sort((a, b) => a.localeCompare(b));
}

/**
 * A wildcard path built from values (`k2/pose/$focus/$level`): the folder before the first value
 * and a pattern every name it can become matches (a value may hold "/"). Null for a plain name.
 */
export function wildcardPattern(name: string): { folder: string; pattern: RegExp } | null {
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let source = "";
  let last = 0;
  let first = -1;
  for (const m of name.matchAll(REF)) {
    if (first === -1) first = m.index;
    source += `${literal(name.slice(last, m.index))}.+`;
    last = m.index + m[0].length;
  }
  if (first === -1) return null;
  const before = name.slice(0, first);
  return {
    folder: before.slice(0, Math.max(0, before.lastIndexOf("/"))),
    pattern: new RegExp(`^${source}${literal(name.slice(last))}$`),
  };
}

/** The values a call gave a file, and how strictly its `$name`s are checked. */
interface Scope {
  /** The file. */
  name: string;
  /** The call in the prompt this chain started from: errors about values name it. */
  root: string;
  named: Map<string, string>;
  /** Values by place, for `$1`; null when the call had no values (`$5` in text stays text). */
  slots: Array<string | undefined> | null;
  /** Values by place that no declared name took; `(*)` passes them on by place. */
  extra: string[];
  /** In the new reading, a `$name` nobody gave is an error, here and in what this file calls. */
  strict: boolean;
}

export function expandPrompt(
  text: string,
  random: () => number,
  resolve: WildcardResolver,
  maxDepth = MAX_WILDCARD_DEPTH,
): ExpandResult {
  const used: string[] = [];
  const missing: string[] = [];
  const unfilled: string[] = [];
  const errors: string[] = [];
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const tokens: Array<{ value: string; param: string }> = [];
  const scopes: Scope[] = [];
  const declared = new Map<string, WildcardParam[]>();

  const token = (value: string, param: string) =>
    `\uE000${tokens.push({ value, param }) - 1}\uE001`;
  const untoken = (s: string) =>
    s.replace(SCOPE_TOKEN, "").replace(VALUE_TOKEN, (_all, i: string) => tokens[+i]?.value ?? "");
  const note = (list: string[], what: string) => {
    if (!list.includes(what)) list.push(what);
  };
  const missingValue = (name: string, n: string, label: string | undefined) =>
    note(unfilled, `__${name}__ $${n}${label ? ` (${label})` : ""}`);
  const paramsOf = (name: string, lines: readonly string[]) => {
    const had = declared.get(name);
    if (had) return had;
    const params = declaredParams(lines);
    declared.set(name, params);
    return params;
  };

  /**
   * A call's value. One passed on as a whole stays exactly as it was; anything else is expanded
   * here, once, so it's the same everywhere it's used. In the new reading `\,` and `\"` are
   * plain characters and `3:5` becomes one number.
   */
  const value = (text: string, fresh: boolean, depthLeft: number): string => {
    const only = ONLY_VALUE_TOKEN.exec(text.trim());
    if (only) return tokens[+(only[1] as string)]?.value ?? "";
    const v = untoken(expand(text, depthLeft));
    if (!fresh) return v;
    const plain = v.replace(/\\([,"])/g, "$1");
    const range = RANGE.exec(plain.trim());
    if (!range) return plain;
    const [a, b] = [Number(range[1]), Number(range[2])].sort((x, y) => x - y) as [number, number];
    return String(a + Math.floor(random() * (b - a + 1)));
  };

  /** The values `call` gives `name`, or null when one is missing (an error says which). */
  const scopeFor = (
    call: WildcardCall,
    caller: Scope | null,
    name: string,
    params: readonly WildcardParam[],
    depthLeft: number,
  ): Scope | null => {
    const root = caller?.root ?? name;
    const named = new Map<string, string>();
    const fresh =
      params.length > 0 || call.values.some((v) => v.key !== undefined || v.text === "*");
    let slots: Array<string | undefined> | null = null;
    let extra: string[] = [];
    if (call.open !== null && !fresh) {
      // A call as it always read: values by place, split at "|" only.
      slots = call.args.map((a) => value(a.text, false, depthLeft));
      extra = slots as string[];
    } else if (call.open !== null) {
      const places: string[] = [];
      let all = false;
      for (const v of call.values) {
        if (v.key === undefined && v.text === "*") all = true;
        else if (v.key !== undefined) named.set(v.key, value(v.text, true, depthLeft));
        else places.push(value(v.text, true, depthLeft));
      }
      if (all && caller) {
        for (const [k, v] of caller.named) if (!named.has(k)) named.set(k, v);
        if (!places.length) places.push(...caller.extra);
      }
      params.forEach((p, i) => {
        const v = places[i];
        if (v !== undefined && v !== "" && !named.has(p.name)) named.set(p.name, v);
      });
      extra = places.slice(params.length);
    }
    for (const p of params) {
      if (named.has(p.name)) continue;
      if (p.default === null) {
        note(errors, `${name}: missing ${p.name}`);
        return null;
      }
      named.set(p.name, value(p.default, true, depthLeft));
    }
    if (params.length) slots = [...params.map((p) => named.get(p.name)), ...extra];
    else if (call.open !== null && fresh) slots = extra;
    const strict = fresh || (caller?.strict ?? false);
    return { name, root, named, slots, extra, strict };
  };

  /**
   * A picked line with the call's values in place: each `$1` and `$name` becomes a token, so a
   * value is never read as syntax again. With no values, a `$1(label)` or one passed on
   * (`__x($1)__`) is missing; a bare `$5` in plain text stays text, as it was before values.
   */
  const fill = (line: string, scope: Scope): string => {
    const { name, slots } = scope;
    if (slots === null)
      for (const c of scanWildcards(line))
        for (const a of c.args) {
          const m = PASSED.exec(a.text);
          if (m) missingValue(name, m[1] as string, undefined);
        }
    const edits: Array<[number, number, string]> = [];
    const refs = lineRefs(line);
    for (const r of refs) {
      if (r.numbered) {
        if (slots === null && r.label === null) continue;
        const v = slots?.[Number(r.name) - 1];
        if (v !== undefined) edits.push([r.from, r.to, token(v, r.name)]);
        else missingValue(name, r.name, r.label ?? undefined);
        continue;
      }
      const v = scope.named.get(r.name);
      if (v !== undefined) edits.push([r.from, r.to, token(v, r.name)]);
      else if (scope.strict) note(errors, `${name}: unknown $${r.name}`);
    }
    // The line's calls remember whose values they were written with, for `(*)` and errors. A
    // call in a declaration's parentheses is its default, replaced along with it.
    if (scope.strict) {
      const id = scopes.push(scope) - 1;
      for (const c of allWildcardCalls(line))
        if (!refs.some((r) => c.from > r.from && c.from < r.to))
          edits.push([c.nameFrom, c.nameFrom, `\uE002${id}\uE003`]);
    }
    let out = line;
    for (const [from, to, insert] of edits.sort((a, b) => b[0] - a[0] || b[1] - a[1]))
      out = out.slice(0, from) + insert + out.slice(to);
    return out;
  };

  /** Why a path built from values has no file: the first value with nothing there, and the options. */
  const badPath = (raw: string, root: string): string | null => {
    const there = (p: string) => Boolean(resolve(p)?.length || resolve.list?.(p).length);
    for (const m of raw.matchAll(VALUE_TOKEN)) {
      const before = untoken(raw.slice(0, m.index));
      const t = tokens[+(m[1] as string)];
      if (!t || there(before + t.value)) continue;
      // The deepest folder the value reaches: "cosplay/nrse" lists cosplay's.
      let reached = "";
      for (const part of t.value.split("/").slice(0, -1)) {
        if (!there(`${before}${reached}${part}`)) break;
        reached += `${part}/`;
      }
      const options = (resolve.list?.(`${before}${reached}`.replace(/\/+$/, "")) ?? []).map(
        (o) => reached + o,
      );
      return options.length
        ? `${root}: ${t.param} '${t.value}' is not one of: ${options.join(", ")}`
        : `${root}: ${t.param} '${t.value}' has no wildcard ${untoken(raw)}`;
    }
    return null;
  };

  const expand = (input: string, depthLeft: number): string => {
    let out = input;
    for (let depth = 0; depth < depthLeft; depth++) {
      // Wildcards that use themselves several times grow exponentially: stop growing well before
      // that runs out of memory (what's left stays as written).
      if (out.length > MAX_EXPANDED_CHARS) break;
      let changed = false;
      out = out.replace(CHOICE, (_all, body: string) => {
        changed = true;
        return pick(splitChoice(body));
      });
      let next = "";
      let last = 0;
      for (const call of scanWildcards(out)) {
        next += out.slice(last, call.from);
        last = call.to;
        const typed = out.slice(call.from, call.to);
        const mark = LEADING_SCOPE_TOKEN.exec(call.name);
        const caller = mark ? (scopes[+(mark[1] as string)] ?? null) : null;
        const raw = mark ? call.name.slice(mark[0].length) : call.name;
        const name = untoken(raw);
        const lines = resolve(name);
        if (!lines || lines.length === 0) {
          const bad = raw.includes("\uE000") ? badPath(raw, caller?.root ?? name) : null;
          note(bad ? errors : missing, bad ?? name);
          next += typed;
          continue;
        }
        if (!used.includes(name)) used.push(name);
        // Values are resolved once, before they're used, so $1 twice is the same pick. A call
        // without values takes the same random numbers as before values existed.
        const scope = scopeFor(call, caller, name, paramsOf(name, lines), depthLeft - depth - 1);
        if (!scope) {
          next += typed;
          continue;
        }
        changed = true;
        next += fill(pick(lines), scope);
      }
      out = next + out.slice(last);
      if (!changed) break;
    }
    return out;
  };

  return { text: untoken(expand(text, maxDepth)), used, missing, unfilled, errors };
}

/** What a run says when named values don't fit. */
export function wildcardErrorsMessage(errors: readonly string[], where = ""): string {
  return `${errors.join("; ")}${where}. Fix the wildcard's values in parentheses.`;
}

/** What a run says when placeholders got no value. */
export function unfilledMessage(unfilled: readonly string[], where = ""): string {
  return `No value for ${unfilled.join(", ")}${where}. Give the wildcard its values in parentheses, like __name(Aqua | blue)__.`;
}

/** Lines of a wildcard file that count as options: no blanks, no `#` comments. */
export function wildcardLines(fileText: string): string[] {
  return fileText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** Wildcard names used in a prompt (values included), without expanding anything. */
export function findWildcards(text: string): string[] {
  return [...new Set(allWildcardCalls(text).map((c) => c.name))];
}

/** How the hint shows a named value: its label (else its name), and `=default` when it has one. */
export function paramHint(p: WildcardParam): string {
  return `${p.label || p.name}${p.default === null ? "" : `=${p.default}`}`;
}

/**
 * What a wildcard's values are called, by place: `["character", null]` when its lines say
 * `$1(character)` and `$2`. A label may also sit deeper, in a wildcard a line passes the value
 * to (`__wall/forest($1)__`, where forest says `$1(character)`). A file that names its values
 * lists those, with defaults: `["Subject", "Level=1"]`. Empty when it takes none.
 */
export function wildcardParams(name: string, resolve: WildcardResolver): Array<string | null> {
  const own = declaredParams(resolve(name) ?? []);
  if (own.length) return own.map(paramHint);
  const labels: Array<string | null> = [];
  const seen = new Set<string>();
  /** `toTop[i]`: which of the top call's values this wildcard's `$i+1` is (null: none of them). */
  const walk = (n: string, toTop: ReadonlyArray<number | null> | null) => {
    const key = `${n}:${toTop?.join(",") ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    const top = (i: number) => (toTop ? (toTop[i] ?? null) : i);
    for (const line of resolve(n) ?? []) {
      for (const r of lineRefs(line)) {
        const i = r.numbered ? top(Number(r.name) - 1) : null;
        if (i === null) continue;
        while (labels.length <= i) labels.push(null);
        const label = r.label?.trim();
        if (label && !labels[i]) labels[i] = label;
      }
      for (const c of allWildcardCalls(line)) {
        const passed = c.args.map((a) => {
          const m = PASSED.exec(a.text);
          return m ? top(Number(m[1]) - 1) : null;
        });
        if (passed.some((p) => p !== null)) walk(c.name, passed);
      }
    }
  };
  walk(name, null);
  return labels;
}
