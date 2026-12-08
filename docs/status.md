# Status

**All phases are built** and merged into `main` (Phases 0–5 plus a final pass of review fixes,
performance, accessibility and contrast work). This is release **1.0.0**: everything has tests (`npm run check`:
typecheck, lint, 443 tests) and was clicked through against a **fake ComfyUI and a fake
Civitai**; on 2026-10-21 the parts that need a real ComfyUI were run on one too (see below).

## Verified

| | Verified |
|---|---|
| Generate on a **real** ComfyUI (SD 1.5, live progress, previews, outputs) | Yes, in Phase 1 and again in the real-ComfyUI checks (ComfyUI 0.42.1, 26.6 it/s on an RTX 5080) |
| Everything else (stages, scripts, batch tools, bridge, gallery, models, Civitai, downloads, history, palette, shortcuts, tour, export) | Against the fake ComfyUI / fake Civitai, in the browser (Blombo and Light themes) and in tests |
| Gallery with 20,000 images, startup bundle | Measured, see [`performance.md`](performance.md): first index 5.2 s, search about 10 ms, smooth virtual scrolling, first screen 236 KiB gzip |
| Keyboard and screen-reader basics | Every main view: no unnamed controls, visible focus on every stop, modal layers keep focus; text contrast tested for every theme and accent |
| Installing a managed ComfyUI slot; Hires fix, ADetailer and ControlNet with their custom node packs installed from the notices; the upscale, caption, dataset-prep and remove-background batches; blombo-bridge in the real ComfyUI frontend | Yes, on real models in a throwaway folder: all six checks passed, nothing written outside BlomboUI's folder except four empty uv lock files in %TEMP%. Results: [`review/real-comfyui-checks.md`](review/real-comfyui-checks.md) |
| Diffusion-model image presets (Z-Image Turbo, MOSS-Image, Krea 2 Turbo, Chroma), NoobAI and Pony, LTX-2.5 on a GGUF model, ComfyUI-GGUF installed into an existing slot | Yes, 2026-11-17 on ComfyUI 0.44.0 with the Dev profile's models, Hires fix included: [`review/real-comfyui-checks.md`](review/real-comfyui-checks.md) → New image models. Z-Image (base) only in tests: its model isn't downloaded. NoobAI and Pony ran on an Illustrious checkpoint (same architecture) |
| Qwen Edit angle presets (character, object) | On ComfyUI 0.44.0 with the real models (`docs/review/real-comfyui-checks.md` → Qwen Edit angle presets): every angle right for a character and an object, the design kept; a Blombo XY plot made a 4-view turnaround and its grid. `<sks>` makes no visible difference; the preset's text is never worse. In the browser in the Blombo and Light themes; in tests against the fake ComfyUI |
| Civitai with a real account and key, SDXL / Illustrious workflows, the external-ComfyUI bridge install | Not yet (fake Civitai and fixture tests only) |
| LoRA training on OneTrainer (real GPU, Dev profile, 2026-12-01) | SD 1.5: trains, samples, saves, stops with a save, continues, curves and log; the LoRA changes ComfyUI's same-seed images (mean change 30 of 255). Alpha 1 vs 16: the alpha kept in the file and the learned change 16.4× (SD 1.5) and 32× (Krea 2) larger, the saved scale exactly alpha / rank. Krea 2 recipe, 10 epochs: 1.04 s a step, 23.3 min for 982 steps; its change matches the owner's own OneTrainer LoRA in size (1.01×) and in how much sits in one direction (0.926 vs 0.928), and points as close to it (cosine 0.15) as the owner's two identical runs to each other (0.17): [`performance.md`](performance.md) → LoRA training |
| PyTorch for CUDA 13.0 in managed slots (picked by driver on install, switched in Settings → ComfyUI → PyTorch) | Against fake installs only (tests and the fake ComfyUI); not yet on a real slot |
| The Tauri desktop window | Built in Phase 0, not re-checked in the final pass |

## What it does

