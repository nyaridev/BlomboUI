import { describe, expect, it } from "vitest";
import { rng } from "../random.ts";
import {
  expandPrompt,
  findWildcards,
  MAX_EXPANDED_CHARS,
  scanWildcards,
  wildcardArgAt,
  wildcardLines,
  wildcardParams,
} from "./wildcards.ts";

const files: Record<string, string[]> = {
  color: ["red", "blue", "green"],
  "outfits/fantasy": ["__color__ cloak", "silver armor"],
  loop: ["again __loop__"],
};
const resolve = (name: string) => files[name];

describe("expandPrompt", () => {
  it("is deterministic for a seed", () => {
    const a = expandPrompt("1girl, __outfits/fantasy__, {day|night}", rng(42), resolve);
    const b = expandPrompt("1girl, __outfits/fantasy__, {day|night}", rng(42), resolve);
    expect(a.text).toBe(b.text);
    expect(a.text).not.toContain("__");
    expect(a.text).not.toContain("{");
  });

  it("expands nested wildcards and reports what it used", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const r = expandPrompt("__outfits/fantasy__", rng(seed), resolve);
      seen.add(r.text);
      expect(r.missing).toEqual([]);
    }
    expect(seen).toContain("silver armor");
    expect([...seen].some((t) => /^(red|blue|green) cloak$/.test(t))).toBe(true);
  });

  it("leaves unknown wildcards and lists them", () => {
    const r = expandPrompt("a __nope__ b", rng(1), resolve);
    expect(r.text).toBe("a __nope__ b");
    expect(r.missing).toEqual(["nope"]);
  });

  it("stops self-referencing wildcards at the depth limit", () => {
    const r = expandPrompt("__loop__", rng(1), resolve, 4);
    expect(r.text.startsWith("again again again again")).toBe(true);
  });

  it("leaves braces without options alone", () => {
    expect(expandPrompt("{not a choice}", rng(1), resolve).text).toBe("{not a choice}");
  });
});

describe("helpers", () => {
  it("drops blanks and comments from wildcard files", () => {
    expect(wildcardLines("# colors\r\nred\n\n  blue  \n")).toEqual(["red", "blue"]);
  });

  it("finds wildcard names once each", () => {
    expect(findWildcards("__a__ __b/c__ __a__")).toEqual(["a", "b/c"]);
  });
});

/** expandPrompt as it was before values: old prompts must give the same text for a seed. */
function legacyExpand(text: string, random: () => number, res: typeof resolve): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  let out = text;
  for (let depth = 0; depth < 10; depth++) {
    if (out.length > MAX_EXPANDED_CHARS) break;
    let changed = false;
    out = out.replace(/\{([^{}]*\|[^{}]*)\}/g, (_all, body: string) => {
      changed = true;
      return pick(body.split("|"));
    });
    out = out.replace(/__([^\s_][^\s]*?)__/g, (all, name: string) => {
      const lines = res(name);
      if (!lines?.length) return all;
      changed = true;
      return pick(lines);
    });
    if (!changed) break;
  }
  return out;
}

