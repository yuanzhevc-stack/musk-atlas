/** Upload a lesson mp4 and cut it with xAI speech-to-text. The key stays on the worker. */
import { cutLesson, type CutWord } from "../../../src/reader/studyCut";
import { fullMediaUrl, mediaKey, partSizeOk, readyKey, youtubeOnly, type JobBucket, MAX_OBJECT_BYTES } from "./fullCache";

export const STUDY_DAILY = 8;
export const STUDY_GLOBAL_DAILY = 30;
const MAX_HEIGHT = 720;
const MIN_SECONDS = 3;

export interface StudyUser {
  id: string;
}

interface UploadSession {
  uploadId: string;
  user: string;
  created: number;
}

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

const ownerKey = (v: string) => `study/owner/${v}.json`;
const uploadKey = (v: string) => `study/uploads/${v}.json`;
const budgetKey = (day: string, user: string) => `study/budget/${day}/${user}.json`;

async function readJson<T>(bucket: JobBucket, key: string): Promise<T | null> {
  const obj = await bucket.get(key);
  if (!obj) return null;
  try {
    return JSON.parse(await obj.text()) as T;
  } catch {
    return null;
  }
}

function studyId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(11);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

async function freshId(bucket: JobBucket): Promise<string | null> {
  for (let i = 0; i < 6; i++) {
    const v = studyId();
    if (!youtubeOnly(v)) continue;
    if (await bucket.head(mediaKey(v))) continue;
    if (await bucket.get(ownerKey(v))) continue;
    return v;
  }
  return null;
}

function owned(session: UploadSession | null, user: StudyUser, uploadId = ""): boolean {
  if (!session || session.user !== user.id) return false;
  if (uploadId && session.uploadId !== uploadId) return false;
  return true;
}

async function spend(bucket: JobBucket, user: StudyUser, now: number): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  const mine = (await readJson<{ n?: number }>(bucket, budgetKey(day, user.id)))?.n ?? 0;
  const all = (await readJson<{ n?: number }>(bucket, budgetKey(day, "_all")))?.n ?? 0;
  if (mine >= STUDY_DAILY || all >= STUDY_GLOBAL_DAILY) return false;
  await bucket.put(budgetKey(day, user.id), JSON.stringify({ n: mine + 1 }));
  await bucket.put(budgetKey(day, "_all"), JSON.stringify({ n: all + 1 }));
  return true;
}

export async function transcribeUrl(apiKey: string, mediaUrl: string, fetchImpl: typeof fetch = fetch): Promise<{ words: CutWord[]; duration?: number }> {
  const form = new FormData();
  form.set("model", "grok-voice-transcribe-2.0");
  form.set("language", "en");
  form.set("format", "true");
  form.set("url", mediaUrl);
  const res = await fetchImpl("https://api.x.ai/v1/stt", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form });
  if (!res.ok) throw new Error("transcribe");
  const body = (await res.json()) as { duration?: unknown; words?: { text?: unknown; start?: unknown; end?: unknown }[] };
  const words: CutWord[] = [];
  for (const row of body.words ?? []) {
    if (typeof row.text !== "string" || typeof row.start !== "number" || typeof row.end !== "number") continue;
    if (!Number.isFinite(row.start) || !Number.isFinite(row.end)) continue;
    words.push({ w: row.text, s: row.start, e: row.end });
  }
  if (!words.length) throw new Error("empty");
  return { words, duration: typeof body.duration === "number" ? body.duration : undefined };
}

