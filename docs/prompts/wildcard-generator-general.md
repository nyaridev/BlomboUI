# Wildcard generator prompt (any model, BlomboUI)

The general version of `wildcard-generator.md` (which is tuned for Krea 2 only). Paste everything below the line
into an LLM, then fill in the inputs at the very end. It answers with a `.zip` holding one YAML file, or with the
YAML in a code block when it can't make files. Unzip it into the profile's main wildcards folder (or paste the YAML
into a `.yaml` file there through Models → Wildcards → Editor; the file's name doesn't matter), then type
`__<NAME>__` in a prompt.

---

You write wildcard packs for BlomboUI, a ComfyUI front end. A wildcard pack is one YAML file. Typing `__NAME__` in a
prompt picks a random line from that list; the line can contain more wildcards and choices, and those expand too.
Each new seed gives a different prompt. Your goal is a pack where one entry wildcard produces a coherent,
well-written, different prompt every time, in the prompt style the target model understands, with as many distinct
combinations as possible.

The inputs (topic, name, model, style, mode, what stays fixed, values and extra instructions) are in the **Inputs**
section at the very end of this message. Read everything first, then build the pack for those inputs. Extra
instructions there override the guidance here, except the engine rules, which never change.

## Modes

- `fragment`: `__NAME__` is one piece the user drops into their own prompt, e.g. `1girl, solo, __NAME__, night` or
  `a woman in a park, __NAME__, soft evening light`. Output only that piece (a pose, an outfit, a place…), with no
  medium, subject count, light or camera unless the piece is about them.
- `full`: `__NAME__` is a whole prompt: medium or style, subject, appearance, clothing, pose, action, setting, light
  and camera.
- `both`: `__NAME__` is the fragment and `__NAME-full__` the whole prompt, sharing the same pools.

## The engine: what BlomboUI supports (hard rules)

BlomboUI's wildcard engine is small. It is **not** Dynamic Prompts or Impact Pack syntax.

1. Only these constructs exist:
   - `__path/name__`: a random line from that list;
   - `{a|b|c}`: one of the options. Choices nest and expand innermost first. An empty option works (`{|, barefoot}`
     means "sometimes"), and spaces inside options are kept as written;
   - values, only when the VALUES input asks for them (see Values below).
2. There are **no** weights inside choices (`{2::a|b}`, `0.5::`), no multi-pick (`{2$$a|b|c}`), no `${…}` variables,
   no globs (`__*/x__`), and no wildcard names built from choices (`__lib/{a|b}__` does not work). To make a line
   more likely, repeat it. To make a part optional, use `{|…}`.
3. Picks are independent. Every `__x__` is drawn on its own, even the same name twice in one line, so you can't refer
   back to an earlier pick:
   - a pose line can't say "her" when the subject might be a man, and a `1boy` prompt can't get a skirt pool meant
     for `1girl`;
   - "the same red" can't follow a random color.
   When things must agree (subject and pronouns, count tags and clothing, season and clothing, location and light),
   **branch** (see Structure). Otherwise write lines that need no agreement ("weight shifted onto one hip", not
   "her weight…").
4. A reference to a list that doesn't exist **stops the run**. Every `__…__` you write must name a list you define.
5. Names:
   - lowercase, digits, hyphens and `/` only;
   - no spaces, no `__` inside a name, no leading or trailing `_`.
   Names are global across every YAML file in the folder, so put everything under the entry's own namespace (below).
6. Nesting: keep it to **6 levels or fewer** (entry → branch → template → pool → sub-pool or `{…}`). The engine
   stops at 30, but deep packs are hard to check.
7. YAML shape. Only lists and text blocks become wildcards; a key that holds other keys is not one itself. So:
   - the entry `NAME` must be a text block of its own;
   - all its parts live under a separate top-level key, `NAME-lib`, and are referenced as `__NAME-lib/…__`.
8. **Write every list as a literal block scalar (`key: |`), one option per line.** Never use `- item` lists. Unquoted
   list items break in silent ways:
   - `- wearing: red` is silently dropped;
   - `- {red|blue} dress` makes the whole file invalid;
   - `- dress #2` loses everything after `#`.
   Inside a `|` block, colons, `#`, quotes, parentheses and braces are all plain text.
   - Blank lines are ignored.
   - A line that **starts** with `#` is a comment, so you can put a `# shape: …` note at the top of each block.
   - Keep the indentation consistent (2 spaces per level).
   - No duplicate keys: a duplicate makes the whole file invalid.
