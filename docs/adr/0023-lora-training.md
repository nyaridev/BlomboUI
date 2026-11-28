# ADR-0023: LoRA training with ai-toolkit

**Status:** Accepted (built: M1 to M7 done)
**Date:** 2026-11-25 (training folder layout and repeats added 2026-11-26)
**Deciders:** nyaridev

## Context

The owner trains LoRAs in other apps (kohya_ss, then OneTrainer) and finds their UIs hard to use. BlomboUI already does most of what a training UI needs:

- it installs Python environments with uv (ADR-0010, ADR-0013);
- it supervises long processes and streams their state over the live bus (ADR-0008);
- it has a models view, a downloads queue, captioning and dataset-prep batch presets (ADR-0014), and safetensors metadata reading.

The owner asked for:

- a **Training** tab, the last one in the header;
- **ready settings for each model it supports**, plus settings per **concept** (character, style…);
- a base model **picked from the models view, or downloaded for you**, which needs a **Hugging Face key** in Settings;
- **jobs**: create, clone, delete, stop;
- separate views for **training**, **result photos**, **learning curves** (as kohya_ss showed) and **datasets**;
- **datasets**: create one and drop files or a folder in. Images come with their matching `.txt` captions;
- **a training folder** next to the models, output and wildcards folders, with an Open folder button. Each job is a folder named after the job (`minecraft_style_k2_v1`) holding:
  - `logs/`: the curve data and logs;
  - `output/`: the trained LoRAs;
  - `dataset/`: a copy of the datasets the job uses, so they're never lost. The owner cleans these up by hand;
- **repeats per dataset folder**: `dataset/steve_100` and `dataset/alex_50`. Steve's images repeat 100 times, Alex's 50. The repeats are set when creating the job, and the folders are made automatically;
- later, **Auto caption** and **Dataset prep** buttons, so only the photos need to go in;
- first, an **installed, versioned ai-toolkit like the ComfyUI slots**, tested with an **SD 1.5 checkpoint** because that runs fast.

Facts about ai-toolkit (ostris/ai-toolkit, MIT) at the commit read for this ADR, `73c84b0` (`version.py`: 0.13.43, 2026-11-18):

- **No tags or releases.** The version lives in `version.py`. Only a commit pins a version.
- **Its own installer** (`python -m manager install`) syncs uv, MinGit, FFmpeg, Node.js and its Next.js UI's npm packages in one step (`manager/env.py` → `sync`). BlomboUI needs none of the UI parts.
- **Pins in `manager/spec.py`:**
  - Python 3.12;
  - torch 2.13.0, torchvision 0.28.0, torchaudio 2.11.0;
  - CUDA build cu130 when the driver supports CUDA 13 (Blackwell cards require it), else cu126;
  - `triton-windows` 3.7.x and `torchcodec` 0.15.0.

  These differ from a ComfyUI slot's torch (CUDA 12.8).
