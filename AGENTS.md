# AGENTS.md: BlomboUI

BlomboUI is a local, profile-based studio for **ComfyUI**. ComfyUI generates; BlomboUI gives it profiles, importable workflows, a Generate screen laid out per workflow, a gallery, model management (local, Civitai, ComfyUI Manager), wildcards and helpers. It runs in the browser (`start-web.bat`) or a desktop window (`start-app.bat`, Tauri).

This file is the source of truth for every coding agent (Claude Code, Cursor, Codex…). Area rules live in `.claude/rules/`. Specs:

- `docs/architecture.md`: the map (start here)
- `docs/design-system.md`: tokens, type, motion, icons, components, copy
- `docs/workflows.md`: workflow packages, roles, import, stages, compile
- `docs/adr/`: decisions and why (0001–0027 accepted and built; 0023 is LoRA training, 0024 moves it to OneTrainer, 0025 is songs with YuE2, 0026 is Global: models and wildcards shared with every profile by exact path, 0027 is Krea 2 SVDQuant files through their pack's loaders)
- `docs/review/features.html`: the feature inventory with the owner's keep / later / drop decisions
- `docs/status.md`: what's built, what was verified and how, and the phase roadmap
- `docs/performance.md`: measured numbers (20k-image gallery, startup bundle) and how to repeat them
- `docs/review/real-comfyui-checks.md`: the checks on a real ComfyUI (2026-10-21): results, downloads, findings

## Commands

| Command | What |
|---|---|
| `start-web.bat` / `npm run start` | Build the client if needed, serve on :4380, open the browser |
| `start-app.bat` / `npm run start:app` | Same, in the Tauri window (builds it once; needs Rust) |
| `start-dev.bat` / `npm run dev` | API on :4381 (`tools/dev-server.ts`: restarts when a `.ts`/`.json` file in `src/server` or `src/shared` really changes, not when one is only read) + Vite on :4382 with HMR. The first `--dev` start makes the **Dev profile** (`DEV_PROFILE_ID`, every built-in workflow, its models, outputs and wildcards folders in `runtime/dev/`), which is listed only in dev mode |
| `npm run dev:app` | Dev mode inside the desktop window |
| `npm run check` | **typecheck + lint + tests. Run before you finish** |
| `npm run typecheck` / `lint` / `format` / `test` | Individually (TypeScript 7, Biome, Vitest) |
| `node tools/make-icons.ts` | Regenerate desktop icons from `src-tauri/app-icon.svg` |
| `node tools/build-presets.ts [--comfy <url>]` | Rebuild built-in presets' bindings and `graph.json` from their `prompt.json` |
| `node --expose-gc tools/bench-gallery.ts [--images 20000] [--dir runtime/bench-gallery] [--keep]` | Gallery benchmark: a throwaway library of ComfyUI-style PNGs, first index, resync, list and search latency, thumbnails and memory through the real routes. Numbers live in `docs/performance.md`. It only clears a folder it made |
| `<slot>/.venv/Scripts/python.exe src/comfy-bridge/check_global_models.py <slot>/ComfyUI` | Shared models (ADR-0026) against a real ComfyUI's `folder_paths`, in one process without starting it: run it after a ComfyUI update. Failures and one summary line |
| `node src/server/services/comfy/fixtures/fake-comfy.ts --port 8297 --step-ms 120 [--output-directory DIR]` | A fake ComfyUI (no GPU): point a throwaway profile at it (external URL) to try Generate end to end. With an output directory it writes each image there (with metadata), so the gallery's live inserts work too. Its `/object_info` includes the Impact Pack, Impact Subpack and controlnet_aux nodes the stages use and the batch presets' nodes (with `--custom-nodes DIR`, only the packs whose folder is in DIR); it takes `/upload/image`, answers `GET /queue` (and tests can drop its sockets: `dropSockets()`), reports progress per sampler node (so stage segments show), keeps Preview Image results as temp images, returns tags for tagger nodes, and `/view` serves the images it wrote. With `--custom-nodes`, `/` is a stand-in ComfyUI page that loads custom nodes' web extensions (blombo-bridge) |
| `node src/server/main.ts --dev … --fake-comfy` | Dev checks only: managed slots run the fake ComfyUI (with `--custom-nodes` on the slot's `custom_nodes/`), and custom node installs and the trainer install (Settings → Training) use fake downloads, a fake uv and a fake nvidia-smi (`services/comfy/fixtures/fake-install-ops.ts`). Make a slot by hand in the throwaway runtime (`comfyui/<slot>/ComfyUI/main.py` and `.venv/Scripts/python.exe`, both empty) to click through **Install** on a stage or batch notice. The slot gets blombo-bridge on start, so **Edit in ComfyUI** opens the fake ComfyUI page with the bridge's bar (Save to Blombo, Save as copy, Send to Blombo) |
| `node src/server/main.ts --dev … --fake-trainer` | Dev checks only: training jobs run `services/training/fixtures/fake-trainer.ts` with Node instead of OneTrainer (no GPU or Python): it reads the OneTrainer config, writes `status.json`, OneTrainer's saves, samples, backups, TensorBoard event files and final LoRA under OneTrainer's names, honors `control.json` (Stop, a stop that saves, Save now, Sample now), and continues from its newest backup. `FAKE_TRAINER_STEP_MS` sets its pace (40 ms per step by default), `FAKE_TRAINER_SAVE_MS` makes a save take that long |
| `node src/server/main.ts --dev --port 4391 --data <tmp> --runtime <tmp>` + `BLOMBO_API_PORT=4391 BLOMBO_WEB_PORT=4392 vite` | A second, throwaway dev instance (own profiles, slots and caches) next to one that's already running |
| `node src/server/services/civitai/fixtures/fake-civitai.ts --port 8298 [--slow <bytes/s>] [--file-kb N]` | A fake Civitai and model catalog (API, images, 120 community posts per version, paged, by sort and period (none for versions ending in 3), ranged downloads, an early-access file, the site search that date ranges use, and `/api/v1/enums` with a few base models the built-in list lacks). Start the server with `--civitai http://127.0.0.1:8298 --catalog http://127.0.0.1:8298/catalog/model-list.json --huggingface http://127.0.0.1:8298` to browse and download without the real site (the last one answers the catalog's download counts and serves the training presets' Hugging Face files for Get base model); its API key is `FAKE_KEY` in that file |

## Architecture map

```text
src/
├── shared/       Vocabulary + Zod schemas + pure logic used by both sides
│                 constants · profile · settings · api · comfy · jobs · live · random
│                 gallery · imageinfo · fileinfo · safetensors · models · scopes · basemodels (groups) · wildcards · install
│                 civitai · richtext (HTML → safe blocks) · downloads (destinations) · manager
│                 autocomplete (tag CSV, prompt context, formatting) · bridge (edit sessions)
│                 global (data/global.json: models and wildcards shared with every profile, ADR-0026)
│                 dev (the Saved data view) · savepaths (Settings → Saving's path patterns) · onetrainer (OneTrainer's model types, its defaults for a job's settings, which settings each model takes: modelFacts, config paths)
│                 scripts (matrix / XY planner, thumbnails without UI) · batch (runner shapes)
│                 compare (saved comparisons: every combination of any number of axes)
│                 videoparts (a video input's window: its frames, parts, each part's window)
│                 history (job log, usage stats, snippets, model marks)
│                 training (LoRA training, ADR-0023 and ADR-0024: the trainer install's, jobs', presets' and datasets' shapes)
│                 datasetgroups (the Training tab's dataset groups and order: rows, regrouping)
│                 shortcuts (actions, defaults, combos)
│                 salvage (read saved data value by value: clamp, default, drop one item)
│                 layout/schema · workflow/{roles,manifest,graph,stages,packs}
│                 prompt/{tokenize,loras,wildcards,weight,explain,instant,renames}
├── server/       Node 22+ running TypeScript directly (type stripping) + Hono
│   ├── main.ts       flags (--dev --port --open web|app|none --data --runtime --civitai --catalog --huggingface)
│   ├── context.ts    builds the services and wires their events together
│   ├── app.ts        /api routes + built client in production
│   ├── routes/       thin: validate (Zod) → service → JSON
│   │                 profiles · system · settings · comfy · workflows · jobs · wildcards
│   │                 gallery · models · fileinfo · civitai · downloads · manager
│   │                 stages · autocomplete · bridge (/api/bridge, CORS) · scripts · batch
│   │                 compare · training (the trainer, training folders, jobs and their actions)
│   │                 global (share and stop sharing a model)
│   │                 history (job log, errors, prompts, stats, snippets, model marks)
│   ├── services/     profiles · settings · system · window · live (bus) · jobs (queue)
│   │                 wildcards · models · fileinfo · downloads (queue) · lookup (hash → Civitai)
│   │                 manager (ComfyUI model catalog) · stages (packages, control images,
│   │                 checks, map preview) · layouts (profile layouts/) · autocomplete (tag lists,
│   │                 LoRAs, wildcards, frequent tags) · bridge (edit sessions, Save to Blombo)
│   │                 scripts (groups → grids, thumbnails) · longvideo (Long video: parts
│   │                 queued one at a time, each continuing the last) · batch (the batch runner)
│   │                 compare (comparisons in the profile's compare/, their runs and results)
│   │                 outputs (after ComfyUI saves: format, JPEG copies, where grids and stopped
│   │                 runs' images go) · modelthumbs (a model's pictures in <model>_data/thumbs/) · scopes (scopes.json) · wildcardpics (pictures you
│   │                 set for wildcards) · leftovers (Settings → Leftovers) · trash (Settings → Trash) · history (job log, error log,
│   │                 stats, model marks) · timing (RunClock: time and it/s per stage) · snippets
│   │                 global (data/global.json: shared models and wildcards by exact path; follows the
│   │                 owner's renames, moves and trash) · globalmodels (shared files in a profile's model list)
│   │                 backup (profile export / import zip) · workflowcheck (what a workflow needs
│                 that ComfyUI doesn't have, and the fixes) · nodemap (ComfyUI-Manager's
│                 node → repository map) · devinfo (the Saved data view:
│   │                 folder, tables, an image's raw metadata; its /api/dev routes exist in dev mode only)
│   │   ├── comfy/        supervisor · client · stats · paths · slots · installer (slots, progress)
│   │   │                 nodepacks (stage custom nodes into a slot; switch a slot's PyTorch CUDA build: `POST /api/comfy/torch`) · packconfig (presets/packs → packs' files) · uv (shared by both installers)
│   │   │                 bridge (copy blombo-bridge into custom_nodes) · choicefiles (which choices of
│   │   │                 nodes that download their own models are in the ComfyUI folder: the pickers'
│   │   │                 Downloaded group, `GET /api/workflows/:id/downloaded`) · fixtures/fake-comfy(-page)
│   │   ├── training/     onetrainer (the pinned OneTrainer, paths, requirements as archive zips, CUDA
│   │   │                 helpers, trainingCacheEnv) ·
│   │   │                 installer (into runtime/trainers/onetrainer/<commit>/, ADR-0024) ·
│   │   │                 jobs (job folders in the training folders: job.json, logs/, output/,
│   │   │                 dataset/<part>_<repeats>/; clone, trash, Restart training (`clearRun`: output/ and logs/ to the trash, the job as before its first start), results (every LoRA saved: output/save/ and the final one; samples from output/samples/), Save to LoRAs (under the job's File name, `loraName`: [name], [steps], [epochs]), library
│   │   │                 rows copied in on the first start, their settings frozen into partSettings) ·
│   │   │                 datasets (the _datasets/ library: images and their sizes, captions, stem
│   │   │                 clashes, trash, copy-in, Auto rename (images to 1.png, 2.png…, JPEG and WebP converted to PNG and the originals deleted: `renumber`), each one's settings in its blombo-dataset.json, image crops in blombo-crops.json, copied in cropped, never scaled; images under its minimum size left out) ·
│   │   │                 groups (the dataset list's groups and order, dataset-groups.json) ·
│   │   │                 settingspresets (training presets: job settings saved by name in the
│   │   │                 profile's training-presets.json, exported and imported one at a time) ·
│   │   │                 duplicates (a dataset's duplicate check, on request: points kept per file,
│   │   │                 only new pictures looked up, pairs judged once and remembered; groups kept together in the dataset's blombo-duplicates.json) ·
│   │   │                 duplicateworker (its worker threads: points, lookups) ·
│   │   │                 pngworker (Auto rename's PNG writer, a forked process with a thread pool of its own) ·
│   │   │                 keypoints (pure: corners, descriptors, their index, lining up, agreement) ·
│   │   │                 config (pure: job + preset + tier + LoRA type → OneTrainer config over its
│   │   │                 defaults; a part's dataset settings → its concept, conceptEntry) ·
│   │   │                 hub (the Hugging Face key: whoami, the repo access check before a start, a
│   │   │                 repo's commit and files) · parts (Get base model: a preset's checkpoint, or its repo's diffusers
│   │   │                 folders into the trainer's Hugging Face cache, through the download queue) ·
│   │   │                 runner (one job at a time, queue, detached, control.json / status.json, reattach, GPU handoff,
│   │   │                 the key only as HF_TOKEN; a run that wrote no weights leaves the job unstarted) ·
│   │   │                 metrics (TensorBoard event files → curves, every run's) · tfevents (reads and writes event records) · logfile (the log's tail and live pieces) ·
│   │   │                 fixtures/fake-trainer
│   │   ├── civitai/      api (cached client) · images (proxy) · normalize · fixtures/fake-civitai
│   │   ├── gallery/      index (sync, search, favorites, trash, libraries) · meta · home ·
│   │   │                 imports (Add to gallery: imported/, civitai/ + sidecars) · files (reading
│   │   │                 files for the index: images, animations, videos, audio)
│   │   └── workflows/    store · analyze (roles, ports) · convert · flatten (subgraphs) · import · compile · switches · loras · health
│   │                     stages (the splicer) · presets · nodes · summary · resync · bundle (.blombo)
│   │                     gguf (.gguf files through ComfyUI-GGUF's loaders, ADR-0022)
│   │                     svdquant (Krea 2 SVDQuant files, told by their header, through their pack's model and LoRA loaders, ADR-0027)
│   ├── db/           profileDb (node:sqlite, migrations, FTS5 trigram) · ProfileDbs (shared connections)
│   └── lib/          fsx (atomic, queued writes; movePath; resolveInside; part files) · saveformat
│                     (PNG / JPEG / WebP with the generation data as EXIF strings) · http (readJson,
│                     readBody, readBodyToFile) · send · guard (only Blombo's own pages may call /api)
│                     remote (redirects by hand, key only to its origin, image sniffing)
│                     emitter · imagemeta (header-only PNG/WebP/JPEG) · mediameta (MP4, FLAC, WAV) ·
│                     exif · thumbs (sharp; video frames through ffmpeg when it's there) · ansi
│                     grid (labeled script grids, sharp) · zip (a zip read in chunks: imports, zipped downloads)
├── trainer/      blombo_onetrainer.py: runs a job's OneTrainer config as train.py does, with
│                 control.json (Stop, a stop that saves, Save now, Sample now), status.json (state, step,
│                 epoch, speed) and the trigger word put in front of captions (ADR-0024)
├── client/       React 19 · Vite 8 · Tailwind 4 · TanStack Router/Query · Zustand · Motion ·
│   │             Floating UI · CodeMirror 6
│   ├── app/          router · Shell (keep-alive views) · header/ · theme · commands (actions the
│   │                 palette and shortcuts run) · Palette (Ctrl+K) · useShortcuts · ErrorPage (any
│   │                 page that throws: the message, Copy error, Reload)
│   ├── features/     profiles · generate · compare (Generate's sub-view) · gallery · fileinfo ·
│   │                 models (local, civitai/, Manager) · scopes (view, scope bar, pick)
│   │                 wildcards (Models → Wildcards: View, Editor) · settings (ApiKeyAccount: the
│   │                 Civitai and Hugging Face keys) · downloads ·
│   │                 history (generations, downloads, Civitai) · training (the Training tab: jobs (JobList: a group per state (the one training on top without a header, Waiting, Not started, Failed, Stopped, Done; empty ones hidden), newest first in each, a search box on top, steps, epochs and date, a right-click menu; jobFacts; Stop asks whether to save first: StopJobDialog; Restart training, beside Continue training on a stopped or failed job, moves its earlier run to the trash and starts over: RestartJobDialog), each with Training (a dashboard, JobOverview: StatStrip numbers, its parts as cards with their first pictures (Add dataset, Replace with or without the new one's settings, remove; datasets picked from a gallery: DatasetPickDialog), its Model card (JobModelCard: model and GPU tier, type, base model (the model's Hugging Face repo until a file is picked, with Get base model; a text encoder and VAE file of its own where the model's loader takes one, with either base model, else a row saying where it comes from; a file that's gone shows red), trigger word; changeable until it trains; New job asks only for a name, preset, type and trigger word: NewJobDialog), its settings edited in JobSettingsForm (every setting OneTrainer takes that BlomboUI shows, each for the models that take it: modelFacts; unset ones show the model's, from its preset, tier and OneTrainer's optimizer defaults, shared/onetrainer.ts; rows in jobSettingRows; the edit not saved yet is kept outside the forms, jobDrafts, so a form that opens before a save lands starts from it), saved, applied, exported and imported as training presets (SettingsPresetsDialog); the picked part's settings for the job: JobPartSettings), Results (three views: Sample settings, how samples are made and the samples, each with its own prompt, size, seed and strength: JobSampleSettings; Samples, the pictures; LoRAs, every LoRA the job saved, the kept ones with Save to LoRAs into loras/trained/<job>/, each under the job's File name when it has one), Curves and Log; datasets
│   │                 in groups (DatasetList), each a grid (DatasetGrid: whole pictures, a size slider, Ctrl/Shift + click
│   │                 picks for the trash: DatasetPicks) or one image at a time with
│   │                 what matters for training (DatasetViewer, imageFacts; its crop for training always on, saved as it changes, with undo and redo: DatasetCrop, ui/CropBox; shared smallForTraining marks the images under its minimum size), its duplicates
│   │                 (Find duplicates, the Duplicates view and Remove all: DatasetDuplicates, RemoveImagesDialog,
│   │                 duplicateGroups), its Auto rename (names 1.png, 2.png… after asking), its removed images (the Removed view: DatasetRemoved) and its training settings
│   │                 (DatasetSettings; Copy settings on top copies another dataset's, picked from a
│   │                 gallery of datasets: DatasetPickDialog); Auto caption opens Generate's batch screen
│   │                 filled in: generate/batch/handoff.ts)
│   │                 errors · help (guide, playground) · lab (Design Lab, style only) ·
│   │                 storage (Saved data: the profile's files, tables, formats and image
│   │                 metadata, explained; dev only, avatar menu) · preview
│   ├── ui/           the design system (hand-built controls). Import from "@client/ui"
│   ├── icons/        hand-drawn SVG icon set + Logo
│   ├── lib/          api · queries · session · live (bus client) · motion · platform · hooks
│   │                 number · seeded · cn · fuzzy (palette matching) · notifications (OS notes)
│   │                 dropFiles (a drop's files, dropped folders walked)
│   └── styles/       tokens.css (all raw colors) · index.css (Tailwind theme) · base.css ·
│                     contrast (+ test: text contrast in every theme × accent)
└── comfy-bridge/ blombo-bridge, the ComfyUI extension (ADR-0009): __init__.py, nodes_h3.py (the H3 swap's Quality node),
                  global_models.py (shared models in ComfyUI's lists and lookups, ADR-0026; the list's path is in
                  the installed copy's blombo.json; check_global_models.py tests it, never copied) + web/blombo.js +
                  web/blombo-core.js (plain JS; tests import the core through its .d.ts)
src-tauri/        Desktop shell: native window on --url, capability for localhost IPC; app-icon.svg is
                  the icon source (node tools/make-icons.ts)
assets/brand/     README banners (light, dark) with the drawn wordmark
presets/          workflows/ (sd15, sdxl, illustrious, noobai, pony, zimage-turbo, zimage, moss-image, krea2-turbo, anima, anima-turbo,
                  chroma; Qwen Image Edit 2511 angles: qwen-edit-character, qwen-edit-object; Ideogram 4.6: ideogram46,
                  ideogram46-edit (its magic prompt rewriter an If/Else Switch, the edit's Snapback); video: ltx25, wan22-5b, wan22-14b, ltx23, minimax-h3; swaps:
                  scail2-replace, minimax-h3-swap; songs: yue2, yue2-cover; batch: remove-background,
                  upscale, caption, dataset-prep: WD14 tags, or Qwen3-VL or JoyCaption GGUF captions) · stages/ (hires, adetailer, controlnet ×
                  checkpoint/diffusion; source, and source-wan22(-fun), source-wan22-14b(-flf), source-ltx2(-flf),
                  source-minimax-h3(-flf), source-*-extend and source-scail2-extend for video;
                  smooth (frame interpolation))
                  · layouts/ (default, angles: the Qwen Edit angle presets, swap: the character swaps, captions: Caption images and Dataset prep, upscale: Upscale images) · tags/ (starter list)
                  · training/models/ (LoRA training presets per model, from OneTrainer's own preset files: its VRAM
                  tiers and tuning per LoRA type in `concepts`, Krea 2's character the owner's recipe, ADR-0024)
                  and training/concepts.json (the LoRA types, character, style, concept: trigger word, the prompts a first sample takes)
                  · training/optimizers.json (OneTrainer's per-optimizer defaults, which a config sent headless lacks)
                  · packs/ (entries merged into installed packs' files before a slot starts: QwenVL's abliterated models)
tools/            ensure-build · ensure-app · dev-window · make-icons · build-presets ·
                  bench-gallery
data/             (gitignored) profiles.json + profiles/<id>/   ← user data, never commit
runtime/          (gitignored) ComfyUI slots, tools, caches, logs, app/ (desktop window data)
```

**Data flow:** client → `/api` (Zod-validated) → service → files in `data/` and ComfyUI's HTTP API. Live state comes back over one WebSocket per window, `/api/live` (ADR-0008): ComfyUI status, GPU stats at 1 Hz, queue snapshots, step progress, binary preview frames, errors, and ComfyUI's log while a log view is open. The server owns the single ComfyUI socket (`services/comfy/client.ts`) and fans it out (`services/live.ts`); the client keeps it in `lib/live.ts`.

**What an image carries:** ComfyUI writes its `prompt` (API graph: LoRAs are loader nodes, models by file name) and `workflow` (canvas) chunks; Blombo adds a `blombo` chunk (`BlomboImageMeta` in `shared/imageinfo.ts`: workflow, seed, values, the prompts as they ran, and `models`: every model file the run used with its SHA256 and Civitai ids, `services/workflows/modeluse.ts`). Hashes come from the model list (`LocalModel.sha256`: the .civitai.info or the lookup's `model_hashes`); a model used without one is hashed after the run (`lookup.hashLater`). Reading an image, `summary.hashes` and `summary.civitai` carry them, so links find a renamed file by hash. The Saved data view (avatar menu, dev mode) shows them for any gallery image.

**Generating:** the Generate button posts the current values and stage settings to `/api/jobs`. The server queue (`services/jobs.ts`) compiles one run at a time (`workflows/compile.ts`: values (a switch set by one keeps only the side it picks, `switches.ts`) → wildcards → LoRA tags → instant LoRAs (`shared/prompt/instant.ts`: the workflow's `loras.instant` value; their trigger words go at the start or end of the positive prompt, per LoRA) → stages spliced at the ports → seed → filename prefix (Settings → Saving's patterns, `shared/savepaths.ts`: `<workflow>/images/<day>/blombo` by default; grids go to `<workflow>/grids/<day>/`, a stopped run's images move to `<workflow>/interrupted/<day>/` and JPEG copies of large images to `<workflow>/jpeg/<day>/`; the gallery tells them apart by each pattern's fixed folder, `markerOf`); its `shown` texts are the prompts as they ran, wildcards resolved and trigger words in, without `<lora:…>` tags (the graph's loaders record the LoRAs): they go into the image (`extra_pnginfo.blombo.prompts`, what the gallery and File info show) and the job log's `final_prompt` / `final_negative`, which the run info under the image shows), uploads ControlNet images, sends it to ComfyUI and turns its socket events into progress (split into segments: base passes, then each stage), previews and images. Each saved image goes through `services/outputs.ts` before the job takes it (converted to JPEG or WebP when that's the format, with the prompt, workflow and Blombo record as EXIF strings, `lib/saveformat.ts`; a JPEG copy when it's large), and the run's `finished` event waits for that. A plain click that makes several images gets a **batch grid** (`ScriptService.followClick`, as square as they go, at most `saving.grids.maxImages` each); every grid is saved in the grids format where the grids pattern says. The queue lives on the server, so reloads and other windows see the same thing; the header's queue chip (`app/header/QueueChip.tsx`) lists it, and the waiting runs drag into another order (`queue.reorder`, `PUT /api/jobs/order`; the running one never moves). Stage blocks ask `/api/stages/check` what's missing before you run. With a **script** on (Scripts block: prompt matrix, XY plot; `shared/scripts.ts`), the same button queues a **group** of runs with one seed; `services/scripts.ts` puts a matrix or plot into a labeled grid (`lib/grid.ts`; an XY plot that keeps only its grid runs its cells as previews: `compile`'s `preview`). The planner's thumbnails script (each image saved as its model's picture, `services/modelthumbs.ts`) has no UI for now. **Image to image and inpaint** are the `source` stage (`presets/stages/source/`, `SourceSettings` in `shared/workflow/stages.ts`): the First pass tab's menu (`ParamsColumn.tsx`; the card's `features/generate/blocks/Source.tsx` holds the image, denoise and mask) picks Text to image, Image to image or Inpaint; the image is a stage image, the mask is painted in `ui/MaskPainter` and saved as one too, and the stage replaces the main sampler's latent input (the `START` port) and sets its denoise (`base` in `stage.json`). **Video workflows** (an `output.video` output; `WorkflowDetail.media`) offer Text to video, First frame and First and last frame instead, only the modes a `source-*` package fits (`modes`, `fits`, `swap`: model files switched while it runs, and `into`: links into the
workflow's node at a port, in `stage.json`, `sourceModes()` in `services/workflows/stages.ts`, `WorkflowDetail.sourceModes`); the frames are `image` and `last`, the packages replace the `VIDEO` port, and the stage tabs are hidden (ADR-0020). Generate's box plays a video result. **Songs** (ADR-0025): a workflow whose output saves audio is an audio one (`output.audio`, `workflowMedia`): its runs keep ComfyUI's `audio` results as they are (no format change, JPEG copy or batch grid) and Generate's box has a player. The `yue2` and `yue2-cover` presets run ComfyUI's native YuE2 nodes (the cover's score is SheetSage2's transcription of the song to cover, an `audio.input`); their score is an If/Else Switch between the score writer (or transcriber) and the workflow's own Score, and the Song layout's Score field takes the last run's text output (a layout `fill`) to edit and sing again. **Continue a video** (`extend`, ADR-0021) is one more source mode: a `source-*-extend` package per model starts the new part from the stage video's last frames (`StageVideo`, `SourceSettings.video`) and, after decoding, puts the old frames and sound in front (ports `SOUND`, `AUDIO_VAE`), so the file is the whole video; the gallery viewer's Continue it puts a video in. **Long video** (Scripts block, `kind: "long"`) is `services/longvideo.ts`: parts queued one at a time as one group, each next one `extend` from the last part's file, the parts before the last saved as `saveAs: "segments"` (`<workflow>/segments/<day>/`, hidden by `gallery.excludeSegments`) as 10-bit H.264 4:4:4 (`compile`'s `carried`), so frames carried through many parts don't lose color each time (ADR-0021 → Update 2026-11-17). A swap reads only a window of its input video (`video.start`, `video.seconds`: a `Video Slice` cuts it before it's decoded); a plain click whose window holds more frames than one run makes (`video.frames`) runs as such a chain (`LongVideoService.split`, `shared/videoparts.ts`), each part reading only its own window; Parts (Long video's, also under Length on the swap card) repeats Length, so 2 parts of 5 s swap about 10 s, each part continuing the last (`swapWindow`; the chain's whole window goes to the splicer as `SourceSettings.window`). **Smooth motion** is the `smooth` stage (`FrameInterpolate` after decoding; its package's `roles` raises `video.fps` by the multiplier, or a math node the linked frame rate, port `FPS`). A workflow's own picture, video and audio inputs (`image.input`, `video.input`, `audio.input`; binding types `image`, `video` and `audio`) show as file wells (`features/generate/blocks/MediaParam.tsx`); a value that is a stage file name is uploaded before the run. **Attention** is the profile's `launch` (`shared/speed.ts`: Comfy Kitchen, SageAttention, FlashAttention, Triton kernels), passed to managed slots; Settings → ComfyUI installs SageAttention as a pip-only pack. **Free VRAM** is the launch's `vramHeadroom` (1 GB by default), passed as the flag each ComfyUI takes, read from its `cli_args.py` (`vramFlagOf`): `--vram-headroom` from 0.25, `--reserve-vram` before dynamic VRAM (older than 0.16), none for 0.16 to 0.24 (Settings says to update) or an address Blombo doesn't start (Settings says which flag to start it with): with ComfyUI's own thin margin, runs with a new prompt or size work within a few hundred MB of Windows' VRAM budget and step up to twice as slow. **Startup flags** (Settings → ComfyUI, the new-profile wizard's ComfyUI step: `features/profiles/StartupFlags.tsx`) are the launch's `extraArgs` (the profile's own flags) and `off` (`DEFAULT_FLAGS` turned off); `comfyArgs` in `shared/speed.ts` builds the whole command line for the supervisor: Blombo's fixed flags, the kept defaults and the choices above, then the profile's own, each replacing Blombo's flag of the same name (any `--use-*attention` replaces Blombo's attention); `LOCKED_FLAGS` (`--listen`, `--port`, `--output-directory`) are refused (`ComfyLaunchBody`), and a flag the slot's `cli_args.py` lacks (`SpeedInfo.flags`) gets a warning, since ComfyUI won't start with it. **Compare** (`/p/<id>/compare`, from the header's Generate tab menu; `shared/compare.ts`, `services/compare.ts`, `features/compare/`) is the many-axes version: a saved comparison (`compare/<id>.json` in the profile) keeps the settings it starts from and any number of rows, each an XY-plot axis (`AxisDraft`, `axisFromDraft`, `axisCells` in `shared/scripts.ts`); starting it queues every combination (`planCompare`, at most 500) as one group with one seed and the comparison's own values and stages, and each result keeps its key (the axes' values, in any order) and the gallery's record of its image, so adding a value later only runs the new combinations. Results are a grid with any two rows across and down and the others picked one value at a time, zoom, the full-screen viewer and `ImageCompare` (flip, slider, side by side) for two picks. Its live messages (`compare`, `compare.result`) go to the `compare` topic. `kind: "batch"` workflows show the **batch runner** instead (`services/batch.ts`): one queued run per input file, results and sidecar captions written to the output folder (ADR-0014). Its screen (`features/generate/batch/`) is laid out like Generate: sources and the Run batch stack on top, then the settings beside `BatchStage` (each file's result, original or both, a strip of every file, the caption or tags it got), whose pictures come from `GET /api/batch/:run/items/:index/:side` (that batch's files only).

**Round trips with ComfyUI:** Edit in ComfyUI asks `/api/workflows/:id/edit-session` for a single-use token and opens ComfyUI with it; the blombo-bridge extension (`src/comfy-bridge/`, copied into managed slots before they start) loads the canvas and calls `/api/bridge/*` (CORS for that ComfyUI only) to save back; `services/workflows/resync.ts` carries values over and reports what changed, and `workflow.saved` on the live bus updates every window (ADR-0009). **Show what runs in ComfyUI** (the header's eye button, the workflows window's menu) posts the values and stages on screen to `/api/workflows/:id/view-session`: `JobQueue.compileView` compiles them like a click (the same `compileRun`, not queued, nothing saved) and the bridge opens that graph, stages included, with a read-only bar; a save with a view token is refused. What would stop a run (a stage's missing image or model, a LoRA or wildcard that isn't there) doesn't stop the view: `compile`'s `report` collects it, and Blombo's toast and the bar say what's missing. Export / import of `.blombo` bundles: `services/workflows/bundle.ts`.

**Scopes (ADR-0019):** off by default; avatar menu → Scopes (`features/scopes/ScopesView.tsx`) turns them on and makes, edits and deletes the profile's scopes (`scopes.json`, `services/scopes.ts`; each scope a random 12-hex id, a name, an optional group, prompt tags). A model keeps its pictures in `<model>_data/thumbs/`: `global.*` for everyone, `<id>.*` per scope and `<id>+<id>.*` per combination (ids sorted, `pictureKey` in `shared/scopes.ts`); the list carries them as `LocalModel.pictures`. The scope bar (`features/scopes/ScopeBar.tsx`, its own row under Models → Local's and the pickers' search and filters) picks scopes, each required or optional, or Auto from the Generate prompt's tags; `ScopeFollower` (Shell) works out the pick and cards show `pickPicture`'s choice, else the global picture. The model info dialog's Picture for sets a picture for any scopes. Deleting a scope moves its pictures to the trash.

**Global (ADR-0026):** a model's right-click menu (Models → Local, the Generate pickers: `features/models/actions.ts`) has Share globally, which adds its exact path to `data/global.json` (`services/global.ts`, `POST /api/global/models/share`); the file never moves. Every profile's model list adds shared files after its own folders (`services/globalmodels.ts`; a profile's own file of the same id wins), marked `shared`, with `root: "_global"` in profiles other than the owner's, where they can only be unshared (no Rename, Move or Move to trash). The sidebar (`FolderTree`) shows them in a Global section of their own (tree paths under `GLOBAL_TREE`, `features/generate/folders.ts`). The owner's renames, moves and trash update or drop the entry (`ModelService` → `onPathsMoved` / `onPathsRemoved`). ComfyUI loads them through blombo-bridge (`global_models.py`), and the fake ComfyUI lists them the same way when its slot has the bridge. **Wildcards** share the file that defines one (a YAML file: every wildcard in it; the wildcard's right-click menu in Models → Wildcards and the pickers, `POST /api/wildcards/share` / `unshare`). `GlobalService.wildcardRoots` turns the shared files into lookup roots (`WildcardRoot` in `services/wildcards.ts`: a folder, or only some files in one) read after the profile's own folders by the wildcard list, runs (`jobs.ts`), autocomplete, Leftovers and the watcher; `WildcardList.shared` and `.global` say which names are shared and which come only from other profiles (their Global section, no Rename or editor). `WildcardFolders` reports the owner's moves, renames and trash through its `moved` / `removed` options.

**Workflow check (ADR-0018):** `POST /api/workflows/:id/health` (with the models picked on screen) (`services/workflowcheck.ts` on the pure `workflows/health.ts`) lists the custom nodes a workflow needs that ComfyUI doesn't have (switches folded as a run would), grouped by pack (a pack Blombo pins, the repository ComfyUI saved on the node, ComfyUI-Manager's node map, else unknown), the model files it names that ComfyUI doesn't list (a download from the Manager's catalog or a Hugging Face link the workflow carries), and whether the canvas has nodes an import left out. Generate shows it above the prompt (`features/generate/WorkflowCheck.tsx`); a batch workflow shows its missing models above the runner (its custom nodes come from the batch check). Installs go through the stage installer as confirmed packs, after a dialog that says where each comes from; unknown classes take a pasted GitHub repository; Rebuild converts the canvas again.

