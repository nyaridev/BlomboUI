# ADR-0005: The Generate screen is a layout document

**Status:** Accepted (built in Phase 0, saved in the profile since Phase 4a; no editing in the app since 2026-11-20)
**Date:** 2026-10-15
**Deciders:** nyaridev

## Context

The user wants the Generate tab to keep its current default arrangement: loaded models on top, prompts with Generate, Interrupt and Cancel beside them, and parameter cards next to the image stage. A **Customize** button should let them move every input and control, switch each control between a few predefined styles, save the result as a preset, restore other presets or the default, and export layouts with workflows.

A Generate screen hardcoded in components can't be rearranged by users, and every new parameter means new UI code.

## Decision

Describe the screen as data (`shared/layout/schema.ts`):

```jsonc
{
  "format": "blombo.layout/1",
  "id": "default",
  "name": "Default",
  "regions": {
    "models":  [{ "type": "feature", "feature": "loaded-models" }],
    "prompt":  [{ "type": "feature", "feature": "prompts" }],
    "actions": [{ "type": "feature", "feature": "generate-actions" }],
    "params":  [
      { "type": "card", "title": "Sampling", "children": [
        { "type": "param", "bind": "role:sampler.name",  "control": "select",    "span": 6 },
        { "type": "param", "bind": "role:sampler.steps", "control": "slider",    "span": 6 },
        { "type": "param", "bind": "role:sampler.cfg",   "control": "slider",    "span": 6, "size": "sm" }
      ]},
      { "type": "feature", "feature": "resolution" },
      { "type": "feature", "feature": "seed" },
      { "type": "stage", "stage": "hires" },
      { "type": "stage", "stage": "adetailer" },
      { "type": "stage", "stage": "controlnet" },
      { "type": "params-rest", "title": "More" }
    ],
    "stage":   [{ "type": "feature", "feature": "image-stage" }, { "type": "feature", "feature": "thumb-strip" }]
  },
  "sizes": { "params": 420 }
}
```

- **Bind targets**: `role:<role>` (portable across workflows) or `id:<bindingId>` (one workflow). A block whose target is missing doesn't render, and in Customize mode it shows as a ghost.
- **`params-rest`** shows every binding not placed elsewhere. Imported workflows therefore work with no layout edits.
- **Control variants** per parameter type, from a registry in `client/features/generate/blocks/controls.ts`:
  - number: `slider`, `number` (stepper with drag-scrub), `chips` (preset values), `inline` (label + scrub value)
  - enum: `select`, `segmented`, `chips`, `list`
  - bool: `switch`, `checkbox`, `button`
  - string: `text`, `textarea`
  - model: `tile`, `select`
- **Block style props**: `span` (1–12 grid columns), `size` (`sm`/`md`/`lg`), `label` (`top`/`left`/`inside`/`hidden`), `hidden`.
- **Customize mode**: dnd-kit sortable regions, an inspector sheet for the selected block, undo and redo, **Save as preset**, **Reset to default**. Layout presets are files in `layouts/`. A workflow links one with `manifest.layout`, or falls back to the profile's default.

## Consequences

- Built-in feature blocks still exist as components (prompts, LoRA strip, image stage), but placing them is data.
- Each block renders on its own and subscribes only to its binding's value, so changing one value never re-renders the whole view.
- Export bundles carry the linked layout. Importing a layout with unknown bindings shows ghosts instead of failing.

## Implementation notes (Phase 4a)

- Layout presets moved from the browser's storage to the profile: built-ins in `presets/layouts/*.json`, the profile's own in `data/profiles/<id>/layouts/<layoutId>.json` (`services/layouts.ts`). Presets left in a browser by earlier builds are moved into the profile once.
- Picking a layout links it to the workflow (`manifest.layout`). Unlinked workflows show the profile's default (`settings.generate.layout`, "default" when unset); **Reset to default** unlinks. A linked layout that was deleted falls back to the default quietly.
- `GET /api/workflows/:id` returns the manifest plus `layoutDoc` and `layoutSource`, so the Generate screen gets the right layout with the workflow.
- Customize edits stay local until **Save** (profile layouts only; built-ins can't be overwritten), **Save as…** (creates and links) or **Discard**.

## Action items

1. [x] Layout schema, the default layout (models on top, prompts + actions, params + stage), and a layout renderer.
2. [x] Control registry plus per-type variants in `ui/`.
3. [x] Customize mode: DnD, inspector, undo, presets (saved in the profile, linked per workflow).
4. [ ] Export layouts with workflows (`.blombo`, Phase 4b).

## Update (one layout per workflow, 2026-11-20)

The owner dropped layout editing: each workflow shows its own pre-built layout, and changing it is
a code change (by hand or with an agent), not something done in the app.

- Gone: the layout picker and Customize button under Generate, Customize mode (drag handles, the
  Inspector, undo and redo, Save, Save as…, Discard), the layout menu (make default, reset, rename,
  delete), Settings → Generate → Default layout (`settings.generate.layout`, dropped quietly from
  old files), the `/api/layouts` routes, `layoutSource` on the workflow detail and `layout` in a
  workflow's PATCH.
- Kept: the layout documents and their renderer, the built-ins (`default`, `swap`, `captions`,
  `upscale`), `manifest.layout` (a built-in or the profile's `layouts/`), and `.blombo` bundles,
  which still carry the linked layout; importing one adds it to the profile's `layouts/`.
- A workflow installed from a built-in preset (`manifest.preset`) always shows the preset's
  current layout and ignores its own `layout`, so it matches the BlomboUI version: copies installed
  before a preset got its layout (Caption images, Upscale images) show it now. A copy whose graph is
  older than its preset's may not match the layout's bindings; reinstalling it fixes that.
- Any other workflow (a duplicate, which drops the `preset` link, or a ComfyUI import) shows the layout
  it links, else the built-in `default`. A profile's own layout such a workflow links keeps showing;
  `"layout": null` in its `workflow.json` puts it back on the default.
- To change a layout: a built-in workflow's in `presets/layouts/<id>.json` and the preset's
  `workflow.json` `layout`; for a workflow of your own, duplicate it, then edit the profile's
  `layouts/<id>.json` (or add one) and the duplicate's `layout`.