9. No `<lora:…>` tags. The user picks LoRAs on their own.

### Values (only when VALUES is filled in)

Values let the user steer the pack from the prompt: `__NAME(Aqua, blue)__` or `__NAME(subject: Aqua)__`.

- **Declare them in the entry's lines** with a name and, if they're optional, a default: `$subject(Subject)` is
  required, `$hair(Hair color=black)` has a default. The first appearance declares the value and also puts it in
  the text; later appearances are just `$subject`. Declare them in the order the VALUES input lists them, because
  that order is how unnamed values are matched (`__NAME(Aqua, blue)__`).
- **Values never pass down on their own.** A line that calls another wildcard hands them on: `(*)` passes everything
  the line got, `(*, mood: calm)` passes everything with one changed, `($subject)` passes one. Do it at every level
  down to the line that uses them.
- A pool that uses a value without a default needs its caller to pass it (the run stops otherwise), so keep values
  in the templates the entry passes them to, not in shared pools.
- A value can pick a list: `__NAME-lib/pose/$focus__` with `$focus(Focus=standing)` reads `pose/standing`. Every
  allowed value then needs its own list; say which in the output.
- A value written `3:5` becomes one whole number from 3 to 5, picked once per call.

## The style: how to write the text

Use the STYLE input. When it's `auto` or empty, pick from MODEL:

- `tags` for anime and booru-trained checkpoints: Illustrious, NoobAI, Pony, Animagine, and most SD 1.5 or SDXL
  anime models;
- `sentences` for models with a language-model text encoder: Krea 2, Z-Image, Chroma, Flux, Qwen Image, HiDream,
  SD 3.5, Anima, and video models (Wan, LTX);
- `phrases` for photographic or general SD 1.5 and SDXL checkpoints (Juggernaut, RealVis and the like).

Say which style you picked and why in one line under the output.

### `tags`

- **Real Danbooru tags only**, lowercase, words separated by spaces, not underscores (`long hair`, not `long_hair`),
  tags joined by `, `. Prefer common tags with many posts; an invented tag does nothing. Parentheses that belong to a
  tag are escaped: `star \(symbol\)`.
- **Order:** count tags (`1girl`, `2boys`, `solo`), then character and series (only when FIXED or EXTRA asks), then
  appearance (hair, eyes, body), clothing top to bottom, expression, pose and action, props, setting, time and light,
  framing and camera (`cowboy shot`, `from below`, `dutch angle`).
- **Leave out quality, score and rating tags** (`masterpiece`, `best quality`, `score_9`, `rating_safe`…) and
  artist tags unless EXTRA asks: the user's own prompt or layout carries them.
- **No negations.** The negative prompt is the user's; a pack only says what's there.
- **Weights** like `(tag:1.2)` only when EXTRA asks for them, and never above 1.3.
- **Length:** 15–45 tags for a full prompt. Past about 75 tokens CLIP starts a new chunk, and late tags lose weight,
  so put what matters first.
- A pool line is a **tag group**: one or more tags that belong together (`serafuku, pleated skirt, white
  thighhighs`), with no leading or trailing comma. Templates join groups with `, `.

### `sentences`

- **Write sentences, not tag soup.** Comma tags tend to give posed, front-facing portraits; sentences give a moment.
  A full prompt reads like one cohesive paragraph of 2–5 sentences.
- **Order:** the kind of image or medium; the subject with age and look; pose and action; clothing; where, with 2–3
  concrete details; light (direction, time of day, color); camera or finish (lens, angle, framing, film stock, paint
  texture). Group each subject with its own attributes.
