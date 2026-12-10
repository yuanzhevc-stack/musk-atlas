/** Study cut: a real sentence end, then a length split only at a junction that can end and start.
 *  Word rows are {w, s, e}. Same rules as the Marina desk cut. */
export interface CutWord {
  w: string;
  s: number;
  e: number;
}

const WORD = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
const CONJ = new Set(["and", "but", "or", "so", "because", "when", "if"]);
const NO_END = new Set(
  "a an the to of in on for and or but with from that this into about like as at by if so than then your my our their his her its is are was were be been being have has had do does did will would can could should just very more most not no nor because which who when where what how why after before although though while during through over under between without within also even really".split(" "),
);
const NO_START = new Set("of the a an to from in on for with as at by into about that".split(" "));
const ABBR = new Set("mr mrs ms dr prof sr jr st vs etc eg ie e.g i.e cf al approx no vol fig inc ltd co u.s u.k a.m p.m".split(" "));
const FILLER = new Set(["uh", "um", "hmm", "uhh", "umm", "mm", "mhm"]);
const MAX_WORDS = 22;
const PARA_GAP = 0.9;
const TAIL = 0.12;
const GUARD = 0.05;

/** Stop when this sentence's last word has finished. Do not run up to the next sentence, and do not cut the last word if the next stamp is early. */
export function spokenEnd(start: number, lastEnd: number, nextStart?: number): number {
  let end = lastEnd + TAIL;
  if (nextStart != null && Number.isFinite(nextStart) && nextStart > start && nextStart > lastEnd + GUARD) {
    end = Math.min(end, nextStart - GUARD);
  }
  if (end < lastEnd) end = lastEnd;
  if (end < start + 0.2) end = start + 0.2;
  return Math.round(end * 100) / 100;
}

