/**
 * A dataset's duplicate check (ADR-0023 §6): pictures that are the same shot. The same file
 * twice; the same picture resized, re-saved, regraded, trimmed or edited in places (a new hairdo);
 * its mirror image; and a picture that's a part of another (a cut-out, a panel of a collage).
 * Another shot of the same scene isn't one, however alike. It runs when the dataset panel's Find
 * duplicates asks (services/training/datasets.ts keeps its progress).
 *
 * Every picture's distinctive points are matched with all the others' through one index
 * (keypoints.ts), so the work grows with the pictures, not with their pairs. Two pictures with
 * enough matches are lined up, and they're the same shot when, lined up, enough of their detail
 * agrees and enough of their matches fit (SAME_SHOT). Reading and matching run on worker threads
 * (duplicateworker.ts), several cores at once; judging, on the server's thread, gives the event
 * loop back every few milliseconds. Each picture's points are kept by path, size and time, and
 * each pair judged is remembered, so a second check reads, matches and judges only what's new.
 * Byte-for-byte copies are hashed only when two files are the same size.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import sharp from "sharp";
import type {
  DatasetDuplicate,
  DatasetDuplicates,
  DuplicatePhase,
} from "../../../shared/training.ts";
import type { Job, Lookup, Near, Sides } from "./duplicateworker.ts";
import { agreement, align, flipped, type Gray, inverse, type Points, SIDE } from "./keypoints.ts";

/** One picture, as the check keeps it. */
interface Picture extends Sides {
  gray: Gray;
}

interface Entry {
  /** Pairs are remembered by this, so a changed file starts its pairs over. */
  id: number;
  size: number;
  mtimeMs: number;
  picture: Picture | null;
  /** Looked up among the others in a check that finished: its pairs with them are judged. */
  matched: boolean;
  sha?: Promise<string>;
}

type Judged = (Omit<DatasetDuplicate, "a" | "b"> & { swap: boolean }) | null;

const ORDER: DatasetDuplicate["kind"][] = ["same-file", "same-picture", "mirrored", "crop"];
/** Worker threads at most, and pictures per worker started (one takes a moment to start). */
const WORKERS = Math.max(1, Math.min(8, os.availableParallelism() - 2));
const PER_WORKER = 4;
const WORKER = new URL("./duplicateworker.ts", import.meta.url);
/** How long one slice of judging may run before the event loop gets a turn. */
const SLICE_MS = 8;
/** A part that covers this much of the other picture (and is nearly all inside it) is a copy. */
const WHOLE_SHARE = 0.85;
/** Matches that agree on one scale and shift before two pictures are lined up. */
const MIN_MATCHES = 12;
/**
 * Same shot: the share of the lined-up detail that agrees, at least MIN_AGREE, plus the share of
 * the matches inside the overlap that fit the line-up, at least SAME_SHOT. A cut-out agrees nearly
 * everywhere; an edited copy (a new hairdo, redrawn) agrees in half to two thirds of it, but most
 * of its matches fit; another shot of the same scene agrees in under half and few of its matches
 * fit (measured on real photos: pairs found 0.95 and more, other shots 0.78 at most; an edited
 * pair with one side shrunk to 331 px scored 0.83 and was missed).
 */
const MIN_AGREE = 0.4;
const SAME_SHOT = 0.85;
/** Too little to tell: fewer textured cells than this (a few chance matches in a corner line up anything). */
const MIN_CELLS = 24;
const NO_POINTS: Points = {
  n: 0,
  x: new Float32Array(),
  y: new Float32Array(),
  level: new Uint8Array(),
  d: new Uint32Array(),
};

