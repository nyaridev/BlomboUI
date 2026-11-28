# LoRA training defaults per model and LoRA type: research

Research for the per-type training presets (`presets/training/models/<id>.json` → `concepts.character`,
`concepts.style`, `concepts.concept`). Gathered 2026-11-28. It covers what ai-toolkit, OneTrainer, the model
makers and the community use, and proposes values in BlomboUI's `JobSettings` names
(`src/shared/training.ts`). Nothing here has been trained or checked on a GPU. Every number is a starting
point taken from the sources named next to it.

"Concept" means poses, emotions and actions, as Civitai uses the word. Dataset size assumed: 20–40 images.

## How to read the numbers

### Learning rates only compare at the same alpha / rank

ai-toolkit and BlomboUI scale a LoRA's output by `alpha / rank`, and BlomboUI's presets use `alpha = rank`
(scale 1). Other tools often default to a much smaller scale. With Adam-type optimizers, the weight change per
step grows roughly with `lr × alpha / rank`. So a rate only compares with ours after this conversion:

> equivalent lr at alpha = rank ≈ source lr × (source alpha / source rank)

This is an approximation (A and B both learn), but it's the usual rule: kohya's own docs say to lower the
rate when raising alpha. The conversions in this report:

| Source | As written | Scale | ≈ at alpha = rank |
|---|---|---|---|
| OneTrainer presets (rank 16, alpha 1.0 by default) | 3e-4 | 1/16 | ~1.9e-5 |
| OneTrainer Flux 2 preset (Klein **9B**) | 3e-5 | 1/16 | ~1.9e-6 |
| kohya sd-scripts MOSS-Image example (dim 16, alpha 1) | 1e-4 | 1/16 | ~6e-6 |
| Civitai Klein 4B example (dim 2, alpha 1) | 5e-4 | 1/2 | ~2.5e-4 |
| Hollowstrawberry SD 1.5 colab (dim 16, alpha 8) | 5e-4 | 1/2 | ~2.5e-4 |
| Hollowstrawberry SDXL colab (dim 8, alpha 4) | 3e-4 | 1/2 | ~1.5e-4 |
| Illustrious guide (dim 64, alpha 32) | 3e-4 | 1/2 | ~1.5e-4 |

OneTrainer's presets are therefore much gentler than ai-toolkit's 1e-4 at alpha = rank. They make up for it
with 100 epochs: 30 images at batch 2 is 1,500 steps, 3,000 image passes.

### Steps

BlomboUI's `steps` counts batches. Kohya-style recipes give images × repeats × epochs ÷ batch. Below, every
recipe is also given as **image passes** (images × repeats × epochs). At `batchSize` 1 that's the step count.
Bigger batches at the same rate train a bit more per pass, so read batch-4 recipes as an upper bound.

### What ai-toolkit at the pin can and can't take (`0.13.43-73c84b0`)

These come from reading the pinned code. They decide some values below.

- **`timestepBias`** (`content_or_style`): ai-toolkit's UI calls `content` **High Noise** and `style`
  **Low Noise** (`ui/src/app/jobs/new/SimpleJob.tsx`). The code (`jobs/process/BaseSDTrainProcess.py`)
  draws `u³` (content) or `1 − u³` (style) over the timestep grid. Index 0 is the noisiest step. The code's
  own comment cites T2I-Adapter §3.4: earlier (noisier) steps for content and structure, later ones for style.
  It sits on top of `timestepType`, and with Wan 2.2's two experts it works inside each expert's window.
- **`timestepType`**: `linear` and `weighted` use an even grid (`weighted` also weights the loss). `sigmoid`
  draws `sigmoid(randn)`, which is a **logit-normal(0, 1)**: what OneTrainer calls `LOGIT_NORMAL`. `shift`
  is the inference schedule's shifted grid (`toolkit/samplers/custom_flowmatch_sampler.py`). ai-toolkit's UI
  turns the timestep type off for SD 1.5 and SDXL (DDPM).
- **`minSnrGamma`** goes through `apply_snr_weight` → `get_all_snr` (`toolkit/train_tools.py`), which reads the
  scheduler's `all_snr` or else its `alphas_cumprod`. Nothing in the pinned tree gives the flow-match
  scheduler either one: `add_all_snr_to_noise_scheduler` swallows its own failure. So expect an
  AttributeError on every flow-match model (read in the code, not run). **Use it only on SD 1.5 and SDXL.**
- **`noiseOffset`** raises on 5-D latents ("not supported for video models"). Wan 2.2 latents are 5-D even
  for single images, so **never set it for Wan**. Offset noise is a DDPM-era fix; no source uses it on a
  flow-match model.
- **One training resolution.** BlomboUI sends one size per dataset (`services/training/config.ts`). ai-toolkit's
  examples, BFL and rkrra train on several buckets ([512, 768, 1024], or [512, 1024] for Krea 2).
- **Text encoder:** ai-toolkit trains the UNet or transformer only. Kohya and Civitai SD rates assume text
  encoder training (UNet:TE about 10:1). Training the UNet alone usually needs a little more rate or steps.
- **Schedulers:** BlomboUI offers `constant`, `constant_with_warmup`, `cosine` and `linear`. Kohya's
  `cosine_with_restarts` maps to `cosine` (BlomboUI runs it as a single cycle anyway). Polynomial and REX map
  to `cosine` with a low `lrMinFactor`. CAME and Adafactor recipes map to `adamw8bit` at the converted rate.
