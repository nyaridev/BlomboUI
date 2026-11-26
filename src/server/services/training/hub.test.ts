import { describe, expect, it } from "vitest";
import { ProfileSecrets } from "../../../shared/profile.ts";
import type { ProfileService } from "../profiles.ts";
import { TrainingHub } from "./hub.ts";

const KEY = "hf_good_key_1234";
const ORIGIN = "https://hf.test";

/**
 * Answers as huggingface.co did on 2026-11-26: whoami refuses an unknown key with a 401, and
 * auth-check takes an unknown key as none (an open repo 200, a gated one 401 GatedRepo, a
 * missing one 401 without a code). With a good key, a gated repo whose terms weren't accepted
 * is 403 GatedRepo and a missing one 404 RepoNotFound (huggingface_hub 1.23's reading).
 */
const sent: Array<{ url: string; auth: string | null }> = [];
let down = false;
const fakeFetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(input);
  const auth = new Headers(init?.headers).get("authorization");
  sent.push({ url: url.href, auth });
  if (down) throw new TypeError("fetch failed");
  const good = auth === `Bearer ${KEY}`;
  if (url.pathname === "/api/whoami-v2")
    return good
      ? Response.json({ name: "nari", type: "user" })
      : new Response(null, { status: 401 });
  const repo = /^\/api\/models\/(.+)\/auth-check$/.exec(url.pathname)?.[1];
  if (repo === "org/open") return new Response(null, { status: 200 });
  if (repo === "org/busy") return new Response(null, { status: 503 });
  if (repo === "org/gated")
    return new Response(null, {
      status: good ? 403 : 401,
      headers: { "x-error-code": "GatedRepo" },
    });
  return good
    ? new Response(null, { status: 404, headers: { "x-error-code": "RepoNotFound" } })
    : new Response(null, { status: 401 });
}) as typeof fetch;

function makeHub() {
  let saved = ProfileSecrets.parse({});
  const profiles = {
    active: "p",
    secrets: async () => saved,
    updateSecrets: async (_id: string, patch: { huggingface?: object }) => {
      saved = ProfileSecrets.parse({
        ...saved,
        huggingface: { ...saved.huggingface, ...patch.huggingface },
      });
      return saved;
    },
  } as unknown as ProfileService;
  return { hub: new TrainingHub({ profiles, api: ORIGIN, fetch: fakeFetch }), saved: () => saved };
}

describe("Hugging Face for training", () => {
  it("reads an older secrets.json that has only a Civitai key", () => {
    const old = ProfileSecrets.parse({ version: 1, civitai: { key: "civ" } });
    expect(old.civitai.key).toBe("civ");
    expect(old.huggingface).toEqual({ key: null, username: null, checkedAt: null });
  });

  it("saves a key Hugging Face accepts, answers only its last four characters, and refuses a bad one", async () => {
    const { hub, saved } = makeHub();
    await expect(hub.setKey("hf_wrong_key_9999", true)).rejects.toThrow(/didn't accept that key/);
    expect(saved().huggingface.key).toBeNull();

    const account = await hub.setKey(KEY, true);
    expect(account).toMatchObject({ keySet: true, keyHint: "1234", username: "nari" });
    expect(JSON.stringify(account)).not.toContain(KEY);
    expect(await hub.token("p")).toBe(KEY);
    expect(sent.at(-1)).toEqual({ url: `${ORIGIN}/api/whoami-v2`, auth: `Bearer ${KEY}` });

    expect(await hub.removeKey()).toMatchObject({ keySet: false, keyHint: null, username: null });
    expect(await hub.token("p")).toBeNull();
  });

  it("says what to do when the key can't read a repo, and lets a start go on when Hugging Face is out of reach", async () => {
    const { hub } = makeHub();
    // No key: a gated repo asks for one, a missing one may need one.
    await expect(hub.checkAccess("org/gated", "p")).rejects.toThrow(
      `org/gated is gated: it needs your Hugging Face key (Settings → Training), from an account that accepted its terms at ${ORIGIN}/org/gated.`,
    );
    await expect(hub.checkAccess("org/nothing", "p")).rejects.toThrow(/or it needs your key/);
    await expect(hub.checkAccess("org/open", "p")).resolves.toBeUndefined();

    await hub.setKey(KEY, false);
    await expect(hub.checkAccess("org/gated", "p")).rejects.toThrow(
      `org/gated is gated: accept its terms at ${ORIGIN}/org/gated with the account your key belongs to`,
    );
    await expect(hub.checkAccess("org/nothing", "p")).rejects.toThrow(/your key can't read it/);
    await expect(hub.checkAccess("org/busy", "p")).resolves.toBeUndefined();
    down = true;
    await expect(hub.checkAccess("org/gated", "p")).resolves.toBeUndefined();
    down = false;

    // A revoked key counts as none: the open repo still starts, the gated one says to check it.
    await hub.setKey("hf_stale_key_0000", false);
    await expect(hub.checkAccess("org/open", "p")).resolves.toBeUndefined();
    await expect(hub.checkAccess("org/gated", "p")).rejects.toThrow(/check the key in Settings/);
  });
});
