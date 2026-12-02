/**
 * Wildcard and choice expansion, seeded so an image's seed reproduces its prompt.
 *
 *   __path/name__              a random line from <wildcards>/path/name.txt
 *   __path/name(a | b)__       the same, with values: the line's $1 becomes "a", $2 "b"
 *   {red|blue|green}           one of the options
 *
 * In a wildcard's lines, `$1` or `$1(character)` stands for the call's first value; the part in
 * parentheses names it for autocomplete and the cursor hint. A line passes values on only by
 * writing them: `__wall/branch/forest($1)__` gives forest the value; `__wall/branch/forest__`
 * gives it none.
 *
 * Picked lines may contain more wildcards or choices; expansion repeats up to a depth limit so
 * a wildcard that includes itself can't loop forever. Reading files is the caller's job
 * (`resolve`), which keeps this module pure. `scanWildcards` is the one parser of the syntax:
 * the highlighter, autocomplete, renames and weights all use it.
 */

export type WildcardResolver = (name: string) => readonly string[] | undefined;

export interface ExpandResult {
  text: string;
  /** Wildcards that were expanded, in first-use order. */
  used: string[];
  /** Wildcards the resolver didn't know. Their text is left as typed. */
  missing: string[];
  /** Placeholders that got no value ("__wall__ $1 (character)"). Their text is left as typed. */
  unfilled: string[];
}

/** One value of a wildcard call, trimmed, with its offsets. */
export interface WildcardArg {
  from: number;
  to: number;
  text: string;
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
  args: WildcardArg[];
  /** Offsets of the "|" between values. */
  bars: number[];
}

/** No prompt needs more than this; a self-referencing wildcard would otherwise explode. */
export const MAX_EXPANDED_CHARS = 50_000;
/** An innermost {…|…} group: no nested braces inside. */
const CHOICE = /\{([^{}]*\|[^{}]*)\}/g;
/** `$1` or `$1(character)` in a wildcard's line. */
const PLACEHOLDER = /\$([1-9]\d?)(?:\(([^()\n]*)\))?/g;
/** A value that is only a placeholder, `$1` or `$1(character)`: it passes the caller's value on. */
const PASSED = /^\$([1-9]\d?)(?:\([^()\n]*\))?$/;
const SPACE = /\s/;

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
      };
    }
  }
  return null;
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

export function expandPrompt(
  text: string,
  random: () => number,
  resolve: WildcardResolver,
  maxDepth = 10,
): ExpandResult {
  const used: string[] = [];
  const missing: string[] = [];
  const unfilled: string[] = [];
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;

  const missingValue = (name: string, n: string, label: string | undefined) => {
    const what = `__${name}__ $${n}${label ? ` (${label})` : ""}`;
    if (!unfilled.includes(what)) unfilled.push(what);
  };

  /**
   * `$N` in a picked line. With no values, a named one or one passed on (`__x($1)__`) is
   * missing; a bare `$5` in plain text stays text, as it was before values existed.
   */
  const fill = (line: string, values: readonly string[] | null, name: string): string => {
    if (values === null)
      for (const c of scanWildcards(line))
        for (const a of c.args) {
          const m = PASSED.exec(a.text);
          if (m) missingValue(name, m[1] as string, undefined);
        }
    return line.replace(PLACEHOLDER, (all, n: string, label: string | undefined) => {
      if (values === null && label === undefined) return all;
      const value = values?.[Number(n) - 1];
      if (value !== undefined) return value;
      missingValue(name, n, label);
      return all;
    });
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
        const lines = resolve(call.name);
        if (!lines || lines.length === 0) {
          if (!missing.includes(call.name)) missing.push(call.name);
          next += out.slice(call.from, call.to);
          continue;
        }
        if (!used.includes(call.name)) used.push(call.name);
        changed = true;
        // Values are resolved once, before they're used, so $1 twice is the same pick. A call
        // without values takes the same random numbers as before values existed.
        const values =
          call.open === null ? null : call.args.map((a) => expand(a.text, depthLeft - depth - 1));
        next += fill(pick(lines), values, call.name);
      }
      out = next + out.slice(last);
      if (!changed) break;
    }
    return out;
  };

  return { text: expand(text, maxDepth), used, missing, unfilled };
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

/**
 * What a wildcard's values are called, by place: `["character", null]` when its lines say
 * `$1(character)` and `$2`. A label may also sit deeper, in a wildcard a line passes the value
 * to (`__wall/forest($1)__`, where forest says `$1(character)`). Empty when it takes none.
 */
export function wildcardParams(name: string, resolve: WildcardResolver): Array<string | null> {
  const labels: Array<string | null> = [];
  const seen = new Set<string>();
  /** `toTop[i]`: which of the top call's values this wildcard's `$i+1` is (null: none of them). */
  const walk = (n: string, toTop: ReadonlyArray<number | null> | null) => {
    const key = `${n}:${toTop?.join(",") ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    const top = (i: number) => (toTop ? (toTop[i] ?? null) : i);
    for (const line of resolve(n) ?? []) {
      for (const m of line.matchAll(PLACEHOLDER)) {
        const i = top(Number(m[1]) - 1);
        if (i === null) continue;
        while (labels.length <= i) labels.push(null);
        const label = m[2]?.trim();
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