- **Warmup** happens only with `constant_with_warmup`. None of the proposals below use it, so `warmupSteps`
  stays at its default and does nothing. Hollowstrawberry's 5% warmup is the only warmup any source uses.
- **`networkType`** is `lora` in every proposal. The only LoKr evidence found ("factor 4" for Z-Image) is
  on the Gemini-written rentry page, too weak to base a preset on. Leave `lokrFactor` null.
- **Caption dropout** comes from the concept (`concepts.json`, 0.05 for every type), not from the model. That
  matches ai-toolkit's default and every ai-toolkit config read here. OneTrainer's default is 0. No source
  tunes it per model, so it isn't repeated below.

### Per type, across all models

Almost no source tunes **concept** LoRAs (poses, emotions, actions) separately. Character and style are what
people write about. What the evidence supports:

| | Character | Style | Concept (poses, emotions, actions) |
|---|---|---|---|
| Timestep bias | balanced (ai-toolkit default); rkrra used `content` on Krea 2 | `style` (low noise), from ai-toolkit's code comment and the T2I-Adapter paper | `content` (high noise) for poses and actions: layout and body position are set in the noisy steps (also Wan 2.2's high-noise expert). Emotions are facial detail, so `balanced` may suit them better. **No direct test found** |
| Rank | 16–32 (higher memorizes photos sooner) | 32 and up; BFL and Illustrious go to 128/64 for detailed styles | 16–32. No source |
| Rate | BFL: higher for characters | BFL: lower for style. One weak source (wavespeed) says the opposite | No source; same as character |
| Steps | 1,500–3,000 | Peaks early: 750–1,500 on Klein (HF blog) | No source; same as character |

## SD 1.5

| Setting | Character | Style | Concept | Source |
|---|---|---|---|---|
| Optimizer | AdamW8bit | same | same | [Hollowstrawberry colab][holo], [Civitai SD1][civ-sd] |
| Learning rate | UNet 5e-4, TE 1e-4 at dim 16 / alpha 8 (≈2.5e-4) | same | same | [holo] |
| | 5e-4 (example), TE 5e-5 | same | same | [civ-sd] |
| | 3e-4 at rank 16 / alpha 1 (≈1.9e-5), batch 4 | same | same | [OneTrainer SD1.5 LoRA][ot-sd15] |
| Scheduler, warmup | cosine with restarts, 5% warmup | same | same | [holo] |
| | cosine | same | same | [civ-sd] |
| Rank / alpha | 16 / 8 | same | same | [holo] |
| | 16 / 1.0 | same | same | [ot-sd15] |
| Batch | 2 (holo), 4 (OneTrainer) | | | |
| Steps (image passes) | 20 images × 10 repeats × 10 epochs = 2,000 | | | [holo] |
| | 2,000 by default; the example sends 4,000 | | | [civ-sd] |
| Resolution | 512 | 512 | 512 | all |
| Timestep type, bias | n/a (DDPM; ai-toolkit disables it) | | | ai-toolkit `extensions_built_in/diffusion_models/ui.tsx` |
| Noise offset | 0 by default (the example uses 0.1) | | | [civ-sd] |
| Min-SNR γ | 5 | 5 | 5 | [OneTrainer wiki: Training][ot-train], [civ-sd], [kohya][kohya-adv] |
| Caption handling | shuffle tags, keep the trigger first | | | [holo] |
| EMA | off | off | off | OneTrainer default; [ot-train] says it's for big, varied datasets |
| Sampling | DDPM, CFG 6 | | | ai-toolkit `ui.tsx` (`sd15`) |

**Proposed preset values**

```jsonc
// character
{ "steps": 2000, "rank": 16, "alpha": 16, "lr": 0.0002, "batchSize": 1, "resolution": 512,
  "optimizer": "adamw8bit", "lrScheduler": "cosine", "minSnrGamma": 5,
  "noiseOffset": null, "ema": null, "timestepType": null /* DDPM */, "timestepBias": null /* concept: balanced */ }
// style: the character values; only the concept's bias (style) differs
// concept: the character values; only the concept's bias (content) differs
```

2e-4 with cosine averages about 1e-4. That's Hollowstrawberry's converted 2.5e-4, lowered because ai-toolkit
trains without the text encoder, at batch 1 (inferred). Today's preset is 2,000 steps, rank 32, 1e-4 constant.
No SD 1.5 source gives style or concept their own numbers, so those keep the character values.

**Evidence:** solid on the shared settings. SD 1.5 has years of community data, and the sources agree on
optimizer, scheduler, min-SNR 5, 512 and about 2,000 image passes. They don't agree on rate: the converted
rates run from about 1.9e-5 (OneTrainer) to 2.5e-4 (Hollowstrawberry), about 13×. Bigger rank and longer
runs for style are folk practice, not tested, so they're left out.

## SDXL (and Illustrious, NoobAI, Pony)

