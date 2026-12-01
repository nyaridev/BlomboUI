/**
 * TensorBoard event files, as OneTrainer writes them (ADR-0024 §3): TFRecords (an 8-byte length,
 * its masked CRC-32C, the data, the data's masked CRC-32C), each holding an `Event` protobuf
 * whose `Summary` carries old-style scalars (`simple_value`). OneTrainer's loss is
 * `loss/train_step`, `smooth_loss/train_step` and `lr/<part>`, one point per step.
 *
 * Only what scalars need is read: Event.wall_time (1, double), Event.step (2, varint),
 * Event.summary (5) → Summary.value (1) → Value.tag (1, string), Value.simple_value (2, float).
 * The reader doesn't check CRCs, and stops at a record the trainer is still writing.
 * `encodeScalarEvent` writes the same shape (the fake trainer and tests use it).
 */

export interface Scalar {
  tag: string;
  step: number;
  value: number;
  wallTime: number;
}

type Field = { field: number; wire: number; varint: number; bytes: Uint8Array | null };

function readVarint(b: Uint8Array, at: number): [number, number] {
  let value = 0;
  let scale = 1;
  let i = at;
  for (;;) {
    if (i >= b.length) throw new RangeError("varint past the end");
    const byte = b[i++] as number;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, i];
    scale *= 128;
  }
}

/** The top-level fields of one protobuf message. */
function* fields(b: Uint8Array): Generator<Field> {
  let i = 0;
  while (i < b.length) {
    const [key, next] = readVarint(b, i);
    i = next;
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      const [v, after] = readVarint(b, i);
      i = after;
      yield { field, wire, varint: v, bytes: null };
    } else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4;
      yield { field, wire, varint: 0, bytes: b.subarray(i, i + size) };
      i += size;
    } else if (wire === 2) {
      const [len, after] = readVarint(b, i);
      yield { field, wire, varint: 0, bytes: b.subarray(after, after + len) };
      i = after + len;
    } else throw new RangeError(`unknown wire type ${wire}`);
  }
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const text = new TextDecoder();

/** Every scalar in an event file's bytes, in file order. */
export function parseEvents(data: Uint8Array): Scalar[] {
  const out: Scalar[] = [];
  let at = 0;
  while (at + 12 <= data.length) {
    const len = Number(view(data.subarray(at, at + 8)).getBigUint64(0, true));
    const end = at + 12 + len + 4;
    if (end > data.length) break; // still being written
    const record = data.subarray(at + 12, at + 12 + len);
    at = end;
    let step = 0;
    let wallTime = 0;
    const values: Array<{ tag: string; value: number }> = [];
    try {
      for (const f of fields(record)) {
        if (f.field === 1 && f.wire === 1 && f.bytes) wallTime = view(f.bytes).getFloat64(0, true);
        else if (f.field === 2 && f.wire === 0) step = f.varint;
        else if (f.field === 5 && f.wire === 2 && f.bytes)
          for (const v of fields(f.bytes)) {
            if (v.field !== 1 || !v.bytes) continue;
            let tag: string | null = null;
            let value: number | null = null;
            for (const x of fields(v.bytes)) {
              if (x.field === 1 && x.wire === 2 && x.bytes) tag = text.decode(x.bytes);
              else if (x.field === 2 && x.wire === 5 && x.bytes)
                value = view(x.bytes).getFloat32(0, true);
            }
            if (tag !== null && value !== null) values.push({ tag, value });
          }
      }
    } catch {
      continue; // a record that isn't an Event: skip it
    }
    for (const v of values) out.push({ ...v, step, wallTime });
  }
  return out;
}

/* ── writing (fake trainer, tests) ─────────────────────────────────────── */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function maskedCrc(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of b) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  c = (c ^ 0xffffffff) >>> 0;
  return (((c >>> 15) | (c << 17)) + 0xa282ead8) >>> 0;
}

function varint(n: number): number[] {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v % 128) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}

const lenField = (field: number, body: Uint8Array) =>
  Uint8Array.from([...varint(field * 8 + 2), ...varint(body.length), ...body]);

/** One TFRecord holding an Event with one scalar. */
export function encodeScalarEvent(s: Scalar): Uint8Array {
  const tag = new TextEncoder().encode(s.tag);
  const float = new Uint8Array(4);
  view(float).setFloat32(0, s.value, true);
  const value = Uint8Array.from([...lenField(1, tag), 2 * 8 + 5, ...float]);
  const summary = lenField(1, value);
  const wall = new Uint8Array(8);
  view(wall).setFloat64(0, s.wallTime, true);
  const event = Uint8Array.from([
    1 * 8 + 1,
    ...wall,
    2 * 8,
    ...varint(s.step),
    ...lenField(5, summary),
  ]);
  const head = new Uint8Array(8);
  view(head).setBigUint64(0, BigInt(event.length), true);
  const out = new Uint8Array(12 + event.length + 4);
  out.set(head, 0);
  view(out).setUint32(8, maskedCrc(head), true);
  out.set(event, 12);
  view(out).setUint32(12 + event.length, maskedCrc(event), true);
  return out;
}
