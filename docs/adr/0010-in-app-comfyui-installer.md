# ADR-0010: Installing ComfyUI slots from inside the app with uv

**Status:** Accepted (built in Phase 2)
**Date:** 2026-10-15
**Deciders:** nyaridev

## Context

In the feature review the owner chose "Inside the app with progress" over console prompts in the launcher for installing ComfyUI. A managed slot (`runtime/comfyui/<slot>/`) needs ComfyUI itself, a Python that matches it, PyTorch for the machine's GPU, and ComfyUI's requirements. The install must:

- show real progress and readable failures in the UI, and survive a page reload
- never touch the system Python, PATH, or registry, so removing `runtime/` removes everything
- resume after a dropped connection instead of starting over (PyTorch alone is several GB for CUDA)
- work on Windows first

## Decision

The server runs the install (`services/comfy/installer.ts`) and publishes its state on the live bus (`install` topic). Steps, each skipping work that's already done:

1. **tools**: download uv's Windows zip into `runtime/tools/uv/` (elsewhere: `uv` on PATH)
2. **python**: `uv venv --python 3.12 <slot>/.venv`, with uv's own standalone Python in `runtime/tools/python/` (`UV_PYTHON_PREFERENCE=only-managed`, no registry entries, no shims)
3. **comfyui**: the GitHub release zip (latest or a chosen tag), unpacked into `<slot>/ComfyUI/`
4. **torch**: `uv pip install torch torchvision torchaudio` from PyTorch's CUDA 12.8 or CPU index
5. **requirements**: `uv pip install -r ComfyUI/requirements.txt`
6. **verify**: import torch in the new Python; write `blombo/slot.json` (ComfyUI tag, torch version, CUDA or CPU)

`<slot>/blombo/installing` exists until verify passes; `findSlot` treats such a slot as unfinished, so the supervisor never starts a half-installed ComfyUI. The supervisor reads `slot.json` and passes `--cpu` for CPU builds. Network and process access go through an `InstallOps` interface, so tests run the whole flow with fakes.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **uv + private venv (chosen)** | Fast, scriptable, line-based output for progress; one exe; resumable; PyTorch index choice | Downloads uv itself first |
| ComfyUI's portable 7z build | The "official" Windows bundle | Needs 7-Zip to unpack; bundles one CUDA build; no per-step progress |
| pip + python.org embeddable Python | No extra tool | Embeddable Python lacks venv/pip setup; slow resolver; more steps to get right |
| Console prompts in the launcher | Simplest code | What the owner declined: no progress view, easy to get lost |

## Consequences

- A fresh slot installs from Settings → ComfyUI (and the header's **Install** when the profile's slot is missing). CPU-only installs work on machines without NVIDIA GPUs (slowly).
- The uv package cache in `runtime/tools/uv-cache/` makes a second slot much faster; deleting it is safe.
- Packages are **hardlinked** from that cache into the slot's venv (`UV_LINK_MODE=hardlink`, uv's own default on Windows), so they take disk space once: the real-ComfyUI check measured 7.3 GB of cache next to a 6.3 GB venv when installs copied. Both folders are in `runtime/`, so they're normally on one drive; before each install `uvLinkMode()` tries a link between them and uses copies when it fails (a folder junctioned to another drive, a filesystem without hardlinks), and the install log says which. Consequences of sharing: deleting the cache frees only what no slot uses, Explorer counts linked files in both folders, and a file edited in place inside the venv changes the cached copy too (uv never does this; a hand-edited venv is on its own).
- The custom node installer for stages (ADR-0013) reuses this setup: uv and its environment live in `services/comfy/uv.ts`, and packs go into the slot's `custom_nodes/` with the slot's Python.
- Not covered yet: updating an installed slot, CUDA builds other than 13.0 and 12.8 (Update below), ROCm, and installing blombo-bridge (ADR-0009) into new slots.

## Update (CUDA 13.0)

ComfyUI turns off comfy_kitchen's CUDA kernels on a PyTorch older than CUDA 13, so quantized models (NVFP4, INT8, SVDQuant) fall back to slow Python code on a CUDA 12.8 slot.

- **torch** now asks `nvidia-smi` for the driver's CUDA and installs from PyTorch's `cu130` index when it's 13 or newer, else `cu128` with a note to update the driver. Settings can pick either build instead (`InstallBody.build`).
- **Switching** an installed slot is a run of the custom node installer (ADR-0013, `NodePackInstaller.switchTorch`): it reinstalls the same torch, torchvision and torchaudio versions from the other index, checks PyTorch sees the GPU, records the version in `slot.json`, and reinstalls the pip-only packs that ship a wheel per CUDA build (`NodePack.pipFor`). PyTorch's `cu130` index starts at torch 2.9, so an older slot can't switch up; it needs a new slot.