**Generate screen:** the params column is a layout document; built-in layouts are in `presets/layouts/`, the profile's in `layouts/` (added only by imported workflows that carry one), A workflow installed from a built-in preset always shows the preset's current layout (its own `manifest.layout` is ignored, so it matches the BlomboUI version); any other workflow (a duplicate, a ComfyUI import) shows the one it links (`manifest.layout`), else the built-in `default` (`LayoutService.resolve`; `GET /api/workflows/:id` returns the layout it shows). There's no layout editing in the app (ADR-0005 → Update 2026-11-20): change a built-in's layout in `presets/`, a duplicate's by editing its layout file and its `manifest.layout`. The prompt editor's autocomplete asks `/api/autocomplete` (tag lists in `presets/tags/` and the profile's `tags/`, LoRAs and trigger words, wildcards, frequent tags from the profile database); Ctrl+↑/↓ changes weights.

**Folders:** a profile has ordered lists of models, output and wildcards folders (`profile.folders`, Settings → Folders, ADR-0017). The first of each is main: downloads, generated images and batch results go there; the others are read and edited in place, and a higher folder wins a name clash.

**Library:** the gallery indexes the output folders (its libraries) into the profile's `blombo.sqlite` (header-only reads, FTS5 trigram search, favorites and the trash list in their own tables). It takes PNG, JPEG, WebP and GIF images, MP4 videos and MP3, WAV, FLAC and OGG audio (`GALLERY_EXTENSIONS`; each row's `media`: image, animated, video, audio, and `duration`): `services/gallery/files.ts` reads them, `lib/mediameta.ts` an MP4's size, length and text (Video Helper Suite's comment, or the named tags ComfyUI's Save Video writes) and a FLAC's length and comments (ComfyUI's prompt and workflow), sharp a GIF's or animated WebP's frames. Thumbnails: an animation's first frame (and its moving one with `&anim=1`), a video's frame through `ffmpeg` when it's on the PATH (a plain card without it), a card for audio. Files are served with byte ranges, so players can seek. Tiles play animations on their own and videos (muted) only when Settings → Gallery says so (`autoplayAnimated` on, `autoplayVideo` off by default), or while pointed at; the lightbox plays the file. Ctrl/⌘ + click and Shift + click pick tiles (`features/gallery/selection.ts`) for a floating bar that moves them to the trash together. Thumbnails are WebP files in `runtime/cache/<profile>/thumbs/` behind immutable URLs. Finished jobs are indexed as their images land and pushed over the live bus (`gallery` topic). The gallery opens on Home (`services/gallery/home.ts`: random recent picks in a seeded order, and the models, LoRAs, wildcards and tags you use, from the job log and `tag_usage`, each with its newest images); the image list can also be shuffled (sort `random` with a seed). Lists, counts and the showcase leave out script grids (a `grids` or `*-grids` folder) and images from stopped runs (an `interrupted` folder, or the `interrupted` table for ones that couldn't be moved) while Settings → Gallery says so (`excludeGrids`, `excludeInterrupted`, both on by default). **Added images** (`services/gallery/imports.ts`): Add to gallery copies an image from your PC (File info's button, or dropped or pasted on the gallery) into the main output folder's `imported/`, or downloads a Civitai image's original (the model page's carousel and Gallery, File info's carousel, the viewer) into `civitai/` with a `<image>.civitai.json` sidecar (`CivitaiSidecar`: the poster's prompt and settings, who posted it, every model version that made it and each one's model name; Civitai's files often carry no metadata of their own, and only its answer names the versions). Images from Civitai's generator keep its ComfyUI graph as JSON in the EXIF comment, with models named by AIR (`urn:air:…:civitai:<model>@<version>`, `parseAir`) and its own record (`extraMetadata`) beside the nodes: the prompt texts come from that record, and the index names each AIR after the local model that is its version, else the sidecar's name, else "Civitai model <id>" (`nameAirs`). Adding a Civitai image again fills in the names of a sidecar saved without them. An image's origin (generated, imported, civitai) is read from its path; lists show any mix (`origins`). A Civitai image is in the model and LoRA filters only through local models that are its versions (`image_versions`), so a LoRA you don't have never shows there and one you download picks its images up. Models → Local scans the models folders by kind with sidecar info and each model's picture (`<model>_data/thumbs/global.*` for cards, saved as Settings → Models → Pictures says: 0.25 MP JPEG at 85 by default, a GIF or animated WebP kept moving as a WebP and served animated; the full size, `global_raw.png`, at `/api/models/picture/raw` for the model info dialog; `services/modelthumbs.ts`, ADR-0016). The model info dialog (any model's right-click → Model info…) saves trigger words, a LoRA's strength and its slider's range (`"strength range"`, 0–2 without one), whether it's instant and where its trigger words go (`"instant lora"`, `"trigger position"`), a checkpoint's or diffusion model's generation settings (`"generation settings"`, `ModelGeneration`: prompts, sampler, scheduler, steps, CFG, size; applied only from its right-click menu → Use generation settings, `applyModelSettings` in `features/generate/applySettings.ts`), and notes into the model's A1111 `.json` (`PATCH /api/models/info`; your trigger words win over Civitai's, the strength is what a picked LoRA gets) and replaces the picture (`/api/models/picture`); right-click menus come from `openContextMenu` in `ui/floating.tsx`. A model, or a folder below a kind folder, moves to the profile's trash from its right-click menu (Models → Local, the Generate pickers: Move to trash…, `features/models/RemoveModelDialog.tsx`): a model with its sidecars and pictures, each removal in `trash/models/<time>/` under the path it had below the models folder (`ModelService.remove`, `removeFolder`); Settings → Trash lists it without Restore. Models → Wildcards (`features/wildcards/WildcardsTab.tsx`; the header has no Wildcards tab) shows the wildcards folders as cards (View: the pickers' `ModelGrid` with `browse`, favorites as model marks of kind `wildcards`, sorted by name, path, the defining file's dates or size (`WildcardList.stats`, `wildcardStats`) or entries) or in the Wildcard Manager (Editor), which edits the wildcards folders (each a top-level row). A wildcard's picture is one you set in its info dialog (a file or the latest result), kept in the profile's `wildcard-pictures/` (`services/wildcardpics.ts`, `WildcardList.pictures`), never in the wildcards folders. **Renames carry along:** every wildcard rename (the pickers' Rename…, a move in the Manager's tree, a YAML key renamed in the editor: the draft's `renames`, sent with the save) reaches `wildcardsRenamed` in `context.ts` as `RenameChange`s, which moves pictures and favorites; model renames and moves move favorites through `onRenamed`. **Settings → Leftovers** (`services/leftovers.ts`, `/api/leftovers`) finds what's kept for models and wildcards that are gone (a model's sidecars and `_data/` pictures with no model of that name in the folder, wildcard pictures, favorites) and moves the picked files to the profile's `trash/leftovers/` and forgets the favorites; a folder that isn't there is skipped, never judged. Settings live in `settings.json` (`shared/settings.ts`).

