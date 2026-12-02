# ADR-0025: Songs: audio workflows with YuE2

**Status:** Accepted (built)
**Date:** 2026-12-02
**Deciders:** nyaridev

## Context

The owner wants to make songs and edit them from Blombo. YuE2 (M-A-P, 3.58B parameters, weights
CC BY-NC 4.0) runs natively in ComfyUI 0.36+, so the managed 0.44 slot already has it, with no
custom node pack:

| Node | Does |
|---|---|
| `YuE2GenerateABC` | style + lyrics → a score in ABC notation (melody, or melody and chords) |
| `YuE2GenerateMusic` | style + lyrics + score (or none) → conditioning and the song's length |
| `EmptyYuE2LatentAudio` → `KSampler` → `VAEDecodeAudio` | renders the song, 48 kHz stereo |
| `AudioEncoderLoader` + `SheetSage2AudioToABC` | an existing song → its melody as a score (covers) |

Files: `yue2_3b_int8_convrot.safetensors` (3.96 GB, `checkpoints/`) and
`sheetsage2_bf16.safetensors` (1.39 GB, `audio_encoders/`), from Comfy-Org/YuE2 on Hugging Face.

YuE2 can't change part of the audio (no repaint, no extend). Its editing is the score: change it,
and render the song from it again; or cover a song: its melody, sung with a new style and lyrics.

Blombo knew images and video only: a run's `audio` results were dropped, Generate's box had no
player, and `audio_encoders` wasn't a model kind.

## Decision

- **Audio is a third medium.** An output node that saves audio (`SaveAudio`, `SaveAudioMP3`,
  `SaveAudioOpus`, `SaveAudioAdvanced`; with object_info, any output node taking an `audio` link)
  is the `output.audio` role, and the workflow detail says `media: "audio"`. Every place that
  special-cases video gets an audio case: jobs collect ComfyUI's `audio` results, `outputs.ts`
  leaves them as ComfyUI saved them (ComfyUI writes the prompt and workflow into the FLAC), no batch
  grids, no stage tabs, Generate's box plays the song, the preset category is Audio.
- **Two built-in presets** on ComfyUI's native nodes, from ComfyUI's own templates:
  `yue2` (Text to song) and `yue2-cover` (Cover).
- **The score is the edit.** A run shows the score it sang (a `PreviewAny` on the score, the
  run's only text output) and Generate shows it under the song. Edit score copies it into the
  workflow's own score field and turns on Use my score, an If/Else Switch that `foldSwitches`
  folds, so a run from your score never runs the score writer. A cover's run shows the score it
  transcribed, which goes the same way.
- **An audio input** for covers: a Load Audio node's file is a binding of type `audio` (role
  `audio.input`), kept with the stage files and uploaded before the run, like a Load Video's.
- **`audio_encoders` is a model kind**, mapped to ComfyUI's folder of that name.

## Options considered

- **ACE-Step 1.5** (native in ComfyUI too) for region repaint. Not what was asked; a separate
  track if wanted.
- **A custom node pack** (several wrap YuE2). The native nodes need no install and are
  maintained with ComfyUI.
- **Score-only runs** (write the score fast, edit it, render later) and **sheet music rendering**
  of the score: left out until the owner asks.

## Consequences

- A song model is a preset plus its classes in the fake ComfyUI; no stage packages.
- Only sampler nodes move the progress bar, so the score writer's and the music tokens' time
  shows as the first segment's wait.
- Rendering an edited score with the same seed isn't promised to keep the rest of the song.
