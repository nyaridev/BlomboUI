# Real-ComfyUI checks

Approved by the owner and run on 2026-10-21 (00:03–00:20) with option A below: Blombo's own managed
slot in `runtime/check-real/`, production build of `main` (53ab7cb) on 127.0.0.1:4391, an RTX 5080
(driver 617.42). **All six checks passed.** The folder was deleted afterwards.

## Results

| # | Check | Result |
|---|---|---|
| — | Slot install (Settings → ComfyUI → Install, CUDA) | Passed in about 2 min: uv, Python 3.12.15, ComfyUI **0.42.1**, PyTorch CUDA 12.8, requirements, verify. ComfyUI started on 8188 (localhost) with blombo-bridge loaded. Models through Models → Manager's queue (face_yolov8m, SAM ViT-B, ControlNet canny, 4x-UltraSharp) all finished; the SD 1.5 checkpoint by direct download |
| 1 | Generate, Hires fix, upscale batch | Passed. First image 20 s with the model load, then **26.6 it/s** (25 steps in under a second). Hires fix 512 → 768 with 4x-UltraSharp, progress split "Sampling" / "Hires fix". Images land with `prompt` + `blombo` metadata and appear in the gallery as they're written. Upscale batch 512 → 1024. With the output folder = the input folder and Skip existing off, `Photo.PNG` stayed byte-identical and the result went to `Photo-out.png` (the case fix from the final pass) |
| 2 | ADetailer | Passed. The notice named Impact Pack and Subpack with their pinned refs; Install took about a minute (including `sam2` from Git), restarted ComfyUI and the check cleared. A portrait: 1 face found, cropped region upscaled 2.8× and redrawn. (A full-body shot with a tiny face: "no detections", image unchanged, as expected) |
| 3 | ControlNet | Passed. controlnet_aux installed from the notice (about 45 s, 47 preprocessors). A gallery image as the control image, Canny: the result follows its pose and layout exactly; "Show map" returned the real Canny map |
| 4 | Caption, dataset prep | Passed. WD14 installed from the notice; the model (311 MB) was fetched into the pack's folder on first run. Sidecar `.txt` captions with the prefix (`mytrigger, 1girl, solo, smile, …`); dataset prep wrote images and captions |
| 5 | Remove background | Passed. Inspyrenet installed; its 351 MB weights went to `runtime/cache/comfy/transparent-background/` (the final pass's cache redirect at work). RGBA PNGs, background transparent (76% of the garden shot), inputs unchanged |
| 6 | blombo-bridge in the real frontend (1.55.18) | Passed. Edit in ComfyUI opened the workflow with Blombo's values and the bar ("Editing SD 1.5 from Blombo"), the token left the address. Steps changed + a Primitive node on the seed → Save to Blombo: "1 changed in ComfyUI". Then seed 555 set in Blombo, reopened: the Primitive showed 555 (the final-pass fix); a steps-only edit saved with the seed kept at 555. Save as copy and Send to Blombo (Workflow menu command) both added workflows. Generating the round-tripped workflow used seed 555. A fetch from ComfyUI's page to a non-bridge `/api` route was refused (403) |

## New image models (2026-11-17)

The Z-Image Turbo, MOSS-Image and Krea 2 Turbo presets, run through Blombo's queue (a throwaway
profile on a throwaway instance) against a separate ComfyUI **0.44.0** started from the installed
slot with only the Dev profile's models folder, on the RTX 5080. Graphs follow ComfyUI's own
templates for each model.

