# MiniMax H3 character swap, Quality mode (ADR-0021 → Update 2026-11-22): keep the source video
# everywhere outside the tracked person, so sampling only redraws that person. Core ComfyUI has
# no node that puts a noise mask on H3's nested video + audio latent; this is that one step.
# ComfyUI's own modules are imported when the node runs, so a ComfyUI without MiniMax H3 still
# loads the bridge (Edit in ComfyUI keeps working there).

SPANS = (1, 4, 4, 4, 4)  # pixel frames per H3 latent frame (comfy/ldm/minimax/model.py)


def fit_frames(x, n):
    """Pad with the last frame or cut, so there are exactly n frames."""
    import torch

    if x.shape[0] < n:
        x = torch.cat([x, x[-1:].repeat(n - x.shape[0], *([1] * (x.ndim - 1)))])
    return x[:n]


def fill_empty(mask):
    """Frames where tracking found nobody take the nearest frame that has the person."""
    import torch

    found = [i for i in range(mask.shape[0]) if mask[i].amax() > 0]
    if not found:
        raise ValueError(
            "No person was found in the video to swap. Pick Fast, or use a part of the video "
            "where the person is clearly visible."
        )
    out = mask.clone()
    for i in range(mask.shape[0]):
        if i not in found:
            out[i] = mask[min(found, key=lambda f: abs(f - i))]
    return out


class BlomboH3KeepSource:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "latent": ("LATENT", {"tooltip": "The MiniMax H3 latent to sample (from Reference to Video)."}),
                "vae": ("VAE", {"tooltip": "The H3 video VAE, to encode the source frames."}),
                "images": ("IMAGE", {"tooltip": "The source video's frames (any size; resized to the latent's)."}),
                "mask": ("MASK", {"tooltip": "Where to redraw: the tracked person, one mask per frame."}),
                "grow": ("INT", {"default": 64, "min": 0, "max": 256, "tooltip": "Pixels added around the mask."}),
            }
        }

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "apply"
    CATEGORY = "blombo"
    DESCRIPTION = "Keeps the source video outside the mask: the H3 latent starts from the source and only the masked part is sampled."

    def apply(self, latent, vae, images, mask, grow):
        import torch
        import torch.nn.functional as F
        import comfy.utils
        from comfy.nested_tensor import NestedTensor

        samples = latent["samples"]
        if not getattr(samples, "is_nested", False) or len(samples.tensors) != 2:
            raise ValueError("Keep source needs a MiniMax H3 video + audio latent.")
        video, audio = samples.tensors
        _, _, t, h, w = video.shape
        spans = [SPANS[i % 5] for i in range(t)]
        frames, height, width = sum(spans), h * 16, w * 16

        pixels = fit_frames(images, frames).movedim(-1, 1)
        pixels = comfy.utils.common_upscale(pixels, width, height, "bilinear", "center").movedim(1, -1)
        source = vae.encode(pixels[:, :, :, :3])
        if tuple(source.shape) != tuple(video.shape):
            raise ValueError(f"The source frames encode to {tuple(source.shape)}, not {tuple(video.shape)}.")

        m = fill_empty(fit_frames(mask.float(), frames))[:, None]
        m = comfy.utils.common_upscale(m, width, height, "bilinear", "center")[:, 0].clamp(0, 1)
        if grow:
            m = F.max_pool2d(m[:, None], grow * 2 + 1, 1, grow)[:, 0]
        # One mask per latent frame (the union of its pixel frames), per 32 px cell of the DiT.
        rows, start = [], 0
        for span in spans:
            rows.append(m[start:start + span].amax(dim=0))
            start += span
        cells = F.max_pool2d(torch.stack(rows)[:, None], 32, 32)[:, 0]
        noise_mask = cells.repeat_interleave(2, -2).repeat_interleave(2, -1)[None, None].to(video.device)
        return ({
            **latent,
            "samples": NestedTensor([source.to(video.device, video.dtype), audio]),
            "noise_mask": NestedTensor([noise_mask, torch.ones_like(audio)]),
        },)
