"""A caption's tag changes for one training step, as OneTrainer makes them (ADR-0023).

ai-toolkit only splits on commas, drops each tag at one rate and shuffles every tag, the kept ones
too. A dataset's text augmentation in BlomboUI is OneTrainer's (mgds's DropTags, CapitalizeTags
and ShuffleTags, in that order): its own tag delimiter, the first tags kept in place, dropout by
Full, Random or Random weighted with special tags that are never dropped (whitelist) or the only
ones dropped (blacklist), optionally as regexes, and random capitalization. blombo_run.py hands
each caption here; this file needs no torch, so it can be checked on its own:

    python blombo_captions.py

The trigger word and its placeholders keep their case: ai-toolkit adds the trigger word in front
of a caption that doesn't hold it as written, so a re-cased copy would make it appear twice.
"""

import re
import string

DROPOUT_MODES = ("full", "random", "weighted")
SPECIAL_MODES = ("none", "whitelist", "blacklist")
CAPS_MODES = ("capslock", "title", "first", "random")
# Placeholders ai-toolkit replaces with the trigger word.
PLACEHOLDERS = ("[trigger]", "[name]")
REGEX_CHARS = set(".^$*+?{}[]|()\\")


def split_tags(text, delimiter):
    return [tag.strip() for tag in text.split(delimiter) if tag.strip()]


def special_tags(options):
    """The entry's special tags: a list (BlomboUI's), or text split on the tag delimiter."""
    special = options.get("special") or []
    if isinstance(special, str):
        return split_tags(special, options.get("delimiter") or ",")
    return [str(tag).strip() for tag in special]


def special_matcher(patterns, regex):
    """Whether a tag is special. Regex mode (OneTrainer's): a pattern with regex characters must
    match the whole tag, or the tag without its weighting parentheses; a pattern that isn't a
    valid regex, or has none of those characters, must equal one of them."""
    patterns = [p for p in patterns if p]
    if not regex:
        plain = set(patterns)
        return lambda tag: tag in plain
    compiled, plain = [], set()
    for pattern in patterns:
        if any(c in REGEX_CHARS for c in pattern):
            try:
                compiled.append(re.compile(pattern))
                continue
            except re.error:
                pass
        plain.add(pattern)

    def matches(tag):
        stripped = tag.strip("()")
        if tag in plain or stripped in plain:
            return True
        return any(r.fullmatch(tag) or r.fullmatch(stripped) for r in compiled)

    return matches


def drop_tags(tags, p, mode, special_mode, is_special, rand):
    """The tags past the kept ones that stay. Full: with chance `p`, every one goes (but the
    whitelist, or all but the blacklist). Random: each goes with chance `p`. Random weighted: the
    chance grows from p/n for the first to `p` for the last."""
    if p <= 0:
        return tags
    if special_mode == "whitelist":
        may_drop = lambda tag: not is_special(tag)  # noqa: E731
    elif special_mode == "blacklist":
        may_drop = is_special
    else:
        may_drop = lambda tag: True  # noqa: E731
    if mode == "full":
        return [t for t in tags if not may_drop(t)] if rand.random() < p else tags
    n = len(tags)
    out = []
    for i, tag in enumerate(tags):
        chance = p * (i + 1) / n if mode == "weighted" else p
        if not (rand.random() < chance and may_drop(tag)):
            out.append(tag)
    return out


def recase(tag, modes, rand):
    """One of the modes, picked at random: ALL CAPS, Title Case, First word, rAnDoM letters."""
    mode = rand.choice(modes)
    if mode == "capslock":
        return tag.upper()
    if mode == "title":
        return string.capwords(tag)
    if mode == "first":
        return tag.capitalize()
    return "".join(c.upper() if rand.random() < 0.5 else c.lower() for c in tag)


def change_caption(text, options, rand, trigger=None, matcher=None, once=False):
    """The caption for one step. `options` is the dataset entry's `blombo_text` (config.ts);
    `rand` a random.Random-like source; `matcher` a cached special_matcher. With nothing to do it
    comes back untouched: splitting and joining again would change a written caption's spacing.
    `once`: the caption is encoded one time for the whole run (cached captions), so no tag is
    dropped: it would stay dropped (ai-toolkit skips its own token dropout the same way)."""
    shuffle = options.get("shuffle", False)
    dropout = 0 if once else float(options.get("dropout", 0) or 0)
    lowercase = options.get("lowercase", False)
    caps = float(options.get("caps", 0) or 0)
    modes = [m for m in options.get("caps_modes", CAPS_MODES) if m in CAPS_MODES]
    if not (shuffle or dropout > 0 or lowercase or (caps > 0 and modes)):
        return text
    delimiter = options.get("delimiter") or ","
    keep = max(0, int(options.get("keep", 0) or 0))
    special_mode = options.get("special_mode", "none")
    if matcher is None:
        matcher = special_matcher(special_tags(options), options.get("regex", False))

    def protected(tag):
        lower = tag.lower()
        return any(p in lower for p in PLACEHOLDERS) or bool(trigger and trigger in tag)

    tags = split_tags(text, delimiter)
    kept, rest = tags[:keep], tags[keep:]
    rest = drop_tags(rest, dropout, options.get("dropout_mode", "random"), special_mode, matcher, rand)
    tags = kept + rest
    if lowercase:
        tags = [t if protected(t) else t.lower() for t in tags]
    if caps > 0 and modes:
        tags = [
            recase(t, modes, rand) if not protected(t) and rand.random() < caps else t for t in tags
        ]
    if shuffle:
        moving = tags[keep:]
        rand.shuffle(moving)
        tags = tags[:keep] + moving
    joiner = delimiter if delimiter.endswith(" ") else delimiter + " "
    return joiner.join(tags)