function bare(token: string): string {
  return token.replace(/[^A-Za-z']/g, "").toLowerCase();
}

function spoken(text: string): number {
  return text.match(WORD)?.length ?? 0;
}

function isSentenceEnd(token: string): boolean {
  const t = token.trim();
  const m = /([.!?…])["'”’)\]]*$/.exec(t);
  if (!m) return false;
  const punct = m[1];
  const core = t.replace(/[.!?…"'"”’)\]]+$/g, "");
  const low = core.toLowerCase().replace(/\.+$/g, "");
  if (ABBR.has(low)) return false;
  if (low.includes(".") && ["ie", "eg", "us", "uk", "am", "pm", "usa"].includes(low.replace(/\./g, ""))) return false;
  if (/^[A-Za-z]$/.test(core)) return punct === "!" || punct === "?";
  if (/^([A-Za-z]\.)+[A-Za-z]?$/.test(core)) return false;
  return true;
}

function startsSentence(token: string): boolean {
  const t = token.replace(/^["'“‘([\]]+/, "");
  return t.length > 0 && (t[0] !== t[0].toLowerCase() || /\d/.test(t[0]));
}

function canEnd(token: string): boolean {
  const b = bare(token);
  return b.length > 0 && !NO_END.has(b);
}

function canStart(token: string): boolean {
  const b = bare(token);
  return b.length > 0 && !NO_START.has(b);
}

export function tidy(text: string): string {
  let out = text.replace(/\s+/g, " ").trim().replace(/\s+([,.!?;:])/g, "$1").replace(/\s+-\s*/g, "-");
  if (!out) return out;
  out = out.replace(/\b[Ii](['’](?:m|ll|ve|d|re))\b/g, (_all, tail: string) => "I" + tail.toLowerCase());
  out = out.replace(/\bi\b/g, "I");
  if (out[0] === out[0].toLowerCase() && out[0] !== out[0].toUpperCase()) out = out[0].toUpperCase() + out.slice(1);
  out = out.replace(/[,;:]+\s*$/g, ".");
  if (!/[.!?…]["'”’)\]]*$/.test(out)) out += ".";
  return out;
}

function joinTokens(words: CutWord[]): CutWord[] {
  const raw: CutWord[] = [];
  for (const w of words) {
    const tok = w.w.trim();
    if (!tok || (tok.startsWith("[") && tok.endsWith("]"))) continue;
    raw.push({ w: tok, s: w.s, e: w.e });
  }
  const rows: CutWord[] = [];
  for (let i = 0; i < raw.length; i++) {
    const tok = raw[i].w;
    if (FILLER.has(bare(tok)) && !/[.!?]/.test(tok)) continue;
    const nxt = raw[i + 1]?.w;
    if (nxt && (/^,\d+$/.test(nxt) || (nxt.startsWith("-") && !nxt.startsWith("--")) || (/^\$?\d+$/.test(tok) && /^\.\d/.test(nxt)))) {
      rows.push({ w: tok + nxt, s: raw[i].s, e: raw[i + 1].e });
      i++;
      continue;
    }
    rows.push(raw[i]);
  }
  return rows;
}

function semanticGroups(rows: CutWord[]): CutWord[][] {
  const groups: CutWord[][] = [];
  let buf: CutWord[] = [];
  rows.forEach((w, i) => {
    buf.push(w);
    const nxt = rows[i + 1];
    if (isSentenceEnd(w.w) && (!nxt || startsSentence(nxt.w))) {
      groups.push(buf);
      buf = [];
    }
  });
  if (buf.length) groups.push(buf);
  return groups;
}

function candidates(buf: CutWord[]): { k: number; comma: boolean }[] {
  const out: { k: number; comma: boolean }[] = [];
  for (let k = 1; k < buf.length; k++) {
    const left = buf[k - 1];
    const right = buf[k];
    const comma = /[,;:]$/.test(left.w.trim());
    const conj = CONJ.has(bare(right.w));
    const pause = right.s - left.e >= 0.35;
    if (!(comma || conj || pause) || !canEnd(left.w) || !canStart(right.w)) continue;
    out.push({ k, comma });
  }
  return out;
}

function splitLong(buf: CutWord[]): CutWord[][] {
  if (spoken(buf.map((w) => w.w).join(" ")) <= MAX_WORDS) return [buf];
  const cands = candidates(buf);
  const under = cands.filter((c) => spoken(buf.slice(0, c.k).map((w) => w.w).join(" ")) <= MAX_WORDS);
  const strong = under.filter((c) => c.comma).map((c) => c.k);
  const weak = under.map((c) => c.k);
  let k = 0;
  if (strong.length) k = Math.max(...strong);
  else if (weak.length) k = Math.max(...weak);
  else if (cands.length) {
    k = cands
      .map((c) => ({ k: c.k, dist: Math.abs(spoken(buf.slice(0, c.k).map((w) => w.w).join(" ")) - MAX_WORDS) }))
      .sort((a, b) => a.dist - b.dist || a.k - b.k)[0].k;
  } else return [buf];
  const left = buf.slice(0, k);
  const right = buf.slice(k);
  if (!left.length || !right.length) return [buf];
  return [...splitLong(left), ...splitLong(right)];
}

export function cutLesson(words: CutWord[]): { text: string; times: number[]; ends: number[] } {
  const pieces: CutWord[][] = [];
  for (const group of semanticGroups(joinTokens(words))) pieces.push(...splitLong(group));
  const lines: { text: string; t: number; e: number }[] = [];
  pieces.forEach((piece, i) => {
    const text = tidy(piece.map((w) => w.w).join(" "));
    if (!text) return;
    const next = pieces[i + 1]?.[0]?.s;
    lines.push({ text, t: piece[0].s, e: spokenEnd(piece[0].s, piece[piece.length - 1].e, next) });
  });
  const paras: string[][] = [];
  let para: string[] = [];
  const times: number[] = [];
  const ends: number[] = [];
  let last = -0.1;
  lines.forEach((line, i) => {
    let t = Math.round(line.t * 10) / 10;
    if (t <= last) t = Math.round((last + 0.1) * 10) / 10;
    last = t;
    if (para.length && line.t - lines[i - 1].e >= PARA_GAP) {
      paras.push(para);
      para = [];
    }
    para.push(line.text);
    times.push(t);
    ends.push(Math.max(line.e, Math.round((t + 0.2) * 100) / 100));
  });
  if (para.length) paras.push(para);
  return { text: paras.map((p) => p.join("\n")).join("\n\n"), times, ends };
}
