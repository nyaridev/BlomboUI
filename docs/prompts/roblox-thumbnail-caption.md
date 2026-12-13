# Roblox thumbnail caption prompt (Qwen-VL, BlomboUI)

For captioning a mixed set of Roblox game thumbnails (3D renders, cartoon and anime art, raw in-game screenshots,
polished and low effort) to train one LoRA. Built on Caption images' default sentence formula. Paste everything below
the line into **Caption images** (or **Dataset prep**) → Sentences instead of WD14 tags on → **Qwen-VL · Custom
prompt**. The trainer puts the trigger word in front of every caption.

The style and quality slots take a word from a fixed list, so the LoRA learns them as switches you can prompt
("3D render, polished") instead of averaging every thumbnail into one look.

---

Caption provided Roblox game thumbnail with following formula:

[style], [quality], [shot type] of [main subjects].
[pose / action / expression], [outfit / accessories], [other characters, pets, vehicles, items],
[text in quotes, with color and position], [thumbnail effects], [environment / background],
[lighting], [camera / DoF], [color treatment].

[style] is one of: 3D render, 2D cartoon illustration, anime illustration, in-game screenshot, mixed.
[quality] is one of: polished, average, low effort.
Call Roblox characters "Roblox avatar". Quote every word of text exactly as written. Skip a slot that isn't in the image.

Output only the caption. No comments and notes allowed.
