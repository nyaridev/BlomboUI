import { describe, expect, it } from "vitest";
import { generationRoles } from "./models.ts";

describe("generationRoles", () => {
  it("puts the model and each set value under its role", () => {
    expect(
      generationRoles({
        kind: "checkpoints",
        folder: "sdxl",
        file: "juggernaut.safetensors",
        generation: { positive: " masterpiece ", negative: "", steps: 30, cfg: 5, width: 832 },
      }),
    ).toEqual({
      "model.checkpoint": "sdxl/juggernaut.safetensors",
      "prompt.positive": "masterpiece",
      "sampler.steps": 30,
      "sampler.cfg": 5,
      "latent.width": 832,
    });
  });

  it("names a diffusion model as the workflow's UNET", () => {
    expect(
      generationRoles({
        kind: "diffusion_models",
        folder: "",
        file: "flux.gguf",
        generation: null,
      }),
    ).toEqual({ "model.unet": "flux.gguf" });
  });
});