| | |
|---|---|
| **Profiles** | Start on a profile screen. Each profile has its own folders, workflows, layouts, settings, avatar and accent color. Switch without restarting. |
| **Workflows** | Drag in any ComfyUI workflow (JSON or a ComfyUI image) and BlomboUI sets it up: prompts, models, sampler, size, LoRAs. Your settings save into the workflow. **Duplicate** to branch, **Edit in ComfyUI** to change the graph and **Save to Blombo** to bring it back. Export as `.blombo`. |
| **Generate** | Loaded models on top, a prompt editor with syntax colors, Generate / Interrupt / Cancel, parameter cards and a live image stage. Each workflow shows its own pre-built layout (no layout editing in the app since 2026-11-20). Prompt autocomplete for tags, LoRAs, trigger words and wildcards. |
| **Stages** | Hires fix, ADetailer (multiple units) and ControlNet that inherit your base settings until you change them. They work on imported workflows too. |
| **Gallery** | A Home page with a coverflow of random recent images and the models, LoRAs, wildcards and tags you use as cards that crossfade through their newest images, with a Most used view for each; Recent (one continuous grid) and Shuffle views; featured favorites, day sections in justified rows, extra library folders, search across prompts and models, favorites, star ratings, your own tags and collections across folders, a trash you can restore from, and a lightbox with the full parameters and **Use these settings**. New images appear as they're generated. |
| **File Info** | Drop an image, a video or audio to see how it was made (BlomboUI, ComfyUI or A1111 metadata, the embedded graph) and import a PNG's or WebP's workflow, or a `.safetensors` file to read its training details and tags. |
| **Models** | Local models with one consistent card (thumbnails from the files next to them, and with **scopes** on (avatar menu → Scopes) a picture per scope or combination of scopes, picked from a scope bar or the Generate prompt, a designed face when there's none), kinds as book tabs, a folder tree, filters, the model info on click, rename and move. A fast **Civitai browser** (filters with Civitai's categories, saved filters, model tabs, in-app model pages, followed creators and their new models) with a **download queue** that sorts files into folders, resumes and saves previews; a **ComfyUI model store** (sort by downloads, name or size, each file linked to its Hugging Face page with its all-time downloads); and background matching of your files on Civitai for thumbnails and trigger words. |
| **Help & shortcuts** | A Help view (F1) with a prompt guide and playground, a first-run tour, a command palette (Ctrl+K) and shortcuts you can rebind. |
| **Wildcards** | File tree, new .txt or .yaml files, a line-by-line mode, YAML as sections of keys (the old app's dashboard), and a raw editor with folding, lint and reference autocomplete. |
| **Desktop or browser** | The same app in a native window (Tauri) or any browser. |

The complete feature inventory, with what's kept, new, or suggested, lives in [`review/features.html`](review/features.html).

## Roadmap

| Phase | Scope | State |
|---|---|---|
| **0 · Foundation** | Design system, icons, Design Lab, app shell, profiles, launchers, Tauri window, docs | done |
| **1 · Generate core** | ComfyUI supervisor, live bus, workflow packages, analyzer, presets, compiler, queue, image stage (the import setup screen still open) | done |
| **2 · Library** | Gallery index and showcase, File Info, local models, Wildcard Manager, UI font setting, installing ComfyUI from the app | done |
| **3 · Online** | Civitai account and browser, model pages, download queue, Civitai lookup of local models, ComfyUI Manager store, History | done |
| **4a · Generate** | Hires / ADetailer / ControlNet stages (with one-click custom node install), prompt autocomplete and weight keys, layouts saved in the profile and linked per workflow | done |
| **4b · Bridge** | ComfyUI bridge extension, `.blombo` export and import, scripts, batch utilities | done |
| **5 · Polish** | Settings stats, Help and prompt guide, command palette, notifications, shortcuts, generation history, snippets, gallery ratings / tags / collections, tour, profile export | done |
| **Final pass** | Phases merged into `main`, whole-codebase review and fixes (API only for Blombo's own pages, safer saved data, queue and profile-switch fixes), 20k-image gallery and startup bundle, keyboard and contrast pass | done |
| **Folder lists** | Several models, output and wildcards folders per profile, the first one main (ADR-0017); gallery libraries are the output folders | done |
| **Real-ComfyUI checks** | Stages and batch tools on real models and packs, the bridge in the real frontend, the slot installer ([results](review/real-comfyui-checks.md)) | done |
| **Training** | LoRA training with a pinned ai-toolkit: install, SD 1.5 first run, jobs and views (results, curves, log), datasets, Hugging Face key and downloads, more model presets, then Auto caption and Dataset prep ([ADR-0023](adr/0023-lora-training.md), M1–M7) | done (M1 install, M2 first SD 1.5 run, M3 jobs, views and concepts, M4 datasets, M5 Hugging Face; M6 more model presets and VRAM tiers: SDXL tested; Z-Image, FLUX.2 klein 4B, Chroma, Krea 2, MOSS-Image and Wan 2.2 14B presets with VRAM tiers, card pickers for files and Get base model, untested on the GPU; M7 Auto caption and Dataset prep, opening Generate's batch screen, checked on the fake ComfyUI; then the dataset list's search, user groups and drag to reorder, kept in the profile's `dataset-groups.json` and clicked through in a throwaway profile; then dataset training settings (checked end to end into a job's ai-toolkit config on the fake trainer, the transforms built with ai-toolkit's own albumentations), the one-by-one view and the duplicate check (Find duplicates with progress and Stop, the Duplicates view and Remove all clicked through on a throwaway profile; checked on real photos: a dataset of 84 with 12 real pairs (cut-outs, collage panels, a redrawn hairdo, re-posts), all found and none false, ADR-0023 Update (52))) |
| **Training on OneTrainer** | LoRA training moves from ai-toolkit to a pinned OneTrainer (4d239422) behind a launcher of ours; no compatibility for ai-toolkit jobs ([ADR-0024](adr/0024-onetrainer.md), O1–O5) | done (O1 install, O2 launcher and runner on SD 1.5, O3 Krea 2 and speed, O4 settings, presets and Get base model per loader, O5 ai-toolkit out and the Dev profile's jobs updated by hand) |
| **Songs** | Songs with vocals from YuE2 on ComfyUI's native nodes: audio as a third medium, the YuE2 text to song preset, editing the score it sang and singing it again, then covers ([ADR-0025](adr/0025-songs-yue2.md), S1–S4) | done (S1–S3: audio results, saving and Generate's player checked on the fake ComfyUI and a real ComfyUI 0.44 with the int8 checkpoint on an RTX 5080: a 30 s song in 91 s, 10 s in 42 s, an edited score sung again in 18 s without the score writer; S4: a cover of a 30 s song picked from the gallery in 46 s, its melody transcribed by SheetSage2 and sung with new style and lyrics; Blombo and Light themes) |
| **Global** | Models, LoRAs and wildcard files shared with every profile by exact path, from their right-click menu, in a Global section of the sidebar ([ADR-0026](adr/0026-global-shared-items.md), G1–G4) | done (G1, G4: two profiles on temp folders in `global.test.ts`, owner's renames, moves and trash followed; G2: `check_global_models.py` 14/14 on ComfyUI 0.44's `folder_paths`, and a real ComfyUI 0.44 listed and ran a shared SD 1.5 checkpoint and LoRA, an unshare leaving its list without a restart; G3, G4: shared, unshared and run from a second profile on the fake ComfyUI, a shared YAML's wildcards resolved in a run; Blombo and Light themes) |