export async function handleStudy(
  req: Request,
  bucket: JobBucket,
  headers: Record<string, string>,
  opts: { now: number; user: StudyUser | null; transcribe: (mediaUrl: string) => Promise<{ words: CutWord[]; duration?: number }> },
): Promise<Response> {
  const url = new URL(req.url);
  if (!opts.user) return json({ error: "unauthorized" }, 401, headers);
  const user = opts.user;

  if (url.pathname === "/study/start") {
    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    const v = await freshId(bucket);
    if (!v) return json({ error: "busy" }, 503, headers);
    const opened = await bucket.createMultipart(mediaKey(v));
    const session: UploadSession = { uploadId: opened.uploadId, user: user.id, created: opts.now };
    await bucket.put(uploadKey(v), JSON.stringify(session));
    await bucket.put(ownerKey(v), JSON.stringify({ user: user.id }));
    return json({ v, uploadId: opened.uploadId }, 200, headers);
  }

  if (url.pathname === "/study/part") {
    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    const v = youtubeOnly(url.searchParams.get("v"));
    const uploadId = url.searchParams.get("uploadId") ?? "";
    const partNumber = Number(url.searchParams.get("part"));
    const isLast = url.searchParams.get("last") === "1";
    if (!v || !uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 100) return json({ error: "bad-part" }, 400, headers);
    const session = await readJson<UploadSession>(bucket, uploadKey(v));
    if (!owned(session, user, uploadId)) return json({ error: "unknown-upload" }, 409, headers);
    const declared = Number(req.headers.get("content-length"));
    let payload: ArrayBuffer | ReadableStream;
    if (Number.isFinite(declared) && declared > 0 && req.body) {
      if (!partSizeOk(declared, isLast)) return json({ error: "bad-part-size" }, 413, headers);
      payload = req.body;
    } else {
      const buffered = await req.arrayBuffer();
      if (!partSizeOk(buffered.byteLength, isLast)) return json({ error: "bad-part-size" }, 413, headers);
      payload = buffered;
    }
    const part = await bucket.uploadPart(mediaKey(v), uploadId, partNumber, payload);
    return json(part, 200, headers);
  }

  if (url.pathname === "/study/abort") {
    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    let body: { v?: unknown; uploadId?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json({ error: "bad-json" }, 400, headers);
    }
    const v = youtubeOnly(body.v);
    const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
    if (!v || !uploadId) return json({ error: "bad-video" }, 400, headers);
    const session = await readJson<UploadSession>(bucket, uploadKey(v));
    if (!owned(session, user, uploadId)) return json({ error: "unknown-upload" }, 409, headers);
    await bucket.abortMultipart(mediaKey(v), uploadId);
    return json({ ok: true }, 200, headers);
  }

  if (url.pathname === "/study/complete") {
    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    let body: { v?: unknown; uploadId?: unknown; parts?: unknown; bytes?: unknown; duration?: unknown; height?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json({ error: "bad-json" }, 400, headers);
    }
    const v = youtubeOnly(body.v);
    const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
    const parts = Array.isArray(body.parts)
      ? body.parts.flatMap((p) => {
          if (!p || typeof p !== "object") return [];
          const row = p as { partNumber?: unknown; etag?: unknown };
          if (typeof row.partNumber !== "number" || typeof row.etag !== "string" || !row.etag) return [];
          return [{ partNumber: row.partNumber, etag: row.etag }];
        })
      : [];
    const bytes = typeof body.bytes === "number" ? body.bytes : NaN;
    const duration = typeof body.duration === "number" ? body.duration : NaN;
    const height = typeof body.height === "number" ? body.height : NaN;
    if (!v || !uploadId || !parts.length) return json({ error: "bad-video" }, 400, headers);
    if (!(bytes > 0) || bytes > MAX_OBJECT_BYTES) return json({ error: "too-large" }, 413, headers);
    if (!(duration >= MIN_SECONDS) || !Number.isFinite(duration)) return json({ error: "bad-duration" }, 400, headers);
    if (!(height >= 1) || height > MAX_HEIGHT) return json({ error: "too-tall" }, 400, headers);
    const session = await readJson<UploadSession>(bucket, uploadKey(v));
    if (!owned(session, user, uploadId)) return json({ error: "unknown-upload" }, 409, headers);
    await bucket.completeMultipart(mediaKey(v), uploadId, parts);
    const ready = { v, verified: true, bytes, duration, height, url: fullMediaUrl(v), study: true };
    await bucket.put(readyKey(v), JSON.stringify(ready), { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } });
    return json({ v, url: ready.url }, 200, headers);
  }

  if (url.pathname === "/study/cut") {
    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    let body: { v?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return json({ error: "bad-json" }, 400, headers);
    }
    const v = youtubeOnly(body.v);
    if (!v) return json({ error: "bad-video" }, 400, headers);
    const owner = await readJson<{ user?: string }>(bucket, ownerKey(v));
    if (owner?.user !== user.id) return json({ error: "unknown-upload" }, 404, headers);
    if (!(await bucket.head(mediaKey(v)))) return json({ error: "missing" }, 404, headers);
    const saved = await readJson<{ text?: string; times?: number[]; ends?: number[] }>(bucket, `study/cut/${v}.json`);
    if (saved && typeof saved.text === "string" && Array.isArray(saved.times) && saved.times.length && saved.times.every((t) => typeof t === "number")) {
      const ends = Array.isArray(saved.ends) && saved.ends.length === saved.times.length && saved.ends.every((t) => typeof t === "number") ? saved.ends : undefined;
      return json({ v, text: saved.text, times: saved.times, ...(ends ? { ends } : {}), sentences: saved.times.length }, 200, headers);
    }
    if (!(await spend(bucket, user, opts.now))) return json({ error: "budget" }, 429, headers);
    let heard: { words: CutWord[] };
    try {
      heard = await opts.transcribe(fullMediaUrl(v));
    } catch (err) {
      const code = (err as Error).message === "empty" ? "empty" : "transcribe";
      return json({ error: code }, 502, headers);
    }
    const cut = cutLesson(heard.words);
    const sentences = cut.text ? cut.text.split(/\n+/).filter((line) => line.trim()).length : 0;
    if (!cut.text || sentences !== cut.times.length) return json({ error: "empty" }, 502, headers);
    await bucket.put(`study/cut/${v}.json`, JSON.stringify({ text: cut.text, times: cut.times, ends: cut.ends }));
    return json({ v, text: cut.text, times: cut.times, ends: cut.ends, sentences }, 200, headers);
  }

  return json({ error: "not-found" }, 404, headers);
}
