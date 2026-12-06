import assert from "node:assert/strict";
import test from "node:test";
import { splitParts, studyFileOk, STUDY_PART, uploadStudy } from "./studyUpload";

test("parts stay under the worker body limit and the last part can be short", () => {
  assert.deepEqual(splitParts(0), []);
  assert.deepEqual(splitParts(1000), [{ start: 0, end: 1000 }]);
  const parts = splitParts(STUDY_PART + 10);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].end - parts[0].start, STUDY_PART);
  assert.equal(parts[1].end - parts[1].start, 10);
});

test("a file taller than 720 is refused before upload", () => {
  assert.equal(studyFileOk({ size: 3_000_000, height: 1080, duration: 60 }), "高度超过 720。先压到 720p 再上传。");
  assert.equal(studyFileOk({ size: 3_000_000, height: 480, duration: 60 }), null);
  assert.equal(studyFileOk({ size: 3_000_000, height: 480, duration: 4 * 60 * 60 }), null);
  assert.equal(studyFileOk({ size: 100, height: 480, duration: 60 }), "文件太小。");
});

test("several parts go up at the same time", async () => {
  let open = 0;
  let max = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/study/start")) return json({ v: "abcdefghijk", uploadId: "up" });
    if (url.includes("/study/part")) {
      open += 1;
      max = Math.max(max, open);
      await new Promise((resolve) => setTimeout(resolve, 30));
      open -= 1;
      const part = Number(new URL(url).searchParams.get("part"));
      return json({ partNumber: part, etag: `e${part}` });
    }
    if (url.endsWith("/study/complete")) {
      const body = JSON.parse(String(init?.body)) as { parts: { partNumber: number }[] };
      assert.deepEqual(body.parts.map((part) => part.partNumber), [1, 2, 3, 4]);
      return json({ ok: true });
    }
    if (url.endsWith("/study/cut")) return json({ v: "abcdefghijk", text: "Hello.", times: [0.1] });
    return json({ ok: true });
  };
  const lesson = await uploadStudy(new Blob([new Uint8Array(STUDY_PART * 4)]), "token", { height: 720, duration: 60 }, () => {}, fetchImpl);
  assert.equal(lesson.text, "Hello.");
  assert.ok(max >= 4);
});
