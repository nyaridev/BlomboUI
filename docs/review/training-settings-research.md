# Training settings: everything the pinned ai-toolkit can take

Research for "every possible setting" in a training job (2026-11-28). Disk caches for latents were built as Cache on disk (Update (21)), in the job's copies only. **Built** the same day: the proposals not marked *Exp* (ADR-0023 → Update (20)), except cached text embeddings (built later: Update (49)), focus masks (later), and Hugging Face upload (the owner's call). Per-prompt sample settings came later as a list of samples, each with its own settings (Update (22)). The source is the pinned ai-toolkit,
0.13.43 at 73c84b0, read from its code:

- every option a LoRA run reads (`toolkit/config_modules.py`: `TrainConfig`, `NetworkConfig`, `ModelConfig`,
  `SaveConfig`, `SampleConfig` / `SampleItem`, `EMAConfig`, `DatasetConfig`, `LoggingConfig`, and the process
  keys read through `get_conf` in `jobs/process/`);
- which options each one actually switches (`toolkit/optimizer.py`, `toolkit/scheduler.py`,
  `toolkit/dataloader_mixins.py`, `toolkit/data_loader.py`, `jobs/process/BaseSDTrainProcess.py`,
  `extensions_built_in/sd_trainer/SDTrainer.py`, `validate_configs`);
- what its own job form offers and per model (`ui/src/app/jobs/new/SimpleJob.tsx`, `options.tsx`, `docs.tsx`,
  `extensions_built_in/diffusion_models/ui.tsx`).

There are 329 option reads in those config classes, plus the process keys. Every one is below, either as a
setting to add or under "Not added" with the reason. OneTrainer's settings aren't here: only ai-toolkit trains in
BlomboUI, so a setting it doesn't read can't do anything.

**Legend.** *Have*: in the job or dataset settings today. *Job* / *Dataset*: proposed for the job's settings or
each dataset's. *Shape*: fixes the LoRA's shape, so it joins `SHAPE_SETTINGS` (locked once a job has trained).
*Tier*: a preset or VRAM tier sets it today; as a setting, unset shows the tier's value, as the form already does
(`processDefaults`). *Exp*: ai-toolkit calls it experimental, or it's undocumented; put it behind an
"Experimental" group. None of the new settings has been tried on a GPU.

## Caching (asked about by name)

| What | Key | What the code does | Proposal |
|---|---|---|---|
| Cache latents in memory | `datasets[].cache_latents` | Encodes every image through the VAE once before step 1 and keeps the latents in RAM; steps skip the VAE. **Writes no files** (`_cache_one_latent` with `to_disk` false only fills `file_item._encoded_latent`). Reads a `_latent_cache/` that's already there | **Dataset**, on by default |
| Cache latents to disk | `datasets[].cache_latents_to_disk` | Writes `_latent_cache/<name>_<hash>.safetensors` next to each image, so a restart or Continue skips the encoding | **Your call** (below) |
| Random changes stop caching | `augmentations` / `augments` | Any augmentation in a dataset turns both caches off for it, with only a printed warning (`DatasetConfig.__init__`). Mirrored copies (`flip_x`) are fine | Show "Not cached: random changes are on" on that dataset |
| Cache text embeddings | `train.cache_text_embeddings` | Encodes every caption once, writes `_t_e_cache/` next to the images, then unloads the text encoder (less VRAM). It must be on for **every** dataset or the run refuses to start (`validate_configs`). ai-toolkit's help calls it experimental | **Built** 2026-11-30 as the Text encoder setting's Cache captions (ADR-0023 → Update (49)) |
| …and captions | | Caption dropout still works: a second embedding (blank, or the trigger word alone) is cached and swapped in at the dropout rate. **Tag dropout is skipped**, and **shuffle tags and random triggers are drawn once**, at caching, then frozen | The setting's tip says so; BlomboUI's caption patch skips tag dropout too |
| Unload text encoder | `train.unload_text_encoder` | Encodes only the trigger word and the sample prompts, then unloads the text encoder. **Every caption is ignored** | **Job**, with that warning. ai-toolkit hides it for some models (`disableSections`) |
| Cache workers | `datasets[].cache_latents_num_workers` | Threads that prepare images for the VAE while caching (default min(6, CPUs)) | Not added: performance only |

