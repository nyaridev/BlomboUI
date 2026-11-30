import { describe, expect, it } from "vitest";
import { explorerArgs } from "./system.ts";

describe("explorerArgs", () => {
  it("quotes the path itself, so spaces and commas reach Explorer whole", () => {
    expect(explorerArgs("A:\\models\\Krea 2\\a, b v7.safetensors", true)).toEqual([
      '/select,"A:\\models\\Krea 2\\a, b v7.safetensors"',
    ]);
    expect(explorerArgs("A:\\models\\a,b")).toEqual(['"A:\\models\\a,b"']);
  });

  it("gives Explorer backslashes and no trailing one, except a drive's", () => {
    expect(explorerArgs("A:/models/Krea 2/")).toEqual(['"A:\\models\\Krea 2"']);
    expect(explorerArgs("A:\\")).toEqual(['"A:\\"']);
  });
});
