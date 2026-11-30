"""A dataset's images past its whole repeats (ADR-0023): ai-toolkit lists a dataset's images
`num_repeats` times, and a part balanced by samples can ask for more that isn't a whole pass
(150 of 35 images: 4 repeats and 10 more). `blombo_extra` in the dataset entry is that rest.

Picked once, when the dataset is built: ai-toolkit's file list stays as it is for the whole run
(its workers keep a copy), so the same images are listed once more in every epoch of a run.

    python blombo_extra.py        runs the checks below
"""

import copy
import random


def extra_items(items, count, rng):
    """Copies of the items of `count` files picked from `items` (one dataset's file items, repeats
    and flipped copies included), one per file and flip, so a picked file's copies come along."""
    kinds = {}
    for item in items:
        key = (getattr(item, "flip_x", False), getattr(item, "flip_y", False))
        kinds.setdefault(item.path, {}).setdefault(key, item)
    # Never more than the files ai-toolkit found: it may have left some out.
    picked = rng.sample(list(kinds), min(max(int(count), 0), len(kinds)))
    return [copy.deepcopy(item) for path in picked for item in kinds[path].values()]


def _self_check():
    class Item:
        def __init__(self, path, flip_x=False):
            self.path, self.flip_x, self.flip_y = path, flip_x, False

    files = [f"{n}.png" for n in range(35)]
    listed = [Item(path) for path in files * 4]
    extra = extra_items(listed, 10, random.Random(1))
    # 10 different files, each a new item: 35 × 4 + 10 = 150.
    assert len(extra) == 10 and len({item.path for item in extra}) == 10
    assert all(item not in listed for item in extra)
    assert len(listed) + len(extra) == 150
    # A mirrored dataset: each picked file's mirrored copy too.
    mirrored = listed + [Item(path, True) for path in files * 4]
    extra = extra_items(mirrored, 10, random.Random(1))
    assert len(extra) == 20 and len({item.path for item in extra}) == 10
    assert sum(item.flip_x for item in extra) == 10
    # More asked than there are files: every file once, no error.
    assert len(extra_items(listed, 99, random.Random(1))) == 35
    assert extra_items(listed, 0, random.Random(1)) == []
    assert extra_items([], 5, random.Random(1)) == []
    print("blombo_extra: ok")


if __name__ == "__main__":
    _self_check()
