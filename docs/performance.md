# Performance

Measured in the final pass (2026-10-20) on the owner's Windows 11 machine, Node 25.5, a throwaway
`--data` / `--runtime` folder, no ComfyUI running. Re-run the server side with:

```bash
node --expose-gc tools/bench-gallery.ts --images 20000
```

It makes 20,000 small ComfyUI-style PNGs (64–108 px, each with an API prompt graph in a `tEXt`
chunk, spread over 60 days of folders) in `runtime/bench-gallery/`, opens a fresh profile on them
and measures through the real routes in-process. `--keep` leaves the folder so a dev instance can
open the same gallery (`node src/server/main.ts --dev --port 4391 --data runtime/bench-gallery/data
--runtime runtime/bench-gallery/runtime`). The tool only clears a folder it made itself.

## Gallery, 20,000 images (server)

| | Before the final pass | Now |
|---|---|---|
| First index | 16.5 s (1,213 files/s) | **5.2 s (3,864 files/s)** |
| Resync, nothing changed | 842 ms | **203 ms** |
| Event loop delay while indexing (p99 / max) | 18 / 72 ms | 22 / 62 ms |
| Other requests while indexing (p95 / max) | 0.3 / 0.8 ms | 0.3 / 0.6 ms |
| First page (300, newest) | 1.5 ms | 2.3 ms |
| Deep page (offset 19,000) | 16 ms | 20 ms |
| Sort by name | 28 ms | **1.8 ms** |
| Search, one word (FTS5 trigram, 1,278 hits) | 9.4 ms | 11 ms |
| Search, two words (1,311 hits) | 8.2 ms | 9.7 ms |
| Search, rare words (37 hits) | 2.1 ms | 2.6 ms |
| Search, 2-letter term (LIKE fallback) | 17 ms | 19 ms |
| Model filter (3,330 hits) | — | 16 ms |
| Overview / facets | 1.3 / 0.6 ms | 1.4 / 0.8 ms |
| Thumbnails, cold: 120 at 12 in parallel | 219 ms (20 ms each) | 204 ms (19 ms each) |
| Thumbnails, cached | 47 ms (4.2 ms each) | 48 ms (4.2 ms each) |
| Server RSS after indexing | 260 MB | 266 MB (heap 26 MB after GC) |
| Profile database | 39 MB | 40 MB |

Medians of 15 requests (p95 within a few ms). What changed: the indexer stats files and reads their
headers a batch of 100 at a time in parallel (it was waiting on one file at a time and spent 54% of
the time idle) and reuses prepared statements; migration 5 adds an index for sorting by name.

## Gallery, 20,000 images (browser)

Dev build, in-app browser, 1440×900, 1,500 scripted scroll steps of 900 px (487,000 px, about 19,000
images loaded through infinite pages):

- No long tasks (over 50 ms) on the main thread; a scroll step's work: median 5 ms, p95 17 ms, max 39 ms.
- At most 1,410 DOM nodes and 80 `<img>` elements at once (virtual rows).
- JS heap 65 MB at the end.

