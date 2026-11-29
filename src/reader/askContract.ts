/** Shared contract for “问 AI” on a saved word. The worker and the browser both parse it,
 *  so a bad model payload cannot be stored as if it were an answer. */

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const EN = /[A-Za-z]/;

export const ASK_LIMITS = {
  term: 80,
  q: 160,
  sentence: 280,
  lead: 90,
  head: 16,
  body: 100,
  exampleEn: 140,
  exampleZh: 80,
  points: 3,
} as const;

export interface AskPoint {
  head: string;
  body: string;
}

export interface AskExample {
  en: string;
  zh: string;
}

/** Pyramid: the lead is the answer. Points support it. The example is optional. */
export interface AskBody {
  lead: string;
  points: AskPoint[];
  example?: AskExample;
}

export type AskInput =
  | { ok: true; term: string; q: string; sentence: string }
  | { ok: false; error: "bad_json" | "empty" | "too_long" | "term_too_long" | "sentence_too_long" };

export function normalizeAskField(value: unknown) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(value: unknown, max: number) {
  return normalizeAskField(value).slice(0, max);
}

export function validateAskInput(body: unknown): AskInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "bad_json" };
  const rec = body as { term?: unknown; q?: unknown; sentence?: unknown };
  const term = normalizeAskField(rec.term);
  const q = normalizeAskField(rec.q);
  const sentence = normalizeAskField(rec.sentence ?? "");
  if (!term || !q) return { ok: false, error: "empty" };
  if (term.length > ASK_LIMITS.term) return { ok: false, error: "term_too_long" };
  if (q.length > ASK_LIMITS.q) return { ok: false, error: "too_long" };
  if (sentence.length > ASK_LIMITS.sentence) return { ok: false, error: "sentence_too_long" };
  return { ok: true, term, q, sentence };
}

function exampleOf(value: unknown): AskExample | undefined {
  if (!value || typeof value !== "object") return undefined;
  const rec = value as { en?: unknown; zh?: unknown };
  const en = clip(rec.en, ASK_LIMITS.exampleEn);
  const zh = clip(rec.zh, ASK_LIMITS.exampleZh);
  if (!EN.test(en) || CJK.test(en) || !CJK.test(zh)) return undefined;
  return { en, zh };
}

/** Accept a model string (optionally fenced) or an object. Drops every unknown field. */
export function parseAsk(raw: unknown): AskBody | null {
  let value = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as { lead?: unknown; points?: unknown; example?: unknown };
  const lead = clip(rec.lead, ASK_LIMITS.lead);
  if (!CJK.test(lead)) return null;
  if (!Array.isArray(rec.points)) return null;
  const points: AskPoint[] = [];
  for (const row of rec.points) {
    if (points.length >= ASK_LIMITS.points) break;
    if (!row || typeof row !== "object") continue;
    const point = row as { head?: unknown; body?: unknown };
    const head = clip(point.head, ASK_LIMITS.head);
    const body = clip(point.body, ASK_LIMITS.body);
    if (!CJK.test(head) || !CJK.test(body)) continue;
    points.push({ head, body });
  }
  if (!points.length) return null;
  const example = exampleOf(rec.example);
  return example ? { lead, points, example } : { lead, points };
}