| Preset | Result |
|---|---|
| Z-Image Turbo | Passed. 1024², 8 steps, 29 s with the first model load (sampling 12 s). With Hires fix ×1.5 (resize only, no upscaler): 1536², progress split "Sampling" / "Hires fix", 32 s |
| Krea 2 Turbo | Passed. 1024², 8 steps, 17 s (sampling 14 s) |
| MOSS-Image | Passed. 1024², 25 steps, 60 s (sampling 52 s); it drew a sign's word exactly as prompted |
| Z-Image (base) | Not run: `z_image_bf16.safetensors` isn't downloaded. The graph is Turbo's with a negative prompt, 25 steps and CFG 4 |
| Chroma | Passed. Chroma1-HD fp8, T5 fp8: 1024², 26 steps, 51 s (sampling 44 s) |
| NoobAI, Pony | Passed on Illustrious XL 2.0 (the same SDXL architecture; neither checkpoint downloaded): 14 s and 6 s |
| LTX-2.5 on GGUF | Passed. unsloth's `ltx-2.5-22b-distilled-Q4_K_M.gguf` on the core loader (Blombo swapped in `UnetLoaderGGUF`), the bf16 Gemma 4 encoder, 768×512, 97 frames with sound: 178 s (8 steps at about 20 s each, heavy offloading), peak VRAM **15.8 GB** of 16.3 |
| ComfyUI-GGUF install | Passed on the existing 0.44.0 slot: `prepareSlot` downloaded it at the pinned commit and uv added `gguf` 0.19.0; ComfyUI started from that slot lists `UnetLoaderGGUF`, and the core loader's list offered the `.gguf` file through Blombo |

Not checked on these models: ADetailer and ControlNet (the stages splice in, tests only). The usual
ControlNet models don't fit them: Z-Image's ControlNet is a model patch (Fun Union), not a
ControlNet the stage loads.

## Qwen-VL captions (2026-11-17)

Qwen-VL captioning (now Caption images' and Dataset prep's **Qwen-VL captions instead of WD14
tags**; checked as a preset of its own before it moved there, the same nodes) through Blombo's batch runner (the throwaway instance) on
ComfyUI 0.44.0 started from a copy of the 0.44.0 slot's venv (Python 3.12.15, PyTorch 2.11 cu128),
with ComfyUI-QwenVL and the vision wheel installed the way the installer does (the node's
`requirements.txt` with PyTorch held, then the pinned wheel by hash):

| | Result |
|---|---|
| llama-cpp-python 0.3.49 cu128 (JamePeng) | Installs and loads; `Qwen3VLChatHandler` imports. It caps numpy at 2.3.2, so uv moved numpy 2.5.4 → 2.3.2 |
| The batch check | Nothing missing; text output found |
| Caption images and Dataset prep, Qwen-VL switched on, on a ComfyUI without WD14 Tagger | Passed: 3 captions each, and Dataset prep's cropped images. Blombo folded the switch, so the tagger never reached ComfyUI (it would have refused the graph). With the switch off, the check asks for WD14 Tagger only |
| 3 images, Qwen3-VL 4B Instruct Q8_0 | Passed. The node downloaded the model and its vision projector on first use; 60 s for the first image (load included), about 1 s for each next one. Captions match the pictures |

The old app's prompt makes the model open with a "Subject." line before the caption.

## SeedVR2 upscaling (2026-11-17)

Upscale images through Blombo's batch runner (the throwaway instance) on ComfyUI 0.44.0 started from
the 0.44.0 slot's own venv with no custom nodes at all: SeedVR2 is ComfyUI's own (`nodes_seedvr.py`),
wired as its `utility_seedvr2_*_int8_upscale_image` templates do. Three images (832×1216, two
1024×1024) at Scale 2, RTX 5080 16 GB, results in the Dev profile's `outputs/upscale-check/`:

| | Result |
|---|---|
| The batch screen, SeedVR2 picked, nothing downloaded | 2 models missing, each with Download · huggingface.co (the links the preset carries); both downloaded through the queue into the models folder |
| 4x-UltraSharp | Passed: exact 2× sizes (1664×2432, 2048×2048), about 4 s an image |
| SeedVR2 3B int8 (3.5 GB) | Passed: exact sizes, 24 s for the first image (loading), 6–8 s after. It invents texture: a cliff turns wavy and plastic, fur looks over-processed |
| SeedVR2 7B int8 (8.3 GB) | Passed: 7–10 s an image. Faithful, with real detail added (fur, rock, spray): the default |
| SeedVR2 7B sharp int8 (8.3 GB) | Passed: about 7 s an image. Crisper than 7B, with more grain |