Typing in the gallery search no longer re-renders the grid (it's memoized), and prompt keystrokes no
longer re-render the Shell, Generate and the gallery.

Frame timing couldn't be measured: the browser pane was hidden, which throttles animation frames.

## Startup bundle

Production build (`vite build`), JavaScript the first screen (the profile screen) loads:

| | Before | Now |
|---|---|---|
| Files | 17 | 5 |
| Size | 1,451 kB (459 kB gzip) | **754 KiB (236 KiB gzip)** |
| CSS | 86 kB (15 kB gzip) | 84 KiB (14 KiB gzip) |

The app Shell (Generate, Gallery, the CodeMirror prompt editor, 144 KiB plus CodeMirror's 336 KiB
chunk) is its own chunk, preloaded when the profile screen is idle, so opening a profile doesn't wait
for it. Total JavaScript: 1.8 MB, mostly lazy views (Wildcards with the YAML editor, Settings,
Models, the Design Lab).

dnd-kit is gone (2026-11): dragging into order is `lib/sortable.ts`, a few kB. Customize mode
and its sortable wrappers are gone too (2026-11-20, ADR-0005 → Update).

## Attention backends (video)

Settings → ComfyUI → Speed picks how a managed ComfyUI computes attention (`profile.launch`, ADR-0021).
Measured 2026-11-06 on an RTX 5080 (16 GB), ComfyUI 0.44.0, torch 2.11 + cu128: Wan 2.2 14B image to
video, 640 × 640, 49 frames, 4 steps (2 + 2), the Dev profile. Each backend got a warm-up run first
(models loaded), then the measured run with the same seed for all three.

| Backend | Flag | Sampling (both passes) | Whole run |
|---|---|---|---|
| PyTorch (default) | none | 42.2 s | 47.3 s |
| Comfy Kitchen | `--use-ck-attention` | 35.2 s (−17%) | 40.8 s |
| SageAttention 2 | `--use-sage-attention` | 34.3 s (−19%) | 39.4 s |

The videos look alike in quality (SSIM to the default run: 0.91 Kitchen, 0.94 Sage); the motion
takes a slightly different path, since the backends round differently. FlashAttention isn't
installed in the slot, so it wasn't measured.

To repeat it: switch the backend in Settings → ComfyUI (it restarts ComfyUI), run the same
workflow twice with a fixed seed, and compare the second run's segment times under the image.

## LoRA training, Krea 2 (OneTrainer)

Measured 2026-12-01 through BlomboUI (the Dev profile, Start in the Training tab) on an RTX 5080
(16 GB), 93.6 GB RAM, OneTrainer 4d239422 (ADR-0024): Krea 2 from `krea/Krea-2-Raw`, LoRA rank 16
alpha 1, batch 2, 512 px, `jenna_ortega_wednesday` (35 images) at 200 samples an epoch. The 16 GB
tier is OneTrainer's `#krea2 LoRA 16GB.json`: transformer `INT_W8A8` with 30% offloaded, text
encoder `FLOAT_8`, compile on, CUDNN attention. The owner's recipe is that preset with its own
epochs, samples and weight decay, so the 16 GB preset and the recipe train at the same speed.
Step times come from the TensorBoard events' wall times (`loss/train_step`), VRAM and memory from
`nvidia-smi` and Windows' GPU counters once a second.

| Run | Seconds a step (settled) | Start → first step | VRAM in use / peak | Save | Sample | Whole run |
|---|---|---|---|---|---|---|
| ai-toolkit 0.13.43, Under 24 GB tier (ADR-0023) | 5.65; 5.07 with cached captions; 3.75 at best | | | | | |
| The owner's own OneTrainer install (same recipe) | about 1.5, saves included (99 steps every 147 s) | | | | | |
| **BlomboUI, 16 GB tier / recipe, 10 epochs** | **1.04** median; 1.26 on average with saves and one sample | 117 s: 57 s starting and loading the model, 19 s caching, 30 s compiling the first step | 14.9 / 15.8 GB | 15–18 s an epoch | 62 s (one 1024 × 1024 picture, 28 steps) | **23.3 min** for 982 steps |
| BlomboUI, same, 2 epochs of 120 samples, other apps open (Roblox Studio and a WebView app used about half the GPU's 3D time, sampled just after this run) | 1.73 median | 120 s | 15.1 / 15.8 GB | 18 s | | |
| BlomboUI, 24 GB tier (no offload) on this 16 GB card | Doesn't fit: 14.9 GB, then a CUDA error at the first step and an NVIDIA driver reset. Start now refuses a tier bigger than the GPU | | | | | |

VRAM includes about 1.2 GB the desktop used before the run, so the 16 GB tier leaves under 1 GB
of headroom on this card. The trainer holds about 13.4 GB dedicated and 5.1 GB shared GPU memory
(the 2-epoch run's Windows counters; the 10-epoch run's per-process columns didn't log): the shared
part is OneTrainer's layer offloading, which keeps the offloaded 30% of the transformer in pinned
CPU memory (`LayerOffloadConductor`), at full speed. Its committed memory is about 46 GB from
loading on and stays flat (Task Manager's Memory column shows the working set, about 26 GB).
Sample now doesn't slow training: the steps after it ran at 1.015 s against 1.026 s before.

Once, before a reboot, the same run slowed to 15–56 s a step, a freshly started process too.
Measured then: the trainer got less dedicated VRAM (12.7 GB instead of 13.4–14.1) while its shared
GPU memory grew (5.2 → 6.1 GB); the GPU's 3D engine was 83% busy at 86–92 W and its copy engine
idle; RAM paging was near zero. That is VRAM overcommitted and Windows moving GPU memory to system
memory, so kernels read it over PCIe. The other processes on the NVIDIA adapter then reported
38,086 MiB (`dwm`) and 9,691 MiB (Discord) of dedicated GPU memory, about 48 GB on a 16 GB card,
and 45 GB of RAM was in use with no trainer running. After a reboot `dwm` held 533 MiB, Discord
nothing, RAM 16–22 GB, and the run never slowed. So the trainer was squeezed out by the desktop's
grown GPU allocations; what made `dwm` and Discord grow wasn't found. If training is suddenly many
times slower, look at those two in Task Manager's GPU memory columns; a reboot cleared it.

To repeat: make a Krea 2 job on the 16 GB tier with `jenna_ortega_wednesday` at 200 samples, Start,
and read the step times from `output/tensorboard/*` (skip the first 20 steps: torch.compile).
