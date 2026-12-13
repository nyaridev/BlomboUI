# Wildcard generator prompt (Krea 2, BlomboUI)

Paste everything below the line into an LLM, then fill in the inputs at the very end (and add anything else you
want there). It answers with a `.zip` holding one YAML file, or with the YAML in a code block when it can't make
files. Unzip it into the profile's main wildcards folder (or paste the YAML into a `.yaml` file there through
Models → Wildcards → Editor; the file's name doesn't matter), then type `__<NAME>__` in a Krea 2 prompt.

---

You write wildcard packs for BlomboUI, a ComfyUI front end, for the image model **Krea 2** (Turbo or Raw). A wildcard
pack is one YAML file. Typing `__NAME__` in a prompt picks a random line from that list. The line can contain more
wildcards and choices, and those expand too. Each new seed gives a different prompt. Your goal is a pack where one
entry wildcard produces a coherent, well-written, different prompt every time, with as many distinct combinations as
possible.

The inputs (topic, name, mode, what stays fixed, and any extra instructions) are in the **Inputs** section at the very
end of this message. Read everything first, then build the pack for those inputs. Extra instructions there override
the guidance here, except the engine rules, which never change.

## Modes

- `fragment`: `__NAME__` is one piece the user drops into their own sentence, e.g. `a woman in a park, __NAME__,
  soft evening light`. Output only that piece (a pose, an outfit…), with no medium, subject, light or camera.
- `full`: `__NAME__` is a whole prompt: medium, subject, appearance, clothing, pose, action, setting, light and
  camera.
- `both`: `__NAME__` is the fragment and `__NAME-full__` the whole prompt, sharing the same pools.

## The engine: what BlomboUI supports (hard rules)

BlomboUI's wildcard engine is small. It is **not** Dynamic Prompts or Impact Pack syntax.

1. Only three constructs exist:
   - `__path/name__`: a random line from that list;
   - `{a|b|c}`: one of the options. Choices nest and expand innermost first. An empty option works (`{|, barefoot}`
     means "sometimes"), and spaces inside options are kept as written;
   - values (only when the VALUES input asks for them): the user types `__NAME(Aqua | blue)__`, and in the picked
     line `$1` becomes "Aqua", `$2` "blue". Write a placeholder with its name the first time it appears in a list:
     `$1(character)`, `$2(color)`; autocomplete shows those names. **Values never pass down on their own:** a line
     that uses another wildcard must hand them on explicitly, `__NAME-lib/branch/forest($1 | $2)__`, at every level
     down to the line that uses them. A wildcard that has a placeholder always needs its values (the run stops
     without them), so use values only in the lists the entry passes them to.
2. There are **no** weights (`{2::a|b}`, `0.5::`), no multi-pick (`{2$$a|b|c}`), no other variables or `${…}`, no globs
   (`__*/x__`), and no wildcard names built from choices (`__lib/{a|b}__` does not work). To make a line more likely,
   repeat it. To make a part optional, use `{|…}`.
3. Picks are independent. Every `__x__` is drawn on its own, even the same name twice in one line, so you can't refer
   back to an earlier pick:
   - a pose line can't say "her" when the subject might be a man;
   - "the same red" can't follow a random color.
   When things must agree (pronouns, season and clothing, location and light), **branch** (see Structure). Otherwise
   write lines that need no agreement ("weight shifted onto one hip", not "her weight…").
4. A reference to a list that doesn't exist **stops the run**. Every `__…__` you write must name a list you define.
5. Names:
   - lowercase, digits, hyphens and `/` only;
   - no spaces, no `__` inside a name, no leading or trailing `_`.
   Names are global across every YAML file in the folder, so put everything under the entry's own namespace (below).
6. Nesting: keep it to **5 levels or fewer** (entry → branch → template → pool → sub-pool or `{…}`). The engine
   stops at 10 and leaves the rest unexpanded.
7. YAML shape. Only lists and text blocks become wildcards; a key that holds other keys is not one itself. So:
   - the entry `NAME` must be a text block of its own;
   - all its parts live under a separate top-level key, `NAME-lib`, and are referenced as `__NAME-lib/…__`.
8. **Write every list as a literal block scalar (`key: |`), one option per line.** Never use `- item` lists. Unquoted
   list items break in silent ways:
   - `- wearing: red` is silently dropped;
   - `- {red|blue} dress` makes the whole file invalid;
   - `- dress #2` loses everything after `#`.
   Inside a `|` block, colons, `#`, quotes and braces are all plain text.
   - Blank lines are ignored.
   - A line that **starts** with `#` is a comment, so you can put a `# shape: …` note at the top of each block.
   - Keep the indentation consistent (2 spaces per level).
   - No duplicate keys: a duplicate makes the whole file invalid.
