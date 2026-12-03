import { describe, expect, it } from "vitest";
import { rng } from "../random.ts";
import {
  expandPrompt,
  findWildcards,
  MAX_EXPANDED_CHARS,
  scanWildcards,
  type WildcardResolver,
  wildcardArgAt,
  wildcardChildren,
  wildcardLines,
  wildcardParams,
  wildcardPattern,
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

describe("named values", () => {
  // t.txt and its folder t/ share a name, as t/a.txt and t/a/ do.
  const tree: Record<string, string[]> = {
    t: ["$who(Who) lvl $n(Level=1): __t/$pick(who: $who, n: $n)__ $pick(Pick=a)"],
    "t/a": ["A sees $who at $n, __t/a/x(*)__"],
    "t/b": ["B __t/a/x(*, n: 9)__"],
    "t/a/x": ["x $who $n"],
    twice: ["$1 and $1"],
    old: ["$1 costs $price"],
    cash: ["$cash bill"],
    rest: ["at the $scene", "the $scen"],
    w: ["x", "x", "y"],
    solo: [
      "__k2/focus/$focus(subject: $subject(Subject), level: $level(Level=1), naked: $naked(Naked=false), style: $style(Style=any), photo: $photo(Photo=auto), focus: $focus(Focus=full))__",
    ],
  };
  const res: WildcardResolver = (name) => tree[name];
  res.list = (folder) => wildcardChildren(Object.keys(tree), folder);
  const run = (prompt: string, seed = 1) => expandPrompt(prompt, rng(seed), res);
  const text = (prompt: string, seed = 1) => {
    const r = run(prompt, seed);
    expect(r.errors).toEqual([]);
    return r.text;
  };

  it("takes named values in any order", () => {
    const want = "Ann lvl 3: A sees Ann at 3, x Ann 3 a";
    expect(text("__t(who: Ann, n: 3, pick: a)__")).toBe(want);
    expect(text("__t(pick: a, n: 3, who: Ann)__")).toBe(want);
  });

  it("maps values by place through the declarations, at ',' or '|'", () => {
    expect(text("__t(Ann, 3, b)__")).toBe("Ann lvl 3: B x Ann 9 b");
    expect(text("__t(Ann | 3 | b)__")).toBe("Ann lvl 3: B x Ann 9 b");
  });

  it("mixes values by place and by name, and fills in defaults", () => {
    expect(text("__t(Ann, pick: b)__")).toBe("Ann lvl 1: B x Ann 9 b");
    expect(text("__t(Ann)__")).toBe("Ann lvl 1: A sees Ann at 1, x Ann 1 a");
  });

  it("stops on a required value that's missing, naming it", () => {
    const r = run("__t(n: 2)__");
    expect(r.errors).toEqual(["t: missing who"]);
    expect(r.text).toBe("__t(n: 2)__");
  });

  it("builds paths from values, a value with '/' reaching a subfolder", () => {
    expect(text("__t(Ann, pick: a/x)__")).toBe("Ann lvl 1: x Ann 1 a/x");
  });

  it("passes everything on with (*), and (*, k: v) changes one", () => {
    // t/a passes who and n on with (*); t/b passes them with n set to 9.
    expect(text("__t(Ann, 2, a)__")).toBe("Ann lvl 2: A sees Ann at 2, x Ann 2 a");
    expect(text("__t(Ann, 2, b)__")).toBe("Ann lvl 2: B x Ann 9 b");
  });

  it("resolves a range once per call, for every file it reaches", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const m = /^Ann lvl (\d): A sees Ann at (\d), x Ann (\d) a$/.exec(
        text("__t(Ann, 1:5)__", seed),
      );
      expect(m?.[1]).toBe(m?.[2]);
      expect(m?.[2]).toBe(m?.[3]);
      seen.add(m?.[1] as string);
    }
    expect(seen).toEqual(new Set(["1", "2", "3", "4", "5"]));
  });

  it("takes {a|b} as a value: one option, the same everywhere", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 30; seed++) seen.add(text("__t(Ann, pick: {a|b})__", seed));
    expect(seen).toEqual(
      new Set(["Ann lvl 1: A sees Ann at 1, x Ann 1 a", "Ann lvl 1: B x Ann 9 b"]),
    );
  });

  it("lists the options when a value has no file", () => {
    const r = run("__t(Ann, pick: c)__");
    expect(r.errors).toEqual(["t: pick 'c' is not one of: a, b"]);
    expect(run("__t(Ann, pick: a/y)__").errors).toEqual(["t: pick 'a/y' is not one of: a/x"]);
  });

  it("keeps a comma in quotes or after a backslash", () => {
    expect(text('__t("Ann, Bo", 2)__')).toBe("Ann, Bo lvl 2: A sees Ann, Bo at 2, x Ann, Bo 2 a");
    expect(text("__t(Ann\\, Bo, 2)__")).toBe("Ann, Bo lvl 2: A sees Ann, Bo at 2, x Ann, Bo 2 a");
  });

  it("joins a part without a name to the named value before it", () => {
    expect(text("__t(who: Ann, red hair, n: 2)__")).toBe(
      "Ann, red hair lvl 2: A sees Ann, red hair at 2, x Ann, red hair 2 a",
    );
  });

  it("keeps a value passed on whole, commas, parentheses and names inside", () => {
    // t writes it into t/a's values (who: $who): it must not split there.
    const who = "Ann (b), c: d, e";
    expect(text(`__t("${who}", 2)__`)).toBe(`${who} lvl 2: A sees ${who} at 2, x ${who} 2 a`);
  });

  it("calls a $name nobody gave an error, where it's written", () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 20; seed++)
      seen.add(run("__rest(scene: barn)__", seed).errors.join());
    expect(seen).toEqual(new Set(["", "rest: unknown $scen"]));
  });

  it("takes a default that is a wildcard, picked when the call is made", () => {
    const files: Record<string, string[]> = {
      d: ["$x(X=__color__) and $x, __t/a/x(who: $x, n: 2)__"],
      color: ["red"],
      ...tree,
    };
    const r = expandPrompt("__d__", rng(1), (name) => files[name]);
    expect(r.errors).toEqual([]);
    expect(r.text).toBe("red and red, x red 2");
  });

  it("names the values in the hint, with defaults", () => {
    expect(wildcardParams("solo", res)).toEqual([
      "Subject",
      "Level=1",
      "Naked=false",
      "Style=any",
      "Photo=auto",
      "Focus=full",
    ]);
    expect(wildcardParams("t", res)).toEqual(["Who", "Level=1", "Pick=a"]);
  });

  it("picks a line that's there twice twice as often", () => {
    let x = 0;
    for (let seed = 0; seed < 600; seed++) if (text("__w__", seed) === "x") x++;
    expect(x / 600).toBeGreaterThan(0.6);
    expect(x / 600).toBeLessThan(0.73);
  });

  it("reads calls to files that name nothing as it always did", () => {
    // One value with a comma, a ratio that looks like a range, a $word in text.
    expect(text("__twice(1girl, solo)__")).toBe("1girl, solo and 1girl, solo");
    expect(text("__twice(16:9)__")).toBe("16:9 and 16:9");
    expect(text("__old(tea)__")).toBe("tea costs $price");
    expect(text("__cash__")).toBe("$cash bill");
  });

  it("reads a leading 'word: ' as a named value, for files that use one undeclared", () => {
    const texts = Array.from({ length: 20 }, (_, seed) => run("__rest(scene: barn)__", seed));
    expect(texts.find((r) => !r.errors.length)?.text).toBe("at the barn");
    expect(run("__twice(style: noir)__").unfilled).toEqual(["__twice__ $1"]);
  });
});

describe("scanWildcards values", () => {
  it("reads names, quotes and the joined parts", () => {
    const [c] = scanWildcards('__w(a, "b, c", k: d, e, z: f\\, g)__');
    expect(c?.args.map((a) => a.text)).toEqual(['a, "b, c", k: d, e, z: f\\, g']);
    expect(c?.values.map((v) => [v.key ?? null, v.text])).toEqual([
      [null, "a"],
      [null, "b, c"],
      ["k", "d, e"],
      ["z", "f\\, g"],
    ]);
    expect(c?.seps.length).toBe(3);
  });

  it("finds paths built from values", () => {
    expect(wildcardPattern("k2/pose/$focus/$level")).toEqual({
      folder: "k2/pose",
      pattern: /^k2\/pose\/.+\/.+$/,
    });
    expect(wildcardPattern("k2/pose")).toBeNull();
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
