import assert from "node:assert/strict";
import test from "node:test";
import { handleStudy } from "./study";
import type { JobBucket } from "./fullCache";

function bucket(): JobBucket & { objects: Map<string, string>; parts: Map<string, ArrayBuffer> } {
  const objects = new Map<string, string>();
  const parts = new Map<string, ArrayBuffer>();
  return {
    objects,
    parts,
    async get(key) {
      const value = objects.get(key);
      return value == null ? null : { text: async () => value };
    },
    async head(key) {
      return objects.has(key) || [...parts.keys()].some((k) => k.startsWith(key)) ? { size: 3_000_000 } : null;
    },
    async put(key, value) {
      objects.set(key, value);
    },
    async list() {
      return [...objects.keys()];
    },
    async createMultipart(key) {
      return { uploadId: `up-${key}` };
    },
    async uploadPart(key, uploadId, partNumber, body) {
      parts.set(`${key}:${uploadId}:${partNumber}`, body);
      return { partNumber, etag: `e-${partNumber}` };
    },
    async completeMultipart(key) {
      objects.set(key, "mp4");
    },
    async abortMultipart() {},
  };
}

const headers = { "Access-Control-Allow-Origin": "https://yuanzhevc-stack.github.io" };
const user = { id: "user-1" };

test("a signed-in upload can be cut, and a stranger cannot", async () => {
  const store = bucket();
  const start = await handleStudy(new Request("https://worker.test/study/start", { method: "POST", body: "{}" }), store, headers, {
    now: 1,
    user,
    transcribe: async () => ({ words: [] }),
  });
  const opened = (await start.json()) as { v: string; uploadId: string };
  assert.equal(start.status, 200);
  assert.equal(opened.v.length, 11);
  const chunk = new Uint8Array(6 * 1024 * 1024);
  const part = await handleStudy(
    new Request(`https://worker.test/study/part?v=${opened.v}&uploadId=${opened.uploadId}&part=1&last=1`, { method: "POST", body: chunk }),
    store,
    headers,
    { now: 1, user, transcribe: async () => ({ words: [] }) },
  );
  assert.equal(part.status, 200);
  const done = await handleStudy(
    new Request("https://worker.test/study/complete", {
      method: "POST",
      body: JSON.stringify({ v: opened.v, uploadId: opened.uploadId, parts: [{ partNumber: 1, etag: "e-1" }], bytes: chunk.byteLength, duration: 40, height: 480 }),
    }),
    store,
    headers,
    { now: 1, user, transcribe: async () => ({ words: [] }) },
  );
  assert.equal(done.status, 200);
  const ready = JSON.parse(store.objects.get(`full/ready/${opened.v}.json`) ?? "{}") as { study?: boolean; url?: string };
  assert.equal(ready.study, true);
  assert.equal(ready.url?.includes("/clips/"), false);
  const cut = await handleStudy(new Request("https://worker.test/study/cut", { method: "POST", body: JSON.stringify({ v: opened.v }) }), store, headers, {
    now: 1,
    user,
    transcribe: async (mediaUrl) => {
      assert.equal(mediaUrl, ready.url);
      return {
        words: [
          { w: "Hello", s: 0.2, e: 0.5 },
          { w: "there.", s: 0.6, e: 0.9 },
          { w: "Next", s: 2.2, e: 2.4 },
          { w: "line.", s: 2.5, e: 2.8 },
        ],
      };
    },
  });
  assert.equal(cut.status, 200);
  const body = (await cut.json()) as { text: string; times: number[]; ends: number[]; sentences: number };
  assert.equal(body.sentences, 2);
  assert.equal(body.times.length, 2);
  assert.equal(body.ends.length, 2);
  assert.ok(body.ends[0] < body.times[1]);
  assert.ok(body.ends[0] >= 0.9);
  assert.match(body.text, /Hello there\./);
  const stranger = await handleStudy(new Request("https://worker.test/study/cut", { method: "POST", body: JSON.stringify({ v: opened.v }) }), store, headers, {
    now: 1,
    user: { id: "other" },
    transcribe: async () => {
      throw new Error("should-not-run");
    },
  });
  assert.equal(stranger.status, 404);
  const tall = await handleStudy(
    new Request("https://worker.test/study/complete", {
      method: "POST",
      body: JSON.stringify({ v: opened.v, uploadId: opened.uploadId, parts: [{ partNumber: 1, etag: "e-1" }], bytes: chunk.byteLength, duration: 40, height: 1080 }),
    }),
    store,
    headers,
    { now: 1, user, transcribe: async () => ({ words: [] }) },
  );
  assert.equal(tall.status, 400);
  const anon = await handleStudy(new Request("https://worker.test/study/start", { method: "POST", body: "{}" }), store, headers, {
    now: 1,
    user: null,
    transcribe: async () => ({ words: [] }),
  });
  assert.equal(anon.status, 401);
});
