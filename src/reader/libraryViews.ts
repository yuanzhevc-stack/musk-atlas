/** How the reading desk shows lessons: gallery, table, or board, plus filter, sort, and shelves. */
import { lessonStats, splitSentences, type Item, type Lesson } from "./model";

export const DESK_VIEWS = ["gallery", "table", "board"] as const;
export type DeskView = (typeof DESK_VIEWS)[number];

export const KIND_FILTERS = ["all", "video", "text"] as const;
export type KindFilter = (typeof KIND_FILTERS)[number];

export const LANES = ["fresh", "going", "known"] as const;
export type Lane = (typeof LANES)[number];

export const LESSON_SORTS = ["opened", "created", "title", "author", "known", "blue"] as const;
export type LessonSort = (typeof LESSON_SORTS)[number];

/** all = the current list. added = never opened. studied = opened at least once. */
export const SHELVES = ["all", "added", "studied"] as const;
export type Shelf = (typeof SHELVES)[number];

export const VIEW_LABEL: Record<DeskView, string> = { gallery: "画廊", table: "表格", board: "看板" };
export const KIND_LABEL: Record<KindFilter, string> = { all: "全部", video: "视频", text: "文本" };
export const LANE_LABEL: Record<Lane, string> = { fresh: "未开始", going: "进行中", known: "已熟悉" };
export const SHELF_LABEL: Record<Shelf, string> = { all: "全部", added: "新添加", studied: "上次学习" };
export const SORT_LABEL: Record<LessonSort, string> = {
  opened: "最近打开",
  created: "最近加入",
  title: "标题",
  author: "作者",
  known: "已知比例",
  blue: "生词最多",
};

export interface LessonRow {
  id: string;
  title: string;
  video: boolean;
  author: string;
  created: number;
  opened: number;
  /** Sentence index saved when the lesson was left. */
  sid?: number;
  /** Set when the last sentence's 下一句 finished the video. */
  done?: number;
  /** Sentences in the lesson text. The watch bar uses this, not known words. */
  sentences: number;
  unique: number;
  blue: number;
  learning: number;
  known: number;
  lane: Lane;
}

export interface DeskQuery {
  q: string;
  kind: KindFilter;
  lane: Lane | "all";
  /** Empty means every author. Compared to `yt.author`. */
  author: string;
  sort: LessonSort;
  /** Missing means every lesson. */
  shelf?: Shelf;
}

const VIDEO = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?v=|shorts\/|embed\/|live\/|v\/))([A-Za-z0-9_-]{11})/;

function looksLikeVideo(lesson: Lesson) {
  if (lesson.yt) return true;
  const url = lesson.url?.trim() ?? "";
  return /^[A-Za-z0-9_-]{11}$/.test(url) || VIDEO.test(url);
}

/** Same sentence breaks as parse(), without building tokens. */
export function countSentences(text: string): number {
  const paras = text.replace(/\r/g, "").split(/\n\s*\n/);
  let n = 0;
  for (const raw of paras) {
    const p = raw.trim();
    if (!p) continue;
    for (const line of p.split("\n")) {
      const t = line.trim();
      if (t) n += splitSentences(t).length;
    }
  }
  return n;
}

export function lessonRow(lesson: Lesson, items: Record<string, Item>): LessonRow {
  const stats = lessonStats(lesson.text, items);
  const known = stats.unique ? Math.round(((stats.unique - stats.blue - stats.learning) / stats.unique) * 100) : 0;
  const opened = lesson.opened ?? 0;
  const lane: Lane = known >= 70 && stats.unique > 0 ? "known" : opened > 0 || known > 0 || stats.learning > 0 ? "going" : "fresh";
  return {
    id: lesson.id,
    title: lesson.title || "未命名",
    video: looksLikeVideo(lesson),
    author: lesson.yt?.author ?? "",
    created: lesson.created,
    opened,
    sid: lesson.sid,
    done: lesson.done,
    sentences: countSentences(lesson.text),
    unique: stats.unique,
    blue: stats.blue,
    learning: stats.learning,
    known,
    lane,
  };
}

export function videoAuthors(lessons: Lesson[]): string[] {
  const names = new Set<string>();
  for (const lesson of lessons) {
    const name = lesson.yt?.author?.trim();
    if (name) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b, "zh"));
}

function sameAuthor(row: string, picked: string) {
  return row.trim().toLowerCase() === picked.trim().toLowerCase();
}

export function filterLessons(rows: LessonRow[], query: Pick<DeskQuery, "q" | "kind" | "lane" | "author">): LessonRow[] {
  const q = query.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (query.kind === "video" && !row.video) return false;
    if (query.kind === "text" && row.video) return false;
    if (query.lane !== "all" && row.lane !== query.lane) return false;
    if (query.author && !sameAuthor(row.author, query.author)) return false;
    if (!q) return true;
    return `${row.title} ${row.author}`.toLowerCase().includes(q);
  });
}

export function sortLessons(rows: LessonRow[], sort: LessonSort): LessonRow[] {
  const copy = [...rows];
  const byTitle = (a: LessonRow, b: LessonRow) => a.title.localeCompare(b.title, "zh");
  copy.sort((a, b) => {
    if (sort === "title") return byTitle(a, b);
    if (sort === "author") {
      const aa = a.author.trim();
      const bb = b.author.trim();
      if (!aa !== !bb) return aa ? -1 : 1;
      return aa.localeCompare(bb, "zh") || byTitle(a, b);
    }
    if (sort === "created") return b.created - a.created || byTitle(a, b);
    if (sort === "known") return b.known - a.known || byTitle(a, b);
    if (sort === "blue") return b.blue - a.blue || byTitle(a, b);
    const aSeen = a.opened > 0;
    const bSeen = b.opened > 0;
    if (aSeen !== bSeen) return aSeen ? -1 : 1;
    if (aSeen && bSeen) return b.opened - a.opened || byTitle(a, b);
    return b.created - a.created || byTitle(a, b);
  });
  return copy;
}

/** Green bar under a card. Videos are how far you watched. Text stays the known-word share. */
export function lessonProgress(row: LessonRow): { pct: number; label: string } {
  if (row.video) {
    if (row.done) return { pct: 100, label: "已看完" };
    if (row.opened > 0 && row.sentences > 0) {
      const at = Math.min(row.sentences, Math.max(1, (row.sid ?? 0) + 1));
      return { pct: Math.round((at / row.sentences) * 100), label: `看到第 ${at} / ${row.sentences} 句` };
    }
    if (row.opened > 0) return { pct: 0, label: `看到第 ${(row.sid ?? 0) + 1} 句` };
    return { pct: 0, label: "还没看" };
  }
  return { pct: row.known, label: `${LANE_LABEL[row.lane]} · ${row.known}% 已知` };
}

function onShelf(row: LessonRow, shelf: Shelf | undefined) {
  if (shelf === "added") return !(row.opened > 0) && !row.done;
  if (shelf === "studied") return row.opened > 0 || !!row.done;
  return true;
}

export function deskRows(lessons: Lesson[], items: Record<string, Item>, query: DeskQuery): LessonRow[] {
  const rows = filterLessons(lessons.map((lesson) => lessonRow(lesson, items)), query).filter((row) => onShelf(row, query.shelf));
  return sortLessons(rows, query.sort);
}