- **One git requirement:** `requirements_base.txt` installs diffusers as `git+https://…@<sha>`, which needs git.
- **How a run works:**
  - `python run.py <config.json>` runs a job.
  - Its `diffusion_trainer` process reads a small SQLite control file (`sqlite_db_path`, row `AITK_JOB_ID`, the UI's `Job` table) when one exists. It writes `status`, `info`, `step`, `total_steps` and `speed_string` there, and checks `stop`, `save_now` and `sample_now`. On Windows it polls `stop` itself, because no Ctrl+C can reach a detached process.
  - Without the control file it runs headless and can only be killed.
- **Learning curves:** `logging.use_ui_logger: true` writes every metric per step to `<save root>/loss_log.db` (tables `steps`, `metric_keys`, `metrics`). An SD 1.5 run logs the keys `loss/loss` and `learning_rate` (seen in M2's real run).
- **Samples** are `samples/<unix ms>__<step, 9 digits>_<prompt index>.jpg`, with a step-0 set before training starts (seen in M2's real run).
- **Outputs per run:**
  - Everything goes into a save root of `<training_folder>/<process name>`.
  - Checkpoints are named after the **job's** `name` (`<name>_<step>.safetensors`, the last `max_step_saves_to_keep` kept), with the final one as `<name>.safetensors`.
  - The save root also gets `samples/` images (and `.txt` prompt sidecars for text samples), `optimizer.pt`, `config.yaml` and `loss_log.db`.
  - The save root can't be split, but the process `name` can differ from the job `name`. So `training_folder: <job>` with process `name: "output"` gives `<job>/output/minecraft_style_k2_v1_000000250.safetensors`.
  - A start looks for the newest `<name>_*` checkpoint in the save root to resume from (`get_latest_save_path`).
- **Repeats:** each `datasets` entry has `folder_path` and `num_repeats`. Several entries train together.
- **SD 1.5:** ai-toolkit's UI lists it as `sd15`, but its backend's arch is `sd1` (`sd15` is refused as unknown), so presets use the backend's names. `name_or_path` takes a Hugging Face repo, or a single `.safetensors` file (diffusers' `from_single_file`).
- **Newer archs** (FLUX.2, Qwen-Image, Z-Image, Wan…) expect Hugging Face repo layouts, not ComfyUI's single or split files.
- **Concept knob:** the trainer has `content_or_style` (`balanced`, `content`, `style`).

## Decision

**BlomboUI trains LoRAs by running ai-toolkit's trainer, which it installs and pins itself. It writes the trainer's config and reads its outputs, and never builds a training engine of its own.** ai-toolkit's web UI is not installed or used.

### 1. Install: a pinned, versioned trainer in `runtime/` (amends ADR-0010's scope)

- **The pin is one object,** `AITK_PIN` in `services/training/aitk.ts`. It holds the commit SHA, the `version.py` version, Python, and the torch trio with both CUDA builds, copied from that commit's `spec.py`.
- **Where it goes:** `runtime/trainers/ai-toolkit/<version>-<short sha>/`, holding:
  - `ai-toolkit/`: the GitHub archive zip of the commit;
  - `.venv/`;
  - `blombo/install.json`: version, commit, torch, CUDA build;
  - `blombo/installing`: there until the install is verified, as with slots.
- **A new pin installs side by side.** Jobs record the version they ran on. Older folders show in Settings → Training for the user to remove.
- **Steps** (each skips finished work, so an interrupted install resumes):
  1. **tools:** `ensureUv` from `services/comfy/uv.ts`, the same pinned uv and cache that slots use.
  2. **python:** `uv venv --python 3.12`.
  3. **source:** the commit's zip, through `extractTopFolder`.
  4. **torch:** the pinned trio, cu130 or cu126 chosen by `spec.py`'s rule: CUDA 13 driver, or refuse a Blackwell card on an older driver with "update the driver".
  5. **requirements:** `requirements.txt` with a torch constraints file (as in ADR-0013). Each `git+https://github.com/<o>/<r>.git@<sha>` line is rewritten to `https://github.com/<o>/<r>/archive/<sha>.zip`, so no git is needed.
  6. **extras:** `triton-windows` and `torchcodec`, each optional with a warning on failure, like ai-toolkit's `optional_packages`.
  7. **verify:** import torch, check CUDA, import `toolkit`, write `install.json`.
- **Left out for now:** FFmpeg, which only video training needs. It comes with the first video preset. flash-attn is left out too.
- **Same ops as the slot installer:** the install runs through an `InstallOps`-style interface on the `install` live topic, so tests use fakes.
- **Moving the pin** is a checklist in `aitk.ts`'s header comment:
  1. Re-read `spec.py` and `requirements*.txt`.
  2. Check that the `Job` table columns still match `ui/prisma/schema.prisma`.
  3. Check the config keys the presets use against `ui/src/app/jobs/new/jobConfig.ts`.
  4. Run the fake-trainer tests and the real SD 1.5 check.

### 2. Run: one training queue, detached processes, one control file per job

- **Its own queue:** `services/training/runner.ts` runs **one job at a time**. Jobs started while another runs wait as `queued`.
  - This is a second queue next to the ComfyUI job queue on purpose. `server.md`'s "never a second queue" covers work that goes through ComfyUI, and training doesn't.
  - Training runs last hours and take the whole GPU.
- **Starting a job:**
  1. Build the config into `<job>/logs/config.json`.
  2. Create `<job>/logs/control.db` with ai-toolkit's `Job` table and one row.
  3. Spawn the trainer **detached**, with stdout and stderr appended to `<job>/logs/log.txt` (each start begins with a dated line), and `PYTHONUNBUFFERED=1`.
  4. Pass `AITK_JOB_ID`, `HF_TOKEN` (when set) and a cache environment that keeps Hugging Face, torch and temp files in `runtime/cache/training/` (the slot's `slotCacheEnv` pattern).
- **The curve data goes into `logs/`:**
  - ai-toolkit would put `loss_log.db` in the save root, next to the LoRAs. So BlomboUI starts it through a small launcher of its own, `src/trainer/blombo_run.py`, run from BlomboUI's folder with the install's Python (`python blombo_run.py <ai-toolkit folder> <config>`).
  - The launcher points ai-toolkit's `UILogger` at `<job>/logs/loss_log.db` (from `BLOMBO_LOSS_LOG`), then runs `run.py` as is.
  - ai-toolkit's files stay untouched. If the patch target is gone after a pin bump, the launcher leaves the default and says so in the log, and BlomboUI reads `output/loss_log.db` instead. The pin checklist covers it.
  - **The launcher also fixes resume** for this layout. The process is named `output` (so the save root is `<job>/output/`), and ai-toolkit names checkpoints after the job but looks them up by the process name when it resumes. Without the patch, Continue loaded the optimizer state and started the LoRA over from step 1 (found in M2's real check).
  - Both patches are applied when `run.py` first imports their module, never earlier, since `run.py` sets things up before torch loads.
- **Detached means a run survives BlomboUI closing or the dev server restarting.** `runtime/cache/training/active.json` keeps the running job, its pid and when it started. On start the runner **reattaches** to it.
  - A pid Windows has since given to another process (after a restart of the PC) doesn't match the start time. That run is marked as lost, so Generate isn't held and nothing else gets killed.
  - Checked in M2: the trainer keeps running when the server shuts down (window closed, Ctrl+C, the dev server's restart), when the server process is killed alone, and when its console window is closed. Only killing the whole process tree (Task Manager's End process tree) takes it along.
- **Stop, Save now and Sample now** set `stop`, `save_now` and `sample_now` in the control row. ai-toolkit acts on them at the next step.
  - A process that doesn't stop within a timeout is killed (`taskkill /T /F`).
  - Stop saves nothing: starting the job again continues from its last checkpoint, and the steps after it are trained again.
- **GPU handoff:**
  1. A training job starts only when the ComfyUI queue is idle.
  2. The managed ComfyUI is then asked to unload its models (`POST /free`).
  3. While training runs, new Generate runs wait with "Waiting for training to finish". Stopping or finishing the job releases them.
  - Trade-off: no generating while training, even on a card with room for both. A "Generate anyway" switch can come later if wanted.
- **What reaches the client** (`training` topic on the live bus, ADR-0008):
  - status, step and speed from the control row;
  - new curve points from `loss_log.db`;
  - new sample images and checkpoints in the output folder;
  - log lines while the Log view is open.

  The server reads these about once a second while a job runs, and the client never polls.

### 3. Data: a training folder, one folder per job

**Training folders are a fourth folder kind** next to models, outputs and wildcards (ADR-0017):

- `FOLDER_KINDS` gains `training`, and `ProfileFolders.training` defaults to `[]`, so older profiles parse without a migration.
- The profile wizard and Settings → Folders offer it like the others. A profile with none gets a default suggestion beside its outputs folder.
- New jobs and datasets go into the **main** training folder. Jobs in the other training folders are listed too.
- It's the user's folder: they open it, browse it and clean it up by hand.

```text
<training folder>/
  minecraft_style_k2_v1/       one job; the folder name is the job name, and the LoRA name
    job.json                   the job's settings (BlomboUI's)
    logs/                      log.txt (every start, appended) · loss_log.db (the curves) · control.db · config.json
    output/                    ai-toolkit's save root: minecraft_style_k2_v1_000000250.safetensors …,
                               minecraft_style_k2_v1.safetensors (final), samples/, optimizer.pt, config.yaml
    dataset/                   the job's own copy of its datasets, one folder per part
      steve_100/               images + same-named .txt captions, repeated 100 times
      alex_50/                 repeated 50 times
  _datasets/                   the Datasets view's library (a "_" folder is never a job)
    steve/  alex/              images + same-named .txt captions (the folder name is the dataset's;
                               the first image is its cover), and blombo-dataset.json: its training
                               settings once they're changed (Update 2026-11-27 under §6)
```

- **Job names** are the folder name, the LoRA's file name and ai-toolkit's job `name`, so they're limited to what fits all three: lowercase `a-z`, `0-9`, `_`, `-` and `.`, not starting with `_`, unique in the training folder.
  - A name is fixed once the job has started, because resume finds checkpoints by name.
  - **Clone** suggests the next version: `_v1` becomes `_v2`.
- **`dataset/` folders carry their repeats in their name:** `<part>_<repeats>`, with no number meaning 1. In ai-toolkit's config each one becomes a `datasets` entry with `folder_path` and `num_repeats`.
  - **The job form** has a Datasets list: each row is a library dataset (or an empty folder to fill in Explorer), a part name (the dataset's name by default) and repeats.
  - **On the job's first start** each row is copied into `dataset/<part>_<repeats>/`, creating the folders. From then on the job uses its own copy, and editing the library doesn't change it.
  - **After that, the folders are the truth:** the job reads its parts from `dataset/`, so a `bob_20/` added in Explorer trains too. Changing a part's repeats in the app renames its folder (`movePath`).
- **ai-toolkit counts steps, not epochs.** Repeats weigh how often each part's images come up: with `steve_100` and `alex_50`, each Steve image comes up twice as often as each Alex image. The Steps field shows the matching epochs (steps × batch ÷ Σ images × repeats), so kohya-style numbers stay readable.
- **ai-toolkit writes no cache folders** into the dataset parts: `cache_latents_to_disk` stays off.
- **`job.json`** is a Zod schema in `shared/training.ts`. It holds:
  - the model preset, concept and VRAM tier ids (the tier is null for a preset without tiers);
  - the dataset rows (library dataset, part name, repeats) until the first start;
  - the base model: `{ kind: "local", path }` or `{ kind: "hf", repo }`;
  - the trigger word;
  - the user's overrides (steps, rank, learning rate, save and sample every, sample prompts);
  - status, times, pid;
  - the ai-toolkit version it ran on.

  It's read with `salvage`, since it sits in a folder the user edits.
- **Open folder** on a job, or on the Training tab's list for the whole folder, uses `revealInFileManager`.
- **Delete** moves a job folder or a library dataset to the profile's trash (golden rule 5). BlomboUI never deletes a job's `dataset/` copy by itself; the user does.
- **Finished LoRAs** stay in `output/`. **Copy to LoRAs** (any checkpoint) and the automatic copy of the final LoRA put it in the main models folder's `loras/trained/`, with an A1111 `.json` sidecar (trigger words, base model), so Generate's LoRA picker shows it right away. These copies use `writeFileIfAbsent` and never overwrite.
- **Profile export** is unchanged: training folders are the user's folders outside the profile, like outputs, so they aren't in the zip.

### 4. Settings: presets and concepts are data

- **Model presets** are `presets/training/models/<id>.json`, one per supported family, in the spirit of golden rule 3 (adding a model means adding a file). Each holds:
  - ai-toolkit's `arch`, a label, and the Civitai base models a local checkpoint may be (`baseModels`, names from `shared/basemodels`; a short label like `IL` reads as its name through `listedBaseModel`). Names, not groups: the SDXL family spans three of Civitai's groups, and SD 1.5's group also holds SD 2;
  - **where the base model can come from** (`sources`):
    - `local`: files from the models folders, where the pinned ai-toolkit's loader takes a single file (read from its code, 2026-11-26): the main file for every preset but Wan 2.2 (a checkpoint for SD 1.5 and the SDXL family, a diffusion model for the rest), plus a text encoder file for MOSS-Image and a VAE file for MOSS-Image and FLUX.2 klein. `pick` names the main file's kind, ai-toolkit's config keys for those files (`te_name_or_path`, `vae_path`), and config for a local pick (Z-Image's model config, text encoder and VAE come from its repo, where ai-toolkit would otherwise take Z-Image Turbo's). The other presets' text encoders and VAEs only load from a Hugging Face repo;
    - `hf` (a repo id): every preset offers it, and Wan 2.2 has only it (ai-toolkit finds its two models and text encoder by name);
  - training resolution, defaults for steps, rank, alpha, learning rate, optimizer, noise scheduler, sampler and sample size;
  - **VRAM tiers** (`tiers`, biggest first): each has a label, the GPU memory it needs (`minVram`, in GiB as the stats read it, so a 16 GB card's 15.9 reaches a tier of 15), settings it changes (the resolution) and config merged over the preset's. The job form picks the biggest tier the GPU reaches (`pickTier`, the smallest when the GPU isn't known) and the user can change it; a clone keeps its source's. Every preset's smallest tier asks for 0 GB, so any GPU gets one:
    - **the top tier is ai-toolkit's preset for that arch,** quantized as its UI sets it, with `low_vram` where its UI turns that on;
    - **the smaller one** trains at 512 px and turns on ai-toolkit's layer offloading (`layer_offloading`, all of the transformer and text encoder; ai-toolkit then quantizes qfloat8 as float8), as RunComfy's 8 GB guide does. ai-toolkit calls offloading experimental: it holds the weights in system memory, so it needs enough RAM, and it's slower. Chroma has no offloading option in ai-toolkit's UI, so its smaller tier only lowers the resolution;
    - **the line between them** is the size ai-toolkit's example configs and guides name for the arch: 16 GB for Z-Image, 12 GB for FLUX.2 klein 4B, 24 GB for Chroma, Krea 2, MOSS-Image and Wan 2.2 14B.

    SD 1.5 and the SDXL family have no tiers: they train unquantized on ai-toolkit's defaults, and its UI offers them no low-VRAM or offloading option, so a tier would have nothing to set.
- **Values come from ai-toolkit's own defaults for that arch** (`ui/src/app/jobs/new/jobConfig.ts` plus the arch's `defaults` in `extensions_built_in/diffusion_models/ui.tsx`), then get tuned in the preset's real check where it had one. Nothing is written from memory.
- **Concepts** are `presets/training/concepts.json`. Each concept (**character**, **style**, **object**: a thing, a creature or an idea) sets only settings the pinned ai-toolkit has (decided 2026-11-26):
  - `content_or_style`, which ai-toolkit's UI calls Timestep bias. `content` favours high-noise steps (structure, composition) and `style` low-noise ones (detail, texture), on a cubic curve (`BaseSDTrainProcess.py`, after the T2I-Adapter paper, §3.4). Character keeps `balanced`, style takes `style`, object `content`;
  - caption dropout and horizontal flip: ai-toolkit's defaults (0.05, off) in all three for now. They stay fields, so a real run can tune them per concept. A flip adds a mirrored copy of each image, so it doubles an epoch;
  - whether a trigger word is required: yes for character and object, checked when the job is made (not at Start, so older jobs keep running);
  - the sample prompts' templates. `[trigger]` (and `[name]`) is filled in with the trigger word, or left out without one, as ai-toolkit does.
- **Character is ai-toolkit's defaults unchanged,** and a `job.json` without a concept (made before M3) reads as character, so it trains as before.
- **No rank or learning-rate factors and no steps-per-image rule:** the pinned ai-toolkit has no values for them, and nothing is written from memory.
- **`buildAitkConfig(job, preset, concept, dataset, paths)`** in `services/training/config.ts` is pure. It applies the base, then the preset, its VRAM tier, the concept and the user's overrides, in that order, and returns ai-toolkit's config JSON with `type: "diffusion_trainer"` and `logging.use_ui_logger: true`. Snapshot tests cover every preset × concept, and each smaller tier.
- **The first preset is `sd15`,** used for the quick real check. The SDXL family (SDXL, Pony, Illustrious, NoobAI) comes next. Then the archs BlomboUI already generates with that ai-toolkit supports (Z-Image, Chroma, Krea 2, Moss Image, Wan 2.2), plus FLUX.2 klein 4B, which ai-toolkit trains in 12 GB.
- **Update 2026-11-26: the presets after SDXL ship without a real run** (the user's call: SD 1.5 and SDXL proved the plumbing, and each big model's run takes too long). Their values are ai-toolkit's arch defaults (`ui.tsx`), its example configs (`config/examples/train_lora_chroma_24gb.yaml`, `train_lora_wan22_14b_24gb.yaml`) and these guides:
  - [RunComfy: Z-Image base LoRA training](https://www.runcomfy.com/trainer/ai-toolkit/z-image-base-lora-training): rank 32, 3000 steps, learning rate 1e-4, 30 sample steps;
  - [RunComfy: Z-Image on 8 GB](https://www.runcomfy.com/trainer/ai-toolkit/z-image-8gb-vram-lora-training): the smaller tier's 512 px and layer offloading;
  - [RunComfy: FLUX.2 klein LoRA training](https://www.runcomfy.com/trainer/ai-toolkit/flux-2-klein-lora-training) and [BFL: training FLUX.2 klein](https://docs.bfl.ai/flux_2/flux2_klein_training): train on the base model, use the LoRA on the distilled one, 12 GB and up;
  - [RunComfy: Wan 2.2 T2V 14B LoRA training](https://www.runcomfy.com/trainer/ai-toolkit/wan-2-2-t2v-14b-lora-training): image-only training at 512 px under 24 GB, 768 on 24 GB.

  Wan 2.2 14B trains from images (one frame, the example config's 4-bit quantization with ostris's accuracy recovery adapter), without the example's `cache_text_embeddings`: it writes a `_t_e_cache` folder into each dataset part (§3) and turns caption dropout off. The example says a 24 GB card needs the text encoder off the GPU (cached embeddings, or `unload_text_encoder`, which ignores captions), so both tiers keep it in system memory through layer offloading (text encoder 100 %, transformer 0 % on the top tier), which Wan's text encoder loader honors; slower per step, captions kept. **LTX 2.3 has no preset:** ai-toolkit's preset for it trains audio and video and caches latents into the dataset folders.

### 5. Base models: local pick, or downloaded

- **Local:** the job form picks files as cards (`features/training/ModelPicker.tsx`, from the local scan, so it works while ComfyUI is off): every model of the preset's kind, the preset's recommended file first and marked, then those whose Civitai base model is one of the preset's, then the rest. The text encoder and VAE pickers are optional (empty: ai-toolkit downloads its own). The paths go to ai-toolkit as they are, and nothing is copied.
- **Downloaded:** for `hf` sources, the job's first start downloads the base model. ai-toolkit's loader fetches only the files it needs (for SD 1.5, 14 files and 4.3 GB of the repo's 44 GB: the UNet, text encoder and VAE with their configs, no safety checker) into the trainer's Hugging Face cache (`runtime/cache/training/huggingface`, safe to delete).
  - **Before launch** BlomboUI asks Hugging Face whether the key can read the repo (`auth-check`). A gated repo (no key, or its terms not accepted) or a missing one stops the start with what to do. Hugging Face takes a key it doesn't know as none there, so a revoked key shows up the same way. When Hugging Face can't be reached, the start goes on: the cache may already hold the model.
  - Progress shows in the job's Log, where huggingface_hub's three bars (files, bytes, reconstruction) interleave; the job's own progress says "Loading model". Generate waits through that first download, since the run holds the GPU from launch.
  - Stop works during the download: ai-toolkit reads the stop flag while it loads, and the job ends `stopped` within seconds.
  - Repos ai-toolkit fetches by itself during a run (adapters, text encoders) land in the same cache. The ComfyUI-format files it fetches by name (Wan 2.2's two transformers and text encoder, MOSS-Image's files) go to `runtime/cache/training/models` (`MODELS_PATH`); without it they'd land in the versioned install.
  - These aren't models for generating, so they don't go into the models folder.
- **Get base model** (a button on the job form's Base model field, decided 2026-11-26) lists every part a preset needs (`parts`), with its size, how much of it is here and a Download each, through the download queue (`services/training/parts.ts`, its `url` source with the Hugging Face key sent to Hugging Face's origin only):
  - `models` parts (the card pickers' recommended files, in ComfyUI's format where one exists) go into the main models folder, so Generate can use them too. One already in any models folder (same kind and file name) counts as there, and Use it puts it in the form;
  - `hub` parts (what ai-toolkit only reads from a repo: text encoders, VAEs, tokenizers, configs) go into the trainer's Hugging Face cache laid out as huggingface_hub keeps it (`hub/models--<owner>--<name>/snapshots/<commit>/<path>`, `refs/main`), so ai-toolkit finds each file there. A repo that moves on after that gets its new files downloaded by ai-toolkit on the job's start;
  - `aitk` parts (Wan 2.2's ComfyUI files) go into ai-toolkit's own models folder (`MODELS_PATH`), where it looks for them by name.

  Each part's file list comes from Hugging Face (`revision/main`, `tree`) at the commit `main` points at. The parts were read from each loader's code, not from real runs: a missed file is downloaded by ai-toolkit on the first start. No GPU run checked them (the user's call, 2026-11-26).
- **The Hugging Face key** is a new `huggingface` block in `secrets.json`, next to `civitai` (`ProfileSecrets`, `profiles.updateSecrets`).
  - Settings → Training checks it with Hugging Face's `whoami` and shows the user name, like the Civitai key.
  - It reaches the trainer and `hf download` only as `HF_TOKEN` in their environment. It never goes into a job's config or a response.

### 6. UI: a Training tab, last in the header

- **The tab:** `training` is appended to `MAIN_VIEWS`, so `arrangeTabs` puts it after File info in saved tab orders too.
- **Its two views:**
  - **Jobs:** a list with status, progress and the latest sample, plus New job, Clone, Delete, Start, Stop and Open folder (on each job and for the whole training folder).
  - **Datasets:** the library in `_datasets/`, as cards with cover, image count and captioned count, plus New dataset.
    - *Update 2026-11-27:* the list has a search box and the user's own groups (Characters, Styles…). Groups are Blombo's arrangement only, in the profile's `dataset-groups.json` (`shared/datasetgroups.ts`); the dataset folders stay flat in `_datasets/`, so names and the jobs that use them never change. The list is one run of group headers and datasets: dragging a dataset (or Alt+arrows) reorders it, and passing a header moves it into that group. The right-click menu's Move to does the same on touch and while searching, when dragging is off. Deleting a group only moves its datasets out; deleting a dataset takes it out of its group. A name whose folder is away (a training folder that isn't there) keeps its place.
    - *Update 2026-11-27, later:* each dataset has **training settings** beside its images, OneTrainer's concept settings (General, Image augmentation, Text augmentation) limited to what ai-toolkit does with a dataset at the pinned commit: repeats (a new job part's default), loss weight (`loss_multiplier`), a caption for images without a .txt (`default_caption`), mirrored copies (`flip_x`; or follow the concept), caption dropout (or follow the concept), tag shuffling, kept tags and tag dropout (`shuffle_tokens`, `keep_tokens`, `token_dropout_rate`), and random flip, rotation, brightness, contrast, saturation and hue as albumentations transforms (`augmentations`: `HorizontalFlip`, `Rotate`, `ColorJitter`, checked against ai-toolkit's albumentations 1.4.15). OneTrainer's crop jitter, resolution override and capital-letter changes have no ai-toolkit counterpart and are left out. The settings live in the dataset's folder (`blombo-dataset.json`), so they go where the dataset goes; a job copies them into its `job.json` (`partSettings`, by part folder) when it copies the images in on its first start, so a started job never changes, and `datasetEntry()` in `services/training/config.ts` turns them into its dataset entry. A clone keeps its source's.
    - *Also:* the dataset shows **one image at a time** (← / →) with what matters for training: size and shape, a warning under 512 px on the short side, file, caption tags, duplicates. And a **duplicate check** (`services/training/duplicates.ts`, math in `fingerprint.ts` and `likeness.ts`) finds the same file (SHA-256, only for files of the same size), the same picture resized, re-saved or trimmed a little, its mirror image, and a part of another picture at any size, mirrored or not.
    - *Update 2026-11-27 (2):* the check runs when **Find duplicates** asks, with its progress (images read, then pairs compared) over the live bus (`training.duplicates`) and a Stop; its last answer stays in memory until the server restarts. Gray fingerprints only find **candidates** (a 64-bit DCT hash and a 16×16 correlation for whole pictures; windows shaped like the part, 35–100 % of what fits and a twelfth of a window apart, for parts): their correlations ignore brightness, color and fine detail, so two shots framed alike passed them, and a real dataset showed a dark photo and a bright painting of one character as duplicates. Each candidate is now **judged on its colors** (`likeness.ts`): a quick look on a 64 px color copy every image keeps (mean colors on a 16×16 grid), then, for the few that pass, a 256 px color copy lined up in size and place and compared cell by cell, where both the mean difference and the cells that differ most (98th percentile, on a grid no finer than the smaller picture's own pixels) must stay within a floor for compression plus a share of the picture's own spread. Measured on drawn pictures: resized, re-saved (JPEG 35–80), mirrored, cut-out and trimmed copies all pass with room to spare; shots framed alike with other light, colors or details don't. Not yet measured on real photos.
    - *Update 2026-11-27 (3):* pairs are no longer compared one by one. Candidates come from **hash indexes** (`hashindex.ts`, multi-index hashing as Scrappy's duplicate removal does it: every hash filed under its four 16-bit quarters, so close ones are found without looking at the others): files of the same size for exact copies, the DCT hashes (and mirror hashes) for whole copies, and, per picture shape, every picture's window hashes for cut-outs (flat windows aren't filed). The work grows with the images, not their pairs; the results are the same as comparing every pair (checked on both test sets). Measured: 270 photo-sized files (3000 px JPEG and PNG, mostly unrelated) in about 4.4 s the first time (2.5 s reading, 1.9 s comparing), 165 alike portraits in about 3.5 s; the answer says how long it took. A part that covers 85 % of the other picture counts as a copy. Duplicates show as their own view: each group's picture to keep (the largest that isn't a cut-out, or the one you pick) and every copy with how it relates and how alike it is. **Remove all duplicates** moves only plain copies (exact, resized, mirrored) of each kept picture to the trash, never cut-outs or pictures linked only through another copy, and gives a kept picture without a caption the caption of a copy.
    - *Update 2026-11-27 (4):* the progress shows each stage with its own bar: reading images, finding candidates (each image looked up, each shape's windows filed) and comparing candidates. A stage change is sent at once, not held back by the 150 ms throttle, so the panel never sits on a finished stage while the next one runs. The candidates found are kept per dataset folder until the server restarts, keyed by the images they were found among, so a check run again after Stop (or with nothing changed) goes straight to comparing; measured on the 270-file set, a restart after Stop finished in 0.2 s.
    - *Update 2026-11-27 (5):* dataset settings are simpler and a job can change its own copy. Mirrored copies is a plain switch, off by default (an older file's "follow the concept" reads as off, which every concept had); caption dropout is no longer a dataset setting and always comes from the job's concept. The job's Training tab shows the picked dataset part's settings beside the parts, in the same form (`JobPartSettings`): a part still to copy in shows its dataset's until one is changed there, and from then on the job keeps its own (`partSettings`; the first start no longer writes over them, and Use the dataset's drops them); new repeats rename the part's folder, or change the row still to copy in. It's locked while the job runs or waits, since its config is written when it starts (`PUT`/`DELETE /api/training/jobs/:name/parts/:folder/settings`, refused with 409 then).
    - *Update 2026-11-27 (6):* removing a dataset image is undoable. Each removal (the image and its caption) gets a folder of its own in the profile's trash, `trash/training/_removed/<dataset>/<id>/`, the id starting with when it happened; the dataset's **Removed** view lists them newest first, Put back returns one under a free name (its caption follows), and Clear removed deletes them for good after asking (only from there). A removal's toast has Undo. Deleting a whole dataset takes its removed images along. Images removed before this went to the old flat trash folder and aren't listed. The dataset's header is shorter: Add (images or a folder), Auto caption, Find duplicates and a menu (Open folder, Delete dataset); Dataset prep is no longer offered there; the views, the caption filter and the tile size sit on the row under it.
    - *Update 2026-11-27 (7):* a dataset can be renamed from its right-click menu (`POST /api/training/datasets/:name/rename`). Its folder is renamed (names stay readable in the training folder, so no ids in folder names), and what points at it follows: the rows of jobs still to copy it in (a part named after it takes the new name, with its own settings), its place in the groups, its removed images, and the window's picked dataset. Started jobs keep their copy and their part names. It's refused while a job that still has to copy it in is running or queued, and for a name another dataset has.
    - *Update 2026-11-27 (8):* a dataset (or a job's part) counts per epoch by **repeats or samples**, OneTrainer's balancing (`balance`, `samples` in `DatasetSettings`). ai-toolkit only lists a dataset's images a whole number of times, so a job turns samples into repeats when it writes its config (`epochRepeats` in shared/training.ts): samples ÷ images, and when a part takes fewer than all its images, every part's repeats grow by the same factor so the shares stay as asked (rounded, so close, not exact; an epoch gets longer, which a run counted in steps doesn't mind). OneTrainer's rotation through the images it didn't take isn't copied: ai-toolkit shows every image each epoch. The settings cards no longer count what's on.
    - *Update 2026-11-27 (9):* the full-screen viewer opened from the grid has a Remove button beside Close: the image goes to Removed and the next one shows (the one before at the end; the viewer closes when none are left). The one-by-one view is a toolbar (← →, where it is, the name, a Duplicate mark, Full screen, Remove), the picture, a strip of every image (virtualized) and Caption and Details cards. Removing duplicates offers Move to Removed or Delete for good (into Removed, then cleared from there).
    - *Update 2026-11-27 (10):* a dataset (or a job's part) can have its own **training size** (`trainingSize`, off by default): the part trains at it instead of the job's resolution (ai-toolkit's per-dataset `resolution`, OneTrainer's resolution override), and images shorter than it on a side are marked: a red well and size badge in the grid, a tag, a red frame and a Too small detail in the one-by-one view, a red bar on their strip tiles, and the settings say how many. Without it nothing is marked (the old fixed 512 px Small mark is gone).
    - *Update 2026-11-27 (11):* an image can have a **crop for training**, drawn in the one-by-one view (Crop: move the box, drag a handle or draw a new one; Free, Original or a ratio, horizontal or vertical; the box and its grid red while its short side is under the training size). The file never changes: the crop is kept in the dataset folder (`blombo-crops.json`, with the file's size and bytes, so another file under that name isn't cropped by it), goes to Removed and back with its image, and the job's first start copies the image in cropped (upright, in its own format; `copyInto`). Everything that judges size (the marks, the count, Too small) uses the crop. No resize happens at the copy (ai-toolkit buckets each image by shape at most at the part's resolution; see (13)).
    - *Update 2026-11-27 (12):* the training size is **width × height** (its own section under Text augmentation: a switch, then Width and Height, shown while it's off too). ai-toolkit takes one resolution per dataset, so the part trains at the square of the same area, to 64 px (`trainingResolution`: 512 × 768 trains at 640, each image keeping its shape in its bucket). An image (or its crop) narrower than the width or shorter than the height is marked red, and so is a crop box. An older single size reads as a square.
    - *Update 2026-11-27 (13):* the crop is **always on** in the one-by-one view (no crop mode, no Apply): each move, resize or new box is saved at once, with undo, redo and reset in the toolbar and Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z); the history lasts the session. The ratio list and the horizontal / vertical switch are gone: the training size gives the shape. It is either **one size** (`mode: "size"`: images keep their shape, the short side is checked, the saved crop is used as drawn) or **width × height** (`mode: "exact"`): every image trains cut to that shape (`trainingCrop`): the saved crop when it has it, else the largest box of it centered where the saved crop was (the picture's center without one); the saved crop isn't rewritten, so switching back brings it back. That part trains at ⌈√(W·H)⌉, so ai-toolkit's bucket for a W:H image is W × H when both are multiples of 64. A job's first start cuts its images with its own size when it has one. Older saved sizes: a number is one size, an equal width and height one size, unequal width × height. *Correction:* ai-toolkit doesn't scale images up (`get_bucket_for_image_size` takes the smaller of the image's pixels and the resolution's), so an image under the size trains at its own, smaller size; the earlier notes that said it's scaled up were wrong.
    - *Update 2026-11-27 (14):* the modes read **Shorter edge** and **Dimensions** (`size`, `exact` on disk). Since ai-toolkit never scales images up, a job does it as it copies them in (`exportSize`): Shorter edge scales an image (or its crop) up until its shorter edge is the size, larger ones stay; Dimensions sizes every crop to exactly the width × height, up or down (Lanczos). The red marks stay, with a plain note: smaller than the training size, which can lower the LoRA's quality. The grid shows pictures only; captions are edited in the one-by-one view, whose caption box has a fixed size.
    - *Update 2026-11-27 (15):* a job's Training tab is a dashboard laid out like a dataset (the job scrolls, the picked part's settings in a column on the right): its numbers in a `StatStrip` (steps and epochs, images, model, when it was made), its parts as cards with their first four pictures (`JobPart.previews`: the folder's own images through `/api/training/jobs/:name/parts/:folder/images/:file`, a library dataset's until it's copied in), and its settings in two panels, the model and the run. The jobs list sits in fixed groups (the ones being worked on, Not started, Done), newest first, each row with its steps, epochs and date and a right-click menu; the list's Open folder button (and its `/api/training/reveal` route) is gone.
    - *Update 2026-11-27 (16):* a job's **datasets and settings are edited on its dashboard** while it isn't running or waiting. Add dataset puts a library dataset in as a part named after it (copied in on the next start: `copyIn` runs on every start); a part taken out leaves the list, or its copy in `dataset/` moves to the profile's trash, and the job's settings for it go. A job can be made with no datasets; it can't start without images. Its settings (`JobSettingsForm`) are OneTrainer's Training tab limited to what the pinned ai-toolkit takes. Every setting past the first nine is null until changed and only a set one reaches the config (`settingsConfig`), so jobs made before keep training as they did (the per-preset config snapshots didn't change); the form shows what the model's config comes to (`processDefaults` in `shared/aitk.ts`, where ai-toolkit's base config now lives). A done job keeps its settings (clone it), and a job that has trained keeps its LoRA's type, rank and alpha (its checkpoints resume only into the same network); a new learning rate does apply on Continue (ai-toolkit sets the optimizer's rate from the config after loading its state). Steps can be set as epochs: a step takes batch size × accumulation images (`imagesPerStep`). Settings to ai-toolkit keys: optimizer `train.optimizer` (AdamW 8-bit, AdamW, Adam, Adafactor, Prodigy, Prodigy 8-bit, Automagic; Prodigy treats a rate under 0.1 as 1); weight decay `train.optimizer_params.weight_decay`; schedule `train.lr_scheduler` + `lr_scheduler_params` (constant; constant with warmup `num_warmup_steps`, always sent since ai-toolkit's default is 1000; cosine `eta_min` = rate × last share; linear `start_factor` 1, `end_factor` the last share); accumulation `train.gradient_accumulation`; clip gradients `train.max_grad_norm`; LoRA type `network.type` (LoRA, LoKr), LoKr factor `network.lokr_factor`, dropout `network.dropout`; timesteps `train.timestep_type`; timestep bias `train.content_or_style` (over the concept's); loss `train.loss_type` (MSE, MAE, wavelet, stepped); min-SNR gamma `train.min_snr_gamma` (DDPM presets only, 0 off); noise offset `train.noise_offset`; EMA `train.ema_config.use_ema` / `ema_decay`; gradient checkpointing `train.gradient_checkpointing`; save precision `save.dtype`; files kept `save.max_step_saves_to_keep`; sample steps, guidance, seed, next seed per prompt, negative prompt `sample.sample_steps` / `guidance_scale` / `seed` / `walk_seed` / `neg`; skip the first samples `train.skip_first_sample`; keep the class `train.diff_output_preservation` / `_multiplier` / `_class`. Checked with the pinned ai-toolkit's own functions (each optimizer stepped on a small tensor, each schedule over 100 steps), not in a training run. Left out, with no counterpart in ai-toolkit: OneTrainer's LR cycles and cosine with (hard) restarts (ai-toolkit gives the restart cycle the whole run), REX and custom schedules, LR scaler, warmup for schedules other than constant, separate text encoder and UNet rates and text encoder training (its LoRA trainer doesn't take them for these presets), masked training, MAE / log-cosh strengths and the loss scaler, train data type, layer offload fraction, force circular padding, multi-resolution training.
    - *Update 2026-11-28 (17):* a **done job is final**: its settings, datasets and their settings stay as it trained (the part routes and Start refuse it, `jobs.notDone`; the dashboard hides Add dataset and the remove buttons); clone it to train again. **Stop can save first** (`StopJobBody.save`, asked in a dialog on a run past its first step, Save the training state first, on by default and kept for the session): the runner sets `save_now` and sets `stop` only once the save is written. ai-toolkit clears `save_now` as its save starts, before the LoRA and `optimizer.pt` are written, and on Windows a stop interrupts within 2 s even mid-save, so the runner waits for the control row's step to move two past the step it saw when the flag cleared (`saveFinished`; ai-toolkit writes that step and the flag through one queue, so it's the save's), gives up after 10 minutes, and Stop again (Stop now) stops at once. A run still loading (step 0) stops at once, since `save_now` is only read while it trains. A crash meanwhile counts as an error, not a stop. Unchecked, it stops at once and Continue picks up from the last save. **Save every and Sample every count steps or epochs** (`saveEveryUnit`, `sampleEveryUnit`, steps by default): epochs become steps in the config (`everySteps`: the images an epoch goes through, `epochImageCount`, now shared by the client and the config, over `imagesPerStep`), so they follow the job's datasets as they are on each start. The fake trainer's `FAKE_TRAINER_SAVE_MS` makes a save_now save slow and clear the flag first like ai-toolkit's (a stop during it leaves the file partial), which the save-then-stop test needs. Not checked on the real trainer. The jobs list gains a **Stopped** group between Not started and Done (running, waiting and failed jobs stay on top); a group with no jobs isn't shown.
    - *Update 2026-11-28 (18):* **training presets**: a job's settings saved by name in the profile's `training-presets.json` (`SettingsPresetsFile`, read with `salvage`, so one broken preset is dropped on its own and settings added since get their defaults; `services/training/settingspresets.ts`, `/api/training/settings-presets`). The job's Settings header has Presets (`SettingsPresetsDialog`): save the job's settings (a name already used replaces it), apply one (all its settings, but a trained job keeps its LoRA's type, rank and alpha: `presetForJob`; not while it runs or waits, or once it's done), export one as a `.json` file (`SettingsPresetExport`, `blombo.training-preset/1`) and import one (a name already used gets " (2)"). New job's Settings picks one too. Each keeps the model preset it was saved from as a hint. **How samples are made** (Every, sample steps, guidance, seed, negative prompt, prompts) moved to the Results tab's right column (`JobSettingsForm`'s `part: "samples"`).
    - *Update 2026-11-28 (19):* **New job's Preset** is one list: each model on each of its VRAM tiers (`presetChoices`: the biggest tier by the model's name, a smaller one as "Krea 2 [16 GB]" from the tier's `short`), then the user's saved presets under Yours (built-in ones can't be changed or removed), which now keep their model, tier and LoRA type too and set them all. The Model and GPU memory fields are gone. **Train for** takes steps or epochs (`JobSettings.epochs`, null for steps): epochs become steps from the job's datasets on each start (`trainSteps`, in the config and the runner's total), and the dashboard's Steps section has the same Train for row. **Per-type tuning:** each model preset has `concepts` (character, style, concept), each with `settings` over its `defaults` and `config` over its `config`; a tier's still win, since they're what fits the GPU (`startSettings`, `processDefaults`). They're filled from `docs/review/training-defaults-research.md` (OneTrainer's presets, ai-toolkit's examples, model makers' and community guides; none tried on a GPU): SD 1.5 rank 16 at 2e-4, cosine, min-SNR 5; SDXL cosine, min-SNR 5, 2,500 steps, style rank 64 / alpha 32 at 3,000; Klein 2,000 steps, style 64 / 32 with weight decay 1.5e-4; Chroma EMA 0.99 and sigmoid timesteps; Krea 2 and MOSS-Image 2,000 steps; Wan 2.2 3,000 steps at rank 16, style 32; Z-Image unchanged. New job shows the steps a type's tuning gives. **Object became Concept** (poses, emotions, actions, as on Civitai: high-noise bias, a trigger word); an old job's `object` reads as `concept`. The job's right column is **Dataset settings**, and New job lost its explanatory text.
- **A job opens to four tabs:**
  - **Training:** progress, speed, ETA, the job's settings, and Start, Stop, Save now, Sample now.
  - **Results:** sample images in a grid, steps down and prompts across, opening in the gallery's viewer and `ImageCompare`. Also the checkpoints, with Copy to LoRAs and Try in Generate.
  - **Curves:** the learning curves.
  - **Log:** the job's log, live.
- **New job** is one form:
  1. name;
  2. model preset;
  3. base model: your files (as cards) or Hugging Face, with Get base model;
  4. datasets: rows of library dataset, part name and repeats;
  5. concept;
  6. trigger word;
  7. GPU memory: the VRAM tier, for presets that have them.

  The rest (steps with their epochs, rank, learning rate, save and sample every, sample prompts) sits under **Advanced**, filled from the preset. A started job's Training tab lists its `dataset/` parts with their image counts and repeats.
- **Curves** are a hand-built SVG line chart in `ui/`, in the Design Lab:
  - points downsampled on the server to about 2,000 per series (min and max per bucket, so spikes stay);
  - a smoothing slider (exponential moving average, like TensorBoard and kohya);
  - a log scale toggle;
  - one line per metric ai-toolkit logs (loss, learning rate…).

  No chart library is added.
- **A dataset opens to** a virtualized grid: each image with its caption under it, editable in place, Delete (to the trash), and a filter for images without captions.
  - **Dropping files or a folder** copies the images (PNG, JPEG, WebP) and each one's same-named `.txt` into the dataset, uploads streamed with `readBodyToFile`.
  - A name clash gets a number suffix. Other files are skipped and counted.
  - **Auto caption** and **Dataset prep** (M7) open Generate's batch screen with the built-in `caption` or `dataset-prep` preset (installed into the profile first if it isn't there), its images set to the dataset's folder. Auto caption saves to the same folder, so each image gets its `.txt` beside it; Dataset prep saves to a new sibling dataset, `<name>_prep` (the next free `_prep-N`), so the originals stay as they were. Skip images that already have a result is on, and the user still presses Run batch, with every setting of the batch in view.
- **Settings → Training (new page):**
  - the installed ai-toolkit (version, short commit, torch, CUDA);
  - Install or Update to the app's pin, with the install log;
  - older installs;
  - the Hugging Face key;
  - the cache folder and its size.

### 7. Checks without a GPU: a fake trainer

`services/training/fixtures/fake-trainer.ts` stands in for `python run.py`, the way fake-comfy stands in for ComfyUI. It:

- reads the config;
- updates the control row;
- writes `loss_log.db` rows, sample images (sharp) and small checkpoint files at a set pace;
- honors stop, save_now and sample_now.

`--fake-trainer` points dev mode at it (`FAKE_TRAINER_STEP_MS` sets its pace). The installer's fakes come with the existing `--fake-comfy` flag (`fake-install-ops.ts`: a made-up ai-toolkit zip, a fake nvidia-smi and a uv that only prints). Real runs use only the **Dev profile** (models and datasets in `runtime/dev/`), never the user's profiles.

### Code map

| Where | What |
|---|---|
| `src/shared/training.ts` | Schemas: model preset, concept, VRAM tier (`pickTier`), dataset, job, job status, curve series; the base-model source union |
| `src/server/services/training/` | `aitk.ts` (pin, paths) · `installer.ts` · `config.ts` (pure config builder) · `runner.ts` (queue, spawn, control rows, reattach, GPU handoff) · `jobs.ts` (job store: create, clone, trash) · `datasets.ts` (copy-in, captions, trash) · `metrics.ts` (read `loss_log.db`, downsample) · `logfile.ts` (the log's tail and live pieces) · `hub.ts` (Hugging Face: the key, repo access checks, a repo's commit and files) · `parts.ts` (Get base model: a preset's parts, their downloads) · `fixtures/fake-trainer.ts` |
| `src/server/routes/training.ts` | Thin routes for all of the above |
| `src/client/features/training/` | Jobs, Job (Training, Results, Curves, Log), New job (with `ModelPicker`, the card pickers, and `GetBaseModelDialog`), Datasets, Dataset |
| `src/client/ui/LineChart.tsx` | The curve chart (Design Lab) |
| `presets/training/` | `models/<id>.json`, `concepts.json` |
| `src/trainer/blombo_run.py` | The launcher: points the curve log at `logs/` and resume at the job's checkpoints in `output/`, then runs ai-toolkit's `run.py` unchanged |

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **ai-toolkit, installed and driven by BlomboUI (chosen)** | Supports the newest models first, and SD 1.5 and SDXL too. MIT license. JSON config. A control file for clean stop, save and sample on Windows. Writes loss curves itself | No releases, so BlomboUI pins commits and re-checks on each bump. Its control-table schema is internal and could change |
| Delegate the install to ai-toolkit's `manager install` | Upstream keeps the torch pins and Windows quirks | Also installs MinGit, Node.js and the Next.js UI's npm packages that BlomboUI doesn't use. Its own uv and caches sit inside the checkout. Progress is coarse |
| kohya sd-scripts and Musubi Tuner | Mature, well documented, Apache 2.0 | Two codebases (images and video) with different configs. No control channel, so stopping means killing. Logs go to TensorBoard files |
| OneTrainer as the backend | One tool across families | Built around its own desktop UI. Scripting it from outside is a side use |
| ComfyUI's own LoRA training nodes | No second engine, and runs as a workflow | Far fewer options and models. No checkpoints during a run, samples or curves to speak of |
| Embed ai-toolkit's web UI | Nothing to build | The UI the owner is moving away from, in a second web app with its own Node server |

## Consequences

- **What it amends** (updated when M1 lands, not before):
  - AGENTS.md's golden rule 1 becomes "ComfyUI is the engine **for generating**; training runs ai-toolkit (ADR-0023)".
  - "Portable, no installer" adds ai-toolkit to what the app may install into `runtime/`.
  - `server.md`'s services list gains `training/`.
  - ADR-0017's folder kinds gain `training` (in M2).
- **Disk:** a trainer install is a second torch stack. Packages are hardlinked from the shared uv cache, so it costs once, but expect several GB. Hugging Face base models in the trainer cache run 10–60 GB each.
- **GPU:** one card runs training or generating, never both at once.
- **Upkeep:** each pin bump is a deliberate change with the checklist in §1. Between bumps, BlomboUI doesn't follow ai-toolkit's main branch.
- **Not covered yet:**
  - video training and FFmpeg;
  - multi-GPU, ROCm and macOS;
  - full fine-tunes, sliders and LoKr;
  - training on a remote machine.

## Milestones

| # | Milestone | How it's checked |
|---|---|---|
| **M1** ✓ | **Install:** the pinned ai-toolkit into `runtime/trainers/`, Settings → Training (version, install with progress, log), the `training` tab with an empty state | **Done 2026-11-26.** Installer tests with fake ops. One real install on the RTX 5080: cu130 picked from the driver, about a minute with a warm uv cache. PyTorch 2.13.0+cu130 ran a CUDA matmul, and ai-toolkit's `StableDiffusion` and `DiffusionTrainer` import. `npm run check` passes. Newer drivers print `CUDA UMD Version` in nvidia-smi's header; `parseDriverCuda` reads both |
| **M2** ✓ | **First run on SD 1.5:** the `training` folder kind (wizard, Settings → Folders), the job folder layout (`logs/`, `output/`, `dataset/<part>_<repeats>/`), `sd15` preset, config builder, launcher, runner (detached, control row, stop, save now, sample now, reattach), GPU handoff, a bare job form and Training view | Fake-trainer tests for the runner. One real run in the Dev profile: an SD 1.5 checkpoint from `runtime/dev/`, two dataset parts with different repeats (~10 images, 512 px, ~200 steps). The LoRA loads and changes images in Generate. Confirm resume after Stop and that the curves land in `logs/`. **Done 2026-11-26.** Runner tests on the fake trainer: a full run, Stop, Save now, resume from a checkpoint, a restarted BlomboUI picking a run back up, an empty dataset refused. The Training tab clicked through on the fake trainer in both themes. One real run in the Dev profile: v1-5-pruned-emaonly-fp16, parts `first_10` (6 images) and `second_5` (4 images), 200 steps at 512 px, 2.5–2.8 it/s on the RTX 5080, under 3 minutes with two sample sets. `loss_log.db` landed in `logs/`, checkpoints in `output/`. In ComfyUI 0.44 the LoRA loaded with no missing keys and changed a same-seed image by 30/255 on average at strength 1. The first try showed ai-toolkit's backend wants `sd1`, not its UI's `sd15`. **Follow-up checks on the real trainer:** Save now at step 61 wrote a checkpoint at 62, Sample now at 75 a sample at 76, and Stop at 120 ended the run as `stopped` within 3 s, keeping the step-100 checkpoint. Continue first started the LoRA over from step 1 (resume looked for checkpoints under the process name); with the launcher's fix it loads the last checkpoint and goes on from its step. On a throwaway instance the trainer kept running when the server shut down, when it was killed, and when its console window was closed, and the next start picked it back up. A saved PID that now belongs to another process is let go |
| **M3** ✓ | **Jobs and views:** create, clone (with the next `_vN`), delete, queue, Open folder; Results, Curves (`LineChart`), Log; concepts (VRAM tiers moved to M6); copy LoRAs to the models folder | Config snapshot tests per preset × concept. Clicked through in both themes on the fake trainer. **Done 2026-11-26.** Create; clone (dataset copied, next `_vN`, base model, concept and trigger word kept unless changed); delete to the profile's `trash/training/`; the queue (place in line, Stop takes a job out); Open folder for the job and its folders. Results: samples by step and prompt, opening in the viewer, two picked to compare in `ImageCompareDialog`, and the LoRAs with Copy to LoRAs (the final one lands in `loras/trained/` by itself, with an A1111 `.json`) and Try in Generate (the LoRA instant at strength 1 in the open workflow, on the checkpoint it was trained on when the workflow takes it). Curves: `LineChart` with smoothing, log scale and a crosshair. Log: live, tqdm redraws folded into one line. Concepts: character, style, object; the SD 1.5 snapshot didn't change when they came in, so character trains as before. Tests for the config per preset × concept, the curve reader, log pieces, chart math, log lines, the queue and job creation with concepts. Clicked through on the fake trainer in Blombo and Light, at 375 px and with a pink accent, and Results, Curves and Log on the real run's folders. One real 60-step run with the style concept in the Dev profile: 2.4 it/s, samples at 0 and 60, no trigger word; it shows ai-toolkit takes the config, not that the style bias is the best one |
| **M4** ✓ | **Datasets:** the `_datasets/` library (list, create, drop files or folders with `.txt` pairing, caption editing, trash); the job form's dataset rows copied into `dataset/<part>_<repeats>/` on first start | Copy-in, pairing and repeats tests. A real drop of a folder in the browser and the desktop window. **Done 2026-11-26.** The Training tab's Datasets view: the library (cover, counts, New dataset), a dataset's virtualized grid with captions edited in place, Delete to `trash/training/_datasets/`, the filter for images without a caption, and drops of files or folders anywhere on it (folders walked batch by batch) or Add images / Add a folder. Each image takes the same-named `.txt` from its own folder; a clash is judged by stem, so `a.jpg` next to `a.png` becomes `a (2).jpg`. Job parts are a library dataset or an empty folder; a library row waits in `job.json` and counts as a part (Start, epochs, the empty check) until the first start copies it in; a clone made before then keeps it. Tests for the library, stem clashes, folder walks in batches, caption pairing, the copy-in on a fake-trainer start and the clone. Clicked through on the throwaway instance in Blombo and Light and at 375 px, with a drop built in the page. Real folder drops from Explorer worked in the browser and in the desktop window. The window needed Tauri's own drop handler turned off (it took Explorer drops before the page saw them), and a file dropped where nothing takes it is now refused instead of opening in place of the app |
| **M5** ✓ | **Hugging Face:** key in `secrets.json` and Settings, the access check before a start, `hf` base models (the preset's repo) downloaded on the job's first start (Get base model moved to M6, 2026-11-26) | Key and access checks tested against a fake. A real key check, an access check against a gated repo (no download), and one real `hf` SD 1.5 run in the Dev profile, stopped mid-download and continued. **Done 2026-11-26.** With a real key in the Dev profile, Hugging Face's whoami accepted it, and the access check read the open SD 1.5 repo and a gated repo whose terms the account had accepted (FLUX.1-dev), and refused one it hadn't (Llama 3.1 8B) with the message to accept its terms. The real run (`blombo_m5_hf_v1`, no key): Start passed the access check, ai-toolkit fetched 14 files, 4.3 GB at up to 180 MB/s into `runtime/cache/training/huggingface` (real files, no links on Windows; the xet staging folder empties after), Stop during the download ended the job `stopped` in about 15 s (the download had just finished, so a file resuming mid-way wasn't seen), and Continue loaded from the cache with nothing new downloaded and trained 40 steps with samples at 0 and 40. The snapshot's file list (`model_index.json`, `scheduler/`, `tokenizer/`, `feature_extractor/`, `safety_checker/config.json`, and `unet/`, `vae/`, `text_encoder/` with their default safetensors) is the shape Get base model needs in M6. The key's `huggingface` block in `secrets.json` (an older file reads as no key), Settings → Training's key section (`ApiKeyAccount`, shared with Civitai's), checked with `whoami-v2`. The job form offers the preset's repo next to the local checkpoints. Start asks `auth-check` first: a gated or missing repo stops it with what to do, and Hugging Face out of reach lets it go on (the fake answers as huggingface.co did when checked without a key: the open SD 1.5 repo 200, a gated one 401 `GatedRepo`, a missing one 401, and an unknown key counted as none). The key goes to the trainer only as `HF_TOKEN`. Tests for the key, every access answer and an `hf` run on the fake trainer (`HF_TOKEN` set, the key in no file of the job). Clicked through on the throwaway instance against the fake Hugging Face, in Light and Blombo and at 375 px: a wrong and a right key, Civitai's key after the change, an `hf` job started, a gated one refused |
| **M6** ✓ | **More model presets and VRAM tiers,** one preset per step: the SDXL family first, then the BlomboUI families ai-toolkit supports, with the VRAM tiers from the first one it can quantize or offload. **Get base model** for hf-only presets, with the file list from each one's real run | One short real run per preset, and each tier checked to fit on the RTX 5080. **SDXL family done 2026-11-26:** the `sdxl` preset on ai-toolkit's SDXL defaults (unquantized, DDPM, guidance 6, 1024 px, 3000 steps), presets listing Civitai base model names (`baseModels`) and the job form offering only matching checkpoints plus ones whose base model isn't known. A real run in the Dev profile on `sd_xl_base_1.0`: 60 steps at 1024 px in 1:23 (about 1.3 s a step), clean samples at 0 and 60, peak GPU memory 15.4 of 16.3 GB with about 3.1 GB held by other apps, so training took about 12.3 GB. The LoRA wasn't loaded in ComfyUI. **Presets and VRAM tiers done 2026-11-26, without real runs** (the user's call, §4 → Update): `zimage`, `flux2_klein_4b`, `chroma`, `krea2`, `moss_image` and `wan22_14b` (from images), all from Hugging Face, each with two tiers; a preset's `order` sets the job form's list (SD 1.5 first). The job form's GPU memory field picks the tier from the GPU stats, a clone keeps its source's (a changed tier brings its own resolution), and the job's Training tab shows it. Config snapshots for every preset × concept and each smaller tier, and `pickTier` tests. The repos checked without a key (`auth-check`): all open but Krea 2, which is gated (accept its terms on Hugging Face first). A clone keeps its source's base model only for the same model (it used to carry an SD 1.5 base into another model). Clicked through on a throwaway instance with the fake trainer, in Blombo and at 375 px: SD 1.5 listed first with no GPU memory field; Chroma and Z-Image with their repo picked and the tier picked for the 16 GB card (Under 24 GB, 16 GB and up); a Z-Image job showing its tier; its clone moved to Under 16 GB training at 512 px; a clone switched to SD 1.5 asking for a checkpoint again. Not checked: any of these presets on the GPU, whether each tier fits (Wan's 24 GB tier leans on text encoder offloading instead of the example's cached embeddings), the Light theme. **Get base model and the card pickers done 2026-11-26** (§5), no GPU run (the user's call): presets list their parts, the download queue takes Hugging Face files into the models folder or the trainer's cache, and every preset but Wan 2.2 trains from picked files. Tests against the fake Hugging Face (each kind of part listed and downloaded into its place, a part found in a models folder, a gated repo refused without the key and fetched with it) and config snapshots with picked text encoder and VAE files. Clicked through on a throwaway instance against the fakes, in Blombo and Light and at 375 px: Z-Image's three parts downloaded, Use it, the card picker with the recommended mark; MOSS-Image's text encoder and VAE pickers; Wan's seven parts. Every preset's parts listed against the real Hugging Face (file lists only, no download, no key): all found, Krea 2 Raw's 26.3 GB the largest. Not checked: any of it with real files on the GPU, and whether the parts read from the loaders are complete. **Done 2026-11-26** |
| **M7** ✓ | **Auto caption and Dataset prep** buttons on a dataset, through the existing batch presets | Batch runs writing captions into a Dev dataset. **Done 2026-11-26** (the user picked opening the batch screen over a one-click run). A dataset's Auto caption and Dataset prep open Generate's batch screen filled in (`features/generate/batch/handoff.ts`: the preset's workflow found or installed, opened, and its folders set by `BatchView` once it shows). `prepDatasetName` test. Clicked through on a throwaway instance with the fake ComfyUI, in Blombo, Light with a purple accent and at 375 px: Auto caption on a three-image dataset put a `.txt` beside each image and the dataset showed 3 of 3 captioned; Dataset prep saved to `m7test_prep`, which appeared in the library with its 3 images and captions. Not checked: either batch on a real ComfyUI from these buttons (both presets were checked on real models before, `review/real-comfyui-checks.md`), and the buttons' disabled state on an empty dataset |
