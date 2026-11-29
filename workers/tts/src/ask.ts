/** POST /ask — one pyramid answer about a word the learner is looking at.
 *  Uses the Worker’s existing XAI_API_KEY. Never log the key, the prompt, or the question. */
import { parseAsk, validateAskInput } from "../../../src/reader/askContract";
import type { ExpressBucket, ExpressEnv } from "./express";

export const ASK_DEFAULT_MODEL = "grok-4.20-0309-non-reasoning";

const SYSTEM = `你在给正在精读一句英文的人讲一个词或短语。只输出 JSON，不要 Markdown。

格式：
{"lead":"一句简体中文，先给结论","points":[{"head":"短标题","body":"一两句简体中文"}],"example":{"en":"一句英文","zh":"对应简体中文"}}

规则：
- lead 是塔尖：直接回答问题，不要先铺垫。
- points 给 2 或 3 个，用来支撑 lead。head 不超过 8 个字。
- 如果是在比较两个说法，lead 先说出差别，points 分别讲各自用在什么情况，不要写成同义词。
- 原句只用来判断这个词在这里的意思。不要编造视频里没发生的事，不要编造音标。
- lead、head、body、example.zh 用简体中文。example.en 用自然英文。`;

const bursts = new Map<string, number[]>();

export function resetAskForTests() {
  bursts.clear();
}

function allowBurst(ip: string) {
  const now = Date.now();
  if (bursts.size > 5000) bursts.clear();
  const recent = (bursts.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 8) {
    bursts.set(ip, recent);
    return false;
  }
  recent.push(now);
  bursts.set(ip, recent);
  return true;
}

function json(cors: Record<string, string>, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function contentOf(payload: unknown) {
  if (!payload || typeof payload !== "object") return "";
  const content = (payload as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part) return String((part as { text?: unknown }).text ?? "");
      return "";
    })
    .join("");
}

function isTimeout(e: unknown) {
  return e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
}

async function callModel(fetchImpl: typeof fetch, key: string, payload: Record<string, unknown>, timeoutMs: number) {
  const run = (body: unknown) =>
    fetchImpl("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  const first = await run(payload);
  if (first.status === 400 && "response_format" in payload) {
    const rest = { ...payload };
    delete rest.response_format;
    return run(rest);
  }
  return first;
}

export async function handleAsk(
  req: Request,
  env: ExpressEnv,
  cors: Record<string, string>,
  deps?: { fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number },
): Promise<Response> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const now = deps?.now ?? (() => new Date());
  const timeoutMs = deps?.timeoutMs ?? 12_000;
  const ip = req.headers.get("CF-Connecting-IP") || "local";
  if (!allowBurst(ip)) return json(cors, 429, { error: "rate" });

  let text = "";
  try {
    text = await req.text();
  } catch {
    return json(cors, 400, { error: "bad_json" });
  }
  if (text.length > 4096) return json(cors, 413, { error: "too_long" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(cors, 400, { error: "bad_json" });
  }
  const input = validateAskInput(body);
  if (!input.ok) {
    const status = input.error === "too_long" || input.error === "term_too_long" || input.error === "sentence_too_long" ? 413 : 400;
    return json(cors, status, { error: input.error });
  }
  if (!env.XAI_API_KEY) return json(cors, 503, { error: "unconfigured" });

  const model = (env.XAI_CHAT_MODEL || ASK_DEFAULT_MODEL).trim() || ASK_DEFAULT_MODEL;
  const cacheKey = `ask/v1/${await sha256(`${model}\n${input.term}\n${input.q}\n${input.sentence}`)}.json`;
  try {
    const hit = await env.BUCKET.get(cacheKey);
    if (hit) {
      const cached = parseAsk(await hit.json());
      if (cached) return json(cors, 200, { source: "xai", model, ...cached, cached: true });
    }
  } catch {
    /* unreadable cache: fall through and try the model */
  }

  const day = now().toISOString().slice(0, 10);
  const budgetKey = `ask/_budget/${day}.json`;
  let used = 0;
  try {
    const row = (await (await env.BUCKET.get(budgetKey))?.json()) as { reqs?: number } | undefined;
    used = Number(row?.reqs ?? 0);
  } catch {
    return json(cors, 503, { error: "unavailable" });
  }
  const cap = Number((env as ExpressEnv & { ASK_DAILY?: string }).ASK_DAILY || 80);
  if (!Number.isFinite(cap) || used >= cap) return json(cors, 429, { error: "rate" });
  try {
    await env.BUCKET.put(budgetKey, JSON.stringify({ reqs: used + 1 }));
  } catch {
    return json(cors, 503, { error: "unavailable" });
  }

  const payload: Record<string, unknown> = {
    model,
    temperature: 0.2,
    max_tokens: 500,
    stream: false,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `词：${input.term}\n原句：${input.sentence || "（没有原句）"}\n问题：${input.q}` },
    ],
  };
  let upstream: Response;
  try {
    upstream = await callModel(fetchImpl, env.XAI_API_KEY, payload, timeoutMs);
  } catch (e) {
    if (isTimeout(e)) return json(cors, 504, { error: "timeout" });
    return json(cors, 502, { error: "upstream" });
  }
  if (upstream.status === 401 || upstream.status === 403) return json(cors, 503, { error: "unconfigured" });
  if (!upstream.ok) return json(cors, 502, { error: "upstream" });
  let completion: unknown;
  try {
    completion = await upstream.json();
  } catch {
    return json(cors, 502, { error: "bad_model" });
  }
  const parsed = parseAsk(contentOf(completion));
  if (!parsed) return json(cors, 502, { error: "bad_model" });
  const out = { source: "xai" as const, model, ...parsed, cached: false };
  try {
    await env.BUCKET.put(cacheKey, JSON.stringify(parsed));
  } catch {
    /* still return the answer */
  }
  return json(cors, 200, out);
}
