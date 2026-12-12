# ADR-0027: Krea 2 SVDQuant models

**Status:** Accepted (built)
**Date:** 2026-12-12
**Deciders:** nyaridev

## Context

Krea 2 Turbo comes as SVDQuant files (alperktt's Krea-2-SVDQuant-ComfyUI on Civitai and Hugging
Face): each transformer layer is 4-bit (`convrot_w4a4`, which ComfyUI's core loader reads and
comfy_kitchen runs on its CUDA kernels on a cu130 slot) plus a full-precision low-rank branch
stored as extra tensors, `<layer>.svdq_l1` and `<layer>.svdq_l2`. ComfyUI has no code for the
branch: UNETLoader logs them as unexpected keys and drops them. In this format the 4-bit part only
holds what the branch leaves over, so the run makes noise. Same seed on the 0.44.0 slot: noise
through UNETLoader, a clean image through the pack's `Krea2SVDQuantW4A4Loader`.

The pack's `Krea2SVDQuantLoraLoader` attaches a LoRA to those 4-bit layers as a parallel branch;
a core LoRA loader skips them (the author: about 32 of 256 layers matched, with no warning). The
pack has no Python requirements and patches nothing when it's imported.

## Decision

- **Files are recognized by their header.** `ModelService.svdquantFiles` reads the header of each
  diffusion model a run loads (shared ones too) and looks for `.svdq_l1` tensors
  (`isSvdquantHeader`). Each file is read again only when its size or date changes.
- **The run swaps the loaders** (`services/workflows/svdquant.ts`, after `compile` in
  `JobQueue.compileRun`, so clicks, scripts, Compare and Show what runs all get it): the UNETLoader
  of such a file becomes `Krea2SVDQuantW4A4Loader`, and every `LoraLoader` / `LoraLoaderModelOnly`
  on its model chain becomes `Krea2SVDQuantLoraLoader`. A LoraLoader's CLIP output goes back to
  its CLIP input, since Krea 2 LoRAs patch only the diffusion model and the pack's loader takes
  no CLIP. A LoRA stack node (rgthree) on that chain stops the run when a LoRA in it is on:
  its LoRAs would be skipped without a word. An empty stack is fine.
- **The pack is installed on demand, not into every slot.** It's pinned (`SVDQUANT_PACK`,
  `shared/workflow/packs.ts`) and listed with Blombo's known packs. The workflow check swaps the
  loaders the same way before it looks, so picking such a file offers the pack there; a run without
  it stops and says to install it. Unlike ComfyUI-GGUF, which every slot gets, this pack is about
  110 MB and only Krea 2 SVDQuant files need it.
- **The analyzer knows the loader.** Its `model_name` is a diffusion model (`modelKindOf` in
  `nodes.ts`, for bindings and the workflow check's missing files) and the main model of a graph
  (`model.unet`), so the gallery reads the model off these images like any other.

## Consequences

- An SVDQuant file works on the Krea 2 Turbo preset, and on any workflow that loads it with
  UNETLoader, with LoRA tags and instant LoRAs.
- Edit in ComfyUI shows the workflow's own graph with UNETLoader; Show what runs shows the swapped
  loaders.
- Not covered: the pack's checkpoint loader (files with the text encoder and VAE inside), and
  LoRAs on Krea 2 4-bit files without the low-rank branch (they load with UNETLoader, and a core
  LoRA loader still skips their 4-bit layers).