| Setting | Character | Style | Concept | Source |
|---|---|---|---|---|
| Optimizer | AdamW8bit (colab default; CAME offered) | | | [Hollowstrawberry XL colab][holo-xl] |
| | Adafactor (house default); AdamW8bit works | | | [Civitai SDXL][civ-sd] |
| | AdamW8bit or Adafactor; Prodigy "didn't work" for Pony or Illustrious | same | | [Illustrious discussion][illu-disc] |
| | Prodigy, lr 1, d_coef > 1, cosine | | | [Illustrious guide][illu-guide] (search snippet, not read) |
| Learning rate | UNet 3e-4, TE 6e-5 at dim 8 / alpha 4 (≈1.5e-4), batch 4 | | | [holo-xl] |
| | 5e-4 "typical for character and style", TE 5e-5 | same | | [civ-sd] |
| | UNet 3e-4, TE 3e-5 at 64/32 (≈1.5e-4) | AdamW 3e-4–5e-4 about 1,000 steps (batch 4); CAME 2e-4 for 2,500–3,000 | | [illu-disc] |
| | 3e-4 at rank 16 / alpha 1 (≈1.9e-5), batch 4 | same | same | [OneTrainer SDXL LoRA][ot-sdxl] |
| Scheduler | cosine with restarts, 5% warmup | | | [holo-xl] |
| | cosine | | | [civ-sd] |
| Rank / alpha | 8 / 4 | | | [holo-xl] |
| | 64 / 32 for simple anime characters; 48–64 / 24–32 for complex ones | 128 / 64–32 for detailed styles | | [illu-disc] |
| | alpha 32 (example) | | | [civ-sd] |
| Steps (image passes) | 40 images × 5–10 repeats × 10 epochs = 2,000–4,000 (batch 4) | | | [illu-disc] |
| | about 1,500 steps per character | | | [illu-guide] (search snippet) |
| | 2,000 by default | | | [civ-sd] |
| Resolution | 1024 | 1024 | 1024 | all |
| Timestep type, bias | n/a (DDPM) | | | ai-toolkit `ui.tsx` (`sdxl`) |
| Noise offset | 0.0357: SDXL base was trained with it | | | [kohya][kohya-adv] |
| | 0.1 by default | | | [civ-sd] |
| | multires noise on, input-perturbation noise 0.05 | | | [holo-xl] |
| Min-SNR γ | 5 | | | [ot-train], [civ-sd] |
| | 8 | | | [holo-xl] |
| Text encoder | Civitai trains it by default; UNet:TE about 10:1 | | | [civ-sd], [illu-disc] |
| EMA | off | | | [ot-train] |

**Proposed preset values**

```jsonc
// character
{ "steps": 2500, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "cosine", "minSnrGamma": 5,
  "noiseOffset": null, "ema": null, "timestepBias": null /* balanced */ }
// style
{ "steps": 3000, "rank": 64, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "cosine", "minSnrGamma": 5,
  "noiseOffset": null, "ema": null, "timestepBias": null /* style */ }
// concept
{ "steps": 2500, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "cosine", "minSnrGamma": 5,
  "noiseOffset": null, "ema": null, "timestepBias": null /* content */ }
```

Style's 64/32 is half of the Illustrious discussion's 128/64 for detailed styles, and its 3,000 steps match that
guide's CAME style runs (2,500–3,000). Both are inferred from one guide. Concept keeps the character values.
`noiseOffset` stays null because one preset serves SDXL base, Illustrious, Pony and NoobAI. 0.0357 suits SDXL
base, and NoobAI v-pred shouldn't use offset noise at all. Style at 64/32 runs at scale 0.5, so its 1e-4 acts
like about 5e-5 at alpha = rank: more capacity, gentler steps, close to the Illustrious style advice.

**Evidence:** solid for character, fair for style (Illustrious guides), none for concept. The Illustrious and
Pony numbers come from kohya with text encoder training, and the guides disagree on Prodigy. **NoobAI v-pred**
needs ai-toolkit's `model.is_v_pred`, which BlomboUI doesn't send, and OneTrainer's wiki warns against
min-SNR with zero-terminal-SNR. Today's preset can't train v-pred checkpoints correctly.

## Z-Image (base, `Tongyi-MAI/Z-Image`)

| Setting | Value | Source |
|---|---|---|
| Optimizer, rate | adamw8bit, 1e-4 (UI default), weight decay 1e-4 | ai-toolkit `ui.tsx` (`zimage`) + `jobConfig.ts` |
| Timestep type | `weighted`; qfloat8 transformer and TE; sampling 30 steps | ai-toolkit `ui.tsx` |
| OneTrainer | 3e-4 at rank 16 / alpha 1 (≈1.9e-5), batch 2, 512, `LOGIT_NORMAL` (= ai-toolkit `sigmoid`), attention and feed-forward only (refiner skipped), FP8 transformer | [OneTrainer Z-Image LoRA 16GB][ot-zimage] |
| RunComfy (read in full) | rank 32 / 32, AdamW8bit **1e-4** (try 5e-5 in a separate run if previews worsen early), batch 1, a **3,000-step budget**, `weighted`, balanced bias, caption dropout 0.05, EMA and DOP off, buckets 512/768/1024, about 15–30 images for a character; Toolkit preview CFG 4 (pipeline CFG 3), 30 steps. About 97% of completed runs on their service used rank 32 and 92% used 1e-4. They note that shows what people start from, not what works best | [RunComfy Z-Image base guide][rc-zimage] |
| Civitai trainer | forces `automagic` at lr 1e-6 for Z-Image base, whatever you send | [Civitai other-image recipes][civ-other] |
| Base vs Turbo | Judge base LoRAs with base sampling (28–50 steps, CFG 3–5); on Turbo they often need strength above 1 | [rc-zimage]; [rentry][rentry-z] (weak) |
| Weak claims | 1e-3 for likeness, LoKr factor 4, slow convergence (3k–8k steps) | [rentry][rentry-z]: **says it was generated by Gemini from Discord chatter**; listed only so it isn't mistaken for a source |

