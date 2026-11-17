# ADR-0022: GGUF models on any workflow

**Status:** Accepted (built)
**Date:** 2026-11-17
**Deciders:** nyaridev

## Context

Quantized GGUF files (Q4_K_M, Q5_K_M…) let the big models run in 16 GB of VRAM: LTX-2.5's
22B transformer is 12.6 GB as Q4_K_M against 39 GB in bf16. ComfyUI's core loaders don't read
`.gguf`; city96's ComfyUI-GGUF does, with one loader per core loader and the same file inputs
(`UnetLoaderGGUF` for `UNETLoader`, `CLIPLoaderGGUF` for `CLIPLoader`, and the dual, triple and
quadruple text encoder loaders), minus `weight_dtype` and `device`. It lists `.gguf` files from
the same `diffusion_models` / `unet` and `text_encoders` / `clip` folders, and needs the `gguf`
Python package. The owner asked for GGUF to work on every workflow that can use it, and for
Blombo's ComfyUI to have the pack without anyone installing it.

## Decision

- **Every one of Blombo's own slots gets ComfyUI-GGUF** (`GGUF_PACK` in `shared/workflow/packs.ts`,
  pinned to a commit) before ComfyUI starts: `prepareSlot` in `context.ts` calls
  `NodePackInstaller.ensureBase`, which installs it (source zip, requirements with torch pinned)
  only when it isn't in `custom_nodes/` yet, with the usual install progress. A new slot gets it on
  its first start, an existing one on its next start. A ComfyUI folder of the user's is left alone,
  and so is an external ComfyUI. A failed install is shown, the slot starts anyway, and the next
  start tries again. When the dev server takes over a ComfyUI that kept running, the status asks
  for a restart (`restartNeeded`), since custom nodes load only when ComfyUI starts.
- **Workflows keep the core loaders.** No separate GGUF presets: `withGgufChoices`
  (`services/workflows/gguf.ts`, applied to every object_info the supervisor hands out) lets each
  loader's file list also offer its partner's files, so pickers, the workflow check and the stages
  take a `.gguf` on a core loader (and a `.safetensors` on an imported workflow's GGUF loader).
- **Each run picks the loader by file** (`pickLoaders`, the compiler's last step): a loader becomes
  the GGUF one when any of its files is `.gguf` and the core one otherwise, inputs the other class
  doesn't take dropped and required ones defaulted. Without ComfyUI-GGUF the run stops and says
  what to install; Show what runs reports it and opens anyway.

## Consequences

- Any preset, imported workflow or stage package that loads with the core loaders takes GGUF files.
- Edit in ComfyUI shows the workflow's own graph, so a `.gguf` picked on a core loader shows as a
  value that loader doesn't list there; Show what runs shows the swapped loader.
- LTX-2.5 on its Q4_K_M GGUF ran on the RTX 5080 (16 GB) at 768×512, 97 frames with sound, in
  178 s, peaking at 15.8 GB (`review/real-comfyui-checks.md`).