**Your decision on disk caches.** ADR-0023 §3 says ai-toolkit writes no cache folders into the dataset parts, but
a job's parts are its own copies (`<job>/dataset/<part>_<repeats>/`), never the library. The options:

- **Memory only.** Nothing written. Encoding runs again on every start or Continue: a few seconds for SD 1.5, a
  minute or more at 1024 px on the big models.
- **Disk, in the job's copies only.** `_latent_cache/` and `_t_e_cache/` inside the job's part folders. They
  survive restarts and are counted in the job's size. The dataset views must skip those folders. Renaming a part
  (new repeats) moves its folder, and the hash keeps the cache valid. Cleared with the job.

## Job: training

| Setting | Key | Default (code / ai-toolkit's form) | Today | Proposal |
|---|---|---|---|---|
| Steps, epochs | `train.steps` | 1000 / 3000 | Have | — |
| Learning rate | `train.lr` | 1e-6 / 1e-4 | Have | — |
| Batch size | `train.batch_size` | 1 | Have | — |
| Gradient accumulation | `train.gradient_accumulation` | 1 | Have | — |
| Optimizer | `train.optimizer` | adamw / adamw8bit | Have: 7 | **Add** the ones that load at the pin: `adam8bit`, `ademamix8bit`, `lion8bit` (bitsandbytes 0.50.2 in the install), `adam8` / `adamw8` (ai-toolkit's own 8-bit), `adagrad`, `automagic2`–`automagic4`, `adamconvrot`. Not `lion` (no `lion_pytorch`), not `dadaptation*` (not installed) |
| Weight decay | `train.optimizer_params.weight_decay` | — / 1e-4 | Have | — |
| Betas | `optimizer_params.betas` | the optimizer's | — | **Job**, for the Adam family and Lion |
| Optimizer's own settings | `optimizer_params.*` | — | — | **Job, Exp**: Prodigy's `d_coef`, `use_bias_correction`, `safeguard_warmup`, `decouple`; Adafactor's `relative_step`, `scale_parameter`, `warmup_init` (ai-toolkit sets all three false). **Not `eps`**: ai-toolkit already passes `eps=1e-6`, so a second one fails |
| Schedule | `train.lr_scheduler` | constant | Have: 4 | Nothing to add. The others fail at the pin: `step` and every diffusers schedule get a `total_iters` they don't take; `cosine_with_restarts` gets the run as its first cycle, so it never restarts |
| Warmup, last rate | `lr_scheduler_params` | — | Have | — |
| Gradient clipping | `train.max_grad_norm` | 1.0 | Have | — |
| Training seed | `training_seed` (process) | none | — | **Job**: the same seed gives the same noise and order, so two runs compare fairly |
| Training precision | `train.dtype` | fp32 / bf16 | — | **Job**: bf16, fp16, fp32 |
| Train the text encoder | `train.train_text_encoder` | false | — | **Job, SD 1.5 and SDXL only**: adds text encoder modules. They train at the same rate as the rest: `unet_lr` and `text_encoder_lr` are read but never used (ai-toolkit passes `lr` for both) |
| Train the model | `train.train_unet` | true | — | Not added: off means a text-encoder-only LoRA; offer only with the one above |
| Timestep type | `train.timestep_type` | sigmoid | Have | Add `lognorm_blend` (`custom_flowmatch_sampler.py`) and the few-step ones, `one_step`, `two_step`, `four_step`, `eight_step` (`BaseSDTrainProcess.py`, for turbo-style LoRAs), Exp. ai-toolkit hides the setting for SD 1.5 and SDXL |
| Timestep bias | `train.content_or_style` | balanced | Have | — |
| Timestep range | `train.min_denoising_steps`, `max_denoising_steps` | 0, 999 | — | **Job, Exp**: train only part of the noise range (e.g. late steps for details) |
| First-timestep chance | `train.first_timestep_chance` | 0 | — | Job, Exp |
| Linear timesteps | `train.linear_timesteps`, `linear_timesteps2` | false | — | Job, Exp (weightings) |
| Loss | `train.loss_type` | mse | Have: 4 | Add `pseudo_huber` and `band`, which the trainer handles (`SDTrainer.py`), Exp. Not `mean_flow` or `pixelspace` (other training modes) |
| Min-SNR | `train.min_snr_gamma` | none | Have | Hide for flow-match models (it errors there) |
| SNR gamma | `train.snr_gamma` | none | — | Job, Exp (the other SNR weighting) |
| Learnable SNR | `train.learnable_snr_gos` | false | — | Job, Exp |
| Noise offset | `train.noise_offset` | 0 | Have | Hide for Wan (it raises) |
| Dynamic noise offset | `train.dynamic_noise_offset` | false | — | Job, Exp |
| Noise shift / multipliers | `random_noise_shift`, `noise_multiplier`, `target_noise_multiplier`, `random_noise_multiplier`, `img_multiplier`, `noisy_latent_multiplier`, `pred_scaler` | 0 / 1 | — | Job, Exp |
| Noise corrections | `do_signal_correction_noise` (+ `signal_correction_noise_scale`), `do_batch_noise_correction` (+ scale), `do_signal_amplification` (+ strength), `match_noise_norm`, `optimal_noise_pairing_samples`, `force_consistent_noise`, `blended_blur_noise` | off | — | Job, Exp |
| Prediction fixes | `correct_pred_norm` (+ multiplier), `target_norm_std` (+ value), `standardize_images`, `adaptive_scaling_factor` | off | — | Job, Exp |
| Extra losses | `do_fft_loss` (+ velocity weight), `t0_loss_target` (+ velocity weight) | off | — | Job, Exp |
| Prompt dropout | `train.prompt_dropout_prob` | 0 | — | **Job**: drops each text encoder's prompt before encoding (caption dropout works on the text) |
| Prompt saturation | `train.prompt_saturation_chance` | 0 | — | Job, Exp |
| Weight jitter | `train.weight_jitter` | 0 | — | Job, Exp |
| Loss cap | `train.max_loss` | none | — | **Job**: clips a step's loss, so one bad image can't throw the run |
| Parameter swapping | `do_paramiter_swapping`, `paramiter_swapping_factor` | off, 0.1 | — | **Job, Exp**: trains a share of the LoRA at a time, for less VRAM |
| Pool datasets | `train.pool_datasets` | false | — | **Job**: one set of buckets for all parts, so a batch mixes them. Needs the same batch size everywhere |
| Gradient checkpointing | `train.gradient_checkpointing` | true | Have | — |
| EMA, EMA decay | `train.ema_config.use_ema`, `ema_decay` | off, 0.999 / 0.99 | Have | — |
| EMA feedback | `ema_config.use_feedback`, `feedback_rate`, `param_multiplier` | off | — | Job, Exp |
| Wan: stages, switch every | `model.model_kwargs.train_high_noise`, `train_low_noise`, `train.switch_boundary_every` | both, 1 | Tier | **Job, Wan only**: which of Wan 2.2's two models get a LoRA, and how often it switches (10–20 with low VRAM) |

## Job: preservation and guidance

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Differential output preservation | `train.diff_output_preservation` (+ multiplier, class) | off | Have | — |
| Blank prompt preservation | `train.blank_prompt_preservation` (+ multiplier) | off | — | **Job**. Can't be on with DOP: the run refuses (`validate_configs`), so the form allows one |
| Regularization weight | `train.reg_weight` | 1 | — | **Job**, shown once a part is a regularization set (below) |
| Differential guidance | `train.do_differential_guidance` (+ scale 3) | off | — | **Job, Exp**: ai-toolkit's author says it trains faster and learns details better |
| Contrastive guidance loss | `train.do_guidance_loss` (+ `guidance_loss_target` 3, `do_guidance_loss_cfg_zero`, `guidance_loss_schedule`, `unconditional_prompt`) | off | — | **Job, Exp**. Needs `bypass_guidance_embedding` off (ai-toolkit's base turns it on), or the run refuses |
| CFG while training | `do_cfg`, `do_random_cfg`, `cfg_scale`, `max_cfg_scale`, `cfg_rescale`, `negative_prompt`, `max_negative_prompts` | off | — | Job, Exp |
| Prior divergence | `train.do_prior_divergence` | off | — | Job, Exp |
| Blank stabilization | `train.do_blank_stabilization` | off | — | Job, Exp |
| Masked prior | `inverted_mask_prior` (+ multiplier) | off | — | With masks only (below) |

## Job: LoRA

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Type | `network.type` | lora | Have: LoRA, LoKr | Add `locon` (LyCORIS, installed at the pin), **Exp, Shape**. `dora` appears in the code but isn't in its type list or form: not added |
| Rank, alpha | `network.linear`, `linear_alpha` | — / 32, 32 | Have | — |
| Conv rank, conv alpha | `network.conv`, `conv_alpha` | none / 16, 16 | Tier | **Job, Shape, SD 1.5 and SDXL only** (ai-toolkit hides it for the others) |
| LoKr factor | `network.lokr_factor` | -1 | Have | — |
| LoKr full rank | `network.lokr_full_rank` | true | — | **Job, Shape**, LoKr only |
| Dropout | `network.dropout` | none | Have | — |
| Which layers | `network.network_kwargs.only_if_contains`, `ignore_if_contains` | all | Tier (Wan) | **Job, Shape**: layer-name filters, one per line (e.g. only attention) |
| Transformer only, all layers | `network.transformer_only`, `all_layers` | true, false | — | Job, Shape, Exp |
| Start from a LoRA | `network.pretrained_lora_path` | none | — | **Job, Shape**: begins from a LoRA file (same shape) when the job has no checkpoint yet. A LoRA picker |
| Old LoKr format, split stage LoRAs | `old_lokr_format`, `split_multistage_loras` | false, true | — | Not added: file layout only |

## Job: model and memory

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Quantize model, its type | `model.quantize`, `qtype` | false / qfloat8 | Tier | **Job**, over the tier. Types from ai-toolkit's list (`quantizationOptions`): qfloat8, float8, convrot 8/7/6/5/4/3/2/1.58-bit, nvfp4, uint7–uint2, W4A8. Hidden for SD 1.5 and SDXL |
| Quantize text encoder, its type | `model.quantize_te`, `qtype_te` | same | Tier | **Job**, same list |
| Low VRAM | `model.low_vram` | false | Tier | **Job**. ai-toolkit offers it for Z-Image, Klein, Krea 2, MOSS-Image and Wan |
| Layer offloading, transformer %, text encoder % | `model.layer_offloading`, `layer_offloading_transformer_percent`, `layer_offloading_text_encoder_percent` | off, 100 %, 100 % | Tier | **Job, Exp**, same models |
| Compile | `model.compile` (+ `block_compile`, `compile_mode`, `compile_fullgraph`, `compile_dynamic`, `cache_size_limit`) | off | — | **Job, Exp**: faster steps after a slow first one (the install has triton-windows 3.7) |
| Attention | `train.attention_backend`, `xformers`, `sdp` | native | — | Not added: the other backends need packages the install doesn't have (flash-attn, xformers). Revisit with ADR-0023's installer |
| v-prediction | `model.is_v_pred` | false | — | **Preset or job**: NoobAI's v-pred checkpoints need it (a finding from the defaults research) |
| Attention masking | `model.attn_masking` | false | — | Job, Exp (Flux-family padding) |
| Training adapter | `model.assistant_lora_path` | none | Preset | Not added: the preset sets it (Z-Image Turbo's de-distill LoRA). Can't be used with an accuracy recovery adapter |
| Accuracy recovery adapter | `model.accuracy_recovery_adapter` | none | Tier (Wan) | Not added: comes with the tier's quantization |

## Job: saving

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Save every, keep | `save.save_every`, `max_step_saves_to_keep` | 1000, 5 / 250, 4 | Have | — |
| Precision | `save.dtype` | float16 / bf16 | Have | — |
| Format | `save.save_format` | safetensors / diffusers | — | Not added: `diffusers` keys load in ComfyUI, and Flux-family models force it anyway |
| Upload to Hugging Face | `save.push_to_hub`, `hf_repo_id`, `hf_private` | off | — | **Your call**: uploads each save with the profile's key. It publishes outside the PC, so it would ask every time |
| Merge into the model | `train.merge_network_on_save` (+ strength) | off | — | Not added: saves a whole merged model, not a LoRA |

## Job: samples

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Prompts, every, steps, guidance, seed, walk seed, negative, skip first | `sample.*`, `train.skip_first_sample` | — | Have | — |
| Sample size | `sample.width`, `height` | 512 / 1024 | = training size | **Job**: its own width and height |
| Per-prompt settings | `sample.samples[].width`, `height`, `seed`, `neg`, `guidance_scale`, `sample_steps`, `network_multiplier` | the job's | — | **Job**: per prompt, built as the samples list (Update (22)). These also work typed into a prompt as flags (`--w 768 --h 1152 --seed 5 --cfg 4 --steps 20 --m 0.8 --n …`, parsed by `GenerateImageConfig`), so a hint may be enough |
| LoRA strength in samples | `sample.network_multiplier` | 1 | — | **Job** |
| Guidance rescale | `sample.guidance_rescale` | 0 | — | Job (SDXL) |
| Start sampling at step | `sample.sample_start_step` | 0 | — | **Job** |
| Sample on every start | `train.force_first_sample` | off | — | **Job**: samples again after Continue (handy after changing the prompts) |
| First sample settings | `first_sample` (process) | the sample settings | — | Not added: a second sample block |
| Image format | `sample.format` | jpg | — | **Job**: jpg, png or webp (the Results tab reads the files) |
| Sampler | `sample.sampler` | ddpm / flowmatch | Preset | Not added: it follows the model |
| Sigmas | `sample.sigmas` | none | — | Not added: an explicit noise schedule replaces steps |
| CFG norm | `sample.do_cfg_norm` | off | — | Job, Exp |
| Video samples | `sample.num_frames`, `fps`, `duration` | 1 | Tier (Wan) | Not added: Wan trains from images (ADR-0023) |
| Refiner, adapter, extra values | `refiner_start_at`, `adapter_conditioning_scale`, `extra_values` | — | — | Not added: no refiner or adapter training |

## Job: validation

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Validate every, size, sigmas, images | `train.validation_config.validate_every_n_steps`, `resolution`, `validation_sigmas`, `validation_items[]` (image + prompt) | 10, 512, [1, 0.75, 0.5, 0.25] | — | **Job, Exp**: loss on held-out images at fixed noise levels, so overfitting shows on the Curves tab. Needs images picked for it and the curve read from the log: a feature of its own |

## Dataset settings

| Setting | Key | Default | Today | Proposal |
|---|---|---|---|---|
| Repeats, samples, loss weight, default caption, mirrored copies, random flip, rotate, color, shuffle tags, keep tags, tag dropout, training size | `num_repeats`, `loss_multiplier`, `default_caption`, `flip_x`, `augmentations`, `shuffle_tokens`, `keep_tokens`, `token_dropout_rate`, `resolution` | — | Have | — |
| Cache latents | `cache_latents` | off | Off on purpose | **Dataset** (caching, above) |
| Caption dropout | `caption_dropout_rate` | 0 / 0.05 | The type's | **Dataset**, the type's by default |
| Upside-down copies | `flip_y` | off | — | **Dataset**: doubles the images, like mirrored copies |
| Several training sizes | `resolution: [512, 768, 1024]` | one | One | **Dataset**: ai-toolkit makes one dataset per size (`preprocess_dataset_raw_config`), so each image trains at each. Replaces "Train at its own size" with a list |
| Regularization set | `is_reg` | off | — | **Dataset**: the part's images keep the model's own idea of the class (weighted by the job's regularization weight). Can't be pooled with training parts |
| LoRA strength while training | `network_weight` | 1 | — | Dataset, Exp: e.g. -1 trains the part as what to move away from |
| Trigger word | `trigger_word` | the job's | — | **Dataset**: a different trigger for this part, for one LoRA with several characters |
| Random triggers | `random_triggers`, `random_triggers_max` | none, 1 | — | **Dataset**: words added to a caption at random, one a line |
| Replacements | `replacements` | none | — | **Dataset**: `from\|to` pairs swapped in every caption |
| Scale | `scale` | 1 | — | Dataset, Exp: resize before bucketing |
| Random crop, random scale, square crop | `random_crop`, `random_scale`, `square_crop` | off | — | **Dataset**: random crops (turns caching off); square crop puts every image in one square bucket |
| Buckets | `buckets` | on | — | Dataset, Exp: off trains everything at one square size |
| Bucket step | `bucket_tolerance` | 64 | — | Not added: ai-toolkit replaces it with the model's own step (`data_loader.py`) |
| Focus masks | `mask_path`, `alpha_mask`, `invert_mask`, `mask_min_value` (+ `train.inverted_mask_prior`) | none | — | **Dataset, later**: white areas count more in the loss. Needs mask images: painted in the dataset viewer (`ui/MaskPainter` exists), or the picture's transparency |
| Standardize images | `standardize_images` | off | — | Dataset, Exp |
| Data loading | `num_workers` 2, `prefetch_factor` 2, `pin_memory` off, `batch_load_threads` min(8, CPUs) | — | — | **Job, Exp**: one value for every part (`pin_memory` hurts when VRAM spills into shared memory on Windows) |
| Batch size per dataset | `batch_size` | the job's | — | Not added: a pooled run needs one |
| Caption file | `caption_ext`, `caption_type` | .txt | Blombo's | Not added: datasets keep `.txt` |
| Short captions | `use_short_captions`, `train.short_and_long_captions` (+ split) | off | — | Not added: needs JSON captions with both |
| Fast image size | `fast_image_size` | off | — | Not added: ai-toolkit warns it can be wrong |

## Not added: other kinds of training

These are read by the same classes but belong to things BlomboUI doesn't train (ADR-0023 is LoRA only), or to models
it has no preset for:

- **Sliders, embeddings, adapters, decorators, LoRM, guidance and reference datasets:** `slider.*`, `embedding.*`,
  `adapter.*` (all 60-odd `AdapterConfig` keys), `decorator.*`, `network.lorm*`, `do_lorm`, `guidance.*`,
  `train.adapter_assist_*`, `match_adapter_assist`, `match_adapter_chance`, `embedding_lr`, `adapter_lr`,
  `refiner_lr`, `train_refiner`, `train_turbo`, `show_turbo_outputs`, `free_u`, `loss_target`,
  `latent_feature_extractor_path`, `diffusion_feature_extractor_*`, `single_item_batching`,
  `next_sample_timesteps`, `num_train_timesteps`, datasets' `type`, `prior_reg`, `guidance_type`,
  `unconditional_path`, `clip_image_*`, `extra_values`.
- **Control, edit, video and audio inputs:** datasets' `control_path` (1–3), `control_from_same_folder`,
  `num_controls_from_same_folder`, `control_transparent_color`, `inpaint_path`, `full_size_control_images`,
  `controls`, `replay_transforms`, `num_frames`, `shrink_video_to_frames`, `fps`, `auto_frame_count`,
  `trim_auto_frame_count_tail`, `do_i2v`, `do_audio`, `audio_normalize`, `audio_preserve_pitch`,
  `cache_tensors_to_disk`, `cache_clip_vision_to_disk`, `load_image_when_caching_latents`;
  `train.audio_loss_multiplier`; `model.model_kwargs.kv_cache`, `instruction`, `match_target_res`;
  `model.in_context`; samples' `ctrl_img*`, `ctrl_idx`. They come back with a preset that needs them (Qwen-Image
  Edit, LTX).
- **Model loading BlomboUI owns** (from the preset and base model): `model.name_or_path`, `arch`, `is_v2`, `is_xl`,
  `is_v3`, `is_flux`, `is_pixart*`, `is_auraflow`, `is_lumina2`, `is_ssd`, `is_vega`, `use_flux_cfg`,
  `experimental_xl`, `dtype`, `vae_path`, `vae_dtype`, `vae_device`, `te_name_or_path`, `te_dtype`, `te_device`,
  `text_encoder_bits`, `use_text_encoder_1/2`, `unet_path`, `unet_sample_size`, `extras_name_or_path`,
  `model_paths`, `model_kwargs` (but Wan's stages above), `latent_space_version`, `quantize_kwargs`, `lora_path`,
  `inference_lora_path`, `unconditional_lora_path`, `refiner_name_or_path`, `refiner_start_at`,
  `ignore_if_contains` / `only_if_contains` on the model (quantization filters), `train.noise_scheduler`,
  `bypass_guidance_embedding`, `start_step`.
- **Running the job, which BlomboUI owns:** `training_folder`, `name`, `sqlite_db_path`, `device`, `log_dir`,
  `performance_log_every`, `torch_profiler`, `logging.log_every`, `use_ui_logger`, `verbose`, `project_name`,
  `run_name`, `train.disable_sampling` (no prompts), `max_loss_debug`, datasets' `folder_path`, `dataset_path`,
  `debug`.
- **Online or many GPUs:** `logging.use_wandb` (a cloud service, and not installed), `split_model_over_gpus`
  (+ its scale). One GPU per job.
- **Legacy or unused:** `gradient_accumulation_steps` (the old form), `auto_memory` (now `layer_offloading`),
  datasets' `augments` (old augmentations), `caption_type`, `poi` (refused), `shuffle_augmentations`,
  `unet_lr` and `text_encoder_lr` (never used), and `content_or_style_reg`, which reads `content_or_style` (a bug
  at the pin: regularization sets always get the main timestep bias).

## Per model

From ai-toolkit's form (`extensions_built_in/diffusion_models/ui.tsx`) and the defaults research:

| Model | Hidden | Offered | Known to break |
|---|---|---|---|
| SD 1.5, SDXL | quantization, timestep type | conv rank, text encoder training | — |
| Z-Image, Krea 2, MOSS-Image | conv rank | low VRAM, layer offloading | min-SNR (flow-match) |
| Flux 2 Klein 4B | conv rank | low VRAM, layer offloading | min-SNR |
| Chroma | conv rank | — | min-SNR |
| Wan 2.2 14B | conv rank | low VRAM, layer offloading, stages, switch every | min-SNR, noise offset |

## Building it

- **Shape:** conv rank and alpha, LoKr full rank, the layer filters, transformer only / all layers, and the start
  LoRA join `SHAPE_SETTINGS`.
- **Over the tier:** quantization, its types, low VRAM, offloading, conv and Wan's stages are tier or preset
  config today. As settings they stay unset by default, so the form shows the tier's value and nothing changes for
  existing jobs.
- **Refused combinations,** checked in the form and again on start, with the reason: DOP with blank prompt
  preservation; cached text embeddings on only some parts; guidance loss with the guidance embedding bypassed;
  a training adapter with an accuracy recovery adapter.
- **Size:** roughly 40 job settings and 15 dataset settings. `JobSettingsForm` would need collapsible groups
  (Training, LoRA, Memory, Preservation, Saving, Samples, Experimental) so the common ones stay on top.
