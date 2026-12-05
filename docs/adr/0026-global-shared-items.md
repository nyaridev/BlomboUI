# ADR-0026: Global: models and wildcards shared by exact path

**Status:** Accepted
**Date:** 2026-12-05
**Deciders:** nyaridev

## Context

Each profile has its own model and wildcard folders (ADR-0017). The owner wants to share one
model, LoRA or wildcard file from any profile with every profile, from its right-click menu, and
see shared items under a **Global** section in the sidebar of the model and wildcard views. The
file should stay where it is: other profiles load that exact path.

ComfyUI only reads folders (`extra_model_paths.yaml`), so a single file elsewhere can't be added
that way. Windows file links need the same drive (hard links) or Developer Mode (symbolic links).
Every ComfyUI Blombo starts runs blombo-bridge (ADR-0009), which is Python inside ComfyUI.

## Decision

- **One list, `data/global.json`** (`shared/global.ts`, owned by `services/global.ts`): app-wide,
  beside `profiles.json`. A shared model is `{ kind, root, id, name, path, profile, at }`: its kind,
  the owner's models folder, its id there (`loras/characters/x.safetensors`), its ComfyUI name in
  the kind folder (`characters/x.safetensors`), the full file path, and the profile that shared it.
  A shared wildcard file is `{ root, file, path, profile, at }`. Sharing adds an entry; nothing
  moves. Only a file inside the active profile's own folders can be shared.
- **Every profile reads it.** The model scan adds shared files after the profile's own folders,
  with the sidecars and pictures beside the real file (`services/globalmodels.ts`). A profile's
  own file with the same id wins. Shared models are marked `shared: true`; in other profiles their
  `root` is `_global` (no folder id can start with `_`). The wildcard lists add shared files the
  same way, after the profile's own folders.
- **ComfyUI loads them through the bridge** (`src/comfy-bridge/global_models.py`). It wraps
  `folder_paths.get_filename_list` and `get_full_path`: a shared name is added only when ComfyUI
  didn't find one of that name, and a shared name resolves to its path. A loader with its own
  folder name (GGUF's `unet_gguf`, `ultralytics_bbox`) gets the shared files of the kinds whose
  folders it reads, filtered by its extensions. The bridge finds the list through `blombo.json`
  beside its `__init__.py` (not served to the page), written wherever Blombo installs the bridge
  (managed slots before every start, Install bridge for your own ComfyUI), and rereads the list
  when it changes: sharing never restarts ComfyUI.
- **The owner keeps control.** Renames, moves, folder renames and trash in the owning profile
  update or drop the entry (`ModelService` reports moved and removed paths). Other profiles can
  edit a shared model's info and pictures (written beside the real file) and stop sharing it, but
  not rename, move or trash it. A missing file (an unplugged drive) is left out of lists and
  counted.
- **Per profile still:** favorites and marks (keyed by id), the job log, and wildcard pictures
  (kept in the profile, not beside the file).

## Options considered

- **Move the file into a Global folder** every profile reads as its last models folder: works for
  every ComfyUI with no patch, but changes the owner's folders and copies multi-GB files across
  drives.
- **Add the model's folder to other profiles' yaml:** shares every file in that folder and changes
  the model's ComfyUI name.
- **File links in a Global folder:** hard links need the same drive, symbolic links need
  Developer Mode or admin rights.

## Consequences

- **Easier:** sharing is instant and reversible, and ids, favorites and workflow values keep
  matching.
- **Harder:** only a ComfyUI with blombo-bridge sees shared models. The bridge wraps two internal
  ComfyUI functions; `global_models.py`'s self-check against the installed ComfyUI catches a
  change. Custom nodes that list model folders themselves (ComfyUI-Manager's model browser) don't
  see shared files.
- **Later:** shared workflows or snippets are new lists in `global.json` read by their own
  services; sharing a whole folder is an entry whose path is a folder; download to Global is a
  download into the main folder, then a share.
