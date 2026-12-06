import assert from "node:assert/strict";
import test from "node:test";
import { countSentences, deskRows, lessonProgress, type LessonRow } from "./libraryViews";
import { parse, type Item, type Lesson } from "./model";

const lessons: Lesson[] = [
  { id: "a", title: "Dan Koe", text: "hello world again", created: 10, opened: 50, yt: { v: "aaaaaaaaaaa", times: [0], kind: "manual", author: "Dan" } },
  { id: "b", title: "Notes", text: "alpha beta", created: 30, opened: 0 },
  { id: "c", title: "Space", text: "hello room", created: 20, opened: 40 },
];

const items: Record<string, Item> = {
  hello: { key: "hello", text: "hello", kind: "word", status: 5, meaning: "", notes: "", created: 1, updated: 1 },
  world: { key: "world", text: "world", kind: "word", status: 5, meaning: "", notes: "", created: 1, updated: 1 },
  again: { key: "again", text: "again", kind: "word", status: 5, meaning: "", notes: "", created: 1, updated: 1 },
  room: { key: "room", text: "room", kind: "word", status: 1, meaning: "", notes: "", created: 1, updated: 1 },
};

test("desk filters by kind and title, then sorts", () => {
  const videos = deskRows(lessons, items, { q: "", kind: "video", lane: "all", author: "", sort: "title" });
  assert.deepEqual(videos.map((row) => row.id), ["a"]);
  const named = deskRows(lessons, items, { q: "space", kind: "all", lane: "all", author: "", sort: "created" });
  assert.deepEqual(named.map((row) => row.id), ["c"]);
  const newest = deskRows(lessons, items, { q: "", kind: "all", lane: "all", author: "", sort: "created" });
  assert.deepEqual(newest.map((row) => row.id), ["b", "c", "a"]);
});

test("known lessons land in the familiar lane", () => {
  const rows = deskRows(lessons, items, { q: "", kind: "all", lane: "known", author: "", sort: "known" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.id, "a");
  assert.equal(rows[0]?.known, 100);
  const going = deskRows(lessons, {}, { q: "", kind: "text", lane: "fresh", author: "", sort: "title" }).map((row: LessonRow) => row.id);
  assert.deepEqual(going, ["b"]);
});

test("a video you left stays above one you never opened", () => {
  const watched: Lesson[] = [
    { id: "new", title: "New import", text: "one two", created: 500, opened: 0, yt: { v: "aaaaaaaaaaa", times: [0], kind: "manual", author: "Dan" } },
    { id: "left", title: "Left off", text: "one two", created: 1, opened: 40, sid: 8, yt: { v: "bbbbbbbbbbb", times: [0, 1], kind: "manual", author: "Dan" } },
    { id: "older", title: "Older", text: "one two", created: 2, opened: 20, sid: 1, yt: { v: "ccccccccccc", times: [0], kind: "manual", author: "Dan" } },
  ];
  const rows = deskRows(watched, {}, { q: "", kind: "all", lane: "all", author: "", sort: "opened" });
  assert.deepEqual(rows.map((row) => row.id), ["left", "older", "new"]);
  assert.equal(rows[0]?.sid, 8);
});

test("videos filter and sort by youtuber", () => {
  const more: Lesson[] = [
    ...lessons,
    { id: "d", title: "B talk", text: "one two", created: 5, opened: 5, yt: { v: "bbbbbbbbbbb", times: [0], kind: "asr", author: "Naval" } },
    { id: "e", title: "A talk", text: "one two", created: 6, opened: 6, yt: { v: "ccccccccccc", times: [0], kind: "asr", author: "Naval Ravikant" } },
  ];
  const naval = deskRows(more, items, { q: "", kind: "all", lane: "all", author: "Naval", sort: "opened" });
  assert.deepEqual(naval.map((row) => row.id), ["d"]);
  const ordered = deskRows(more, items, { q: "", kind: "all", lane: "all", author: "", sort: "author" });
  assert.deepEqual(ordered.map((row) => row.id), ["a", "d", "e", "b", "c"]);
});

test("sentence count matches the reader split", () => {
  const text = "Hello world. Next one.\n\nA third line.\nFourth stays.";
  assert.equal(countSentences(text), parse(text).sentences.length);
  assert.equal(countSentences(text), 4);
});

test("a watched video bar is the sentence you left, not known words", () => {
  const row: LessonRow = {
    id: "m",
    title: "Marina",
    video: true,
    author: "Lingua Marina",
    created: 1,
    opened: 5,
    sid: 23,
    sentences: 335,
    unique: 747,
    blue: 373,
    learning: 1,
    known: 50,
    lane: "going",
  };
  assert.deepEqual(lessonProgress(row), { pct: 7, label: "看到第 24 / 335 句" });
  assert.deepEqual(lessonProgress({ ...row, opened: 0, sid: undefined }), { pct: 0, label: "还没看" });
  assert.deepEqual(lessonProgress({ ...row, done: 1 }), { pct: 100, label: "已看完" });
  assert.equal(lessonProgress({ ...row, video: false }).pct, 50);
});

test("新添加 is unopened and 上次学习 is what you already opened", () => {
  const text = ["Alpha one.", "Beta two.", "Gamma three.", "Delta four."].join("\n");
  const pile: Lesson[] = [
    { id: "fresh", title: "TOEFL", text, created: 300, yt: { v: "aaaaaaaaaaa", times: [0, 1, 2, 3], kind: "asr", author: "Lingua Marina" } },
    { id: "left", title: "Marina", text, created: 100, opened: 20, sid: 0, yt: { v: "bbbbbbbbbbb", times: [0, 1, 2, 3], kind: "asr", author: "Lingua Marina" } },
    { id: "older", title: "Notes", text: "plain note", created: 200, opened: 10 },
  ];
  const added = deskRows(pile, items, { q: "", kind: "all", lane: "all", author: "", sort: "created", shelf: "added" });
  assert.deepEqual(added.map((row) => row.id), ["fresh"]);
  assert.equal(added[0]?.sentences, 4);
  const studied = deskRows(pile, items, { q: "", kind: "all", lane: "all", author: "", sort: "opened", shelf: "studied" });
  assert.deepEqual(studied.map((row) => row.id), ["left", "older"]);
  assert.deepEqual(lessonProgress(studied[0]!), { pct: 25, label: "看到第 1 / 4 句" });
});
