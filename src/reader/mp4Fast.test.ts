import assert from "node:assert/strict";
import test from "node:test";
import { faststartMp4 } from "./mp4Fast";

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

function part(data: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(data.byteLength);
  new Uint8Array(out).set(data);
  return out;
}

function atom(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  out.set(u32(out.length), 0);
  out.set([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)], 4);
  out.set(body, 8);
  return out;
}

test("an index after the media is moved in front and chunk offsets follow it", async () => {
  const ftyp = atom("ftyp", new Uint8Array(8));
  const media = new Uint8Array(16);
  const mdat = atom("mdat", media);
  const mdatAt = ftyp.length;
  const sampleAt = mdatAt + 8;
  const stco = atom("stco", new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1, ...u32(sampleAt)]));
  const stbl = atom("stbl", stco);
  const moov = atom("moov", atom("trak", stbl));
  const file = new Blob([part(ftyp), part(mdat), part(moov)], { type: "video/mp4" });
  const out = new Uint8Array(await (await faststartMp4(file)).arrayBuffer());
  assert.equal(String.fromCharCode(...out.subarray(ftyp.length + 4, ftyp.length + 8)), "moov");
  const view = new DataView(out.buffer);
  const moovSize = view.getUint32(ftyp.length);
  const patched = view.getUint32(ftyp.length + moovSize - 4);
  assert.equal(patched, sampleAt + moovSize);
  assert.equal(String.fromCharCode(...out.subarray(ftyp.length + moovSize + 4, ftyp.length + moovSize + 8)), "mdat");
});

test("a file that already starts with the index is left alone", async () => {
  const ftyp = atom("ftyp", new Uint8Array(4));
  const moov = atom("moov", new Uint8Array(4));
  const file = new Blob([part(ftyp), part(moov)]);
  const out = await faststartMp4(file);
  assert.equal(out, file);
});
