import { describe, expect, it } from "vitest";
import { sniffImage, sniffVideo } from "./remote.ts";

const bytes = (...b: number[]) => new Uint8Array([...b, ...new Array(16).fill(0)]);
const ftyp = (brand: string) =>
  bytes(0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, ...[...brand].map((c) => c.charCodeAt(0)));

describe("sniffVideo", () => {
  it("knows MP4 and WebM, and leaves images (AVIF is ftyp too) to sniffImage", () => {
    expect(sniffVideo(ftyp("isom"))).toBe("video/mp4");
    expect(sniffVideo(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe("video/webm");
    expect(sniffVideo(ftyp("avif"))).toBeNull();
    expect(sniffImage(ftyp("avif"))).toBe("image/avif");
    expect(sniffVideo(bytes(0xff, 0xd8, 0xff))).toBeNull();
  });
});