| By type | Character | Style | Concept | Source |
|---|---|---|---|---|
| Rate, rank, steps | 1e-4, 32 / 32, 3,000 | no source; same | no source; same | [rc-zimage] |
| Images | 15–30 | vary the subjects, keep one treatment | no source | [rc-zimage] |
| Timestep bias | balanced | no Z-Image source; `style` from ai-toolkit's code | no source; `content` | ai-toolkit |

**Proposed preset values**

```jsonc
// character
{ "steps": 3000, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "weighted",
  "timestepBias": null /* balanced */, "noiseOffset": null, "minSnrGamma": null, "ema": null }
// style: the character values; only the concept's bias (style) differs
// concept: the character values; only the concept's bias (content) differs
```

These are today's preset values. The one full guide (RunComfy) arrives at the same numbers.

**Evidence:** thin. ai-toolkit's and OneTrainer's defaults, plus one third-party guide that reports what its
users start from. Everything else is Discord hearsay. Nothing per type.

## FLUX.2 Klein 4B (base)

| Setting | Value | Source |
|---|---|---|
| ai-toolkit | adamw8bit 1e-4, `weighted`, qfloat8, `match_target_res: false` | ai-toolkit `ui.tsx` (`flux2_klein_4b`) |
| Rate | LoRA 8e-5 to 1e-4; **lower for style, higher for characters** | [BFL: Klein training][bfl] |
| Rate | Base 1e-4; if loss falls slowly 2e-4, if it oscillates 5e-5 | [BFL: style training example][bfl-ex] |
| Rate | 1e-4; "Klein is sensitive to high LRs", keep within 1e-4–5e-4 | [Civitai Klein recipe][civ-klein] |
| Steps | style 1,500–2,500; character 1,500–3,000 | [bfl] |
| Steps | style (10–20 images) 1,200–1,800; character (10–15 images) 800–1,200; 20–40 images 1,200–2,000 | [bfl-ex] |
| Steps | style LoRAs look best around 750–1,500 steps; an 1,800-step run | [HF blog: Klein LoRA][hf-klein] |
| Rank / alpha | 32 / 32 (BFL default config); **128 / 64, conv 64 / 32** for their style LoRA on 9B and the HF blog's on 4B | [bfl-ex], [hf-klein] |
| Rank | "typically 16–32"; batch up to 2 on 4B | [civ-klein] |
| Timestep type | `weighted` (default); BFL's style config switched to `shift` with weight decay 1.5e-4 and buckets up to 1536 | [bfl-ex] |
| OneTrainer | Flux 2 preset is for **Klein 9B**: 3e-5 at rank 16 / alpha 1 (≈1.9e-6), batch 2, 512, logit-normal with dynamic shift, int8 W8A8 | [OneTrainer Flux 2 LoRA 16GB][ot-flux2] |
| Inference | Train on base; the LoRA usually looks better on the distilled 4-step model | [hf-klein] |

| By type | Character | Style | Concept | Source |
|---|---|---|---|---|
| Rate | 8e-5–1e-4, "higher for characters" | "lower for style"; 9.5e-5 at 128/64 (scale 0.5) in their style config | no source | [bfl], [bfl-ex] |
| Rank / alpha | 32 / 32 | 128 / 64 (conv 64 / 32) | no source | [bfl-ex], [hf-klein] |
| Steps (20–40 images) | 1,500–3,000; 10–15 images 800–1,200 | 1,500–2,500; looks best around 750–1,500 | no source | [bfl], [bfl-ex], [hf-klein] |
| Timestep type, bias | `weighted`, balanced | `shift`, balanced in BFL's style config | no source | [bfl-ex] |

**Proposed preset values**

```jsonc
// character
{ "steps": 2000, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "weighted",
  "timestepBias": null /* balanced */, "noiseOffset": null, "minSnrGamma": null, "ema": null }
// style
{ "steps": 2000, "rank": 64, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "weighted",
  "weightDecay": 0.00015, "timestepBias": null /* style */ }
// concept
{ "steps": 2000, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "weighted",
  "timestepBias": null /* content */ }
```

Style takes BFL's 2:1 rank-to-alpha at half the size (64/32, an inferred middle ground for a 4B), and BFL's
weight decay. Its scale of 0.5 is BFL's "lower rate for style". It stays `weighted` where BFL's style run used
`shift`. Try `shift` if the style comes out weak. Save every 250 steps and pick by eye: style peaks early.
Concept keeps the character values.

**Evidence:** good for a new model. The maker (BFL) gives per-type steps and rates, plus a worked style config
and an HF blog on the 4B itself. No concept data. OneTrainer's preset is for the 9B, so it doesn't apply.

## Chroma

