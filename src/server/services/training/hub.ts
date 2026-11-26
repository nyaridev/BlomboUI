/**
 * Hugging Face for training (ADR-0023 §5): the profile's key, checked with `whoami` and kept in
 * secrets.json, and whether that key can read a base model's repo, asked before a job starts.
 * ai-toolkit downloads the repo itself on the job's first start; the key reaches it only as
 * HF_TOKEN. Endpoints and error headers are the ones huggingface_hub 1.23 reads (`whoami`,
 * `auth_check`, `hf_raise_for_status`).
 */
import type { HuggingFaceAccount } from "../../../shared/training.ts";
import { HttpError } from "../../lib/http.ts";
import { fetchFollow } from "../../lib/remote.ts";
import type { ProfileService } from "../profiles.ts";

const TIMEOUT_MS = 15_000;
/** The 401 message for a key Hugging Face doesn't know (its other 401s hide a repo). */
const BAD_KEY = "Invalid credentials in Authorization header";

export interface HubOptions {
  profiles: ProfileService;
  /** The Hugging Face origin (the fake one in checks). */
  api?: string;
  fetch?: typeof fetch;
}

export class TrainingHub {
  private readonly opts: HubOptions;
  readonly origin: string;

  constructor(opts: HubOptions) {
    this.opts = opts;
    this.origin = new URL(opts.api ?? "https://huggingface.co").origin;
  }

  private active(): string {
    const id = this.opts.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return id;
  }

  /** The profile's key, or null. Server-side only: it goes to the trainer as HF_TOKEN. */
  async token(profileId: string): Promise<string | null> {
    return profileId ? (await this.opts.profiles.secrets(profileId)).huggingface.key : null;
  }

  async account(): Promise<HuggingFaceAccount> {
    const { huggingface: hf } = await this.opts.profiles.secrets(this.active());
    return {
      keySet: Boolean(hf.key),
      keyHint: hf.key ? hf.key.slice(-4) : null,
      username: hf.username,
      checkedAt: hf.checkedAt,
    };
  }

  async setKey(key: string, check: boolean): Promise<HuggingFaceAccount> {
    const profileId = this.active();
    const username = check ? await this.whoami(key) : null;
    await this.opts.profiles.updateSecrets(profileId, {
      huggingface: { key, username, checkedAt: check ? new Date().toISOString() : null },
    });
    return this.account();
  }

  async removeKey(): Promise<HuggingFaceAccount> {
    await this.opts.profiles.updateSecrets(this.active(), {
      huggingface: { key: null, username: null, checkedAt: null },
    });
    return this.account();
  }

  /**
   * Before a job on a Hugging Face repo starts: throws what to do when the profile's key can't
   * read it (gated, missing, a refused key). Hugging Face out of reach, or answering anything
   * else, lets the start go on: the trainer's cache may already hold the model.
   */
  async checkAccess(repo: string, profileId: string): Promise<void> {
    const key = await this.token(profileId);
    let res: Response;
    try {
      res = await this.get(`/api/models/${repo}/auth-check`, key);
    } catch {
      return;
    }
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return;
    const code = res.headers.get("x-error-code");
    if (res.status === 401 && res.headers.get("x-error-message") === BAD_KEY)
      throw new HttpError(
        400,
        "Hugging Face refused your key. Check it in Settings → Training.",
        "hf_bad_key",
      );
    if (code === "GatedRepo")
      throw new HttpError(
        400,
        `${repo} is gated: open ${this.origin}/${repo}, accept its terms with your Hugging Face account, then start again.`,
        "hf_gated",
      );
    // Hugging Face answers a repo it hides (gated or private, without a key) like a missing one.
    if (code === "RepoNotFound" || res.status === 401 || res.status === 404)
      throw new HttpError(
        400,
        key
          ? `${repo} isn't on Hugging Face, or your key can't read it.`
          : `${repo} isn't on Hugging Face, or it needs your key: add it in Settings → Training.`,
        "hf_no_repo",
      );
  }

  /** The user a key belongs to. */
  private async whoami(key: string): Promise<string | null> {
    const res = await this.get("/api/whoami-v2", key);
    if (res.status === 401) {
      await res.body?.cancel().catch(() => undefined);
      throw new HttpError(
        400,
        "Hugging Face didn't accept that key. Copy it again from huggingface.co → Settings → Access Tokens.",
        "hf_bad_key",
      );
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new HttpError(
        502,
        `Can't reach Hugging Face right now (it answered ${res.status}). Try again in a moment.`,
        "hf_down",
      );
    }
    const body = (await res.json().catch(() => null)) as { name?: unknown } | null;
    return typeof body?.name === "string" ? body.name : null;
  }

  private async get(pathname: string, key: string | null): Promise<Response> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await fetchFollow(`${this.origin}${pathname}`, {
        headers: { accept: "application/json" },
        auth: key ? { origin: this.origin, header: `Bearer ${key}` } : undefined,
        signal: timeout,
        fetch: this.opts.fetch,
      });
    } catch {
      throw new HttpError(
        502,
        timeout.aborted
          ? "Hugging Face took too long to answer. Try again in a moment."
          : "Can't reach Hugging Face. Check your internet connection, then try again.",
        "hf_down",
      );
    }
  }
}