**Online:** the server talks to Civitai for the client (cached API answers and an image proxy in `runtime/cache/civitai/`; the profile's key in `secrets.json`, never sent to the page). The profile picks the site (`settings.civitai.site`: civitai.com, SFW only, or civitai.red, everything; `CIVITAI_SITE_URLS`): context.ts points the one `CivitaiApi` at it when the profile opens or the setting changes, so searches, downloads, the key's origin, the lookup and model links follow. `--civitai` fixes the address instead (the fake one). Civitai links follow the key (`civitaiInApp`): with a key Civitai accepted a model opens in Models → Civitai, else its page on the site (`civitaiPageUrl`; a new tab, or in the desktop window a question: your browser through `POST /api/civitai/open-page`, which opens only the profile's site, or a window here). The lightbox's model and LoRA names link to File info for a model in your folder, else to Civitai (the image's `summary.civitai` ids, or a search by name). Downloads are a server queue with resume, hash checks and smart folders (a zipped model is unpacked in place of its zip, `unpackModels`), progress on the bus (`downloads` topic) and history in the profile database; local models without info files are matched on Civitai by hash in the background; Models → Manager installs from ComfyUI-Manager's catalog through the same queue (ADR-0012). A Hugging Face link (the workflow check's, training's) goes with the profile's Hugging Face key, so gated repos (Ideogram 4.6) download once their terms are accepted.

**Polish (Phase 5, ADR-0015):** every run that leaves the queue is logged in the profile database (`services/history.ts`: values, stages, timings, what it used), which feeds Settings → Overview (`/api/history/stats`), History → Generations (Run again: `queue.rerun`), prompt history, the pickers' recent models and the Errors view (errors are logged too). `services/timing.ts` turns ComfyUI's `executing` / `progress` into time and it/s per stage (`Job.timings`, `progress.rate`). Snippets are `snippets.json`. Gallery ratings, your tags and collections are marks keyed by library + path. A profile exports as a zip (`services/backup.ts`, without the trash and the Civitai key) and imports as a new profile. Client-side: the command palette (`app/Palette.tsx` on `ui/CommandPalette`), shortcuts (`shared/shortcuts.ts`, overrides in `settings.shortcuts`, `app/useShortcuts.ts`, actions in `app/commands.ts`; `tab.N` / `worktab.N` open the header's and Generate's tabs by place, as `settings.ui` arranges them: `arrangeTabs`, `tabForNumber`; Generate's tab lives in `features/generate/worktab.ts`), Settings → Interface (`settings.ui`: tab order and hiding, header labels, card sizes, where a profile opens: `app/startView.ts`), OS notifications (`lib/notifications.ts` → `notify()` in `lib/platform.ts`), Help (`features/help/`), the first-run tour (`ui/Tour` + `features/generate/GenerateTour.tsx`), PNG drop on Generate (`features/generate/ImageDrop.tsx`).

**Hardening (final pass):** `/api` answers only Blombo's own pages (`lib/guard.ts`: local Host, same-origin browser requests; `/api/bridge/*` keeps its own CORS). Uploads go through `readBody` with a limit (`readBodyToFile` streams a large one into runtime/). Profile export and import stream through fflate; the uv download is pinned and checked by SHA-256. Saved settings and stage settings are read value by value (`shared/salvage.ts`); settings updates per profile are queued (`updateWith` for read-modify-write) and never write over a damaged or newer file without keeping it. The client saves pending values before the server switches profiles (`session.onProfileSwitch`). A managed slot's library caches stay in `runtime/cache/comfy/` (`slotCacheEnv`). Details: `docs/architecture.md` → Hardening.

**Preview data:** only the Design Lab's sample prompt (`features/preview/mock.ts`) is still a sample. Never build new features on preview data.

**Portable, no installer:** BlomboUI runs from the cloned folder through the launchers. Everything it writes stays in `data/` and `runtime/`; nothing goes to AppData or the registry (the desktop window keeps its WebView2 profile and size in `runtime/app/`). Only ComfyUI slots, and the custom node packs stages and batch presets need inside them (plus blombo-bridge), can be installed by the app, into `runtime/comfyui/`, and the LoRA trainer, OneTrainer, into `runtime/trainers/` (ADR-0024). Batch results and Install bridge for your own ComfyUI write only where you pick.

## Golden rules

1. **ComfyUI is the engine for generating.** Graphs stay real ComfyUI graphs. Bind and patch them; never build a parallel engine. Training is the one exception: it runs a pinned OneTrainer (ADR-0024) through a small launcher of ours, never a trainer of our own.
2. **One schema per shape.** Anything that crosses the wire or lands on disk is a Zod schema in `src/shared/`. Never declare the same shape twice. Settings get one Zod field with a default.
3. **Workflows and layouts are data.** A new workflow is a file, not code. A new parameter on the Generate screen is a binding + a layout block, not a new component.
4. **Tokens only.** Raw colors exist only in `styles/tokens.css`. Use `ui/` components; a new control or variant isn't done until it's in the Design Lab.
5. **User data is sacred.** Writes go through `lib/fsx.ts` (atomic, queued). Opening or viewing never modifies files. Profile folders, outputs, models and wildcards are the user's: delete means move to trash.
6. **Paths from requests go through `resolveInside()`** and requests are validated with `readJson(c, Schema)`. Throw `HttpError` with a message that says what to do.
7. **Push, don't poll.** Live state comes from the live bus once it exists. Don't add `setInterval` polling against the server.
8. **Fast by default.** Virtualize anything that can hold hundreds of items. Subscribe to the smallest store slice. Keep Generate, Gallery and Models mounted (Shell keep-alive), so returning keeps their state and scroll.
9. **Windows first.** Mind path separators, CRLF in `.bat`, and file locks (that's why writes retry).
10. **Keep it typed and tested.** `npm run check` must pass. Pure logic gets Vitest tests next to it.

## Code conventions

- TypeScript strict, `verbatimModuleSyntax`, `erasableSyntaxOnly`: **no enums, no parameter properties, no namespaces** (Node runs the server with type stripping).
- **Server, shared, tools:** relative imports **with `.ts`**, no aliases. **Client:** aliases `@client/…` and `@shared/…`, extensionless.
- Biome: 2 spaces, double quotes, semicolons, 100 columns. `npm run format`.
- One module, one job. Comments explain *why*, at the top of modules and at non-obvious decisions.
- Server state: TanStack Query with keys in `lib/queries.ts`. UI state: small Zustand stores per feature (see `features/generate/state.ts`), never one giant store.
- Copy: sentence case, say what happens, errors say what to do next (see `docs/design-system.md` → Copy).

## Workflows

### Add a feature
1. **Shared first:** vocabulary in `constants.ts`, Zod schemas, API response types.
2. **Server:** service in `services/`, thin route in `routes/`, register in `app.ts`.
3. **Client:** API call in `lib/api.ts`, query or mutation in `lib/queries.ts`, UI in `features/<area>/` using `ui/` components. Handle loading, empty and error states.
4. **Verify:** tests for logic, `npm run check`, then click through it in `npm run dev` in Blombo and Light themes. Use a throwaway `--data`/`--runtime` folder and the fake ComfyUI, never real profiles, outputs or models.
5. **Docs:** `docs/design-system.md` for a new UI pattern, `docs/workflows.md` for workflow format changes, this file for new commands or architecture, an ADR for a big decision.

### Add or change a built-in workflow preset
1. Edit `presets/workflows/<id>/prompt.json` (a ComfyUI API graph; values in it are the defaults) and the name, family, description and `preset.version` in `workflow.json`. Every model file ComfyUI-Manager's catalog lacks gets a download link on its loader node, `_meta.models` (`docs/workflows.md` → Model links).
2. Run `node tools/build-presets.ts` to regenerate bindings, values and `graph.json`. The preset test fails if you forget.
3. Bump `preset.version` when changing a shipped preset so profiles can be offered the update later.
4. Its category in the workflows window's Built-in to add (image, video, character swap, utilities) is worked out from what it makes (`presetCategory` in `services/workflows/presets.ts`), and inside it it's listed under its `family`; add the new preset to that test's list.

### Add or change a stage package
1. Edit `presets/stages/<id>/prompt.json` (an API graph with `PORT:<PORT>` stubs, `OUT:<PORT>` republishers and `_meta.blombo` `when` / `else` / `inputsWhen`) and `stage.json` (stage, family, ports, packs, fields, defaults). Format: `docs/workflows.md` → Stages.
2. New settings fields go into the stage's schema in `shared/workflow/stages.ts` (with defaults) and its block in `features/generate/blocks/stages/`; values reach the graph through `instancesFor()` in `services/workflows/stages.ts`.
3. Add every class the graph uses to the fake ComfyUI's `fixtures/object_info.json`, and a compiled-graph case to `services/workflows/stages.test.ts`. The package test fails if a class is unknown.
4. A pack the graph needs goes in `packs` with its GitHub URL, the classes it provides and a pinned `ref` (a full commit hash, e.g. from `git ls-remote <url> HEAD`), so the stage notice can install it (ADR-0013). Use the same `ref` in every package that lists the pack.

### Add or change a batch preset
1. Write `presets/workflows/<id>/prompt.json` with a `LoadImage` (the input the runner feeds), the work, and a `PreviewImage` for images (or a node that shows text, for captions); title nodes `$Something` to expose their settings. In `workflow.json` set `kind: "batch"`, the family `Utility`, a description, `preset.version`, and the `packs` its custom nodes come from (GitHub URL, classes, pinned `ref`), as for stages.
2. Add every class to the fake ComfyUI's `fixtures/object_info.json` (text-showing nodes need `output_node: true` and a `STRING` output), run `node tools/build-presets.ts`, and keep `presets.test.ts` green.
3. Text a node shows comes back through `TEXT_OUTPUT_KEYS` in `services/workflows/nodes.ts`; add a key there only if a captioner uses a new one.

### Change blombo-bridge
Edit `src/comfy-bridge/web/` (plain ES modules; logic that can be tested goes in `blombo-core.js` and its `.d.ts`), then bump `BRIDGE_VERSION` in `shared/bridge.ts` so managed slots get the new copy on their next start and Settings → ComfyUI says an external install is out of date. Check it with the fake ComfyUI page (`--fake-comfy` slot, Edit in ComfyUI) and `services/bridge.test.ts`; `global_models.py` with `check_global_models.py` (see Commands). A new Python file goes in `FILES` in `services/comfy/bridge.ts`. The extension only uses ComfyUI's public `app` API (`registerExtension`, `loadGraphData`, `graphToPrompt`, `extensionManager.toast`, commands and `menuCommands`).

### Teach the analyzer a node
Detection is by input names first (`seed`, `steps`, `positive`, `ckpt_name`…). Only when that can't work, add the class to `services/workflows/nodes.ts`, add a fixture graph under `services/workflows/fixtures/` and a case to `analyze.test.ts`.

### Add a Generate parameter or control style
- A parameter comes from a workflow **binding** (role or `$`-titled node), never hand-placed JSX.
- A new control style: add it to `CONTROL_STYLES` in `shared/layout/schema.ts`, render it in `features/generate/blocks/ParamControl.tsx`, show it in the Lab.

### Add a setting
One Zod field with a default in `shared/settings.ts` (inside its section). Read it with `useSettings()`, change it with `useUpdateSettings()` (a partial patch, merged and validated on the server). A setting that changes the shape of `settings.json` needs a migration step in `migrateSettings` and a test.

### Touch user files (outputs, models, wildcards)
Reads only through the service that owns the folder. Moves and renames go through `movePath` in `lib/fsx.ts` (refuses to overwrite, retries Windows locks); removing means moving into `data/profiles/<id>/trash/` (Settings → Trash, also the avatar menu's Profile trash, lists that folder's sections with their size and opens or empties them; an open section lists its items with their pictures, and gallery images, a dataset's removed images, datasets, training jobs and workflows have Restore, each put back by its own service (`untrash`): `services/trash.ts`, `/api/trash`; emptying is the only delete for good, and the gallery's section goes through `gallery.emptyTrash()` because its images have rows in the profile database). The one exception, by the owner's choice: a dataset's Auto rename deletes the JPEG and WebP originals it converted to PNG, after its dialog says so. Resolve every request path with `resolveInside()` and validate names in the service too, not only in the route.

### Touch Civitai or downloads
Everything goes through the server: `services/civitai/` (API client with cache, image proxy, normalize) and `services/downloads.ts` (queue). Never call Civitai from the client and never put a remote image URL in the page; use `proxiedImage()`. Fetch with `fetchFollow` from `lib/remote.ts` (pass `auth` so the key goes only to Civitai's origin, `allow` for the image hosts). Writes into the models folder go through `openPartFile` / `commitPart` / `writeFileIfAbsent`. Tests and dev checks use the fake Civitai (`setupOnline()` in `services/civitai/fixtures/setup.ts` runs the real wiring against it), never the real site or a real key.

### Add a shortcut or a palette entry
An app-wide action is one entry in `SHORTCUT_ACTIONS` (`shared/shortcuts.ts`: id, label, group, default keys or `""`, optional `view`) and one case in `runAction()` (`app/commands.ts`); Settings → Shortcuts, the palette's Actions and Help list it from there. Keys that only work inside one view go in `FIXED_SHORTCUTS` (listed, not rebindable). Other palette groups (workflows, models, settings pages, help topics) are built from their data in `app/Palette.tsx`. Show the current keys with `useShortcutLabel()`, never a hardcoded string.

### Try layout variants
To compare designs in the running app, render them behind `useVariant(key, label, options)` from `lib/variants.ts` (options a module constant; built apps get the first). In dev mode a floating "Layouts" panel in the bottom-left corner (`features/dev/VariantPanel.tsx`) switches every variant on screen, and remembers the pick in this browser. Once the owner picks one, delete the `useVariant` call and the other layouts.

### Add a UI control
Build it in `src/client/ui/`, export from `ui/index.ts`, add every state to `features/lab/DesignLab.tsx`, document it in `docs/design-system.md`.

## Don't

- Don't add a component library (shadcn, MUI, Mantine…), an icon font, or lucide. Draw icons in `icons/paths.ts`.
- Don't add a second settings store, a second database per profile, or a cloud service / telemetry.
- Don't hardcode node class types into the UI. Roles and bindings decide what appears.
- Don't commit anything in `data/` or `runtime/`.
- Don't copy the rules for other tools (`.cursor/rules/` and the like): `.claude/rules/` is the only place they live.
- Don't reference, import or port anything from the old BlomboUI (v1): no importer, no copied code, no "ported from"
  wording. Describe decisions on their own merits.

## Commits

- Commit each finished fix on your own once `npm run check` passes, one commit per fix, with only its files, and say
  so. Don't ask "commit?". Push only when the owner says so.
- Never bump the version (`package.json`, the Tauri config), add a changelog entry or tag a release until the owner
  asks for one.
