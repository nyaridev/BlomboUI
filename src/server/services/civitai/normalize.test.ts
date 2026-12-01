import { describe, expect, it } from "vitest";
import { fromBase64Url } from "../../../shared/civitai.ts";
import { card, description, image, type NormalizeContext } from "./normalize.ts";

const ctx: NormalizeContext = {
  allowed: () => true,
  site: "https://civitai.com",
  local: () => null,
};
const img = (name: string) => ({ url: `https://image.civitai.com/a/${name}.jpeg` });

describe("card", () => {
  const model = {
    id: 1,
    name: "Mixed",
    type: "LORA",
    modelVersions: [
      { id: 30, baseModel: "Anima", images: [img("anima")] },
      { id: 20, baseModel: "Illustrious", images: [img("ill")] },
      { id: 10, baseModel: "Illustrious", images: [img("old")] },
    ],
  };

  it("shows the newest version, or the newest on the filter's base models", () => {
    expect(card(model, ctx)).toMatchObject({ versionId: 30, baseModel: "Anima" });
    const ill = card(model, ctx, ["Illustrious"]);
    expect(ill).toMatchObject({ versionId: 20, baseModel: "Illustrious" });
    const thumb = new URL(ill.image?.thumb ?? "", "http://x").searchParams.get("u") ?? "";
    expect(fromBase64Url(thumb)).toContain("/ill.jpeg");
    expect(card(model, ctx, ["Pony"])).toMatchObject({ versionId: 30 });
  });
});

describe("image", () => {
  it("gives a video a file to play, and a picture none", () => {
    const u = (proxied: string | null | undefined) =>
      fromBase64Url(new URL(proxied ?? "", "http://x").searchParams.get("u") ?? "");
    const vid = image(
      { url: "https://image.civitai.com/a/k/original=true/v.mp4", type: "video" },
      ctx,
    );
    expect(vid?.play).toMatch(/^\/api\/civitai\/video\?u=/);
    expect(u(vid?.play)).toBe(
      "https://image.civitai.com/a/k/transcode=true,width=1280,optimized=true/v.mp4",
    );
    expect(u(vid?.full)).toMatch(/anim=false.*\.jpeg$/);
    expect(image(img("pic"), ctx)?.play).toBeNull();
  });
});

describe("description", () => {
  it("gives each image a small version to show first", () => {
    const [img] = description('<img src="https://image.civitai.com/a/b/pic.jpeg" alt="x">', ctx);
    expect(img?.t).toBe("img");
    const url = (u: string | undefined) =>
      fromBase64Url(new URL(u ?? "", "http://x").searchParams.get("u") ?? "");
    if (img?.t !== "img") return;
    expect(url(img.src)).toContain("width=1024");
    expect(url(img.small)).toContain("width=450");
  });
});