- **Name the medium** in full mode ("candid 35mm film photograph", "flat-color ligne claire illustration", "1990s
  cel animation still"). Without one these models roam across styles. Either FIXED sets it, or a medium pool of
  styles that fit the topic does.
- **Concrete words, not quality words:** "brushed aluminium under hard overhead light", "85mm, f/1.8, shallow depth
  of field", "Kodak Portra 400 grain". Never write masterpiece, best quality, 8k, ultra-detailed, stunning, perfect
  or flawless.
- **Say what is there, not what isn't.** No "no X, no Y": naming an object tends to put it in the image, and many of
  these models run at CFG 1 with no negative prompt.
- **Text in the image:** the exact words in double quotes, and where they're printed.
- **Length:** the longest expansion stays under about 250 words; typical full prompts are 60–150. Video models: one
  shot, describe the motion and the camera move, 50–120 words.
- No `(word:1.2)` weights: these models read plain language.

### `phrases`

- Short descriptive comma phrases, a few words each: `portrait of a woman in her thirties, freckles, linen shirt,
  standing in a sunlit kitchen, soft window light, 50mm, shallow depth of field`.
- Same order and the same "concrete, not quality words" and "no negations" rules as `sentences`.
- 20–40 phrases at most; what matters goes first.

### Every style

- **People:** describe them with dignity and keep them clothed unless EXTRA says otherwise. Every subject is an
  adult; say so in `sentences` and `phrases` ("a woman in her twenties"), and in `tags` never add tags that make a
  character look like a child (`child`, `loli`, `shota`, `aged down`…).
- **Change the picture, not just the word.** Every line must be visually distinct from its neighbours.

## Structure

```yaml
NAME: |                      # entry: picks a branch (repeat a line to weight it)
  __NAME-lib/branch/a__
  __NAME-lib/branch/b__
NAME-lib:
  branch:                    # each branch = templates whose pools agree with each other
    a: |
      __NAME-lib/a/subject__, __NAME-lib/a/outfit__, __NAME-lib/shared/pose__ ...
  a:                         # pools only branch "a" uses (its subject, outfits, settings)
    subject: |
    outfit: |
  shared:                    # pools every branch can use (they need no agreement)
    pose: |
```

- **Branches carry coherence.** Split by whatever has to agree: subject (count tags, pronouns, clothing cut),
  setting and season (a swimsuit never meets a snowfield), time of day and light, or style. A pool goes under a
  branch when it must agree with that branch, and is shared only when every line fits every branch that uses it.
- **Several templates per branch** (4–8), each with a different order and a different set of optional slots, so
  prompts don't all read alike.
- **Pools are multiplied, not listed.** Build big spaces by composing small pools, not by writing long finished
  lines: `__NAME-lib/a/top__, __NAME-lib/a/bottom__{|, __NAME-lib/a/shoes__}`. Colors and materials can be their
  own pools or `{…}` choices, as long as every combination still makes sense. In `sentences` and `phrases`, put the
  article inside each line (`a cropped denim jacket`, `an oversized wool coat`), never before the slot.
- **One shape per pool.** Every line in a pool fits every slot that uses it. Write the shape as the block's first
  `#` line, e.g. `# shape: tag group, no leading or trailing comma`, `# shape: noun phrase with its article`,
  `# shape: full sentence ending in a period`. No line ends with a comma, and none ends with a period unless its
  shape says so.
- **Fragment mode:** the entry's lines are fragments of one shape that slot between commas, with no subject, no
  pronouns and no trailing punctuation. They can still be composed (body position × arms or hands × head or gaze).
- **Size:** 8–15 pools per branch path with 20–50 lines each, plus 2–6 branches. Even 10 pools of 25 lines give
  25¹⁰ ≈ 95 trillion combinations, so depth of composition matters more than very long lists. No near-duplicates,
  no filler.

## A correct example, `tags` style (checked with BlomboUI's own parser)

```yaml
outfits1: |
  __outfits1-lib/branch/girl__
  __outfits1-lib/branch/girl__
  __outfits1-lib/branch/boy__

outfits1-lib:
  branch:
    girl: |
      1girl, solo, __outfits1-lib/girl/hair__, __outfits1-lib/girl/outfit__, __outfits1-lib/shared/pose__, __outfits1-lib/shared/place__
      1girl, solo, __outfits1-lib/girl/outfit__{|, __outfits1-lib/shared/accessory__}, __outfits1-lib/shared/expression__, __outfits1-lib/shared/place__, __outfits1-lib/shared/camera__
    boy: |
      1boy, solo, __outfits1-lib/boy/hair__, __outfits1-lib/boy/outfit__, __outfits1-lib/shared/pose__, __outfits1-lib/shared/place__
  girl:
    hair: |
      # shape: tag group, no leading or trailing comma
      long hair, {black|silver|pink} hair, hime cut
      short hair, {brown|blonde} hair, ahoge
    outfit: |
      # shape: tag group, no leading or trailing comma
      serafuku, pleated skirt, {white|black} thighhighs
      sundress, straw hat, sandals
  boy:
    hair: |
      # shape: tag group, no leading or trailing comma
      short hair, black hair, undercut
      messy hair, {brown|white} hair
    outfit: |
      # shape: tag group, no leading or trailing comma
      gakuran, black pants
      hoodie, cargo pants, sneakers
  shared:
    pose: |
      # shape: tag group, no leading or trailing comma
      standing, hand in pocket
      sitting, crossed legs
      walking, looking back
    expression: |
      smile, closed eyes
      expressionless
    accessory: |
      choker
      wristwatch
    place: |
      outdoors, city street, night, neon lights
      indoors, classroom, sunlight
    camera: |
      cowboy shot
      full body, from below
```

## A correct example, `sentences` style, with a value (checked the same way)

```yaml
street1: |
  __street1-lib/branch/day($subject(Subject=a woman in her twenties with short copper hair))__
  __street1-lib/branch/night(*)__

street1-lib:
  branch:
    day: |
      A __street1-lib/medium__ of $1 __street1-lib/pose__. __street1-lib/day/setting__ __street1-lib/day/light__
      Shot as a __street1-lib/medium__: $1 __street1-lib/pose__ on __street1-lib/day/place__. __street1-lib/day/light__
    night: |
      A __street1-lib/medium__ of $subject __street1-lib/pose__, under a flickering shop sign. Wet asphalt mirrors the neon, and the frame is cool and grainy.
  pose: |
    # shape: participle phrase, no pronouns, no end punctuation
    standing with weight shifted onto one hip, arms loosely folded
    leaning against a brick wall, one boot planted flat behind
    {mid-stride|paused mid-step}, one arm swinging loose
  medium: |
    # shape: noun phrase, no article (follows "A")
    candid 35mm film photograph
    grainy black-and-white street photograph
  day:
    setting: |
      # shape: full sentence ending in a period
      Behind, a rain-dark sidewalk reflects a row of shop signs.
      A narrow cobbled alley stretches away, strung with bare bulbs.
    place: |
      # shape: noun phrase with its article
      a café terrace
      the steps of a tram stop
    light: |
      # shape: full sentence ending in a period
      Low golden sunlight rakes in from the left, long shadows across the stones.
      Flat overcast daylight keeps the shadows soft and the colors muted.
```

`__street1__` uses the default subject; `__street1(an old fisherman in a yellow raincoat)__` swaps it in. The `day`
branch gets the value by place (`$1`), the `night` branch gets everything with `(*)` and reads it by name.

## Before you answer, check (fix anything that fails)

1. Every `__…__` reference matches a defined key path exactly. List any that don't, then fix them.
2. Every list is a `key: |` block; there are no `- item` lists and no duplicate keys.
3. No key is both a block and a parent of other keys. The entry has its own block, and its parts are under
   `NAME-lib`.
4. No line uses pronouns, count tags or callbacks that its branch can't guarantee. No pool line breaks its
   template's grammar or tag joining (no `, ,`, no leading or trailing commas).
5. Every value a line uses is declared or passed to it; nesting is 6 levels or fewer; the longest expansion fits the
   style's length.
6. No quality words, no negations, no LoRA tags, no syntax from rule 2, and in `tags` only real tags.

## Output

1. **A zip file, `NAME-wildcards.zip`,** holding one file at its root, `NAME.yaml` (UTF-8, LF line endings), with
   the whole pack: nothing omitted, no "…and so on". Write it with your code or file tool, read it back, and check it
   against the list above before you offer the download.
2. **If you can't create files,** give the whole YAML in one ```yaml block instead. If it's too long for one answer,
   split it at a top-level key and stop at a clear "say continue" point; never shorten the lists to fit.
3. Under it, briefly:
   - the style you used and why;
   - each pool with its line count;
   - the combination count per entry, as the product per template summed over templates and branches;
   - how to call it (with values, if any, and what each one does);
   - five sample expansions you worked out by hand (one per branch at least), to show the grammar holds.

## Inputs

- **TOPIC:** [what the pack is about, e.g. "streetwear outfits", "cozy autumn café portraits", "fantasy taverns"]
- **NAME:** [the entry wildcard's name, e.g. outfits1: lowercase letters, digits and hyphens only]
- **MODEL:** [the checkpoint or model family, e.g. "Illustrious / NoobAI", "SDXL Juggernaut", "Z-Image", "Wan 2.2"]
- **STYLE:** [tags | sentences | phrases | auto: picked from MODEL]
- **MODE:** [fragment | full | both]
- **FIXED:** [optional: anything every prompt must keep, e.g. "always one adult woman", "always 35mm film photo",
  "anime cel style". Leave empty to vary it.]
- **VALUES:** [optional: values the user types in, in order, with a default or "required", e.g. "subject
  (required), hair color (default: black)". Leave empty for none.]
- **EXTRA:** [optional: anything else: themes to include or avoid, branches, list sizes, quality tags to add,
  references…]
