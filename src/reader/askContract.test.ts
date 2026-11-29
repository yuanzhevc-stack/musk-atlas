import assert from "node:assert/strict";
import test from "node:test";
import { parseAsk, validateAskInput } from "./askContract";

test("a pyramid answer keeps the lead, at most three points, and drops junk", () => {
  const parsed = parseAsk({
    lead: "这里的 stumbled on 是偶然发现，不是被绊倒。",
    points: [
      { head: "偶然发现", body: "后面接想法、机会、事实，不是路上的石头。" },
      { head: "和 come across", body: "come across 也是偶遇，但更常接人或具体的东西。" },
      { head: "第三点", body: "都不是故意去找。" },
      { head: "丢掉", body: "超过三个的不要。" },
    ],
    example: { en: "I stumbled on the idea.", zh: "我偶然发现了这个想法。" },
    fake: true,
  });
  assert.equal(parsed?.points.length, 3);
  assert.equal(parsed?.example?.en, "I stumbled on the idea.");
  assert.equal("fake" in (parsed ?? {}), false);
  assert.equal(parseAsk({ lead: "only english", points: [{ head: "点", body: "中文" }] }), null);
  assert.equal(parseAsk({ lead: "只有结论没有支撑。", points: [] }), null);
});

test("the question can mix chinese and english, and empty input is refused", () => {
  const ok = validateAskInput({ term: "stumbled on", q: "和 come across 区别是什么", sentence: "I stumbled on that." });
  assert.equal(ok.ok, true);
  assert.equal(validateAskInput({ term: "", q: "为什么" }).ok, false);
  assert.equal(validateAskInput({ term: "stumbled on", q: "" }).ok, false);
});
