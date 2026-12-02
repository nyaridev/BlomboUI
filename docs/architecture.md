# BlomboUI — Architecture

BlomboUI is a local, profile-based studio for ComfyUI. ComfyUI does the work of generating images. BlomboUI makes that work pleasant: profiles, workflows you can import and edit, a Generate screen you can customize, a gallery, model management (local, Civitai, ComfyUI Manager), wildcards, and helpers that ComfyUI does not have.

This document is the map. Decisions and their reasons are in [`adr/`](adr/). The look and feel is in [`design-system.md`](design-system.md). The workflow format is in [`workflows.md`](workflows.md).

## Principles

1. **ComfyUI is the engine, Blombo is the cockpit.** Generation graphs stay real ComfyUI graphs. Blombo never builds a parallel engine. It binds UI to graph inputs, patches graphs with stages, and submits them.
2. **One language, one schema.** TypeScript end to end. Every shape that crosses the wire, or lands on disk, is a Zod schema in `src/shared/`. Nothing is validated twice in two languages.
3. **Workflows are data, not code.** Adding a workflow means dropping a file, not editing Python or TSX. Built-in presets use the same format as user imports.
4. **The UI is data too.** The Generate screen is a layout document. Each workflow links its own layout (the default one when it links none), and nothing is hardcoded to one workflow. Layouts change by editing their files, not in the app.
5. **Push, don't poll.** One WebSocket carries job progress, previews, GPU stats, downloads, gallery inserts and errors.
6. **Fast by default.** Virtualized grids, cached thumbnails with immutable URLs, lazy views, sliced stores, and no layout thrash in the prompt editor.
7. **Files you can read.** Profiles, settings, workflows and layouts are JSON files in a profile folder. SQLite holds only indexes and logs, which can be rebuilt.

## System overview

```mermaid
flowchart LR
  subgraph Shell["Window"]
    B["Browser tab<br/>(start-web.bat)"]
    T["Tauri window<br/>(start-app.bat)"]
  end
  subgraph Server["Blombo server — Node + Hono :4380"]
    R["/api routes<br/>(Zod-validated)"]
    WS["/api/live<br/>WebSocket bus"]
    SV["services<br/>profiles · workflows · jobs · gallery · models<br/>civitai · downloads · wildcards · autocomplete"]
    PM["ComfyUI supervisor<br/>(spawn · restart · logs)"]
    DB[("profile.sqlite<br/>index + history")]
    FS[["profile folder<br/>profile.json · settings.json<br/>workflows/ · layouts/"]]
  end
  subgraph Comfy["ComfyUI :8188 (own Python + Torch)"]
    CQ["/prompt · /ws · /object_info"]
    BR["blombo-bridge<br/>extension (Save to Blombo)"]
  end
  B & T -->|HTTP + WS| R & WS
  R --> SV --> DB & FS
  SV -->|HTTP + WS client| CQ
  PM -->|child process| Comfy
  BR -->|/api/bridge (CORS: this ComfyUI only)| R
```

- **Server** (`src/server`): Node 22+ running TypeScript directly (type stripping), Hono for HTTP, `ws` for WebSocket, `node:sqlite` for storage, `sharp` for thumbnails and grids. It serves the built client in production.
- **Client** (`src/client`): React 19, Vite, Tailwind 4, TanStack Router and Query, Zustand for UI state, Motion for animation, Floating UI for anything that floats, a small pointer sorter for dragging lists into order (`lib/sortable.ts`), CodeMirror 6 for YAML and prompts, TanStack Virtual for big grids.
- **Shared** (`src/shared`): vocabulary (roles, model kinds, samplers), Zod schemas (settings, profile, workflow manifest, layout document, API bodies), and pure logic used on both sides (prompt syntax parser, wildcard grammar, resolution math).
- **Desktop** (`src-tauri`): a thin native window that opens the local server URL. The page and the web build are the same. Small platform hooks (open a second window for ComfyUI, native notifications) go through `client/lib/platform.ts`.
- **ComfyUI**: installed per *slot* under `runtime/comfyui/<slot>/` with its own Python (a private venv the in-app installer sets up with uv, or a portable build placed there by hand). Blombo supervises the process, writes `extra_model_paths.yaml` from the active profile, installs the custom node packs stages and batch presets need into `custom_nodes/` (ADR-0013), and keeps the **blombo-bridge** extension (ADR-0009) current there.

## Source layout

