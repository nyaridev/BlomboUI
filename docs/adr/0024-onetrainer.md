# ADR-0024: LoRA training with OneTrainer

**Status:** Accepted (built: O1 to O5 done)
**Date:** 2026-12-01
**Deciders:** nyaridev
**Supersedes:** ADR-0023's choice of trainer (§1, §2, §4 and the ai-toolkit parts of §5 and §6). Its data model (training folders, jobs, datasets, the Training tab) stays, reshaped for OneTrainer.

**No compatibility with ai-toolkit's data** (the owner, 2026-12-01): only the owner used the trainer, and only in the Dev profile. Job, dataset and preset files take the new shapes with no versions, no migration and no code that reads ai-toolkit's files. The Dev profile's few jobs are updated by hand once (O5).

## Context

ADR-0023 made BlomboUI train LoRAs with a pinned ai-toolkit. The owner's results with it were bad every time, while OneTrainer gives the best results and runs faster:

- ai-toolkit 0.13.43 ignores LoRA alpha for transformer models (`toolkit/lora_special.py` forces alpha = rank), so the owner's OneTrainer recipe (rank 16, alpha 1) can't be reproduced there.
- Krea 2, batch 2, 512 px, RTX 5080 16 GB in ai-toolkit: 5.65 s a step on the Under 24 GB tier, 5.07 with cached captions, 3.75 at best (ADR-0023 (49)).
- The owner's own OneTrainer run of the same kind (`jo_wednesday_k2_v1`) saved every 99 steps about every 147 s: about **1.5 s a step**, saving included.

### OneTrainer, as read in its code

Read at **master `4d239422`** (2026-07-20, "Merge pull request #1625"), the commit the owner's results came from. Upstream `HEAD` is `d70b2e0` today; there's no reason found to move, so the pin is `4d239422`. Every fact below is from that commit's files.