| Setting | Value | Source |
|---|---|---|
| ai-toolkit example | rank 16 / 16, adamw8bit 1e-4, **EMA on (0.99)**, 2,000 steps ("500–4,000 is a good range"), buckets 512/768/1024 ("chroma enjoys multiple resolutions"), caption dropout 0.05, CFG 4, 25 steps | ai-toolkit `config/examples/train_lora_chroma_24gb.yaml` |
| ai-toolkit UI | no timestep type set, so ai-toolkit's default `sigmoid` | ai-toolkit `ui.tsx` (`chroma`) |
| OneTrainer | Chroma1-**HD**, 3e-4 at rank 16 / alpha 1 (≈1.9e-5), batch 2, **512**, `INVERTED_PARABOLA` with weight 7.7 (middle-heavy, close to logit-normal), LoRA on attention, ff and proj_mlp only | [OneTrainer Chroma LoRA 24GB][ot-chroma]; formula in `ModelSetupNoiseMixin.py` |
| OneTrainer wiki | no dynamic timestep shift (Chroma wasn't trained with it); mostly trained at 512; skip the distilled guidance layer; sample CFG 3, 40 steps | [OneTrainer wiki: Chroma][ot-chroma-wiki] |
| Civitai trainer | Chroma1-HD, dim 16, adamw8bit, constant by default (the example uses cosine), 1e-4, 2,000 steps at 1024 | [civ-other] |
| Community | Prodigy (lr 1) at rank 64 for 50+ images; rank 8 survives 15k steps; effective batch 2 by default, 4 for inconsistent datasets | [tensor_fanatic, Civitai][tf-civ] (diffusion-pipe) |
| Community | a character LoRA at 3e-4, rank 32 / alpha 64, cosine, 1,500 steps, 20–40 images | search snippet only; the model page returned 404, **unverified** |

| By type | Character | Style | Concept | Source |
|---|---|---|---|---|
| Rank | 16 (ai-toolkit, Civitai); 8 for shape only, 32–64 for skin and lighting with 50+ images | no source | no source | ai-toolkit example, [civ-other], [tf-civ] |
| Rate, steps | 1e-4, 2,000 | no source | no source | ai-toolkit example, [civ-other] |
| Batch | effective 2; 4 for inconsistent sets | no source | no source | [tf-civ] |

**Proposed preset values**

```jsonc
// character
{ "steps": 2000, "rank": 16, "alpha": 16, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "sigmoid",
  "ema": true, "emaDecay": 0.99, "timestepBias": null /* balanced */,
  "noiseOffset": null, "minSnrGamma": null }
// style: the character values; only the concept's bias (style) differs
// concept: the character values; only the concept's bias (content) differs
```

`sigmoid` is ai-toolkit's default, and the preset reaches it today by not setting a type. Writing it out keeps
it from drifting to `shift`, which OneTrainer's wiki warns against. EMA follows ai-toolkit's own Chroma example,
which today's preset leaves off.

**Evidence:** fair. Two trainer presets and Civitai agree on rank 16 and 1e-4 (at alpha = rank). The type split
is inferred. Note that the preset trains `Chroma1-Base`, while OneTrainer and Civitai train `Chroma1-HD`.

## Krea 2 (Raw)

| Setting | Value | Source |
|---|---|---|
| ai-toolkit UI | `linear` timestep type, quantized, no conv | ai-toolkit `ui.tsx` (`krea2`) |
| OneTrainer | 3e-4 at rank 16 / alpha 1 (≈1.9e-5), batch 2, 512, `LOGIT_NORMAL` (= `sigmoid`), attention and ff, int8 W8A8 | [OneTrainer Krea 2 LoRA 24GB][ot-krea2] |
| A measured character pipeline | rank 32 / 32, 2,000 steps (2,500 added nothing), buckets **512 + 1024 (Krea 2 was never pretrained at 768)**; training at 512 only halved the time but "the likeness degrades visibly"; 40–80 images (below 40, backgrounds and clothes stick to the trigger). Rank 16 at 1,000 steps gave about 60% likeness; rank 32 at 1,500 was clearly better. Fizgig's own Krea 2 preset is also 32 / 32. Style LoRAs are "limited by subject variety, not image count" | [rkrra: Krea 2 character LoRAs][rkrra] (read in full) |
| Same config, not compared | adamw8bit **2e-4**, **`content`** bias, **EMA 0.99**, caption dropout 0.05, qfloat8. In the config only: the page never tests them against anything | [rkrra] |
| Rank, rate (other guides) | rank 16 / 16, AdamW8bit about 1e-4; 3,000 steps, or 20–30 epochs | search snippets of [imagelora][imagelora], [aiflux][aiflux], [earngenix][earngenix]; **not read in full** |
| Base | Train on Raw. LoRAs carry over to Turbo, which samples at CFG 1 | [rkrra] |

| By type | Character | Style | Concept | Source |
|---|---|---|---|---|
| Rank, steps | 32 / 32, 2,000 (measured) | no source (rank 32 didn't rescue a style short on subject variety) | no source | [rkrra] |
| Rate | 2e-4 (rkrra, untested); about 1e-4 (other guides) | no source | no source | [rkrra], blog snippets |
| Timestep bias | `content` in rkrra's config, untested | no source | no source | [rkrra] |

**Proposed preset values**

```jsonc
// character
{ "steps": 2000, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "linear",
  "timestepBias": null /* balanced; rkrra used content */, "ema": null,
  "noiseOffset": null, "minSnrGamma": null }
// style: the character values; only the concept's bias (style) differs
// concept: the character values; only the concept's bias (content) differs
```

Steps drop from 3,000 to rkrra's measured 2,000. The rate stays at 1e-4, not rkrra's 2e-4: their 2e-4, the
`content` bias and EMA are never compared with anything, and our 20–40 images are fewer than their 40–80.
To follow rkrra all the way, set lr 2e-4, `ema: true`, `emaDecay: 0.99`. 1024 and the low tier's 512 are both
sizes Krea 2 was pretrained at. Never use 768.

**Evidence:** fair. One careful, measured character pipeline, OneTrainer's preset, and blog snippets. Style and
concept are inferred.

## MOSS-Image (the preset trains SFT)

| Setting | Value | Source |
|---|---|---|
| ai-toolkit UI | `shift` timestep type, convrot8 transformer and TE, CFG 3 with block 22 skipped on the negative, LoRA kept off `layers.22.` | ai-toolkit `ui.tsx` (`moss_image`) |
| kohya sd-scripts | AdamW8bit 1e-4 at dim 16 / **alpha 1** (≈6e-6), 10 epochs; truncated logit-normal (mean −1.09, std 0.95) reproduces pretraining, and `shift` with flow shift 3.0 is "a simpler setting with a similar distribution"; exclude block 22 | [kohya: MOSS-Image LoRA][kohya-moss] |
| SimpleTuner | rank 32 BF16 LoRA, 1e-4, 4,000 steps at a 512-scale area, REPA on; samples at 50 steps, CFG 3 | [SimpleTuner: MOSS-Image][st-moss] |
| Unsloth | 1e-4, rank 32, 768, 500 steps by default; their own run 2e-4, 200 steps, 16 images | [Unsloth: fine-tune MOSS-Image][unsloth-moss] (search snippet) |
| DiffSynth-Studio | rank 32, 1e-4, 5 epochs, DiT only | via [artrealmai][artrealm] (search snippet) |
| Base vs SFT | OpenMOSS reportedly advises training on **Base** and generating with SFT | via [Fizgig docs][fizgig] (search snippet, **unverified**) |
| OneTrainer | **no MOSS-Image preset** | OneTrainer `training_presets/` |

| By type | Character | Style | Concept | Source |
|---|---|---|---|---|
| Anything | no source tunes MOSS-Image per type | Unsloth's own run was a style (16 neon line-art images, 2e-4, 200 steps; snippet) | no source | [unsloth-moss] |

**Proposed preset values**

```jsonc
// character
{ "steps": 2000, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 1024,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "shift",
  "timestepBias": null /* balanced */, "noiseOffset": null, "minSnrGamma": null, "ema": null }
// style: the character values; only the concept's bias (style) differs
// concept: the character values; only the concept's bias (content) differs
```

Steps drop from 3,000 to 2,000, the middle of the sources (200–4,000). `shift` already leans toward high noise
the way pretraining did, so the `content` bias stacks on top of it for concept LoRAs. Watch for loss of fine
detail there.

**Evidence:** thin. Every source agrees on rank 32 and 1e-4, but they're trainer defaults, not tested
recipes. Nothing per type. Whether to train on Base is still open.

## Wan 2.2 14B (text to video, trained on single images)

| Setting | Value | Source |
|---|---|---|
| ai-toolkit example | both experts, `switch_boundary_every: 10`, rank 32 / 32, adamw8bit 1e-4, weight decay 1e-4, `linear`, 2,000 steps, buckets 512/768/1024, `num_frames: 1`, uint4 with the accuracy recovery adapter, TE qfloat8, CFG 3.5, 25 steps | ai-toolkit `config/examples/train_lora_wan22_14b_24gb.yaml`, `ui.tsx` (`wan22_14b:t2v`) |
| How the experts split | high noise: timesteps 1000–875; low noise: 875–0 (`boundary_ratio_t2v = 0.875`). Each step trains one, switching every 10 steps, so each expert gets about half the steps | ai-toolkit `wan22/wan22_14b_model.py`, `BaseSDTrainProcess.py` |
| AI_Characters (musubi) | each expert trained separately on the same set: rank 16 / 16, AdamW 3e-4, weight decay 0.1, polynomial (power 8) down to 5e-5 of the rate, flow shift 1.0, no gradient clipping, **100 epochs per expert**; dim and alpha cut from 32 to 16 "work better" | [AI_Characters: Wan 2.2 workflow][aichar] |
| musubi discussion | rank 16 / 16 is usually enough; Wan is large enough that more rank adds little | [musubi-tuner #455][musubi455] (search snippet) |
| Blog | rank 16 for identity, 32 for style; 5e-5 identity, 7e-5–1e-4 style; cosine with 5% warmup | [wavespeed][wavespeed] (weak: generic SEO post) |
| Civitai trainer | 1e-4 by default (2e-4 for video), adamw8bit, constant, alpha 32, 512, 2,000 steps; **a video recipe** | [Civitai Wan recipe][civ-wan] |
| OneTrainer | **no Wan preset** | OneTrainer `training_presets/` |

| By type | Character | Style | Concept | Source |
|---|---|---|---|---|
| Rank | 16 (musubi discussion; wavespeed: "identity") | 32 (wavespeed, weak); AI_Characters' style LoRA used 16 | no source | [musubi455], [wavespeed], [aichar] |
| Rate | 5e-5 (wavespeed, weak) | 7e-5–1e-4 (wavespeed, weak); 3e-4 with heavy decay (AI_Characters) | no source | [wavespeed], [aichar] |
| Experts | both | both (AI_Characters) | high-noise holds layout and motion; no LoRA-type test found | ai-toolkit `wan22_14b_model.py` |

AI_Characters' polynomial power 8 averages about 1/9 of its peak, so roughly 3.3e-5 over 100 epochs per
expert. Assuming batch 1 (the command doesn't set it, and the dataset config isn't shown), 30 images make about
3,000 steps per expert. ai-toolkit's 2,000 steps at 1e-4 gives each expert
about 1,000 steps. Rate × steps per expert comes out about the same (≈0.1), so the two recipes agree more
than they look.

**Proposed preset values**

```jsonc
// character
{ "steps": 3000, "rank": 16, "alpha": 16, "lr": 0.0001, "batchSize": 1, "resolution": 768,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "linear",
  "timestepBias": null /* balanced */, "noiseOffset": null /* raises on 5-D latents */,
  "minSnrGamma": null, "ema": null }
// style
{ "steps": 3000, "rank": 32, "alpha": 32, "lr": 0.0001, "batchSize": 1, "resolution": 768,
  "optimizer": "adamw8bit", "lrScheduler": "constant", "timestepType": "linear",
  "timestepBias": null /* style */, "noiseOffset": null }
// concept: the character values; only the concept's bias (content) differs
```

Rank 16 for character is the musubi advice; style's 32 rests on a weak blog only, so 16 is a fair choice
there too. 3,000 steps gives each expert about 1,500. With both experts on, the bias works inside each expert's window
(`content` leans to the top of 875–0 and of 1000–875), so it doesn't fight the boundary. Poses and actions
mostly live in the high-noise expert. Training only that one (`train_low_noise: false`) is a config change,
not a `JobSettings` field.

**Evidence:** fair for character and style, none for concept. There's a lot of Wan LoRA data, but most of it
is video, musubi or 2.1. Single-image LoRAs on 2.2 come down to ai-toolkit's example and one well-known musubi
workflow.

## Local OneTrainer presets and the owner's own Krea 2 run

Read 2026-11-28 from the owner's OneTrainer install (`training_presets/`). OneTrainer's preset files hold only what
differs from its defaults (rank 16, alpha 1.0, AdamW, constant rate with 200 warmup steps, weight decay 0.01,
gradient clipping 1, 100 epochs).

| Preset | Rate (≈ at alpha = rank) | Batch | Size | Timesteps | Layers |
|---|---|---|---|---|---|
| SD 1.5 LoRA | 3e-4 (≈1.9e-5) | 4 | 512 | n/a | attention, MLP |
| SDXL 1.0 LoRA | 3e-4 (≈1.9e-5) | 4 | 1024 | n/a | attention, MLP; no text encoder |
| Z-Image LoRA 8 / 16 GB | 3e-4 (≈1.9e-5) | 2 | 512 | logit-normal | attention, feed-forward, refiner skipped; FP8 |
| Flux 2 LoRA 8 / 16 GB | 3e-5 (≈1.9e-6) | 2 | 512 | logit-normal, dynamic shift | transformer blocks; int8 W8A8; **Klein 9B**, not our 4B |
| Chroma LoRA 16 / 24 GB | 3e-4 (≈1.9e-5) | 2 | 512 | inverted parabola, weight 7.7 | attention, ff, proj_mlp; Chroma1-HD |
| Krea 2 LoRA 16 / 24 GB | 3e-4 (≈1.9e-5) | 2 | 512 | logit-normal | attention, ff; int8 W8A8 |

They match the GitHub copies cited above. **The owner's own Krea 2 LoRA config** (`#.json`, a run on
Krea-2-Raw) is the one new data point: AdamW (not 8-bit) at **2e-4, rank 16 / alpha 1 (≈1.25e-5 at alpha =
rank)**, constant with 200 warmup steps, weight decay 0.01, gradient clipping 1, batch 2, **30 epochs at 512**,
logit-normal timesteps (ai-toolkit `sigmoid`), attention and feed-forward only, int8 W8A8, EMA off. Its rate
works out about 8× gentler than the Krea 2 preset's 1e-4 at 32 / 32, and its 512 is the size rkrra found to cost
likeness. Not applied to the preset: it's one run, and whether it beat anything isn't recorded.

## Findings to pass on (not changed here)

1. **`minSnrGamma` on a flow-match model** would reach `get_all_snr`, which needs `alphas_cumprod`. Expect an
   error. The job form could hide or refuse the setting outside SD 1.5 and SDXL.
2. **`noiseOffset` on Wan 2.2** raises in `apply_noise_offset` (5-D latents). The same guard applies.
3. **Chroma's EMA:** ai-toolkit's own Chroma example turns EMA on (0.99); the preset leaves it off.
4. **MOSS-Image Base vs SFT:** reportedly OpenMOSS advises training on Base (unverified); the preset trains SFT.
5. **NoobAI v-pred** needs `model.is_v_pred` (ai-toolkit `config_modules.py`), which the SDXL preset never sets.
6. **One resolution per dataset:** ai-toolkit's examples, BFL and rkrra train on several buckets. For Krea 2,
   avoid 768.
7. **The preset files:** `presets/training/models/*.json` already have the per-type `concepts` block
   (`character`, `style`, `concept`, empty), and `concepts.json` gives `concept` the `content` bias. The
   proposals leave `timestepBias` null so the concept's bias applies.

## Sources

ai-toolkit (read at the pin, `runtime/trainers/ai-toolkit/0.13.43-73c84b0/`, upstream
[github.com/ostris/ai-toolkit](https://github.com/ostris/ai-toolkit)):
`config/examples/train_lora_wan22_14b_24gb.yaml`, `config/examples/train_lora_chroma_24gb.yaml`,
`extensions_built_in/diffusion_models/ui.tsx` (per-model UI defaults), `ui/src/app/jobs/new/jobConfig.ts`,
`ui/src/app/jobs/new/SimpleJob.tsx`, `toolkit/config_modules.py`, `toolkit/train_tools.py`,
`toolkit/samplers/custom_flowmatch_sampler.py`, `jobs/process/BaseSDTrainProcess.py`,
`extensions_built_in/sd_trainer/SDTrainer.py`, `extensions_built_in/diffusion_models/wan22/wan22_14b_model.py`.

OneTrainer (commit d70b2e0, 2026-11-28; links pinned to it): defaults in
[`modules/util/config/TrainConfig.py`](https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/modules/util/config/TrainConfig.py)
(ADAMW, constant, warmup 200, 100 epochs, rank 16, alpha 1.0, EMA off, offset noise 0, uniform timesteps),
[`ModelSetupNoiseMixin.py`](https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/modules/modelSetup/mixin/ModelSetupNoiseMixin.py),
and [the LoRA wiki page](https://github.com/Nerogar/OneTrainer/wiki/LoRA) (alpha ÷ rank multiplies the rate).

[ot-sd15]: https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/training_presets/SD1.5/%23sd%201.5%20LoRA.json
[ot-sdxl]: https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/training_presets/SDXL/%23sdxl%201.0%20LoRA.json
[ot-zimage]: https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/training_presets/Z-Image/%23z-image%20LoRA%2016GB.json
[ot-flux2]: https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/training_presets/Flux%202/%23flux2%20LoRA%2016GB.json
[ot-chroma]: https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/training_presets/Chroma/%23chroma%20LoRA%2024GB.json
[ot-krea2]: https://github.com/Nerogar/OneTrainer/blob/d70b2e02372a811ff31e3fbeaf5b49e86e7f2917/training_presets/Krea%202/%23krea2%20LoRA%2024GB.json
[ot-train]: https://github.com/Nerogar/OneTrainer/wiki/Training
[ot-chroma-wiki]: https://github.com/Nerogar/OneTrainer/wiki/Chroma
[holo]: https://github.com/hollowstrawberry/kohya-colab/blob/main/Lora_Trainer.ipynb
[holo-xl]: https://github.com/hollowstrawberry/kohya-colab/blob/main/Lora_Trainer_XL.ipynb
[kohya-adv]: https://github.com/kohya-ss/sd-scripts/blob/main/docs/train_network_advanced.md
[kohya-moss]: https://github.com/kohya-ss/sd-scripts/blob/main/docs/moss_image_train_network.md
[st-moss]: https://github.com/bghira/SimpleTuner/blob/main/documentation/quickstart/MOSS_IMAGE.md
[civ-sd]: https://developer.civitai.com/orchestration/recipes/training-sdxl-sd1
[civ-klein]: https://developer.civitai.com/orchestration/recipes/training-flux2-klein
[civ-other]: https://developer.civitai.com/orchestration/recipes/training-other-image
[civ-wan]: https://developer.civitai.com/orchestration/recipes/training-wan
[illu-disc]: https://civarchive.com/articles/9148/illustrious-lora-training-discussion
[illu-guide]: https://civarchive.com/models/850658/illustrious-lora-training-guide
[bfl]: https://docs.bfl.ai/flux_2/flux2_klein_training
[bfl-ex]: https://docs.bfl.ml/flux_2/flux2_klein_training_example
[hf-klein]: https://huggingface.co/blog/black-forest-labs/flux-2-klein-lora
[rc-zimage]: https://www.runcomfy.com/trainer/ai-toolkit/z-image-base-lora-training
[rentry-z]: https://rentry.co/zimage-base
[tf-civ]: https://civitai.com/articles/25701/character-training-settings-and-tips-sdxl-chroma-flux-zit-zim
[rkrra]: https://rkrra.com/guides/krea-2-lora-training/
[imagelora]: https://imagelora.dev/guides/how-to-train-krea-2-lora
[aiflux]: https://app.aiflux.dev/blog/how-to-train-krea-2-lora
[earngenix]: https://www.earngenix.com/tutorials/train-krea-2-lora-ai-toolkit
[unsloth-moss]: https://unsloth.ai/docs/models/moss-image/fine-tune-moss-image
[artrealm]: https://artrealmai.com/article/moss-image-diffsynth-lora-training-entropack-turbo
[fizgig]: https://github.com/shootthesound/Fizgig/blob/master/docs/MOSS_IMAGE.md
[aichar]: https://civarchive.com/articles/17740/my-wan2-2-lora-training-workflow-tldr
[musubi455]: https://github.com/kohya-ss/musubi-tuner/discussions/455
[wavespeed]: https://wavespeed.ai/blog/posts/blog-wan-2-2-lora-training-settings