```text
BlomboUI-new/
├── start-web.bat / start-app.bat / start-dev.bat   launchers (Windows first; .sh later)
├── src/
│   ├── shared/        constants · schemas · api types · prompt/ · workflow/ · layout/
│   ├── server/
│   │   ├── main.ts        flags (--dev --port --open web|app|none), wiring, single instance
│   │   ├── app.ts         routes + static client
│   │   ├── routes/        one file per area, thin: validate → service → respond
│   │   ├── services/      profiles · settings · comfy/ · workflows/ · jobs · gallery/ · models
│   │   │                  civitai/ · downloads · wildcards · stages · layouts · autocomplete
│   │   │                  live (event bus)
│   │   ├── db/            sqlite open/migrate + repositories
│   │   └── lib/           fsx (safe paths, atomic writes), http (errors), images (sharp)
│   ├── client/
│   │   ├── app/           shell, router, header, avatar menu, view transitions
│   │   ├── features/      profiles · generate · gallery · models · wildcards · fileinfo
│   │   │                  settings · history · errors · help · workflows · lab
│   │   ├── ui/            design-system controls (hand-built, token-driven)
│   │   ├── icons/         custom SVG icon set
│   │   ├── lib/           api · live (ws) · queries · motion · hotkeys · platform · format
│   │   └── styles/        tokens.css · base.css
│   └── comfy-bridge/      blombo-bridge: __init__.py + web/blombo.js (extension) + web/blombo-core.js
├── presets/
│   ├── workflows/     built-in workflow packages: sd15, sdxl, illustrious; batch: remove-background,
│   │                  upscale, caption, dataset-prep (planned: noobai, anima, krea2)
│   ├── stages/        graph patches per family: hires-*, adetailer-*, controlnet-* (checkpoint,
│   │                  diffusion); upscale later
│   ├── layouts/       built-in Generate layouts (default)
│   └── tags/          the bundled starter tag list for prompt autocomplete
├── src-tauri/         desktop shell
├── tools/             ensure-build · ensure-app · sync-rules · dev-window · make-icons · build-presets
├── docs/              architecture · design-system · workflows · adr/
├── data/              (gitignored) profiles.json + profiles/<id>/
└── runtime/           (gitignored) comfyui/<slot>/, tools/, cache/, logs/, app/
```

## Profiles and storage

```text
data/
├── profiles.json                 registry: ids, order, last opened, "open on launch"
└── profiles/<id>/
    ├── profile.json              name, avatar, accent, folders (models, outputs, wildcards lists), comfy slot
    ├── avatar.webp               uncropped, up to 768 px on the long edge
    ├── settings.json             everything in Settings (Zod-validated, versioned, migrated)
    ├── secrets.json              the Civitai and Hugging Face keys (never sent to the client)
    ├── workflows/<workflowId>/   workflow.json · graph.json · prompt.json · thumb.webp
    ├── layouts/<layoutId>.json   Generate layouts (workflows link one by id)
    ├── inputs/<sha>.<ext>        ControlNet images, named by content, sent to ComfyUI per run
    ├── tags/<name>.csv           tag lists added in Settings → Autocomplete
    ├── snippets.json             prompt snippets
    ├── dataset-groups.json       the Training tab's dataset groups and order (the folders stay flat)
    ├── grids/<date>/             script grids when the profile has no outputs folder
    ├── trash/                    workflows/ (also <id>-before-edit-<stamp>/) · layouts/ · tags/ ·
    │                             gallery/<id>/<file> · wildcards/<stamp>/<path> · batch/<run>/ ·
    │                             model-pictures/<stamp>-<model>_data/ (pictures the Thumbnails
    │                             script replaced)
    └── blombo.sqlite             gallery index (FTS5) + favorites, ratings, your tags and
                                  collections + trash list, downloads, Civitai views and searches,
                                  model hashes and lookups, tag usage (frequent tags), the job log
                                  (runs with values, timings and what they used), the error log,
                                  favorite models
runtime/cache/<id>/thumbs/        gallery/ and models/ WebP thumbnails (safe to delete)
runtime/cache/<id>/batch-inputs/  images dropped into the batch runner (named by content)
runtime/cache/civitai/            api/ answers and images/ (the image proxy), safe to delete
runtime/cache/manager/            the ComfyUI model catalog (model-list.json), a day at a time
runtime/cache/exports/            the last profile export zip (replaced by the next one)
runtime/comfyui/<slot>/           managed ComfyUI: ComfyUI/ (custom_nodes/blombo-bridge) · .venv/ · blombo/
runtime/tools/                    uv, its Python downloads and package cache (installer)
runtime/app/                      the desktop window's WebView2 profile and window.json

Everything BlomboUI writes stays in its folder: it has no installer and never writes to AppData
or the registry (ADR-0002). Moving the folder moves the app.
```

- The first launch opens the **profile screen**. Its numbers come from `GET /api/profiles/stats` (`services/profileStats.ts`): each profile's database opened read-only on its own connection (nothing is created, migrated or locked; a profile never opened has zeros) for images, favorites and runs. Creating a profile walks through name, avatar, folders, ComfyUI slot, theme and starter workflows.
- Opening a profile is a **hot switch**. The server closes one profile's database and opens the next. ComfyUI restarts only when the models folders change, because ComfyUI reads `extra_model_paths.yaml` at startup.
- Models, outputs and wildcards folders belong to the profile, as ordered lists (`profile.folders`, ADR-0017). The first of each kind is **main**: downloads, generated images, grids and batch results go there. The others are only read (their files can still be renamed, moved, rated or edited), and when two hold the same model file or wildcard name, the higher one wins. Each folder has an id, unique within its kind; Settings → Folders makes it from the name when the folder is added and never changes it after. Two profiles may point at the same folders. A version 1 `profile.json` (`paths`, plus `gallery.libraries` from settings) is migrated when it's first read.
- `settings.json` holds everything Settings edits (UI font, high contrast, gallery layout and tile size, which images the gallery leaves out), one Zod field with a default each (`shared/settings.ts`). A PATCH sends only the sections it changes; the server merges and validates the whole file.

## Library (gallery, File Info, models, wildcards)