- **Headless run:** `scripts/train.py --config-path <json>` builds `TrainConfig.default_values()`, applies the file (`from_dict`), loads `secrets.json`, then `create_trainer(...).start()`, `.train()`, `.end()`. The config holds everything inline: `concepts` (a list of `ConceptConfig`) and `samples` (a list of `SampleConfig`); when either is null it reads `concept_file_name` / `sample_definition_file_name` instead.
- **No outside control in `train.py`.** It builds a bare `TrainCommands()` nobody can reach. `TrainCommands` has `stop()`, `save()`, `backup()`, `sample_default()` and `sample_custom()`; the loop in `GenericTrainer.train()` reads them at each step. `scripts/train_remote.py` feeds them from a pickled command file for the cloud trainer (`CloudTrainer`), which needs OneTrainer's classes on both ends. **So BlomboUI needs a small launcher of its own** that owns `TrainCommands` and `TrainCallbacks`.
- **Stop:** `train()` returns at the next step. `train.py` then always calls `end()` (unless Ctrl+C), which makes a backup (`backup_before_save`, on by default) and **writes the final model to `output_model_destination`**. A stopped run would leave a "final" LoRA, so the launcher decides what happens after a stop (§2).
- **Where things land** (all under `workspace_dir`):
  - `save/<prefix><time>-save-<step>-<epoch>-<epoch step>.safetensors`: every save, **never pruned**;
  - `backup/<time>-backup-<step>-<epoch>-<epoch step>/`: `lora/lora.safetensors` (OneTrainer's own keys: `lora_down`, `lora_up`, `alpha`), `optimizer/optimizer.pt`, `meta.json` (the progress), `onetrainer_config/`; pruned to `rolling_backup_count` only with `rolling_backup`;
  - `samples/<index> - <prompt>/<prefix><time>-training-sample-<step>-<epoch>-<epoch step>.<ext>`, and `samples/custom/`;
  - `tensorboard/<prefix><time>/events.out.tfevents.*`, a new folder each start;
  - `config/<prefix><time>.json`, the whole config each start.
  - Latent and text caches go to `cache_dir`, which `clear_cache_before_training` (on by default) empties on each start.
- **Loss:** TensorBoard scalars, old style (`simple_value`). The owner's Krea 2 run has exactly three tags, 990 points each: `loss/train_step`, `smooth_loss/train_step`, `lr/transformer` (read from its event file).
- **Continue:** `continue_last_backup: true` takes the newest folder in `backup/` (sorted by name, so by time) as the LoRA, and `InternalModelLoaderMixin._load_internal_data` restores the progress (epoch, epoch step, global step), the optimizer and EMA state. The learning-rate schedule is rebuilt from `global_step`.
- **Rank and alpha:** `LoRAModule` scales by `alpha / rank` in training (`LoRAModule.py`: `ld * (self.alpha / self.rank)`, and the same through `forward_with_lora` for quantized layers). The **DIFFUSERS** format folds `alpha / rank` into `lora_B` and drops the `.alpha` keys (`convert_to_diffusers`), which is why the owner's Krea 2 files have no alpha; **KOHYA** keeps `alpha`. Defaults: rank 16, alpha 1.0.
- **Epochs, not steps:** `TrainConfig` has `epochs` and no step count. An epoch's length is known after caching (`approximate_length()`); the owner's 200 samples at batch 2 gave 99 steps, since aspect buckets drop a batch they can't fill.
- **Every / units:** saves, backups and samples each have an amount and a `TimeUnit` (`EPOCH`, `STEP`, `SECOND`, `MINUTE`, `HOUR`, `NEVER`, `ALWAYS`), plus `save_skip_first` and `sample_skip_first`.
- **Memory:** each model part (`transformer`/`unet`, `text_encoder…`, `vae`) has `weight_dtype` (`FLOAT_32`, `BFLOAT_16`, `FLOAT_16`, `FLOAT_8`, `INT_8`, `NFLOAT_4`, `FLOAT_W8A8`, `INT_W8A8`, GGUF types), `offload_fraction`, `gradient_checkpointing`, `activation_offloading`, `train` and `learning_rate`; `quantization.layer_filter` picks which layers get quantized.
- **Caching:** with `latent_caching`, latents are cached, and text-encoder outputs too whenever the text encoder isn't trained (e.g. `Krea2BaseDataLoader`: `text_caching=not config.train_text_encoder_or_embedding()`). Image and text augmentations then run **before** the cache, so they vary only across a concept's `image_variations` / `text_variations` cached copies (1 each by default). Caption dropout is `text_encoder.dropout_probability`, applied to the embedding in the model's forward, so it works with caching.
- **Concepts** (`ConceptConfig`) are OneTrainer's dataset settings: path, `balancing` with `REPEATS` or `SAMPLES`, `loss_weight`, `type` (`STANDARD`, `VALIDATION`, `PRIOR_PREDICTION`), variations, image augmentation (crop jitter; random or fixed flip, rotation, brightness, contrast, saturation, hue; resolution override) and text augmentation (tag shuffling, delimiter, kept tags, tag dropout with its modes, special tags and regex, random capitalization, lowercase). Captions: `prompt_source` `sample` (the image's `.txt`, one line picked at random), `concept` (one file) or `filename`.
- **Layer filters:** `layer_filter` (comma-separated names, or regexes with `layer_filter_regex`) and `layer_filter_preset`.
- **Model types** (`ModelType`): SD 1.5 (and inpainting), SD 2.x, SD 3 / 3.5, SDXL (and inpainting), Würstchen 2, Stable Cascade, PixArt Alpha / Sigma, FLUX.1 dev / fill, FLUX.2, Sana, Hunyuan Video, HiDream, Chroma, Qwen, Anima, Krea 2, Z-Image, Ernie, Ideogram 4. **No Wan 2.2 and no MOSS Image.** FLUX.2 covers Dev and Klein (the loader tells them apart by the transformer's head count).
- **Base models:** `base_model_name` is a Hugging Face repo in diffusers layout or a local one; some loaders take single files per part (`transformer.model_name`, `vae.model_name`). Krea 2's loader reads tokenizer, scheduler and text encoder from the repo, and its code offers a single transformer file (`from_single_file` with the repo as config) and a VAE path. **At the pin that single-file path fails:** the pinned diffusers' `Krea2Transformer2DModel` has no `from_single_file` (a real start, 2026-12-01: `AttributeError` in `Krea2ModelLoader.__load_diffusers`); Chroma's, FLUX.2's and Z-Image's transformers and SD's UNet have it. The owner's runs all load the whole repo.
- **Install** (`requirements*.txt`): Python 3.10–3.13 (the owner's venv is 3.13.6); torch 2.12.0 and torchvision 0.27.0, cu130 (`requirements-cuda.txt`) or cu126 (`requirements-cuda-legacy.txt`); triton-windows 3.7.0.post26; bitsandbytes 0.49.1; three git requirements as `-e git+…@<short sha>#egg=`: diffusers `1ffa423`, mgds `3a6994a`, Muon `f90a42b`.
- **Speed settings in the owner's runs:** `compile: true` and `attention_mechanism: CUDNN` (the Krea 2 16 GB preset sets both), `train_dtype` and `output_dtype` bfloat16.

### The owner's Krea 2 recipe (all 21 runs with a config in `workspace/`)

`KREA_2`, `krea/Krea-2-Raw`, LoRA rank 16 alpha 1, AdamW (weight decay 0.01, betas 0.9 / 0.999, eps 1e-8, fused), learning rate 3e-4 (some 2e-4 or 1e-4), batch 2, 512 px, `LOGIT_NORMAL` timesteps with shift 1, layer filter `attn,ff` (preset `attn-mlp`, also the quantization filter), transformer `INT_W8A8` offload 0.3, text encoder `FLOAT_8` not trained, VAE fp32, constant schedule with 200 warmup steps, gradient clip 1, compile on, CUDNN attention, bf16 train and output, `DIFFUSERS_LORA`, crop jitter on, one concept balanced by 200 or 400 samples, 10 to 20 epochs (two at 86 and 100 epochs with step saves), saved every epoch. That's OneTrainer's own `#krea2 LoRA 16GB.json` plus the run's own epochs, samples and weight decay.

## Decision

**BlomboUI trains LoRAs by running a pinned OneTrainer, which it installs itself. OneTrainer is the only trainer; ai-toolkit's code, presets, settings and docs leave the app, replaced in place rather than kept beside it.** BlomboUI writes OneTrainer's config, drives it through a launcher of its own, and reads OneTrainer's own files. Golden rule 1 becomes: "ComfyUI is the engine for generating; training runs a pinned OneTrainer (ADR-0024), never a trainer of our own."

### 1. Install

- `ONETRAINER_PIN` in `services/training/onetrainer.ts`: commit `4d239422…`, Python 3.13, torch 2.12.0 / torchvision 0.27.0 with cu130 or cu126, copied from the pin's requirements.
- Into `runtime/trainers/onetrainer/<short sha>/`: `OneTrainer/` (the commit's archive zip), `.venv/`, `blombo/install.json`, `blombo/installing` until verified. Same steps and `InstallOps` as today's installer (uv, Python, source, torch, requirements, verify), the same live progress in Settings → Training.
- Requirements as pinned, all of them (the GUI and cloud packages too: only that way is the environment the one the owner's speed came from; trimming can come later). The three `-e git+https://github.com/<o>/<r>.git@<sha>#egg=<name>` lines become `<name> @ https://github.com/<o>/<r>/archive/<sha>.zip` (not editable, no git). Whether GitHub's archive takes the short SHAs is checked in O1; if not, the pin lists the full ones.
- The CUDA build: cu130 when the driver supports CUDA 13 (Blackwell needs it), else cu126, as for ai-toolkit.
- A package from a GitHub archive has no git metadata, so one that takes its version from git (mgds, through setuptools-scm) can't build; the install gives each such package `SETUPTOOLS_SCM_PRETEND_VERSION_FOR_<NAME>=0.0.0+g<sha>`.
- The cache environment keeps Hugging Face (`HF_HOME`), torch, Triton and Inductor caches (`TRITON_CACHE_DIR`, `TORCHINDUCTOR_CACHE_DIR`, `TMP`) in `runtime/cache/training/`, so `compile`'s kernels survive between runs and nothing lands in the user's profile. The Hugging Face cache stays where it is, so repos ai-toolkit already fetched in diffusers layout (SD 1.5, SDXL) are reused.

### 2. Run: our launcher, one queue, detached

- **`src/trainer/blombo_onetrainer.py`** (replaces `blombo_run.py`, `blombo_captions.py`, `blombo_extra.py`), run with the install's Python from BlomboUI's folder: `python blombo_onetrainer.py <OneTrainer folder> <job>/logs/config.json <job>/logs/`. It does what `train.py` does, plus:
  - **status:** callbacks write `logs/status.json` (state, OneTrainer's status text, global step, epoch, epoch step, epoch length, epochs, time) at most once a second, atomically (`os.replace`);
  - **control:** a thread reads `logs/control.json` (`{ "seq", "stop", "save", "sample", "backup", "stopSave" }`) twice a second and calls `TrainCommands`. Blombo writes the file atomically and bumps `seq`; nothing is pickled;
  - **Stop without saving:** after `train()` returns, `end()` isn't called; the launcher only closes TensorBoard. Continue then starts from the newest backup (or from scratch without one).
  - **Stop with a save first:** `end()` runs with `output_model_destination` pointed into `save/` under OneTrainer's own save name, so the LoRA joins the others and `backup_before_save` writes the backup Continue starts from. Nothing waits on flags as ai-toolkit's save-then-stop did.
  - **Done:** all epochs trained without a stop command: `end()` as `train.py` does, the final LoRA to `output/<job>.safetensors`. The last status says `done`, `stopped` or `error` (with the traceback in the log).
  - **the trigger word:** OneTrainer has none. The launcher puts the job's trigger word in front of a caption that doesn't hold it (as ai-toolkit did), before tag dropout and shuffling, so Keep first tags keeps it. Where it hooks into the text pipeline is settled in O2; it's the launcher's one change to how OneTrainer trains.
- **The runner** (`runner.ts`) keeps its shape: one job at a time, the queue, detached spawn with output appended to `logs/log.txt`, `active.json` and reattach, the GPU handoff with ComfyUI, the kill after a grace time. Only the control row becomes `control.json` / `status.json`.
- **Continue** sets `continue_last_backup`. **Restart training** moves `output/` (saves, backups, samples, TensorBoard) and `logs/` to the trash as today, and the cache folder goes too.

### 3. The job folder

```text
<training folder>/<job>/
  job.json          BlomboUI's job (the OneTrainer commit it last ran on)
  logs/             log.txt · config.json (what BlomboUI built) · control.json · status.json
  output/           OneTrainer's workspace_dir: save/ · backup/ · samples/ · tensorboard/ · config/
                    and <job>.safetensors, the final LoRA
  cache/            OneTrainer's cache_dir (latents, text), safe to delete
  dataset/          the job's own copy of its datasets, <part>_<repeats>/ as before
```

- **Keep** (ai-toolkit's saves kept) has no OneTrainer counterpart for saves, which are all kept. It becomes **Backups kept** (`rolling_backup`, `rolling_backup_count`), on by default at 3, since a Krea 2 backup with optimizer state is hundreds of MB.
- The results list every LoRA in `save/` and the final one; Save to LoRAs and the File name pattern work as before (`[steps]` and `[epochs]` from OneTrainer's file name).
- Samples come from `output/samples/<index> - …/`; the index is the sample's place in the job's list, as now.
- **Curves** are read from `output/tensorboard/*/events.out.tfevents.*` by a small pure TFRecord + protobuf reader (`services/training/tfevents.ts`, tested). Runs are merged by step, a later run winning (Continue trains the steps after the backup again). `samples_to_tensorboard` is off.

### 4. Config: OneTrainer's presets are the data

- **`buildOneTrainerConfig(job, preset, tier, type, parts, paths)`** in `services/training/config.ts`, pure: OneTrainer's defaults are applied by OneTrainer itself; the config is the preset tier's OneTrainer values, then the type's tuning, then the job's settings, then BlomboUI's own keys (paths, concepts, samples, `samples_to_tensorboard: false`, `continue_last_backup`). Snapshot tests per preset × tier × type.
- **The oracle test:** the owner's recipe built through BlomboUI equals `workspace/jo_wednesday_k2_v1/config/*.json` apart from paths, concept stats, seeds and the UI's own fields. The expected values are copied into the test as data (no path to the owner's install).
- **Model presets** (`presets/training/models/<id>.json`) are rebuilt from OneTrainer's `training_presets/`, each tier naming its source file:

  | Preset | OneTrainer files | Tiers |
  |---|---|---|
  | SD 1.5 | `#sd 1.5 LoRA.json` | one |
  | SDXL (and Pony, Illustrious, NoobAI checkpoints) | `#sdxl 1.0 LoRA.json` | one |
  | Chroma | `#chroma LoRA 8GB / 16GB / 24GB.json` | 8, 16, 24 GB |
  | Z-Image | `#z-image LoRA 8GB / 16GB.json` | 8, 16 GB |
  | FLUX.2 klein | `#flux2 LoRA 8GB / 16GB.json` | 8, 16 GB |
  | Krea 2 | `#krea2 LoRA 16GB / 24GB.json`, and the owner's runs for the character type | 16, 24 GB |

  **Wan 2.2 and MOSS Image are removed:** OneTrainer has neither a preset nor a model type for them.

  **Start refuses a tier bigger than the GPU** (`tierFits`, the card's memory read once with `nvidia-smi` at Start): on the 16 GB RTX 5080 the 24 GB Krea 2 tier filled 14.9 GB, failed its first step with `CUBLAS_STATUS_INTERNAL_ERROR`, and the NVIDIA driver logged errors and reset (2026-12-01). The message names the tier and the card's memory and says to pick a smaller tier. When the memory can't be read, any tier may start.
- **LoRA types** (character, style, concept) keep the trigger-word rule and the sample prompt templates. ai-toolkit's timestep bias goes. A type's tuning is only what evidence gives: Krea 2's character is the owner's recipe (10 epochs, one part at 200 samples, constant with 200 warmup, 3e-4, weight decay 0.01); the rest start from OneTrainer's preset as is.

### 5. Settings: OneTrainer's, for the models that take them

- **Job settings** (`JobSettings`, rewritten in OneTrainer's terms): the job's training (epochs, batch size, accumulation, resolution, learning rate, optimizer with weight decay, betas and eps, schedule with warmup, cycles and min factor, clip gradients, train dtype, seed), LoRA (type `LORA` / `LOHA` / `LOKR` / `OFT_2`, rank, alpha, DoRA, layer filter, start LoRA), memory and speed (each part's weight dtype, offload fraction, gradient checkpointing, the quantization layer filter, compile, attention), the text encoder (trained or not, its learning rate, caption dropout), noise and loss (timestep distribution, shift, dynamic shift, noising weight and bias, offset noise, loss strengths and weighting), EMA, saving (every, unit, skip first, format, dtype, File name), backups (every, unit, kept), samples (every, unit, skip first, format, the list). Which ones show for which model follows OneTrainer's own UI (`modules/ui/`), read in O4, as `modelFacts` did for ai-toolkit.
- **Train for is epochs**, OneTrainer's unit. The steps it comes to show beside it (approximate until a run reports its epoch length). Save every and Sample every take OneTrainer's units directly, so `everySteps` and `trainSteps` go.
- **Dataset settings** keep their file (`blombo-dataset.json`), with the schema rewritten: balance (repeats or samples) and loss weight as they are; tag shuffling, dropout, special tags, capitalization as they are (now OneTrainer's own, no patch); flip, rotation, brightness, contrast, saturation and hue, each random or fixed; crop jitter; resolution override; image and text variations, shown whenever caching is on, since augmentations only vary across them; regularization becomes OneTrainer's prior prediction. Gone, with no OneTrainer counterpart: mirrored and upside-down copies, random words, caption replacements, random scale, square crop, a dataset's own caption dropout (it's the job's), the per-dataset cache switches (caching is the job's `latent_caching`). Minimum size and Exclude small images stay (BlomboUI's own filter at copy-in), and so do crops. The caption for images without a `.txt` is written into the job's copy at copy-in.
- **Rank and alpha both reach every model:** they're plain `lora_rank` / `lora_alpha`, and the proofs (O2, O3) show alpha changes the run and the saved scale.

### 6. Base models

- Hugging Face repos with the profile's key (`HF_TOKEN` in the environment, never `secrets.json`), the access check before a start as today.
- A local file, with its own text encoder or VAE file only where that model's OneTrainer loader takes one (read per loader in O4). **Krea 2 takes no local file at the pin** (above): it trains from `krea/Krea-2-Raw` only, and ai-toolkit's `krea-2-raw.safetensors` in the trainer cache is no longer used.
- **Get base model** lists what a job reads: SD 1.5 and SDXL a checkpoint (into the trainer's models folder; the repo's small configs come at the start); Krea 2, Chroma, FLUX.2 klein and Z-Image their repo's diffusers folders (`model_index.json`, `scheduler/`, `tokenizer/`, `text_encoder/`, `vae/`, `transformer/`) into the trainer's Hugging Face cache, through the download queue, so a first start doesn't sit on a hidden download of tens of GB. A local transformer file for Chroma, FLUX.2 or Z-Image reads the rest from the same files.
- **A run that ends before it writes weights** (no save, backup or final LoRA: a model that won't load) leaves the job as never started (`startedAt` cleared), so its model and LoRA shape can still change; its log keeps the error.

### 7. No migration

- The schemas in `shared/training.ts` (job, job settings, dataset settings, training presets and their export) are written fresh for OneTrainer. The read-time fixes that only served older files go with them: `migrateSampleSettings`, `olderTrainingSize`, `object` read as `concept`, the dropped `captionDropout` and `triggerWord`. `salvage` stays: these files sit in folders the user edits.
- Files in the old shape are read by `salvage` like any damaged file (bad values get defaults, unknown keys are dropped); nothing detects or converts them.
- **The Dev profile, once, by hand (O5):** its jobs' `job.json` files are rewritten in the new shape, their ai-toolkit runs (`output/`, `logs/`, `_latent_cache/`, `_t_e_cache/`) moved to the profile's trash, so each job is a not-yet-started OneTrainer job with its datasets; its datasets' `blombo-dataset.json` and its `training-presets.json` checked against the new schemas. No script stays in the app.

### 8. The fake trainer

`services/training/fixtures/fake-trainer.ts` imitates the launcher and OneTrainer's files: reads `logs/config.json`, writes `status.json`, honors `control.json` (stop, stop with save, save, backup, sample), writes `save/`, `backup/` (with `meta.json`), `samples/`, TensorBoard event files and the final LoRA under OneTrainer's names, and continues from its newest backup. `--fake-trainer` and `FAKE_TRAINER_STEP_MS` stay.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **OneTrainer through a launcher of ours (chosen)** | The owner's best results and speed; alpha works; its concept settings are what BlomboUI's dataset settings were modeled on | No outside control channel, so a launcher of ours; epochs only |
| Keep ai-toolkit and patch alpha | Little to change | Bad results, slower, and more patches of someone else's trainer |
| Both trainers side by side | Old jobs continue | Two of everything the user sees, and the bad one stays; nobody needs the old jobs |
| `train_remote.py` with its pickle files | OneTrainer's own channel | Pickles OneTrainer classes, built for the cloud trainer's pipe; exits when the file goes |
| Launcher tees TensorBoard scalars to a JSONL | No protobuf reader | A second copy of the curves; a crash before the tee writes loses points the event file has |

## Consequences

- AGENTS.md: golden rule 1, the commands (`--fake-trainer`), the architecture map (`services/training/`, `src/trainer/`), "Portable, no installer" (OneTrainer into `runtime/trainers/`).
- ADR-0023 is marked superseded where it names ai-toolkit; its data model stands.
- Disk: one more torch stack (several GB); Krea 2 trains from the whole `krea/Krea-2-Raw` repo (35.7 GB: transformer, text encoder, VAE), a new download into the trainer's Hugging Face cache; ai-toolkit's single `krea-2-raw.safetensors` (26 GB) can go.
- What can go once O5 lands: `runtime/trainers/ai-toolkit/` (4.2 GB) and the ai-toolkit-only repos in `runtime/cache/training/huggingface/` (Qwen3-VL 4B, Qwen-Image VAE, the safety checker). The owner removes them; BlomboUI deletes nothing.
- Not covered: fine-tunes, embeddings, video models, validation, masked training, multi-GPU, the cloud trainer.

## Milestones

Track **OneTrainer** (`O1`…). Each milestone replaces the ai-toolkit code it touches; nothing runs both. The proofs run in the Dev profile only, with the GPU idle; everything else on a throwaway profile under `runtime/_dump/`.

| # | Milestone | How it's checked |
|---|---|---|
| **O1** | **Install:** the pinned OneTrainer into `runtime/trainers/onetrainer/` in place of ai-toolkit's installer; Settings → Training shows it | Installer tests with fake ops. One real install: cu130 picked, torch runs a CUDA matmul, `modules.util.create` imports. **Done 2026-12-01.** Installed from Settings → Training through the dev server in about a minute (warm uv cache): torch 2.12.0+cu130 saw the RTX 5080 and multiplied two 64×64 matrices, and OneTrainer's trainer factory imported. torch, torchvision, diffusers, transformers, accelerate, bitsandbytes, safetensors, numpy, huggingface-hub and mgds's commit match the owner's own install; Python is 3.13.16 (theirs 3.13.6) and unpinned helpers are newer. The first try failed on mgds, which takes its version from git (setuptools-scm) and GitHub's archive has none: each package from an archive now gets `SETUPTOOLS_SCM_PRETEND_VERSION_FOR_<NAME>=0.0.0+g<sha>` (`scmVersionEnv`). The page checked in Blombo and Light. Not checked: the install form on a machine without the install, cu126 |
| **O2** | **Launcher and runner on SD 1.5:** the launcher, the job layout, the job schema and config builder (enough settings for the proofs; the settings form follows in O4), runner on `control.json` / `status.json`, curves from TensorBoard, results and samples readers, the fake trainer rebuilt | Runner tests on the fake (run, stop both ways, save, sample, continue, restart, reattach). **Proof 1:** a real SD 1.5 run: trains, samples, saves, stops, continues; curves and log show; the LoRA in ComfyUI changes a same-seed image at strength 1. **Proof 2 on SD 1.5:** two runs that differ only in alpha: different losses and weights, the saved scale alpha / rank, applied by ComfyUI at that strength |
| **O3** | **Krea 2 and speed:** the Krea 2 preset from OneTrainer's 16 / 24 GB files and the owner's runs, the oracle test | **Proof 2 on Krea 2.** **Proof 3:** the recipe on `jenna_ortega_wednesday`, 10 epochs of 200 samples; the strips (no LoRA, the new LoRA, the owner's file; three seeds, previews) and the per-layer numbers. **The speed table** through BlomboUI; if it's clearly slower than 1.5 s a step, the cause found before it's done |
| **O4** | **Settings and presets:** the job settings form in OneTrainer's terms with its per-model visibility, the dataset settings form, every preset and tier from the table above, LoRA types, Get base model and local files per loader, training presets in the new shape | Snapshot tests per preset × tier × type; settings tests; the Training tab clicked through on the fake trainer in Blombo and Light |
| **O5** | **ai-toolkit out:** whatever of its code, presets, settings, fixtures and docs is left removed; the Dev profile's jobs, datasets and presets updated by hand (§7); AGENTS.md, ADR-0023, `docs/status.md`, `docs/performance.md` | `npm run check`; no `aitk` left in the source; the Dev profile's jobs open and start; the Training tab in both themes on the fake trainer; what can be deleted on disk, with the PowerShell command |

All five done (2026-12-01). What each proof showed, with numbers: `docs/status.md` → Verified and `docs/performance.md` → LoRA training.
