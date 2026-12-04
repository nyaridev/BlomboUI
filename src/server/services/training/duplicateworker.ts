/**
 * A worker thread of the duplicate check (duplicates.ts), so its math runs on several cores while
 * the server's own thread stays free. It finds the points of the gray copies it's sent and their
 * mirror images' (keypoints.ts); then, given every picture's points, it looks up the pictures it's
 * sent among them and answers the pairs worth lining up.
 */
import { parentPort } from "node:worker_threads";
import { flipped, type Gray, PointIndex, type Points, points, votes } from "./keypoints.ts";

/** A picture's points and its mirror image's. */
export interface Sides {
  normal: Points;
  mirror: Points;
}

/**
 * Every picture's points and its mirror image's (by name), and which pictures weren't looked up
 * before.
 */
export interface Lookup {
  normals: Points[];
  mirrors: Points[];
  fresh: Uint8Array;
}

/** A picture worth lining up with the one looked up, and their matches: a point of each, … */
export interface Near {
  j: number;
  normal: number[];
  mirrored: number[];
}

export type Job = { points: Gray } | { lookup: Lookup } | { near: number };

/**
 * Matches that agree on one scale and shift, roughly, before two pictures are lined up. Cheap, so
 * only pairs with a chance of lining up are; a small cut-out's matches spread over neighboring
 * sizes, so it gets as few as 12.
 */
const MIN_VOTES = 12;

/** `p` in memory every thread reads, so handing it to the other workers copies nothing. */
function shared(p: Points): Points {
  const x = new Float32Array(new SharedArrayBuffer(p.x.byteLength));
  const y = new Float32Array(new SharedArrayBuffer(p.y.byteLength));
  const level = new Uint8Array(new SharedArrayBuffer(p.level.byteLength));
  const d = new Uint32Array(new SharedArrayBuffer(p.d.byteLength));
  x.set(p.x);
  y.set(p.y);
  level.set(p.level);
  d.set(p.d);
  return { n: p.n, x, y, level, d };
}

let lookup: Lookup | null = null;
let index: PointIndex | null = null;

/**
 * The pictures after picture `i` worth lining up with it, either way round. Always looked up from
 * the first by name, so the answer doesn't depend on which was added first; two known pictures
 * were looked up before.
 */
function near(i: number): Near[] {
  const { normals, mirrors, fresh } = lookup as Lookup;
  const wanted = fresh.map((f, j) => (j > i && (f || fresh[i]) ? 1 : 0));
  const found = new Map<number, Near>();
  for (const [mirrored, q] of [normals[i] as Points, mirrors[i] as Points].entries()) {
    const lists = new Map<number, number[]>();
    (index as PointIndex).matches(q, wanted, (j, p, k) => {
      const list = lists.get(j) ?? [];
      if (!list.length) lists.set(j, list);
      list.push(p, k);
    });
    for (const [j, list] of lists) {
      if (votes(q, normals[j] as Points, list) < MIN_VOTES) continue;
      const pair = found.get(j) ?? { j, normal: [], mirrored: [] };
      found.set(j, pair);
      if (mirrored) pair.mirrored = list;
      else pair.normal = list;
    }
  }
  return [...found.values()];
}

parentPort?.on("message", (job: Job) => {
  if ("lookup" in job) {
    lookup = job.lookup;
    index = new PointIndex(job.lookup.normals);
  } else if ("near" in job) parentPort?.postMessage(near(job.near));
  else
    parentPort?.postMessage({
      normal: shared(points(job.points)),
      mirror: shared(points(flipped(job.points))),
    } satisfies Sides);
});
