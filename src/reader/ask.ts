/** Browser client for POST /ask. A failure stays typed. This module never invents an answer. */
import { parseAsk, type AskBody } from "./askContract";

export interface AskAnswer extends AskBody {
  source: "xai";
  model: string;
}

export type AskError = "unreachable" | "unconfigured" | "unavailable" | "rate" | "invalid" | "timeout" | "forbidden" | "too_long";

export type AskResult = { ok: true; data: AskAnswer; cached: boolean } | { ok: false; error: AskError };

export const ASK_ERROR: Record<AskError, string> = {
  unreachable: "网络没连上，没有回答。",
  unconfigured: "问 AI 还没接上。",
  unavailable: "现在问不了，过一会儿再试。",
  rate: "今天问得太多了，明天再问。",
  invalid: "这次回答没法用，可以再问一次。",
  timeout: "没等到回答。",
  forbidden: "这个页面问不了。",
  too_long: "问题太长了，缩短一点。",
};

function askUrl() {
  const env = import.meta.env as { VITE_ASK_URL?: string } | undefined;
  const over = env?.VITE_ASK_URL?.trim();
  return over || "https://musk-atlas-tts.yuanzhevc.workers.dev/ask";
}

function asError(status: number, body: { error?: unknown } | null): AskError {
  if (status === 403) return "forbidden";
  if (status === 404 || status === 405) return "unconfigured";
  if (status === 429) return "rate";
  if (status === 504) return "timeout";
  if (status === 503 && body?.error === "unconfigured") return "unconfigured";
  if (status === 503) return "unavailable";
  if ((status === 400 || status === 413) && !body) return "unconfigured";
  if (status === 413 || body?.error === "too_long" || body?.error === "term_too_long" || body?.error === "sentence_too_long") return "too_long";
  return "invalid";
}

export async function askWord(term: string, q: string, sentence = "", fetchImpl: typeof fetch = fetch): Promise<AskResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 14000);
  try {
    const res = await fetchImpl(askUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ term, q, sentence }),
      signal: ctrl.signal,
    });
    const json = (res.headers.get("content-type") || "").includes("json");
    let body: { error?: unknown; source?: unknown; model?: unknown } | null = null;
    if (json) {
      try {
        body = (await res.json()) as { error?: unknown; source?: unknown; model?: unknown };
      } catch {
        body = null;
      }
    }
    if (!res.ok) return { ok: false, error: asError(res.status, body) };
    const parsed = parseAsk(body);
    if (!parsed || body?.source !== "xai") return { ok: false, error: "invalid" };
    return { ok: true, data: { source: "xai", model: typeof body.model === "string" ? body.model : "", ...parsed }, cached: false };
  } catch (e) {
    if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) return { ok: false, error: "timeout" };
    return { ok: false, error: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}