describe("wildcard values", () => {
  const pack: Record<string, string[]> = {
    ...files,
    wall: ["Desktop wallpaper of $1(character), $2(color) hair"],
    entry: ["__entry/branch($1)__"],
    "entry/branch": ["__entry/forest($1)__ at dawn"],
    "entry/forest": ["$1(character) in a forest"],
    lost: ["__entry/forest__"],
    twice: ["$1 and $1"],
    chars: ["Aqua", "Megumin", "Darkness", "Kazuma"],
    money: ["$5 bill", "__color__ coin"],
    swap: ["__wall($2 | $1)__"],
  };
  const res = (name: string) => pack[name];

  it("gives old prompts the same text for every seed", () => {
    const prompts = [
      "1girl, __outfits/fantasy__, {day|night|{dusk|dawn}}",
      "{(a|b)|c} __money__ __missing__ ___color__ __a b__",
      "__color__(red:1.2) \\(x\\) __money__, {__color__|plain}",
    ];
    for (const p of prompts)
      for (let seed = 0; seed < 30; seed++) {
        let calls = 0;
        const counted = (r: () => number) => () => {
          calls++;
          return r();
        };
        const next = expandPrompt(p, counted(rng(seed)), res).text;
        const callsNow = calls;
        calls = 0;
        expect(next).toBe(legacyExpand(p, counted(rng(seed)), res));
        expect(callsNow).toBe(calls);
      }
  });

  it("puts values in place of $1 and $2, escapes kept", () => {
    const r = expandPrompt("__wall(Aqua \\(Konosuba\\) | blue)__", rng(1), res);
    expect(r.text).toBe("Desktop wallpaper of Aqua \\(Konosuba\\), blue hair");
    expect(r.unfilled).toEqual([]);
  });

  it("passes a value down only where a line writes it", () => {
    expect(expandPrompt("__entry(Megumin)__", rng(1), res).text).toBe(
      "Megumin in a forest at dawn",
    );
    const r = expandPrompt("__lost(Megumin)__", rng(1), res);
    expect(r.unfilled).toEqual(["__entry/forest__ $1 (character)"]);
  });

  it("reports a value that's missing, and one a line passes on without having it", () => {
    expect(expandPrompt("__wall(Aqua)__", rng(1), res).unfilled).toEqual(["__wall__ $2 (color)"]);
    expect(expandPrompt("__wall__", rng(1), res).unfilled).toEqual([
      "__wall__ $1 (character)",
      "__wall__ $2 (color)",
    ]);
    expect(expandPrompt("__entry__", rng(1), res).unfilled).toContain("__entry__ $1");
  });

  it("resolves a value once, so $1 twice is the same pick", () => {
    for (let seed = 0; seed < 20; seed++) {
      const [a, b] = expandPrompt("__twice(__chars__)__", rng(seed), res).text.split(" and ");
      expect(a).toBe(b);
    }
  });

  it("passes values in any order", () => {
    expect(expandPrompt("__swap(Aqua | blue)__", rng(1), res).text).toBe(
      "Desktop wallpaper of blue, Aqua hair",
    );
  });

  it("keeps a call's values together inside a choice", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 30; seed++)
      seen.add(expandPrompt("{plain|__twice(x | y)__}", rng(seed), res).text);
    expect(seen).toEqual(new Set(["plain", "x and x"]));
  });

  it("finds names inside values", () => {
    expect(findWildcards("__twice(__chars__ | {a|b})__ __color__")).toEqual([
      "twice",
      "chars",
      "color",
    ]);
  });
});

describe("scanWildcards", () => {
  it("reads names, values, bars and offsets", () => {
    const [c] = scanWildcards("a __w(Aqua \\(K\\) | (b:1.2) | {x|y})__ z");
    expect(c?.name).toBe("w");
    expect(c?.args.map((a) => a.text)).toEqual(["Aqua \\(K\\)", "(b:1.2)", "{x|y}"]);
    expect(c?.bars.length).toBe(2);
    expect(c?.from).toBe(2);
  });

  it("keeps the old reading when the parentheses don't close the call", () => {
    expect(scanWildcards("__a(b__").map((c) => c.name)).toEqual(["a(b"]);
    expect(scanWildcards("__a(b\nc)__")).toEqual([]);
    expect(scanWildcards("__a b__ ___c__").map((c) => c.name)).toEqual(["c"]);
  });

  it("finds the value at the cursor, innermost first", () => {
    const text = "__w(a | __v(b | c)__)__";
    expect(wildcardArgAt(text, 5)).toMatchObject({ call: { name: "w" }, index: 0 });
    expect(wildcardArgAt(text, 16)).toMatchObject({ call: { name: "v" }, index: 1 });
    expect(wildcardArgAt(text, 1)).toBeNull();
  });
});

describe("wildcardParams", () => {
  const pack: Record<string, string[]> = {
    wall: ["Wallpaper of $1(character), $2", "__wall/forest($2 | $1)__"],
    "wall/forest": ["$1 in a forest", "$2(color) leaves, $1(place)"],
    plain: ["__color__"],
  };
  const res = (name: string) => pack[name];

  it("names values from the lines, and from wildcards a line passes them to", () => {
    expect(wildcardParams("wall", res)).toEqual(["character", "place"]);
    expect(wildcardParams("plain", res)).toEqual([]);
  });
});

describe("expandPrompt limits", () => {
  it("stops a wildcard that keeps using itself before it runs out of memory", () => {
    const resolve = (name: string) =>
      name === "x" ? ["__x__ __x__ __x__ __x__ __x__ __x__ __x__ __x__ word"] : undefined;
    const out = expandPrompt("__x__", rng(1), resolve, 20);
    expect(out.text.length).toBeLessThan(MAX_EXPANDED_CHARS * 10);
  });
});