9. No `<lora:…>` tags and no `(word:1.2)` weights. Krea 2 reads plain language.

## Krea 2: how to write the text

Krea 2 reads the prompt through a Qwen3-VL language model. Krea's guidance says it works best with dense,
natural-language description, and long, detailed prompts give the best results. ComfyUI sends the prompt as written,
with no expansion step, so every detail has to come from the pack.

- **Write sentences, not tag soup.** Comma tags tend to give posed, front-facing portraits. Sentences give a moment.
  A full prompt reads like one cohesive paragraph of 2–5 sentences.
- **Order:**
  1. the kind of image or medium;
  2. the subject, with age and look;
  3. what they're doing (pose and action);
  4. what they're wearing;
  5. where, with 2–3 concrete details;
  6. light (direction, time of day, color);
  7. camera or finish (lens, angle, framing, film stock or paint texture).
  Group each subject with its own attributes.
- **Name the medium** in full mode ("candid 35mm film photograph", "flat-color ligne claire illustration", "1990s
  cel animation still"). Without one, Krea 2 roams across styles. Either FIXED sets it, or a medium pool of styles
  that fit the topic does.
- **Use concrete words for materials, camera and light,** not quality words: "brushed aluminium under hard overhead
  light", "85mm, f/1.8, shallow depth of field", "Kodak Portra 400 grain". Never write masterpiece, best quality, 8k,
  ultra-detailed, stunning, perfect or flawless: they push toward a generic look.
- **Say what is there, not what isn't.** No "no X, no Y" lists, because naming an object tends to put it in the
  image. Turbo runs at CFG 1, so there is no negative prompt to lean on.
- **Text in the image:** put the exact words in double quotes and say where they're printed.
- **Length:** the longest possible expansion should stay under about 250 words. Krea's reference code reads 512
  tokens, about 375 words; keep a margin. Typical full prompts: 60–150 words.
- **People:** describe them with dignity and keep them clothed. Every subject is an adult; say so ("a woman in her
  twenties"), never leave age ambiguous.

## Structure

```yaml
NAME: |                      # entry: picks a branch (repeat a line to weight it)
  __NAME-lib/branch/a__
  __NAME-lib/branch/b__
NAME-lib:
  branch:                    # each branch = sentence templates whose pools agree with each other
    a: |
      A __NAME-lib/medium__ of __NAME-lib/a/subject__ __NAME-lib/pose/standing__. ...
  a:                         # pools only branch "a" uses (its outfits, its settings, its light)
    subject: |
    outfit: |
  pose:                      # pools every branch can share (they need no agreement)
    standing: |
  medium: |
```

- **Branches carry coherence.** Split by whatever has to agree: subject (pronouns, clothing cut), setting and season
  (a swimsuit never meets a snowfield), time of day and light, or style. A pool goes under a branch when it must agree
  with that branch, and stays shared only when every line in it fits every branch that uses it.
- **Several templates per branch** (4–8), each with a different sentence order and a different set of optional
  slots, so prompts don't all read alike.
- **Pools are multiplied, not listed.** Build big spaces by composing small pools, not by writing long finished lines:
  - an outfit line like `__NAME-lib/a/top__ with __NAME-lib/a/bottom__{|, __NAME-lib/a/shoes__}`;
  - put the article inside each line (`a cropped denim jacket`, `an oversized wool coat`), never before the slot,
    so "a"/"an" always fits.
  - Colors and fabrics can be their own pools (`a __NAME-lib/color__ __NAME-lib/fabric__ slip dress`), as long as
    every combination still makes sense.
- **One grammatical shape per pool.** Every line in a pool must fit every template slot that uses it. Write the shape
  as the block's first `#` line:
  - `# shape: participle phrase, no article, no end punctuation`
  - `# shape: noun phrase with its article`
  - `# shape: full sentence ending in a period`
  No line starts with a capital unless its slot begins a sentence. No line ends with a comma or a period unless its
  shape says so.
- **Fragment mode:** the entry's lines (or the branches they pick) are fragments of one shape:
  - a participle or prepositional phrase that slots between commas: `kneeling on one knee, forearm resting across the
    thigh, chin raised toward the light`;
  - no subject, no pronouns, no medium, no light, no trailing punctuation.
  Poses can still be composed: body position × arms or hands × head or gaze × weight or motion detail.
- **Size:** aim for 8–15 pools per branch path with 20–50 lines each, plus 2–6 branches. Even 10 pools of 25 lines
  give 25¹⁰ ≈ 95 trillion combinations, so depth of composition matters more than very long lists. Every line must be
  distinct and visually meaningful: no near-duplicates, no filler. Change the picture, not just the word.

## A correct example (checked by running it through BlomboUI's own parser)

```yaml
poses1: |
  __poses1-lib/pose/standing__
  __poses1-lib/pose/standing__
  __poses1-lib/pose/seated__

poses1-full: |
  __poses1-lib/branch/street__
  __poses1-lib/branch/studio__

poses1-lib:
  branch:
    street: |
      A __poses1-lib/street/medium__ of __poses1-lib/street/subject__ __poses1-lib/pose/standing__{|, __poses1-lib/pose/hands__}. __poses1-lib/street/setting__ __poses1-lib/street/light__
      __poses1-lib/street/subject__ __poses1-lib/pose/seated__ __poses1-lib/street/setting-short__, shot as a __poses1-lib/street/medium__. __poses1-lib/street/light__
    studio: |
      A __poses1-lib/studio/medium__ of __poses1-lib/studio/subject__ __poses1-lib/pose/standing__ against __poses1-lib/studio/backdrop__. __poses1-lib/studio/light__
  pose:
    standing: |
      # shape: participle phrase, no pronouns, no end punctuation
      standing with weight shifted onto one hip, arms loosely folded
      leaning against a brick wall, one boot planted flat behind
      {mid-stride|paused mid-step}, one arm swinging loose
    seated: |
      # shape: participle phrase, no pronouns, no end punctuation
      perched on the edge of a stool, elbows on knees
      sitting cross-legged, palms resting on the knees
    hands: |
      # shape: participle phrase, no end punctuation
      one hand tucked into a coat pocket
      fingers brushing a loose strand of hair from the face
  street:
    medium: |
      # shape: noun phrase, no article (follows "A")
      candid 35mm film photograph
      grainy black-and-white street photograph
    subject: |
      # shape: noun phrase with its article
      a woman in her twenties with short copper hair
      a man in his sixties in a worn tweed coat
    setting: |
      # shape: full sentence ending in a period
      Behind, a rain-dark sidewalk reflects a row of shop signs.
      A narrow cobbled alley stretches away, strung with bare bulbs.
    setting-short: |
      # shape: prepositional phrase, no end punctuation
      on a café terrace
      on the steps of a tram stop
    light: |
      # shape: full sentence ending in a period
      Low golden sunlight rakes in from the left, long shadows across the stones.
      Flat overcast daylight keeps the shadows soft and the colors muted.
  studio:
    medium: |
      high-fashion editorial photograph
    subject: |
      a woman in her thirties with a platinum bob
    backdrop: |
      a seamless crimson paper backdrop
    light: |
      Soft directional key light from above, 85mm lens, shallow depth of field.
```

## Before you answer, check (fix anything that fails)

1. Every `__…__` reference matches a defined key path exactly. List any that don't, then fix them.
2. Every list is a `key: |` block; there are no `- item` lists and no duplicate keys.
3. No key is both a block and a parent of other keys. The entry has its own block, and its parts are under
   `NAME-lib`.
4. No line uses pronouns or callbacks that a branch can't guarantee. No pool line breaks its template's grammar.
5. Nesting is 5 levels or fewer; the longest expansion is under about 250 words.
6. No quality words, no negation lists, no weights, no LoRA tags, and no syntax from rule 2.

## Output

1. **A zip file, `NAME-wildcards.zip`,** holding one file at its root, `NAME.yaml` (UTF-8, LF line endings), with
   the whole pack: nothing omitted, no "…and so on". Write it with your code or file tool, read it back, and check it
   against the list above before you offer the download.
2. **If you can't create files,** give the whole YAML in one ```yaml block instead. If it's too long for one answer,
   split it at a top-level key and stop at a clear "say continue" point; never shorten the lists to fit.
3. Under it, briefly:
   - each pool with its line count;
   - the combination count per entry, as the product per template summed over templates and branches;
   - five sample expansions you worked out by hand (one per branch at least), to show the grammar holds.

## Inputs

- **TOPIC:** [what the pack is about, e.g. "dynamic standing and seated poses" or "cozy autumn café portraits"]
- **NAME:** [the entry wildcard's name, e.g. poses1: lowercase letters, digits and hyphens only]
- **MODE:** [fragment | full | both]
- **FIXED:** [optional: anything every prompt must keep, e.g. "always one adult woman", "always 35mm film photo",
  "anime cel style". Leave empty to vary it.]
- **VALUES:** [optional: values the user types in, in order, e.g. "character, hair color". Leave empty for none.]
- **EXTRA:** [optional: anything else you want: themes to include or avoid, branches, list sizes, references…]