- **Gallery index** (`services/gallery/`): the libraries are the profile's output folders: All images shows them together, the sidebar filters one. Adding or removing one in the sidebar edits the output folder list (the main one can't be removed there); when a folder's id changes, its rows and marks are relabeled, not re-indexed. A **sync** walks each library, skips files whose size and mtime match the index, reads the rest *header-only* (`lib/imagemeta.ts`: PNG text chunks, WebP/JPEG EXIF; pixels are never decoded) and drops rows for files that are gone. It runs on profile open and on demand, with progress on the live bus. Rows hold the parsed summary (prompt, model, LoRAs, seed, sampler…) from Blombo's own chunk, ComfyUI's prompt graph (`workflows/summary.ts` uses the analyzer, so roles not class names) or A1111 parameters (`shared/imageinfo.ts`).
- **Search** uses SQLite FTS5 with the trigram tokenizer (substring matches anywhere in prompts); terms shorter than three characters, or a SQLite without FTS5, fall back to `LIKE` on the same text. Filters: library, favorites, model, LoRA, date; sorts: newest, oldest, name, rating, random (`shuffleKey`: the id through an integer hash with a seed, so pages of one shuffle never repeat an image and a new seed shuffles again).
- **Favorites and the trash** live in their own tables keyed by library + path, so a rebuilt index keeps them. Removing an image moves the file into the profile's trash folder; restore moves it back (to a free name if the spot is taken). Only Blombo's own trash is ever emptied.
- **Thumbnails** (`lib/thumbs.ts`, sharp) are made on first request, a few at a time, keyed by source path + size + mtime, and served with `immutable` caching; a changed file gets a new URL. sharp's file cache is off so Windows never holds a user file open.
- **Home** (`services/gallery/home.ts`, `GET /api/gallery/home?seed=`): 16 images from the newest 400 in the seed's shuffled order (a refetch after a new image or a heart keeps the order), the 12 tags you prompt with most (autocomplete's `tag_usage`: ever, and among those used in the last 14 days), and the models, LoRAs and wildcards from the job log (`history.usage`: finished runs, the last 14 days first). `GET /api/gallery/uses?kind=models|loras|wildcards|tags` (`mostUsed`) answers a Most used view: up to 48, most used first. Each comes with its image count (in the gallery; for a wildcard, what its runs made) and the thumbnails of six of its images, picked at random (seeded by the request's `seed` and its name, so a refetch keeps them) from up to 30, the ones earlier cards in the row used least first (`takeImages`; the one a card opens on counts extra): a model or LoRA through the list's own filter (`modelLabel`: the file name without folder or extension, as the index keeps it; that name is also its `filter`), a tag through a search, a wildcard through the job log's runs that used it (`history.images`: their first image, when the gallery still has it).
- **Live inserts:** each `job.image` from the queue is indexed as it lands (when it's in the main output folder) and pushed as `gallery.added`; lists showing everything newest-first put it on top, filtered lists count it.
- **Use these settings** (`features/generate/applySettings.ts`): an image Blombo made switches to the workflow that made it and loads its values; anything else fills the active workflow's parameters by role. Choices the workflow can't take are skipped and named.
- **File Info** reads uploaded images on the server, videos and audio the same way through their headers (MP4 and MOV, FLAC, WAV: `lib/mediameta.ts`, shown with a player and their length; `ImageFileInfo.media`), GIFs' size through sharp, and `.safetensors` headers anywhere (a dropped file uploads only its header; `shared/safetensors.ts` parses kohya `ss_*` and `modelspec.*` metadata). PNG and WebP images with a ComfyUI graph can be imported as workflows through the normal import. Model files are looked up on Civitai by hash (`GET /api/civitai/by-hash/:hash`, SHA256 or AutoV1–V3, not added to the browse history): first the hashes a trainer wrote into the header (`embeddedHashes` in `shared/safetensors.ts`), then the SHA256: a local model's from the lookup's store (`/api/models/hash`), a dropped one streamed to `POST /api/fileinfo/hash`, which hashes it on the way in and keeps nothing. An image's checkpoint and LoRAs (`usedModels` in `shared/imageinfo.ts`, with A1111's "Model hash" and "Lora hashes") are matched to local models by file name, which know their Civitai page, and otherwise looked up by that hash. The match's images come from the by-hash answer, with who posted each and how it was made (`CivitaiImage.by`, `.meta`).
- **Local models** (`services/models.ts`): each models folder is scanned per kind, in order (a file a higher folder already has is skipped; `LocalModel.root` is the folder's id), (`MODEL_FOLDERS`, including ComfyUI's alias folders) with sidecars next to each file (`.civitai.info` and A1111 `.json`: name, base model, trigger words, notes) and its pictures in the folder named after it: `<model>_data/thumbs/global.*` is what cards show, `global_raw.*` the full-size original, and `thumbs/<scope ids>.*` the pictures for scopes (`services/modelthumbs.ts`, ADR-0019; saved as `settings.models.pictures` says: size in megapixels, format, quality, whether the original is kept, and whether an animated picture stays animated, then as a WebP card picture with the GIF or WebP as it came for raw, which the card's thumbnail cache serves animated; other tools' files in that folder are left alone). A `<model>_data` folder is never scanned for models or offered as a folder to move into. Rename and move take the sidecars and the data folder along and never overwrite, and favorites follow (`onRenamed` → `history.renameMarks`).
- **Saving outputs** (`services/outputs.ts`, Settings → Saving): ComfyUI saves where the images pattern says (`comfyPrefix`; ComfyUI writes its own counter at the end). Before the queue announces an image, `process()` converts a PNG to JPEG or WebP when that's the format (the PNG was only the way in and is removed once the converted file is written) and writes a JPEG copy of a file over `jpegCopy.overKb`. JPEG and WebP carry the generation data as EXIF IFD0 strings (`prompt:{…}` and so on, JSON written with `\u` escapes because libvips writes ASCII), in order of importance within 60 KB, so a huge canvas workflow can be left out. Grids and stopped runs' images go where their patterns say (`gridTarget`, `interruptedPath`); a pattern for them needs a fixed folder, which the gallery's filters match.
- **The profile's trash:** everything Blombo removes goes to `<profile>/trash/<kind>/…`. Settings → Trash (`features/settings/TrashPage.tsx`, `services/trash.ts`, `shared/trash.ts`; the avatar menu's Profile trash opens it) shows each kind's folder with its file count and size, opens it in the file manager, and empties it for good after asking (one kind, or all). A section named by a request must be one real folder directly in the trash. The gallery's section is emptied by the gallery first (its trashed images have rows in the profile database). A card opens on its items (`GET /api/trash/items`, loaded then, a virtual list): what was removed together, with a thumbnail when it is or holds a picture (`/api/trash/thumb`, through `ThumbCache`; gallery rows use the gallery's own, which handles video). Five kinds are known by where they sit and have Restore (`POST /api/trash/restore`), each put back by its owner: a gallery image (`gallery.restore`), a dataset's removed image (`datasets.restore`), a dataset and a training job (`untrash`: into the main training folder, the trash's "name (2)" read as the name, refused when the name is taken), and a workflow (`untrash`: under its id, refused when the id is taken). An item to restore is found in the service's own listing of the section, and a picture's path is walked name by name through the folders' listings. The other kinds (wildcards, pictures, leftovers, batch results, comparisons, tag lists) are listed without Restore: the trash holds no record of where they were (comparisons are also kept in memory by their service), so they go back by hand from the folder.
- **Wildcard pictures and leftovers:** a wildcard's picture lives in the profile's `wildcard-pictures/<encoded name>.jpg` (`services/wildcardpics.ts`, 576 px), never in a wildcards folder. Every wildcard rename (pickers, the Manager's tree, YAML keys renamed in the editor and sent with the save as `renames`) goes through `wildcardsRenamed` in `context.ts`, which moves its picture and favorite. `services/leftovers.ts` (Settings → Leftovers) finds sidecars and `_data/` folders with no model of that stem in their folder, pictures of wildcards no folder defines and favorites on nothing; it skips any folder that isn't there instead of calling everything in it a leftover, and clearing rescans and acts only on ids that scan still finds (files to `trash/leftovers/<time>/<folder id>-<folder name>/…`).
- **Wildcards** (`services/wildcards.ts`): `.txt` files (one option per line) and YAML files (nested keys, list leaves; keys are global) resolve `__name__` references for Generate and the Wildcard Manager (Models → Wildcards). `GET /api/wildcards` also gives each name's defining file dates, size and entry count (`wildcardStats`), for the cards' sorts. Saving is atomic and refuses a file that changed on disk since it was opened; deleting moves to the profile's trash. The open profile's wildcards folders are watched (`services/wildcardwatch.ts`, `fs.watch` recursive, settled for 250 ms); a change from anywhere (a rename's reference update, another editor) sends `wildcards.changed` to every window, which refetches the tree, the names and the open file (its editor shows the new text unless it has unsaved edits; saving those then reports the conflict). Windows keeps a watched folder open, so the wildcards folder itself can't be renamed while the app runs; what's inside it can. Renaming from the pickers renames a wildcard where it's defined (its .txt, or its YAML key, changing only the key's characters: `renameYamlKey`) and a folder everywhere it exists (folders on disk and YAML groups in every wildcards folder).

ADR [0011](adr/0011-gallery-index.md) (gallery index) · ADR [0010](adr/0010-in-app-comfyui-installer.md) (installer) · ADR [0013](adr/0013-stage-custom-node-packs.md) (custom node packs).

## Online (Civitai, downloads, Manager store, History)

- **The client never talks to Civitai.** `services/civitai/` calls Civitai's API v1 with the profile's key (`GET /api/civitai/base-models` passes on its `/api/v1/enums` ActiveBaseModel list, cached a day, or the built-in `KNOWN_BASE_MODELS` when it can't answer) (and, for a published-date range, `publishedFrom` / `publishedTo` in `BrowseFilter`, Civitai's own site search, `/api/trpc/model.getAll`, which the public API lacks: it needs the key, takes 31 days at most with both ends, answers in its own shape (`fromSite()` in `api.ts` turns it into the public one, image ids into image-host addresses) and returns a typed cursor that Blombo's cursor carries; it's undocumented, so it may change) (`secrets.json`; the API reports only whether one is set and its last four characters), caches answers in memory and `runtime/cache/civitai/api/` keyed by which key asked, and normalizes them into `shared/civitai.ts` shapes. Descriptions are parsed into plain blocks (`shared/richtext.ts`) and rendered as React elements. Every picture goes through the image proxy, `/api/civitai/image?u=…`: Civitai's hosts only (checked at each redirect), image bytes only, cached in `runtime/cache/civitai/images/` with immutable caching. `lib/remote.ts` follows redirects by hand so the key is sent only to Civitai's own origin.
- **Models → Civitai:** a filter bar (search with the creator as a chip in front, types, base model, sort, period, Civitai's category: `BrowseFilter.tag`, the API's `tag`, the NSFW blur button: NSFW images blurred until clicked, switched for all of them at once and kept only while the app runs, `civitai/state.ts`; what's listed, NSFW included or not, follows the profile's Civitai site), recent searches and saved filters (settings), a virtualized grid of the one ModelCard that loads pages as you scroll, and opened model tabs. **Following** (`civitai/Following.tsx`): the creators you follow are `settings.civitai.following` (`CivitaiCreator`: the name as Civitai spells it and the picture as an image-proxy URL; plain names from before read as ones without a picture). `POST /api/civitai/creators/:username/lookup` reads both from the creator's newest model and, for a followed creator, saves them (`updateWith`), so avatars show without asking Civitai again and the picture stays in the proxy's cache. A creator's name clicked on a model page or in File info opens them in Following without following them (`visit`), so Browse's search stays as it was; `GET /api/civitai/feed?users=…` plus the filter asks Civitai for each one's newest page (four at a time, cached like any search) and merges them newest first (`mergeFeed`, by `CivitaiCard.publishedAt`); one creator is a normal search with their username. A model page has an image carousel, the version picker, files, trigger words, the description and **Download** with a preview of where the file lands. Download (and a double click on a Browse card) opens the download pop-up (`civitai/DownloadDialog.tsx`): version, file, kind folder, subfolder and file name, filled in from the settings and editable, with the full path from the server's plan; a typed name goes as `EnqueueBody.name` (`renamedFile()`: made safe, the file's extension kept). Marks ("Installed", "Update", "Downloading") come from the models folder and the live queue.
- **Downloads** (`services/downloads.ts`, ADR-0012) are a server queue: a few at a time, progress on the bus, each file written to `<target>.part` next to where it lands and resumed with range requests, Civitai's SHA256 checked, never overwriting (`lib/fsx.ts`: `openPartFile`, `commitPart`, `writeFileIfAbsent`). Civitai files land in `<kind>/<base model>/<category>/<creator>/<name>` per Settings → Civitai (`shared/downloads.ts`, pure) with `.civitai.info` next to them and the first image as the model's picture (`<model>_data/thumbs/global.jpg` and `global_raw.png`, never over an existing one). Every download is a row in the profile database; unfinished ones come back paused. The header shows a downloads chip beside the generation queue.
- **Lookup by hash** (`services/lookup.ts`): local models without a Civitai info file are hashed in the background, smallest first, and looked up on Civitai; answers live in the profile database (by path + size + mtime) and fill names, thumbnails, base models and trigger words in Models → Local and the Generate pickers. Nothing is written next to the models.
- **Models → Manager** (`services/manager.ts`): ComfyUI-Manager's `model-list.json` (cached a day, used offline) as a store with categories, sizes and installed state; each entry's Hugging Face repo (`hfRepo()`: from its download URL, else its page) links to the repo, and `GET /api/manager/downloads` (`downloads()`) asks Hugging Face's API for each repo's `downloadsAllTime`, six at a time, cached a day in `runtime/cache/manager/hf-downloads.json` (a rate limit or no network keeps the old counts and tries again in an hour; `--huggingface` points it at the fake); Install opens a pop-up and goes through the same queue into the folder the catalog names; the subfolder inside its kind folder and the file name can be changed there (`EnqueueBody` `folder` / `name`, as for Civitai; a custom node's folder can't).
- **History** (avatar menu): every download with retry, show in Models, reveal and its Civitai page; the Civitai models you opened; your searches. Limits are in Settings → Civitai.
- **Checks without the real site:** `services/civitai/fixtures/fake-civitai.ts` serves the API, images, ranged downloads, an early-access file and a catalog, and Hugging Face's model API for the catalog's repos; `--civitai`, `--catalog` and `--huggingface` point the server at it.

ADR [0012](adr/0012-civitai-proxy-and-downloads.md).

## Polish: history, help, shortcuts (Phase 5)

- **Job log** (`services/history.ts`, ADR-0015): the queue's `finished` event carries what each run ran with; every run that left the queue (not ones cancelled before they started) is a `job_log` row with its values, stages, per-stage timings, duration and error, plus `job_log_uses` rows for its model, LoRAs (`<lora:…>` tags) and wildcards. It feeds **Settings → Overview** (images generated total / this week / per day for 14 days, GPU time, speed, most used models, LoRAs, wildcards and workflows; gallery size and favorites come from the index), **History → Generations** (a virtualized list with Run again, a new seed, or Use these settings), **prompt history** (the clock beside the prompt) and the pickers' **recent** models. The live bus's queue snapshots invalidate the `history` queries when a run finishes. Errors the bus announces are logged too, for the **Errors** view.
- **Timings** (`services/timing.ts`): ComfyUI's `executing` and `progress` messages become time and steps per segment (the base pass, each stage) and "Other"; the running job's progress carries `rate` (it/s) and finished jobs `timings`. The image stage shows them.
- **Snippets** (`services/snippets.ts`): `snippets.json`; inserted at the cursor through the prompt editor's handle.
- **Gallery marks**: star ratings (`marks.rating`), your tags (`image_tags`) and collections (`collections`, `collection_items`), keyed by library + path and carried through the trash; filters and a "Best rated" sort in the toolbar, collections in the sidebar, editing in the lightbox (1–5 / 0 rate).
- **Profile export / import** (`services/backup.ts`): a zip of the profile folder without the trash and `secrets.json`, the database copied with `VACUUM INTO`, written and read in chunks; the upload streams into `runtime/cache/imports/` first, and import makes a new profile.
- **Client**: the command palette (Ctrl+K, `app/Palette.tsx`), shortcuts with overrides in settings (`shared/shortcuts.ts`, `app/useShortcuts.ts`, `app/commands.ts`), Help (F1, `features/help/`: topics, the prompt guide on `shared/prompt/explain.ts`, the playground with the real prompt editor), the first-run tour (`ui/Tour`), OS notifications when the window is in the background (`lib/notifications.ts`, `lib/platform.ts`), dropping an image on Generate to reuse its settings.

## Workflows (the core)

A **workflow package** is a folder holding a real ComfyUI graph and a **manifest** that binds UI to graph inputs.

```text
workflow.json   manifest: name, kind, bindings[], values{}, stages{}, layout, outputs[]
graph.json      ComfyUI UI format (nodes + links). Used for "Edit in ComfyUI"
prompt.json     ComfyUI API format (class_type + inputs). Used to run
```

**Import** accepts a ComfyUI API JSON, a UI JSON, a ComfyUI PNG or WebP with embedded metadata, or a `.blombo` bundle. The **analyzer** reads the graph with ComfyUI's `/object_info`. It finds semantic **roles** such as `prompt.positive`, `model.checkpoint`, `sampler.steps`, `latent.width` and `lora.stack`, and exposes inputs of nodes titled `$Something`. Today the workflow is saved straight away and the findings (missing nodes or models) are shown as a notice; a setup screen to confirm roles comes later.

**Running** compiles the package:

```text
prompt.json → apply values to bindings → expand wildcards → <lora:…> tags into the LoRA stack
→ splice enabled stages at the ports (controlnet → base → hires → adetailer units)
→ seed → filename prefix → POST /prompt
```

**Editing in ComfyUI**: "Edit in ComfyUI" opens ComfyUI in a new window with an edit session (a single-use token, ADR-0009). The bundled **blombo-bridge** extension loads the canvas with the workflow's current values and shows Save to Blombo, Save as copy and Cancel. Saving sends the UI and API graphs back; Blombo re-runs the analyzer and re-syncs (`workflows/resync.ts`): values follow their parameters by (node, input), (class_type, title, input) or role, a value changed in ComfyUI wins, and added and removed parameters are reported. Every window hears about it over the live bus. Without a session, **Send to Blombo** imports any canvas.

**Templates are gone.** Values live in the workflow. **Duplicate** creates a sibling package with a new name, and changes stay local to that copy. **Export** writes a `.blombo` zip: manifest, graphs, linked layout, thumbnail.

**Scripts and batch** (ADR-0014): the Generate screen's Scripts block turns one click into a prompt matrix, an XY plot or thumbnails; `kind: "batch"` workflows show the batch runner instead of the prompts. Both queue groups of runs in the one server queue (`JobGroup`); `services/scripts.ts` composites grids and saves thumbnails as model pictures, `services/batch.ts` uploads each input file and writes results and sidecar captions into the output folder. **Compare** (`services/compare.ts`) is the saved, many-axes form of the XY plot: a comparison runs every combination of its rows as one group and keeps which gallery image is which combination, so its view can lay them out in a grid and run only what's missing.

Details: [`workflows.md`](workflows.md) · ADR [0003](adr/0003-workflow-packages.md) · ADR [0004](adr/0004-stages.md) · ADR [0009](adr/0009-comfy-bridge.md) · ADR [0014](adr/0014-scripts-and-batch-runner.md).

## Generate screen = layout document

The Generate view renders a **layout**: regions (`models`, `prompt`, `actions`, `params`, `stage`) that hold **blocks**. A block is a bound parameter with a control variant (slider, number, segmented, select, chips, switch…), a feature block (LoRA strip, resolution picker, seed, Hires, ADetailer, ControlNet, image stage, queue), or a container (card, collapsible, tabs, row).

- Blocks bind by **role or binding id**, so one layout works across workflows. A block whose binding a workflow lacks simply doesn't render.
- **Layouts** are files (`services/layouts.ts`: built-ins in `presets/layouts/`, imported ones in the profile's `layouts/`); a workflow installed from a preset always shows the preset's current layout, any other the one it links with `manifest.layout`, else the built-in default, and the workflow's response carries the layout it shows. There's no layout editing in the app (ADR-0005 → Update 2026-11-20).
- **Stages** (`features/generate/blocks/stages/`): Hires fix, ADetailer and ControlNet blocks keep their settings with the workflow's values (`useValues().stages`, saved by the same debounced PATCH and sent with Generate). Each block asks `POST /api/stages/check` (debounced, refetched when models or custom nodes change) what's missing and which models ComfyUI offers, and shows notices with the fix. The image stage splits progress into the run's segments.
- **Prompt autocomplete** (`features/generate/promptAssist.ts`, `services/autocomplete.ts`): CodeMirror asks the server as you type; the server searches the tag lists (bundled `presets/tags/*.csv` plus the profile's `tags/`, parsed once and kept sorted by popularity), LoRAs with their trigger words and thumbnails (Models → Local), wildcards, and the tags you generate with most (counted per click in the profile database). Ctrl+↑/↓ changes the weight at the cursor (`shared/prompt/weight.ts`). Settings → Autocomplete holds the sources, lists and insert behavior, and downloads ready-made lists into the profile's `tags/` (`TAG_SOURCES` in `shared/autocomplete.ts`): Danbooru, e621, the merged list and Gelbooru as the newest dated file in DraconicDragon's monthly archive (looked up through GitHub's contents API, cached for an hour; `GET /api/autocomplete/lists/sources`), e621 (safe) and Derpibooru from the tag-complete repository. A downloaded file starts with a `#` line saying where it's from and how old it is.

ADR [0005](adr/0005-layout-documents.md).

## Live bus

`/api/live` is a single WebSocket per window (`services/live.ts` on the server, `lib/live.ts` on the client). Messages are the `ServerMessage` union in `shared/live.ts`. A window subscribes to topics:

| Topic | Messages |
|---|---|
| `comfy` | `comfy.status`: running / starting / stopped / crashed / missing / unreachable, with a message that says what to do |
| `system` | `system`: GPU name, VRAM, temperature and load at 1 Hz, sampled only while a window is visible (`nvidia-smi -lms 1000`, else ComfyUI's `/system_stats`) |
| `jobs` | `queue` snapshots on every change, `job.progress` per step, `job.image` as outputs land, and binary preview frames |
| `logs` | `comfy.log` batches, only while a log view is open |
| `gallery` | `gallery.added` (a new image, indexed), `gallery.changed` (lists should refetch), `gallery.sync` (scan progress), while a gallery view is mounted |
| `install` | `install`: the ComfyUI installer's steps, progress and log, while Settings → ComfyUI is open; `nodes.install`: the custom node installer's, while a "needs custom nodes" notice is shown |
| `downloads` | `downloads` queue snapshots on every change, `download.progress` byte counts at 4 Hz (every window follows it: the header shows the queue) |
| `batch` | `batch` (the run started, finished or stopped) and `batch.item` (one file changed), while a batch workflow is open |
| (all) | `hello` on connect (with the download queue), `error`, `profile.switched`, `models.changed` (model files renamed, moved, downloaded or matched on Civitai), `models.lookup` (background hashing progress), `workflow.saved` (a workflow came back from ComfyUI: lists refetch, the open one reloads, a toast says what changed) |

Preview frames are binary: a 4-byte job sequence number, 1 byte for the image type, then ComfyUI's JPEG or PNG preview bytes unchanged. A window whose socket is backed up skips frames.

ADR [0008](adr/0008-live-bus.md).

## Client architecture

- **Routing**: TanStack Router. `/` is the profile screen. `/p/:profile/*` holds the app. Generate and Gallery stay mounted (kept alive and hidden) so switching tabs is instant. Other views load lazily.
- **State**: server data lives in TanStack Query (keys in `lib/queries.ts`, profile-scoped keys include the open profile id). UI state lives in small Zustand slices per feature (`generate/state.ts`), never one giant store. Live data lives in the `useLive` store (`lib/live.ts`); components select single values so a progress tick doesn't re-render lists. Generate values persist to the workflow through a debounced PATCH; the Generate request carries them too, so a click never waits for a save.
- **Design system**: `ui/` holds hand-built controls on tokens. Behavior comes from Floating UI (positioning, dismiss, focus, list navigation) and native elements. Motion presets are in `lib/motion.ts`. No component library styling. ADR [0007](adr/0007-design-system.md).
- **Performance**: TanStack Virtual for the gallery (rows of exact height, so nothing is measured), model grids, the wildcard tree and line lists; the gallery loads pages of 300 as you scroll; thumbnails come from `/api/gallery/thumbs/:id?v=…` and `/api/models/thumb?id=…&v=…` with immutable caching; the prompt and wildcard editors use CodeMirror decorations instead of overlay mirroring; previews decode with `createImageBitmap` off the main paint.
- **UI font**: `--font-ui` in `tokens.css`, switched by `<html data-font>` (Geist and Inter bundled, Segoe UI and the system font from Windows) or set inline for a custom installed font. Tailwind's `font-sans` reads it, so the whole app follows at once; numbers and code stay in Geist Mono.

## Server architecture

- Routes are thin: parse with Zod, call a service, return JSON. Errors are thrown `HttpError`s.
- Services own one concern each. Long work (hashing, gallery sync, downloads, thumbnail generation) runs on a small task runner with progress events on the bus.
- The **ComfyUI supervisor** (`services/comfy/supervisor.ts`) follows the open profile's target. A **managed slot** (`runtime/comfyui/<slot>/` with `ComfyUI/main.py` and its own Python) is started with `--extra-model-paths-config` (one section per models folder, the main one `is_default`), `--output-directory` (the main output folder), `--preview-method auto` and, for a CPU-only PyTorch, `--cpu`, on the first free port from 8188; its stdout and stderr become the log (terminal colors stripped). The user's **own ComfyUI folder** (profile target `local`, `findLocal()` in `slots.ts`: a portable build, its inner `ComfyUI/`, or a checkout with a venv) starts the same way with the Python found there; Blombo's files for it go in `runtime/comfy-own/<hash>/`, it keeps its own library caches (no `slotCacheEnv`), and only blombo-bridge is written into its `custom_nodes/` (custom node installs from a stage notice go there too). An **external** ComfyUI (an address) is only connected to, and Blombo keeps reconnecting while it's away. In dev mode a managed ComfyUI outlives server restarts and is re-adopted from `blombo/comfy.pid`, so editing server code doesn't reload models: it's spawned detached (on Windows a child dies with its parent otherwise) and writes to `blombo/comfy.log`, which the supervisor follows, instead of pipes (writes to a closed pipe fail mid-run). A restart while it's still loading waits for it instead of starting a second one. A missing slot reports `missing`, and the header offers **Install**. Before a slot starts, the supervisor's `prepareSlot` hook copies the current blombo-bridge into its `custom_nodes/` (ADR-0009).
- The **installer** (`services/comfy/installer.ts`, ADR-0010) installs a slot from Settings → ComfyUI with a progress view: uv, a private Python 3.12 venv, the ComfyUI release zip, PyTorch (CUDA 13.0 when `nvidia-smi` says the driver runs CUDA 13, else 12.8, or a build picked in Settings; or CPU), ComfyUI's requirements, then a check that writes `blombo/slot.json`. Steps skip finished work, so an interrupted install resumes; `blombo/installing` marks a slot unfinished so the supervisor won't start it.
- The **custom node installer** (`services/comfy/nodepacks.ts`, ADR-0013) puts the packs a stage needs into the managed slot from the stage notice: the pinned source zip into `custom_nodes/`, ComfyUI stopped, the pack's requirements with uv (PyTorch pinned), ComfyUI started again and its node list checked. It also switches a slot's PyTorch to the other CUDA build (`switchTorch`, `POST /api/comfy/torch`, Settings → ComfyUI → PyTorch): the same torch, torchvision and torchaudio versions from the other build's index (refused before anything stops when the driver can't run CUDA 13), a check that PyTorch sees the GPU, the new version in `slot.json`, then the pip-only packs in the slot that have a wheel per build (`pipFor`: SageAttention, llama-cpp-python) reinstalled for it. Both installers share `services/comfy/uv.ts`, which downloads one pinned uv release on Windows and checks its SHA-256, and hardlinks packages from uv's cache into the slot (copies when the two can't share files: `uvLinkMode()`).
- The **job queue** (`services/jobs.ts`) is server-side and survives a page reload. Each click queues runs (one ComfyUI prompt each, with its own seed per the seed mode); the queue compiles and submits one at a time, so wildcards and seeds are fresh per run. Interrupt stops the running image, Cancel also clears the queue and "generate forever". A validation error from ComfyUI is rewritten with the workflow's labels ("… isn't in your checkpoints folder") and stops the rest of that batch. Scripts and the batch runner add **groups** of runs (`addRuns`, each with its own values, seed and input files uploaded right before it runs), cancel them as a group, and follow them through the queue's `started` / `finished` events (ADR-0014). Reordering comes later.

## Hardening (final pass)

- **Only Blombo's pages use the API** (`lib/guard.ts`, in front of every `/api` route): the Host header must name this machine (DNS rebinding) and browser requests must be same-origin (`Origin` / `Sec-Fetch-Site`), so another site, or another local page such as ComfyUI, can't post to it. `/api/bridge/*` keeps its own CORS check for the profile's ComfyUI. Uploads are read with `readBody(c, max, …)`, which stops at the limit while streaming; a large one (a profile import) streams into `runtime/cache/imports/` with `readBodyToFile` instead of memory.
- **Saved data is read value by value** (`shared/salvage.ts`): a number out of range is pulled to its limit, another bad value falls back to its own default, a broken list item is dropped alone. Settings and stage settings use it; a damaged `settings.json` is kept as `settings.invalid-<time>.json` before the first save, a file from a newer version is never written over, and a profile database from a newer version is refused untouched. Settings updates per profile run one at a time (`updateWith` for read-modify-write).
- **The queue survives the awkward moments:** a run cancelled while it's being submitted never reaches ComfyUI, a dropped ComfyUI socket keeps the running image and checks ComfyUI's history and queue on reconnect, the job log goes to the profile a run was queued in, and runs wait while custom nodes or a slot are being installed.
- **Profiles switch and go cleanly:** the client sends pending saves for the old profile before the server switches (`session.onProfileSwitch`), and removing a profile stops its queue, sync, downloads and database before its folder moves to the trash.
- **Big files stream:** profile export and import read, deflate or inflate and write the zip in chunks (fflate's `Zip` / `Unzip`), so a large profile never sits in memory whole or holds up other requests; a failed import removes its half-written folder.
- **What gets installed is pinned:** uv is one release (`UV_WINDOWS` in `services/comfy/uv.ts`) checked against its published SHA-256 before it's unpacked, like the custom node packs' commit refs.
- **The gallery never resurrects a trashed image:** a sync batch skips images trashed while it was reading their headers.
- **A managed slot stays portable:** its libraries' caches and settings (Hugging Face, torch hub, Ultralytics, transparent-background, matplotlib, pip) and temp files (`TMP` / `TEMP` / `TMPDIR`: uv's build locks, Python's tempfile; the folder is made before uv or ComfyUI runs) go to `runtime/cache/comfy/` (`slotCacheEnv`), not the user's home or AppData.
- Measurements and how to repeat them: [`performance.md`](performance.md). The plan for the checks that need a real ComfyUI: [`review/real-comfyui-checks.md`](review/real-comfyui-checks.md).

## Scope

The full feature inventory, grouped by area with keep / later / drop decisions, is the feature review page ([`review/features.html`](review/features.html), also published for review). Templates are not part of the product: workflow values and Duplicate replace them. Everything here is written fresh for this codebase.