The old app used the numz/ComfyUI-SeedVR2_VideoUpscaler custom pack (Load DiT Model, Load VAE
Model, Video Upscaler nodes); ComfyUI's own nodes need no install. Its exact setup (7B sharp fp16,
36 blocks swapped, tiled VAE, LAB color) on the same images at the same sizes: 44 s for the first,
about 20 s each after, and pictures nearly identical to the built-in 7B sharp int8's (same model,
other precision), which takes 7 s. Outputs keep the input's alpha (RGBA PNGs, also for opaque
images).

**Update, the same day: Upscale images now uses that pack.** ComfyUI's own nodes gave nearly the
same pictures 2–3× faster, but the owner wants the setup the old app ran: ainvfx's
ComfyUI-SeedVR2_VideoUpscaler pinned at `4490bd1` (v2.5.24). That's the commit the old app's clone
of numz's repository is at, and its files are identical to the copy this check ran. The preset uses
the old app's settings (7B sharp fp16, 36 blocks swapped to the CPU, tiled VAE, Lab), with the
models kept loaded between images. The same three images at Scale 2:

| | Result |
|---|---|
| Sizes | Exact 2× (1664×2432, 2048×2048), the resolution worked out from the Scale-sized target's short edge |
| Time | 29 s for the first image (loading), then 15 s and 14 s (the model stays loaded) |
| Pictures | Pixel-identical to the old app's setup run above (mean and max difference 0) |
| The batch screen | Model lists the pack's 10 SeedVR2 models; Color correction is the pack's own setting (Lab by default) |

## Long video quality (2026-11-17)

The Dev profile's 5-part MiniMax H3 character swap from 2026-11-07 (3 s parts, 864×480, 345
frames), run again with the same seed and values through the same setup as above, the results
written into the Dev profile's outputs. Measured from the files (ADR-0021 → Update 2026-11-17):

