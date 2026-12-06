import assert from "node:assert/strict";
import test from "node:test";
import { splitParts, studyFileOk, STUDY_PART } from "./studyUpload";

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
  assert.equal(studyFileOk({ size: 100, height: 480, duration: 60 }), "文件太小。");
});