export interface CheckProgress {
  phase: DuplicatePhase;
  done: number;
  total: number;
}
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** `file` as a gray copy SIDE on its long side (EXIF rotation applied, transparency on white). */
async function readGray(file: string): Promise<Gray | null> {
  try {
    const { data, info } = await sharp(file, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize(SIDE, SIDE, { fit: "inside" })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const px = new Uint8Array(info.width * info.height);
    for (let i = 0; i < px.length; i++) px[i] = data[i * info.channels] as number;
    return { w: info.width, h: info.height, px };
  } catch {
    // Not an image sharp can read: it's never anyone's duplicate.
    return null;
  }
}

/** What `worker` answers to `job`; an error if it fails or has stopped. */
function ask<T>(worker: Worker, job: Job): Promise<T> {
  return new Promise((resolve, reject) => {
    const off = () => {
      worker.off("message", done).off("error", fail).off("exit", gone);
    };
    const done = (answer: T) => {
      off();
      resolve(answer);
    };
    const fail = (e: Error) => {
      off();
      reject(e);
    };
    const gone = () =>
      fail(new Error("The duplicate check stopped halfway. Try Find duplicates again."));
    worker.on("message", done).on("error", fail).on("exit", gone);
    if (worker.threadId === -1) gone();
    else worker.postMessage(job);
  });
}

/**
 * Whether A (mirrored or not) and B are the same shot, from their matched points (`pairs`: a point
 * of A's or its mirror image's, then B's): null, or how and how much they agree. `swap` when B is
 * the part of A.
 */
function judge(a: Picture, b: Picture, pairs: number[], mirrored: boolean): Judged {
  const A = mirrored ? a.mirror : a.normal;
  const B = b.normal;
  const al = align(A, B, pairs, MIN_MATCHES);
  if (!al) return null;
  const ga = mirrored ? flipped(a.gray) : a.gray;
  const gb = b.gray;
  // How much of each lies inside the other, once lined up.
  const w = Math.min(gb.w, al.tx + al.s * ga.w) - Math.max(0, al.tx);
  const h = Math.min(gb.h, al.ty + al.s * ga.h) - Math.max(0, al.ty);
  const overlap = Math.max(0, w) * Math.max(0, h);
  const inB = overlap / (al.s ** 2 * ga.w * ga.h);
  const ofB = overlap / (gb.w * gb.h);
  // Judged on the part's own cells, put on the whole.
  const partIsA = inB >= ofB;
  const agreed = partIsA ? agreement(ga, gb, al) : agreement(gb, ga, inverse(al));
  if (agreed.cells < MIN_CELLS || agreed.share < MIN_AGREE) return null;
  // The matches whose points both land inside the other picture once lined up, and those that fit.
  const within = (x: number, y: number, g: Gray) => x >= 0 && y >= 0 && x <= g.w && y <= g.h;
  let inside = 0;
  for (let k = 0; k < pairs.length; k += 2) {
    const [i, j] = [pairs[k] as number, pairs[k + 1] as number];
    const toB = within(al.s * (A.x[i] as number) + al.tx, al.s * (A.y[i] as number) + al.ty, gb);
    const toA = within(
      ((B.x[j] as number) - al.tx) / al.s,
      ((B.y[j] as number) - al.ty) / al.s,
      ga,
    );
    if (toB && toA) inside++;
  }
  if (agreed.share + al.inliers / Math.max(inside, al.inliers) < SAME_SHOT) return null;
  const score = agreed.share;
  if (inB >= WHOLE_SHARE && ofB >= WHOLE_SHARE)
    return { kind: mirrored ? "mirrored" : "same-picture", score, swap: false };
  return { kind: "crop", score, swap: !partIsA };
}

/** A pair worth judging, by place in the pictures read, with its matches each way round. */
interface Candidate extends Near {
  i: number;
}

export class DuplicateCheck {
  private readonly entries = new Map<string, Entry>();
  /** Pairs already judged ("<id>:<id>", one way round) and what they turned out to be. */
  private readonly pairs = new Map<string, Judged>();
  private nextId = 1;

  private async compare(fileA: string, a: Entry, fileB: string, b: Entry, c: Candidate) {
    if (a.size === b.size) {
      a.sha ??= sha256(fileA);
      b.sha ??= sha256(fileB);
      const [ha, hb] = await Promise.all([a.sha, b.sha]).catch(() => ["a", "b"]);
      if (ha === hb) return { kind: "same-file" as const, score: 1, swap: false };
    }
    if (!a.picture || !b.picture) return null;
    const both = [
      c.normal.length ? judge(a.picture, b.picture, c.normal, false) : null,
      c.mirrored.length ? judge(a.picture, b.picture, c.mirrored, true) : null,
    ].filter((r) => r !== null);
    return both.sort((p, q) => q.score - p.score)[0] ?? null;
  }

  /**
   * The duplicates among `files` (names in `dir`), or null once `stopped` says so. `progress`
   * hears each stage: images read, images looked up for matches, candidates judged.
   */
  async check(
    dir: string,
    files: string[],
    opts: { progress?: (p: CheckProgress) => void; stopped?: () => boolean } = {},
  ): Promise<DatasetDuplicates | null> {
    const started = performance.now();
    const stopped = opts.stopped ?? (() => false);
    const progress = (phase: DuplicatePhase, done: number, total: number) =>
      opts.progress?.({ phase, done, total });
    // Files whose size or time changed are read again; the rest are known.
    const sorted = files.toSorted();
    const stats = await Promise.all(
      sorted.map((f) => fs.stat(path.join(dir, f)).catch(() => null)),
    );
    const present = sorted.flatMap((file, k) => {
      const stat = stats[k];
      if (!stat) return [];
      const full = path.join(dir, file);
      const known = this.entries.get(full);
      const same = known?.size === stat.size && known.mtimeMs === stat.mtimeMs;
      return [{ file, full, size: stat.size, mtimeMs: stat.mtimeMs, known: same ? known : null }];
    });
    const fresh = present.filter((f) => !f.known);
    // Pictures up to the last one not looked up before are looked up (a pair, from its first).
    const work = present.findLastIndex((f) => !f.known?.matched) + 1;
    // A worker that fails while no job is waiting fails the next job (an error with no listener
    // would take the server down).
    const workers = Array.from({ length: Math.min(WORKERS, Math.ceil(work / PER_WORKER)) }, () =>
      new Worker(WORKER).on("error", () => {}),
    );
    /** `work` on each item, spread over the workers, until stopped. */
    const spread = async <T>(items: T[], work: (worker: Worker, item: T) => Promise<void>) => {
      let next = 0;
      await Promise.all(
        workers.map(async (worker) => {
          while (next < items.length && !stopped()) await work(worker, items[next++] as T);
        }),
      );
    };

    const candidates: Candidate[] = [];
    let read: { file: string; entry: Entry }[];
    try {
      let done = present.length - fresh.length;
      progress("reading", done, present.length);
      // Decoded here (sharp works off the thread anyway), the next round while the workers find
      // this one's points.
      const grays: Promise<Gray | null>[] = [];
      const decode = (k: number) =>
        (grays[k] ??= readGray((fresh[k] as (typeof fresh)[number]).full));
      await spread([...fresh.keys()], async (worker, k) => {
        const f = fresh[k] as (typeof fresh)[number];
        if (k + workers.length < fresh.length) decode(k + workers.length);
        const gray = await decode(k);
        const sides = gray && (await ask<Sides>(worker, { points: gray }));
        const picture = gray && sides ? { gray, ...sides } : null;
        const entry = {
          id: this.nextId++,
          size: f.size,
          mtimeMs: f.mtimeMs,
          picture,
          matched: false,
        };
        this.entries.set(f.full, entry);
        progress("reading", ++done, present.length);
      });
      if (stopped()) return null;
      // Files that are gone from this folder are forgotten (renamed, deleted or moved).
      const names = new Set(present.map((f) => f.full));
      for (const file of this.entries.keys())
        if (path.dirname(file) === dir && !names.has(file)) this.entries.delete(file);
      read = present.map((f) => ({ file: f.file, entry: this.entries.get(f.full) as Entry }));

      // Every pair with a picture not looked up before, on the workers.
      const lookup: Lookup = {
        normals: read.map((r) => r.entry.picture?.normal ?? NO_POINTS),
        mirrors: read.map((r) => r.entry.picture?.mirror ?? NO_POINTS),
        fresh: Uint8Array.from(read, (r) => (r.entry.matched ? 0 : 1)),
      };
      const last = read.findLastIndex((r) => !r.entry.matched);
      const looked = read.flatMap((r, i) =>
        r.entry.picture && (!r.entry.matched || i < last) ? [i] : [],
      );
      for (const worker of workers) worker.postMessage({ lookup } satisfies Job);
      done = 0;
      progress("finding", 0, looked.length);
      await spread(looked, async (worker, i) => {
        for (const near of await ask<Near[]>(worker, { near: i })) candidates.push({ i, ...near });
        progress("finding", ++done, looked.length);
      });
      if (stopped()) return null;
      // Files of the same size may be the same bytes, readable or not.
      const listed = new Set(candidates.map((c) => c.i * read.length + c.j));
      for (const [i, x] of read.entries())
        for (let j = i + 1; j < read.length; j++) {
          const y = read[j] as (typeof read)[number];
          const fresher = !x.entry.matched || !y.entry.matched;
          if (fresher && x.entry.size === y.entry.size && !listed.has(i * read.length + j))
            candidates.push({ i, j, normal: [], mirrored: [] });
        }
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }

    progress("comparing", 0, candidates.length);
    let slice = performance.now();
    for (const [n, c] of candidates.entries()) {
      const [x, y] = [read[c.i], read[c.j]] as [(typeof read)[number], (typeof read)[number]];
      const key = `${x.entry.id}:${y.entry.id}`;
      if (!this.pairs.has(key) && !this.pairs.has(`${y.entry.id}:${x.entry.id}`))
        this.pairs.set(
          key,
          await this.compare(path.join(dir, x.file), x.entry, path.join(dir, y.file), y.entry, c),
        );
      progress("comparing", n + 1, candidates.length);
      // The event loop gets a turn every few milliseconds.
      if (performance.now() - slice > SLICE_MS) {
        await breathe();
        if (stopped()) return null;
        slice = performance.now();
      }
    }
    for (const r of read) r.entry.matched = true;

    // Pairs of files that changed or are gone are dropped; the rest are the answer.
    const live = new Set([...this.entries.values()].map((e) => e.id));
    const fileOf = new Map(read.map((r) => [r.entry.id, r.file]));
    const found: DatasetDuplicate[] = [];
    for (const [key, result] of this.pairs) {
      const [idA, idB] = key.split(":").map(Number) as [number, number];
      if (!live.has(idA) || !live.has(idB)) this.pairs.delete(key);
      const [fileA, fileB] = [fileOf.get(idA), fileOf.get(idB)];
      if (!result || !fileA || !fileB) continue;
      const [a, b] = result.swap ? [fileB, fileA] : [fileA, fileB];
      found.push({ kind: result.kind, score: Math.round(result.score * 1000) / 1000, a, b });
    }
    found.sort(
      (p, q) =>
        ORDER.indexOf(p.kind) - ORDER.indexOf(q.kind) ||
        p.a.localeCompare(q.a, undefined, { numeric: true }) ||
        p.b.localeCompare(q.b, undefined, { numeric: true }),
    );
    return {
      files: read.map((r) => r.file),
      duplicates: found,
      seconds: Math.round((performance.now() - started) / 100) / 10,
    };
  }
}
