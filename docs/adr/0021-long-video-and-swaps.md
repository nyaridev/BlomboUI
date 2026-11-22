# ADR-0021: Long video as chained extend parts, smooth motion, character swaps, attention

**Status:** Accepted (built)
**Date:** 2026-11-06
**Deciders:** nyaridev

## Context

Every video workflow (Wan 2.2 5B and 14B, LTX-2.3, MiniMax H3) makes one clip of 2–5 s. The owner
asked for:

- longer videos on every video model;
- swapping a character into a video (SCAIL 2 with its relight LoRA, MiniMax H3's swap LoRA);
- smoother video (frame interpolation);
- faster generation (Comfy Kitchen and other attention backends).

ComfyUI 0.44 has the core nodes for all of it: `LoadVideo`, `GetVideoComponents`,
`ImageFromBatch`, `BatchImagesNode`, `AudioConcat`, `TrimAudioDuration`, `ColorTransfer`,
`FrameInterpolate`, `WanSCAILToVideo`, `SAM3_VideoTrack`, `MiniMaxH3AddGuide`,
`MiniMaxH3ReferenceToVideo`. It also has `--use-ck-attention`, `--use-sage-attention` and
`--use-flash-attention`. No custom node pack is needed.

## Decision

- **Continue a video is a source mode** (`extend`). There is one package per model
  (`source-*-extend`), each with the same shape:
  - the old video's last K frames start the new part: Wan's start images, LTX's in-place latent,
    H3's guide clip with its sound;
  - after decoding, the new frames' colors are matched to the old last frame (`ColorTransfer`,
    `uniform`: one transform from all the new frames, so changes within the part stay), since a
    new part drifts in color and the join shows it; SCAIL uses `per_frame`, as ComfyUI's template
    does;
  - the first K new frames are dropped and the old frames go in front;
  - the old sound goes in front of the new sound (trimmed by K / fps).

  So **each part's file is the whole video so far**. New ports make this generic: `SOUND` (the
  audio into the video maker) and `AUDIO_VAE`.
