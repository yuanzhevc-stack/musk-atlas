import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "./model";
import { cutLesson, type CutWord } from "./studyCut";

const row = (w: string, s: number, e: number): CutWord => ({ w, s, e });

test("a period before a capital is a sentence, including plain us.", () => {
  const cut = cutLesson([
    row("Hello", 0.1, 0.4),
    row("from", 0.5, 0.7),
    row("us.", 0.8, 1.0),
    row("Is", 1.15, 1.3),
    row("there", 1.4, 1.6),
    row("more?", 1.7, 2.0),
  ]);
  assert.equal(cut.times.length, 2);
  assert.match(cut.text, /^Hello from us\.\nIs there more\?$/);
  assert.equal(parse(cut.text).sentences.length, cut.times.length);
  assert.ok(cut.ends[0] < cut.times[1]);
  assert.ok(cut.ends[0] >= 1);
});

test("a long pause does not keep playing into the next sentence", () => {
  const cut = cutLesson([
    row("Want.", 1, 1.4),
    row("Later.", 12, 12.3),
  ]);
  assert.ok(cut.ends[0] < 2);
  assert.ok(cut.ends[0] > 1.4);
});

test("U.S. stays inside the sentence and a long line splits at the later comma", () => {
  const words = ["The", "U.S.", "team,", ...Array.from({ length: 20 }, (_, i) => (i === 10 ? "ready," : "word")), "and", "then", "done."];
  const cut = cutLesson(words.map((w, i) => row(w, i * 0.2, i * 0.2 + 0.1)));
  assert.equal(parse(cut.text).sentences.length, cut.times.length);
  assert.equal(cut.text.includes("U.S. team,"), true);
  assert.match(cut.text, /ready\.\nWord /);
  assert.equal(parse(cut.text).sentences.length, cut.times.length);
});

test("a gap of 0.9s starts a paragraph and fillers drop", () => {
  const cut = cutLesson([
    row("uh", 0, 0.1),
    row("Hello.", 0.2, 0.5),
    row("Next", 2.0, 2.2),
    row("line.", 2.3, 2.6),
    row("120", 2.7, 2.8),
    row(",000", 2.8, 2.9),
    row("left.", 3.0, 3.2),
  ]);
  assert.equal(cut.text.includes("\n\n"), true);
  assert.equal(cut.text.includes("uh"), false);
  assert.equal(cut.text.includes("120,000"), true);
  assert.equal(parse(cut.text).sentences.length, cut.times.length);
  assert.equal(cut.times[0] < cut.times[1] && cut.times[1] < cut.times[2], true);
});
