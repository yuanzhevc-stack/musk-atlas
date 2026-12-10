/** Send a lesson file to the desk, then ask the worker to transcribe and cut it. */
import { parse, splitSentences } from "./model";

const TTS_URL = "https://musk-atlas-tts.yuanzhevc.workers.dev";
export const STUDY_PART = 8 * 1024 * 1024;
const PARALLEL = 4;
const MAX_BYTES = 512 * 1024 * 1024;

export function splitParts(size: number, part = STUDY_PART): { start: number; end: number }[] {
  if (!Number.isFinite(size) || size <= 0) return [];
  const out: { start: number; end: number }[] = [];
  for (let start = 0; start < size; start += part) out.push({ start, end: Math.min(size, start + part) });
  return out;
}

export function studyFileOk(meta: { size: number; height: number; duration: number }): string | null {
  if (!Number.isFinite(meta.size) || meta.size < 1000) return "文件太小。";
  if (meta.size > MAX_BYTES) return "文件超过 512MB。";
  if (!Number.isFinite(meta.height) || meta.height < 1) return "读不到画面。";
  if (meta.height > 720) return "高度超过 720。先压到 720p 再上传。";
  if (!Number.isFinite(meta.duration) || meta.duration < 3) return "视频太短。";
  return null;
}

const ERRORS: Record<string, string> = {
  unauthorized: "先到「我的」登录，再上传。",
  "too-tall": "高度超过 720。先压到 720p 再上传。",
  "too-large": "文件超过 512MB。",
  "bad-duration": "视频时长不对。",
  budget: "今天的转写次数用完了。",
  transcribe: "转写失败。视频已上传，可以再试一次。",
  empty: "没有听出英文。",
  "bad-part-size": "上传分片不对。",
  "unknown-upload": "这次上传对不上，请再传一次。",
  missing: "视频还没放好。",
};

async function fail(res: Response): Promise<never> {
  let code = "";
  try {
    code = String(((await res.json()) as { error?: unknown }).error ?? "");
  } catch {
    code = "";
  }
  throw new Error(ERRORS[code] || "上传没有完成。");
}

export interface StudyLesson {
  v: string;
  text: string;
  times: number[];
  ends?: number[];
}

export async function uploadStudy(
  file: Blob,
  token: string,
  meta: { height: number; duration: number },
  onProgress: (label: string) => void = () => {},
  fetchImpl: typeof fetch = fetch,
): Promise<StudyLesson> {
  const refused = studyFileOk({ size: file.size, height: meta.height, duration: meta.duration });
  if (refused) throw new Error(refused);
  const headers = { Authorization: `Bearer ${token}` };
  const started = await fetchImpl(`${TTS_URL}/study/start`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" });
  if (!started.ok) return fail(started);
  const { v, uploadId } = (await started.json()) as { v: string; uploadId: string };
  const parts = splitParts(file.size);
  const uploaded: { partNumber: number; etag: string }[] = [];
  const stop = new AbortController();
  let cursor = 0;
  let sent = 0;
  let failed: unknown;
  const sendOne = async () => {
    for (;;) {
      if (stop.signal.aborted) return;
      const i = cursor++;
      if (i >= parts.length) return;
      const slice = parts[i];
      const last = i === parts.length - 1 ? "&last=1" : "";
      let res: Response;
      try {
        res = await fetchImpl(`${TTS_URL}/study/part?v=${encodeURIComponent(v)}&uploadId=${encodeURIComponent(uploadId)}&part=${i + 1}${last}`, {
          method: "POST",
          headers,
          body: file.slice(slice.start, slice.end),
          signal: stop.signal,
        });
      } catch (err) {
        if (!failed) failed = err;
        stop.abort();
        throw err;
      }
      if (!res.ok) {
        stop.abort();
        try {
          await fail(res);
        } catch (err) {
          if (!failed) failed = err;
          throw err;
        }
      }
      uploaded.push((await res.json()) as { partNumber: number; etag: string });
      sent += slice.end - slice.start;
      onProgress(`正在上传 ${Math.round((sent / file.size) * 100)}%`);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, parts.length) }, () => sendOne()));
    if (uploaded.length !== parts.length) throw failed instanceof Error ? failed : new Error("上传没有完成。");
    uploaded.sort((a, b) => a.partNumber - b.partNumber);
    onProgress("正在放好视频…");
    const done = await fetchImpl(`${TTS_URL}/study/complete`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ v, uploadId, parts: uploaded, bytes: file.size, duration: meta.duration, height: meta.height }),
    });
    if (!done.ok) return fail(done);
  } catch (err) {
    stop.abort();
    await fetchImpl(`${TTS_URL}/study/abort`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ v, uploadId }),
    }).catch(() => null);
    const aborted = err instanceof Error && err.name === "AbortError";
    throw aborted && failed instanceof Error ? failed : err;
  }
  try {
    return await cutStudy(v, token, onProgress, fetchImpl);
  } catch (err) {
    if (err instanceof Error) (err as Error & { v?: string }).v = v;
    throw err;
  }
}

function alignedCut(text: string, times: number[], ends: number[] = []): { text: string; times: number[]; ends?: number[] } | null {
  const marked = ends.length === times.length ? ends : undefined;
  if (parse(text).sentences.length === times.length) return marked ? { text, times, ends: marked } : { text, times };
  const nextTimes: number[] = [];
  const paras: string[] = [];
  let i = 0;
  for (const para of text.replace(/\r/g, "").split(/\n\n/)) {
    const out: string[] = [];
    for (const line of para.split("\n").map((s) => s.trim()).filter(Boolean)) {
      const t0 = times[i++] ?? times[times.length - 1] ?? 0;
      const parts = splitSentences(line).map((s) => s.trim()).filter(Boolean);
      parts.forEach((part, k) => {
        let t = Math.round((t0 + k * 0.1) * 10) / 10;
        const prev = nextTimes[nextTimes.length - 1];
        if (prev != null && t <= prev) t = Math.round((prev + 0.1) * 10) / 10;
        out.push(part);
        nextTimes.push(t);
      });
    }
    if (out.length) paras.push(out.join("\n"));
  }
  const next = paras.join("\n\n");
  if (!next || i !== times.length || parse(next).sentences.length !== nextTimes.length) return null;
  return { text: next, times: nextTimes };
}

export async function cutStudy(v: string, token: string, onProgress: (label: string) => void = () => {}, fetchImpl: typeof fetch = fetch): Promise<StudyLesson> {
  onProgress("正在转写，长视频要等几分钟…");
  const res = await fetchImpl(`${TTS_URL}/study/cut`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ v }),
  });
  if (!res.ok) return fail(res);
  const body = (await res.json()) as { v?: string; text?: string; times?: number[]; ends?: number[] };
  const text = typeof body.text === "string" ? body.text : "";
  const times = Array.isArray(body.times) ? body.times.filter((t) => typeof t === "number") : [];
  const ends = Array.isArray(body.ends) ? body.ends.filter((t) => typeof t === "number") : [];
  const cut = alignedCut(text, times, ends);
  if (!cut) throw new Error("切句和句数对不上。");
  return { v: body.v || v, text: cut.text, times: cut.times, ends: cut.ends };
}