| | Before | After (10-bit 4:4:4 carried parts) |
|---|---|---|
| A hand-off (the previous part's frames in the next part's file) | 42 dB, one level darker each time | 50 dB, same brightness |
| Part 1's frames in the final video | 34.2 dB | 38.3 dB (the one 8-bit save at the end) |
| Part file size | 0.7 MB a part | 2.2 MB a part (ProRes, tried first: 31 MB, part 5 failed on ComfyUI's 100 MB upload limit) |

Per-part brightness still falls and part 5 is softer, as the driving video does over the same
windows (153.5 → 147.7, sharpness 33 → 28): that's the footage, not the chain.

## Qwen Edit angle presets (2026-12-08)

Both presets on ComfyUI **0.44.0** (RTX 5080) with the five model files in the Dev profile, fetched
through the workflow check's offers. A ranger and a treasure chest were first drawn by the same
graph without the angles LoRA, then each was turned with one seed and three prompts: the preset's
(`<sks>`, camera words, the preset's text), `<sks>` and the camera words, and the camera words
alone (ComfyUI's template). One subject and one seed each, so the comparisons are a sample, not a
rule.

| | Result |
|---|---|
| Character: 45°, 90°, 180° at eye level | Right with every prompt: same outfit, colors and proportions, the quiver and bow where they belong |
| Character: 270° | **Under-turned with every prompt:** a front-left three-quarter view, not a left profile; the quiver is gone and the bow moves to the near hand. The same in the Blombo run below |
| Object: 45° elevated, 90°, 180°, front high-angle | Right with every prompt, shape and materials kept; the back has no lock. How high the camera sits differs a little between prompts with no clear winner; the camera words alone added a side handle at 45° |
| `<sks>` | No visible difference with or without it in this sample |
| The preset's text | Not worse than the others in this sample: kept |
| Through Blombo | Character: XY plot on Camera · Horizontal angle `0, 90, 180, 270`, random seed: front, right and back right, 270° under-turned as above, and the labeled grid; the image's graph joins `<sks>`, the camera node's words and the typed prompt as designed. Object as shipped (45°, 30° above): the right view, design kept, plus a ring handle on the side it invented |
| Time | About 18–20 s an angle once loaded (4 steps), 36 s for the first run with the model load |

**The left side, followed up.** ComfyUI's camera node turns an angle into one of 8 directions:
every value from 248° to 292° gives "left side view", so 250 or 260 draws exactly what 270 does,
and 225°–247° gives "back-left quarter view". Three seeds on the ranger, the preset's prompt each
time:

| Prompt | Result (all three seeds alike) |
|---|---|
| "left side view" (248°–292°) | A front-left three-quarter view, never a profile; the quiver is hidden |
| "back-left quarter view" (225°–247°) | Nearly from behind, quiver and bow right |
| "left side view" + "full profile, facing left" | A right profile: the wrong side ("left" read as the face's direction) |
| "left side view" + "the camera sees the character's left side, her left arm closest to the viewer" | A left profile, but two seeds added a huge arm in the foreground |
| "left side view" + **"full profile, the character faces the right edge of the image"** | **A left profile** on every seed (face, chest and feet side-on, the face toward the image's right); the quiver shows on two |

The chest's "left side view" was already a left end with the lock just showing at the front edge,
and its "back-left quarter view" came out as the plain end too, so only the character preset
changed: its **Left profile** node (ComfyUI's Replace Text (Regex), preset version 3) adds that
phrase to the end of a prompt that starts with `<sks> left side view`, so a `0, 90, 180, 270` plot
needs nothing typed. Installed fresh in the Dev profile and run as that plot through Blombo (seed
424242): front, right and back as before, and 270° now a left profile, nearly the same picture as
the phrase typed by hand (mean pixel difference 1.4 of 255: run-to-run noise).

One fix came out of the first round: the workflow check's catalog downloads went
into the catalog's own subfolder (`vae/qwen-image/`), where the workflow doesn't look; they now go
where the workflow names the file.

## Ideogram 4.6 presets (2026-12-11)

Both presets through Blombo's queue in the Dev profile on a new managed slot, ComfyUI **0.48.0**
(PyTorch 2.14.1 cu130, the first release with Ideogram 4.6's nodes), RTX 5080 16 GB. The four files
(int8 backbone and Qwen3-VL-8B, the magic prompt LoRA, the FLUX.2 VAE, 18.7 GB) came through the
workflow check's offers; the two from the gated `ideogram-ai/Ideogram-4.6-dev-Comfy` repo needed the
profile's Hugging Face key, which these downloads didn't send before (now any Hugging Face link
does). The graphs follow ComfyUI's two Ideogram 4.6 templates.

| | Result |
|---|---|
| Text to image, magic prompt on, 1152 × 1728 | Passed: 51 s with the model loads, 14 s sampling (12 steps). "BLOMBO" and "LIVE IN KYOTO" spelled right. The rewriter's JSON caption (kept as the run's text) added two lines of copy nobody asked for and made the night street a day street |
| The same seed, magic prompt off | Passed: 21 s. The prompt as written: night street, both lines exact, nothing added. The umbrella's pole crosses her face |
| Edit: a studio portrait into "a warm bookstore" | Passed: 64 s, 1360 × 768 kept. Background replaced; snapback kept the face, hair and sweater (mean difference 0.8 of 255 on the face), so "adjust the light" barely shows on him |
| Edit: the second poster's headline to "IDEOGRAM" | Passed: 47 s. Same cream condensed letters; below the headline a mean difference of 1.3 of 255, 1.8 % of pixels moved more than 15 levels |
| VRAM | Peak 15.2 GB of 16.3 on the card (about 2.8 GB of it other apps'); ComfyUI offloads, nothing ran out |

Not checked on the real model: Hires fix, ADetailer and ControlNet (they splice into a valid graph
in tests; their KSampler doesn't use Ideogram's scheduler), LoRAs (the compile test only), the bf16
pair. The edit also ran once from the Generate screen: 30 s with the models loaded.

Found on the way:

- A profile with SageAttention on, switched to a fresh slot, stops ComfyUI at start: the new slot
  hasn't got the `sageattention` package. The Dev profile now runs on default attention.
- The converter didn't know ComfyUI's growing inputs (`images.image0`) or a resize option newer
  than the fake ComfyUI's node list, so Edit in ComfyUI opened the edit preset without its picture
  links (and the shipped MiniMax H3 swap without its references, and the math nodes' `values.a`…
  in three presets). Fixed: both directions carry them, and the bridge makes a canvas again when it
  lacks a socket its run graph links. Checked on 0.48.0's frontend: the links show, and Save to
  Blombo stored a run graph the same as the preset's, node for node. A UI file with these nodes
  imported before the fix lost the links in its run graph: import it again.
- The size block's "Above ~1.5 MP, SDXL-family models often duplicate subjects" note shows on
  Ideogram's 2 MP default, which it is made for.

## Outside BlomboUI's folder

Directory snapshots of `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%` (and `.cache`) and every folder
under the owner's AI folder (models, outputs, the old ComfyUI install), before and after: nothing from
the check. No Hugging Face, torch, Ultralytics, uv, pip or transparent-background folders appeared or
changed (they went to `runtime/cache/comfy/`), and nothing on that drive changed. The only leak: uv left four empty `uv-setuptools-*.lock` files in
`%TEMP%` while building packs from source (deleted). Fix handed to the follow-up session: the slot's
processes get `TMP`/`TEMP` inside `runtime/cache/comfy/tmp`.

## Findings

- **Disk:** a CUDA slot with all five packs takes 13.6 GB: the venv 6.3 GB **plus uv's cache 7.3 GB**,
  because installs copy (`UV_LINK_MODE=copy`) and the cache is kept for later installs. Models were
  3.2 GB; total 17.4 GB for the run. **Decided (owner): hardlink installs.** Slot and pack installs now
  hardlink packages from the cache (`uvLinkMode()` in `services/comfy/uv.ts` probes a link between the
  cache and the slot first and falls back to copies when it can't, e.g. a folder junctioned to another
  drive), so a new slot costs its packages once. The PyTorch constraints file is unchanged. The slot
  from this run was installed with copies and keeps them until it's reinstalled (not done; it needs
  the owner's OK). Not measured on a real install yet.
- Model names in subfolders come back from ComfyUI with Windows separators
  (`1.5\control_v11p_sd15_canny_fp16.safetensors`); stages pass them through as ComfyUI listed
  them, which worked.
- Images have no `workflow` (UI graph) chunk, only `prompt` and `blombo`, as in Phase 1: File Info
  can rebuild a workflow from the prompt graph, not reopen the canvas layout.

## The plan as approved

Sizes below were read from the sources on 2026-10-20 (HEAD requests only).

## What changed since Phase 1

- The owner's ComfyUI-Easy-Install is no longer where Phase 1 found it (that folder now holds only
  `output_` and `output_comfy`). There's no managed slot in `runtime/comfyui/` either. The owner's
  models folder still has no checkpoints.
- So there are two ways to get a ComfyUI:
  - **A (recommended): Blombo installs its own managed slot** into a throwaway `--runtime`. This is
    what the stage and batch Install buttons need anyway (packs and their Python packages go into
    the slot's own venv), and it also checks the in-app installer and the bridge's install-on-start.
    Nothing outside the temp folder is touched.
  - **B: the owner's own ComfyUI**, if it lives somewhere else now, run like in Phase 1: spare port,
    every writable folder in a temp dir, `--disable-all-custom-nodes`, `--database-url` to a temp
    SQLite. That can only cover checks without custom nodes (1 and 6 below): installing a pack's
    Python packages would change that install's environment, and blombo-bridge is a custom node.

## How it would run (option A)

1. A temp folder `runtime\check-real\` (inside the repo's gitignored
   `runtime/`, so it stays portable) with `data\`, `runtime\`, `models\`, `outputs\`, `inputs\`.
2. `node src/server/main.ts --dev --port 4391 --open none --data <tmp>\data --runtime <tmp>\runtime`
   and Vite on 4392, real Civitai not needed (`--civitai http://127.0.0.1:9`).
3. A throwaway profile pointing at `<tmp>\models`, `<tmp>\outputs`; Settings → ComfyUI → install a
   managed slot (CUDA). Models go into `<tmp>\models` through Models → Manager where the catalog has
   them (that also checks real downloads, resume and hash checks), otherwise by direct download.
4. After each check: note what passed; at the end stop ComfyUI and the server, compare
   `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%\.cache` and the owner's AI folder before and after (the
   final pass moved the libraries' caches into `runtime/cache/comfy/`; this proves it), then delete
   the temp folder.

ComfyUI listens on 127.0.0.1 only. No Civitai key is used.

## What would be downloaded

### The slot (option A only), about 2.9 GB

| What | Source | Size |
|---|---|---|
| ComfyUI, latest release source zip | github.com/comfyanonymous/ComfyUI (release archive) | about 10–20 MB |
| uv | github.com/astral-sh/uv releases | 14.5 MB |
| CPython 3.12 (through uv) | astral-sh/python-build-standalone | about 30 MB |
| PyTorch 2.11 CUDA 12.8 + torchvision + torchaudio | download.pytorch.org/whl/cu128 | 2,626 MB + about 15 MB |
| ComfyUI's requirements (frontend package, transformers, safetensors, …) | PyPI | about 250 MB |

### Per check

| # | Check | Packs (pinned) and their Python packages | Models | Download |
|---|---|---|---|---|
| 1 | Generate + Hires fix + the upscale batch | none | `v1-5-pruned-emaonly-fp16.safetensors` 2,034 MB (huggingface.co/Comfy-Org/stable-diffusion-v1-5-archive); `4x-UltraSharp.pth` 63.9 MB (huggingface.co/Kim2091/UltraSharp) | 2.1 GB |
| 2 | ADetailer (face) | Impact Pack @429d0159, Impact Subpack @50c7b71a (GitHub zips, about 30 MB); ultralytics, segment-anything, **sam2 from git** (needs Git on PATH), transformers, opencv, scipy, scikit-image, matplotlib: about 400 MB | `face_yolov8m.pt` 49.6 MB (huggingface.co/Bingsu/adetailer); `sam_vit_b_01ec64.pth` 357.7 MB (dl.fbaipublicfiles.com, Meta) | about 0.85 GB |
| 3 | ControlNet (Canny, no preprocessor model) | comfyui_controlnet_aux @a587a4c1 (about 40 MB); onnxruntime-gpu, mediapipe, scikit-learn, trimesh, opencv, …: about 500 MB | `control_v11p_sd15_canny_fp16.safetensors` 689.1 MB (huggingface.co/comfyanonymous/ControlNet-v1-1_fp16_safetensors) | about 1.2 GB |
| 4 | Caption and dataset prep batches | WD14 Tagger @9e0a6e70 (under 1 MB); onnxruntime about 15 MB | `wd-v1-4-moat-tagger-v2` model.onnx 311.1 MB + selected_tags.csv 0.2 MB (huggingface.co/SmilingWolf), fetched by the pack on first run | about 0.33 GB |
| 5 | Remove background batch | Inspyrenet Rembg @87ac452e (under 1 MB); transparent-background (+ timm, kornia): about 50 MB | InSPyReNet `ckpt_base.pth` about 370 MB, fetched by transparent-background on first run | about 0.42 GB |
| 6 | blombo-bridge in the real ComfyUI frontend (Edit in ComfyUI, Save to Blombo, Save as copy, Send to Blombo) | none (copied into the slot on start) | uses the model from check 1 | 0 |

**All of it: about 7.8 GB** (2.9 GB slot + 4.9 GB packs, packages and models), all inside the
temp folder and deleted afterwards. A smaller first round, checks 1, 4 and 6: about 5.3 GB.

## What each check proves

1. Real images through the queue with live progress, it/s per stage, Hires fix's second pass and
   the upscale batch's results; the gallery picks them up as they land.
2. Install from the ADetailer notice into the managed slot (pinned refs, uv, restart), then a face
   fix on a generated portrait; the dry-run check clears once the models are there.
3. The same for ControlNet with a gallery image as the control image and the Canny preprocessor.
4. Captions written as sidecar `.txt` next to copies of the input images, with the prefix.
5. Cut-outs written as PNGs into the output folder, inputs untouched.
6. The bridge bar appears in the real frontend, Save to Blombo reports changes, a primitive-fed
   seed isn't reported as changed (fixed in the final pass), Send to Blombo imports.

## Known risks

- Impact Pack's `sam2` comes from GitHub source: without Git the install fails with a pip error
  (Blombo shows it in the install log). That's a finding about the pack, not a reason to skip.
- First runs of checks 4 and 5 download weights from inside ComfyUI; their progress shows only in
  ComfyUI's log view.
- PyTorch 2.11 needs a recent NVIDIA driver for CUDA 12.8.
