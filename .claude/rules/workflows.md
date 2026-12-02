---
description: Workflow packages, roles, stages, layouts and the ComfyUI bridge
paths:
  - "src/shared/workflow/**"
  - "src/shared/layout/**"
  - "src/client/features/generate/**"
  - "src/server/services/workflows/**"
  - "src/server/services/comfy/**"
  - "src/comfy-bridge/**"
  - "presets/**"
---

# Workflow rules

Spec: `docs/workflows.md`. Decisions: ADR-0003, 0004, 0005, 0009, 0013, 0014, 0020, 0025.

- A workflow is a package: `workflow.json` (manifest) + `graph.json` (UI) + `prompt.json` (API). Built-in presets use exactly the same format as imports.
- **Bindings, not class types.** UI parameters map to `(node, input)` with a type and optional **role**. Smart features key off roles (`shared/workflow/roles.ts`). Never branch UI on a ComfyUI `class_type`.
- The **analyzer** is the only place that knows node classes. It produces bindings; everything downstream reads bindings.
- **Values live in the workflow.** There are no templates. Duplicate creates an independent copy with `parentId`.
- **Re-sync after editing in ComfyUI** (`services/workflows/resync.ts`) keeps values by `(node, input)`, then `(class_type, title, input)`, then role, and reports added, removed and changed parameters. The canvas opens with the workflow's values (`applyWidgetValues`), so a value that comes back different was changed in ComfyUI and wins. Never silently drop a user's value: removed ones stay under their old ids.
- **blombo-bridge** (`src/comfy-bridge/`, ADR-0009) is plain JS on ComfyUI's public `app` API; testable logic lives in `web/blombo-core.js`. Bump `BRIDGE_VERSION` (`shared/bridge.ts`) whenever it changes. `/api/bridge/*` answers only the open profile's ComfyUI origin.
- **Batch workflows** (`kind: "batch"`, ADR-0014) need an `image.input` binding; the runner feeds it and writes images and text outputs (`TEXT_OUTPUT_KEYS`). Built-in ones pin their custom node packs in `packs`; the installer installs those and the stage packages' by URL, and any other pack only once the user confirms it through the workflow check (ADR-0018).
- **Scripts** (`shared/scripts.ts`) are planned by one pure function used by both sides; they become groups of runs in the one queue. Don't add a second queue.
- **Stages** (source: the first pass's image to image and inpaint; hires, adetailer, controlnet; upscale later) are packages in `presets/stages/<id>/` (one per stage and family): an API graph with `PORT:<PORT>` stubs, `OUT:<PORT>` republishers and `_meta.blombo` `when` / `else` / `inputsWhen`, plus `stage.json` (ports, packs, fields, defaults). `services/workflows/stages.ts` splices them at the ports `findPorts()` finds, in a fixed order (source → controlnet → base → hires → adetailer units); a package's `base` sets inputs of the workflow's main sampler (source's denoise). Keep the splicer generic: a new stage behavior is a package or a flag, not per-stage graph code. Stage settings are Zod schemas in `shared/workflow/stages.ts`, saved in `manifest.stages`; inheritable fields follow the base until listed in `unlinked` (`InheritRow`).
- **Missing requirements** are reported by the dry-run check (`/api/stages/check`) with the fix (Models → Manager, the pack's repository), never only at submit. A whole workflow's are reported by the workflow check (`POST /api/workflows/:id/health`, ADR-0018). Every class a stage graph uses must be in the fake ComfyUI's `object_info.json`, and each package has a compiled-graph test.
- **Layouts** are documents. Blocks bind by `role:` (portable) or `id:` (one workflow). Missing targets render nothing. `params-rest` shows unplaced bindings, so imports work without layout edits. Built-ins live in `presets/layouts/`, the profile's in `layouts/` (`services/layouts.ts`); a workflow installed from a preset always shows the preset's current layout; any other links one with `manifest.layout` (else the built-in `default`), and the workflow detail carries the layout it shows. There is no layout editing in the app: change a built-in's layout in `presets/`, a duplicate's by editing its layout file or its link. Never keep layouts in browser storage.
- **Media** (`WORKFLOW_MEDIA`): a workflow makes video when an output saves a video (`output.video`, ADR-0020) and audio when one saves audio (`output.audio`, ADR-0025), else images. Anything that special-cases video checks for audio too (results, saving, grids, stage tabs, Generate's box, preset category).
- New control style → `CONTROL_STYLES` + `ParamControl` + Design Lab.
- Fixture graphs for analyzer tests live next to the analyzer. Cover: SD1.5, SDXL, a diffusion-model graph (UNET + CLIP + VAE), rgthree LoRA stacks, subgraphs, `$`-titled nodes.