- **Long video is a script** (Scripts → Long video: 2–8 parts, a prompt per part).
  `services/longvideo.ts` queues one part at a time in the normal queue, as one group. Each next
  part is queued as `extend` from the last part's video, copied into the profile as a stage
  video.
  - The parts before the last are saved in the workflow's `segments/` folder, which the gallery
    hides (`gallery.excludeSegments`).
  - Smooth motion runs on the last part only.
  - Cancelling the group, a failed part, or a profile switch ends the chain.

  Chosen over one big graph per length (it can't grow past VRAM and needs a graph per count) and
  over sliding-window custom nodes (a pack per model).
- **Smooth motion is a stage** (`smooth`, after decoding): `FrameInterpolate` with RIFE or FILM at
  2–4×. The package's new `roles` field sets the workflow's `video.fps` binding to fps ×
  multiplier, so the length and the sound stay the same. Where the frame rate comes in linked
  instead (the SCAIL swap takes its input video's), the package multiplies it in the graph (port
  `FPS`). It's a pass tab on video workflows.
- **Character swaps are presets**:
  - `scail2-replace`: SCAIL 2 with its DPO and relight LoRAs, a 6-step distill LoRA, and SAM 3.1
    to find who to replace.
  - `minimax-h3-swap`: H3's reference to video with the Character Swap LoRA and the reference
    turbo LoRA.

  Both make the input video's shape at a megapixel count (`video.megapixels`, scaled with
  `ImageScaleToTotalPixels` to 32 px steps), never a fixed size: a fixed landscape size cropped a
  portrait video to its middle and lost the person. SCAIL pads the character picture to that
  shape (`ResizeAndPadImage`) instead of letting `WanSCAILToVideo` crop it. Relight is a switch
  times a strength, so off is strength 0, which ComfyUI's LoRA loader skips.

  Both read only a window of the input video (Start at, Length in seconds): a `Video Slice`
  right after the `LoadVideo` cuts it before `GetVideoComponents` decodes it, since decoding a
  whole long file (a 10-minute 540p video is about 100 GB of frames) filled the memory. SCAIL
  makes at most 81 frames per run; a longer window runs in parts on a plain click, as a Long
  video chain, each part reading only its own window (from 5 frames before the end of the video
  so far, by its frame count and rate, which the MP4's header gives). SCAIL makes the video at
  its input's frame rate. H3 reads its reference as 24 fps whatever the file's rate is, so a
  60 fps video came out slowed down. The H3 swap resamples the window to 24 fps first:
  `VideoFrameSample` (uniform) picks `round(frames × 24 / fps)` evenly spaced frames. It needs a
  video, so the window's frames go through `CreateVideo` first. Core ComfyUI has no node that
  resamples frames, and `VideoFrameSample` on the cut file would read from the file's start. A
  video under 24 fps keeps its frames, since uniform sampling can't add frames. They share the
  built-in **Character swap** layout (`presets/layouts/swap.json`), which puts these settings on
  the First pass card.

  Their picture and video inputs are bindings (`image.input`, the new `video.input`, binding type
  `video`) that Generate shows as file wells. A value that is a stage file name is uploaded to
  ComfyUI before the run.
- **Long SCAIL** uses `source-scail2-extend`: it links the video so far `into`
  `WanSCAILToVideo.previous_frames`. A package's `roles` can now also link a binding to one of
  its own nodes: the driving video's slice (`video.offset`) starts at the video so far's frame
  count minus 5.
- **Attention is a launch option of the profile** (`profile.launch`: default, Comfy Kitchen,
  SageAttention, FlashAttention, plus Comfy Kitchen's Triton kernels), passed to managed slots
  only. Settings → ComfyUI offers only the backends the slot can import, and installs
  SageAttention (Windows wheels pinned by SHA-256) as a pip-only pack through the stage
  installer.

## Consequences

- Any video model with a first-frame path can get a `source-<model>-extend` package; the chain
  needs nothing else.
- A part with Smooth motion on can't be continued at the same frame rate: continue the unsmoothed
  parts, and smooth the last.
- Both swaps continue: H3's extend package also fits its reference to video node, and sets the
  reference window like SCAIL's (`roles`). Parts (Long video's, shown under Length on the swap
  card) repeats Length: N parts of L seconds read N × L of the input video, less the 5 frames each
  next part shares, and the chain passes that whole window and L to the splicer
  (`SourceSettings.window`) so each part reads the next L. SCAIL still makes at most 81 frames a
  run, so a part longer than that runs in several. H3 rounds each part to its 17k + 5 frame grid,
  so the total can be a little shorter or longer than N × L.
- SCAIL keeps the driving video's whole sound track, as ComfyUI's template does.

## Update 2026-11-17: parts that don't wear out

The owner saw multi-part swaps (H3 and others) get worse the more parts there were. Measured on a
5-part H3 swap from the Dev profile:

- **Re-saving.** Every part's file is the whole video so far, saved again as H.264. Part 1's frames
  fell from 42 dB (in part 2's file) to 34 dB (in the final file), about 2.5 dB per part. Most of
  it is 4:2:0 color, not compression: re-encoding the same frames six times loses about 14 dB even
  at CRF 0, while H.264 4:4:4 at CRF 0 keeps 52 dB and ProRes 4444 ends at 49.5 dB.
- **Drift.** Brightness fell part by part, and `uniform` matching pulls every new frame toward the
  old last frame's colors, so a part that moves somewhere darker or brighter is pushed off, and
  the next part starts from that.

Decided:

- **The parts the chain continues from are saved at 10 bits in full color** (compile's `carried`,
  `CARRIED_VIDEO` and `CARRIED_FRAMES` in `nodes.ts`): H.264 at CRF 10, the Create Video that
  feeds the save set to `chroma_subsampling: 444` and `bit_depth: 10` (Save Video re-encodes with
  them). The darkening turned out to be ComfyUI's 8-bit save: it truncates `frame * 255` instead of
  rounding, so every save darkens the frames by about one level, and each new part starts from
  the darker frames. Measured through ComfyUI's own save and load, five saves of a 73-frame part:
  8-bit 4:2:0 (before) 32.3 dB and 5.1 levels darker, 8-bit 4:4:4 33.4 dB and 4.9 darker,
  10-bit 4:4:4 44.4 dB and 0.02 darker, all at about 2.2 MB a part (0.7 MB before). Only the last
  part is saved the usual way. ProRes 4444 was tried first, but at 31 MB a part the whole video so
  far passed ComfyUI's 100 MB upload limit at part 5. Browsers don't play 4:4:4 H.264, which
  doesn't matter for segments (hidden from the gallery). Blombo's own slots start with
  `--max-upload-size 2048`, and a 413 from a ComfyUI of your own says to raise it.
- **Colors are matched on the overlap frame** (`ColorTransfer` `target_frame`, index K − 1, the new
  frame that shows the old last frame) in every extend package: one transform that lines that
  frame up, applied to all the new frames, so the seam matches and the rest of the part keeps its
  own changes.
- The MP4 reader takes QuickTime's second handler box (`minf`'s data handler) into account, so a
  `.mov` stage video's frames and frame rate are read.

## Update 2026-11-22: H3 swap, Fast and Quality

The owner asked for a faster and better MiniMax H3 swap. About 30 variants were run on the Dev
profile (two clips, one seed each, an RTX 5080 with PyTorch cu128), and the results are in the Dev
gallery (`h3-swap-compare/`). Decided (`presets/workflows/minimax-h3-swap`, preset version 2):

- **Fast and Quality** are one `$Quality` If/Else Switch (node 70) after sampling, shown as two
  buttons on the swap card (Fast, off, by default). Each side has its own turbo LoRA, scheduler,
  guider and sampler; `foldSwitches` drops the side not picked before stages splice in, so the
  extend package, Long video and the stage check see one sampler as before (`sourceModes` folds
  them too). Steps shows in Fast only.
  - **Fast:** lightx2v's ref2v turbo 4-step v1.0 at 4 steps. About 90 s for 3 s at 0.48 MP
    (55 s sampling), against 180–220 s for version 1, and the swap looked the same.
  - **Quality:** the FL2V turbo 8-step v1.0 the swap LoRA's author tests with, and only the
    person redrawn: SAM 3.1 tracks them, and blombo-bridge's `BlomboH3KeepSource` puts the source
    video's latent outside their mask (grown 64 px) with a noise mask on H3's nested latent (the
    way H3 Relay's ApplyEditMask does). The room stays the real footage (35.7 dB against the
    source on a background patch, 28.0 dB without the mask). About 250 s. Frames where tracking
    finds nobody take the nearest tracked frame; nobody at all is an error that says to pick Fast.
- **The reference video is no bigger than the output** (`ImageScale` to the size the run makes,
  never above the source's): H3 attends to every reference token at every step, and a 720×1280
  reference for a 544×960 run cost 1.5–2× the sampling time for no visible gain.
- **The reference is filled to the run's length** with 16 copies of its last frame: H3 trims a
  reference video to 17k + 5 frames, so a 3 s window (72 frames) gave it 56 for a 73-frame run and
  the last 0.7 s had no reference motion. H3 cuts the reference to the run's length, so the copies
  only fill what's missing. (Reading a frame longer would hide Length from the analyzer, which
  only follows a duration link to a plain value.)
- Version 1's ref2v turbo 4-step v0.1 run at 8 steps put the reference picture's pose in the first
  frame on one clip; both new LoRAs started from the video's pose.
- **Clothes come from the picture, not the prompt.** With a full-body picture H3 dresses the
  person in its outfit whatever the prompt says; a head-and-shoulders crop keeps the video's
  clothing. Said in the docs; no crop setting for now.
- Not faster on this setup: the INT8 and w6a8 bases (33–36 and 47 s a step against about 20 for
  fp8), `BlockSparseAttention` (no Sol-Attn kernel was compiled for the GPU, so it stayed dense) and
  the INT8 video VAE. Comfy-Org says the INT8 path wants PyTorch cu130; a cu130 slot is untried.
- Progress from a node that isn't one of the run's samplers (SAM 3's tracking) no longer moves the
  bar or counts as sampling once the samplers are known (`jobs.ts`, `timing.ts`).
- Installing a preset adds a new workflow; a profile's existing copy keeps version 1's graph until
  the preset is added again from Built-in.