def _self_check():
    import random

    class Fixed:
        """random() always `value`; choice the first; shuffle reverses."""

        def __init__(self, value):
            self.value = value

        def random(self):
            return self.value

        def choice(self, items):
            return items[0]

        def shuffle(self, items):
            items.reverse()

    caption = "mychar, smiling, red hair, outdoors"
    # Nothing on: untouched, spacing and all.
    assert change_caption("a ,b", {}, Fixed(0)) == "a ,b"
    # Shuffle keeps the first tags in place.
    assert change_caption(caption, {"shuffle": True, "keep": 1}, Fixed(0)) == (
        "mychar, outdoors, red hair, smiling"
    )
    # Its own delimiter, joined back with a space.
    assert change_caption("a|b|c", {"shuffle": True, "delimiter": "|"}, Fixed(0)) == "c| b| a"
    # Random: every tag past the kept one goes at chance 1, none at chance 0.
    every = {"dropout": 1, "dropout_mode": "random", "keep": 1}
    assert change_caption(caption, every, Fixed(0.5)) == "mychar"
    assert change_caption(caption, {**every, "dropout": 0.4}, Fixed(0.5)) == caption
    # Encoded once (cached captions): nothing dropped, still shuffled.
    assert change_caption(caption, every, Fixed(0.5), once=True) == caption
    assert change_caption(caption, {**every, "shuffle": True}, Fixed(0.5), once=True) == (
        "mychar, outdoors, red hair, smiling"
    )
    # Weighted: chances 0.2, 0.4, 0.6 for the three after the kept one; a draw of 0.5 drops the last.
    weighted = {"dropout": 0.6, "dropout_mode": "weighted", "keep": 1}
    assert change_caption(caption, weighted, Fixed(0.5)) == "mychar, smiling, red hair"
    # Full: all or nothing.
    full = {"dropout": 0.5, "dropout_mode": "full", "keep": 1}
    assert change_caption(caption, full, Fixed(0.1)) == "mychar"
    assert change_caption(caption, full, Fixed(0.9)) == caption
    # Whitelist: never dropped; blacklist: the only ones dropped.
    white = {**every, "special_mode": "whitelist", "special": "red hair"}
    assert change_caption(caption, white, Fixed(0.5)) == "mychar, red hair"
    black = {**every, "special_mode": "blacklist", "special": ["red hair"]}
    assert change_caption(caption, black, Fixed(0.5)) == "mychar, smiling, outdoors"
    # Regex: the whole tag, or the tag without its weighting parentheses; not part of one.
    photo = "a, photo, photograph, (photon), telephoto"
    regex = {"dropout": 1, "special_mode": "blacklist", "special": "photo.*", "regex": True}
    assert change_caption(photo, regex, Fixed(0.5)) == "a, telephoto"
    # A bad regex is matched as written.
    bad = {**regex, "special": "photo("}
    assert change_caption("photo(, x", bad, Fixed(0.5)) == "x"
    # Lowercase and capitalization leave the trigger word and its placeholder alone.
    lower = {"lowercase": True}
    assert change_caption("MyChar, Red Hair, [trigger]", lower, Fixed(0), "MyChar") == (
        "MyChar, red hair, [trigger]"
    )
    caps = {"caps": 1, "caps_modes": ["capslock"]}
    assert change_caption("MyChar, red hair", caps, Fixed(0), "MyChar") == "MyChar, RED HAIR"
    assert recase("red hair", ["title"], Fixed(0)) == "Red Hair"
    assert recase("red HAIR", ["first"], Fixed(0)) == "Red hair"
    # The modes' results with a real random source stay the same letters.
    mixed = recase("red hair", ["random"], random.Random(1))
    assert mixed.lower() == "red hair"
    print("blombo_captions: ok")


if __name__ == "__main__":
    _self_check()
