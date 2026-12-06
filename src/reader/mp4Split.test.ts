import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PART_BUDGET, clarityNote, formatBytes, openMp4, pieceBlob, suggestParts, type ByteReader } from "./mp4Split";

test("part count follows the upload budget", () => {
  assert.equal(suggestParts(380 * 1024 * 1024), 4);
  assert.equal(suggestParts(PART_BUDGET), 1);
  assert.equal(suggestParts(PART_BUDGET + 1), 2);
  assert.equal(suggestParts(0), 1);
  assert.match(formatBytes(380 * 1024 * 1024), /^380\.0 MB$/);
  assert.match(clarityNote(480), /480p/);
  assert.match(clarityNote(360), /低于 480p/);
  assert.match(clarityNote(720), /不会压到 480p/);
});

test("a progressive mp4 splits without dropping samples or re-encoding", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp4-split-"));
  for (const fast of [false, true]) {
    const src = join(dir, fast ? "fast.mp4" : "end.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=640x480:rate=30:duration=12",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=12",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0",
      "-c:a", "aac", "-b:a", "64k",
      ...(fast ? ["-movflags", "+faststart"] : []),
      "-shortest", src,
    ]);
    const buf = readFileSync(src);
    const opened = await openMp4(bufferReader(buf));
    assert.equal(opened.height, 480);
    assert.ok(opened.durationSec > 11 && opened.durationSec < 13);
    const one = opened.pieces(1);
    assert.equal(one.length, 1);
    const parts = opened.pieces(4);
    assert.ok(parts.length >= 2 && parts.length <= 4);
    assert.equal(parts.reduce((n, p) => n + p.videoSamples, 0), one[0].videoSamples);
    assert.equal(parts.reduce((n, p) => n + p.audioSamples, 0), one[0].audioSamples);
    for (const part of parts) {
      assert.ok(part.bytes < buf.length);
      assert.ok(part.videoSamples > 0);
      const out = join(dir, `${fast ? "f" : "e"}-${part.index}.mp4`);
      writeFileSync(out, Buffer.from(await pieceBlob(new Blob([buf]), part).arrayBuffer()));
      execFileSync("ffmpeg", ["-v", "error", "-i", out, "-f", "null", "-"]);
      const again = await openMp4(bufferReader(readFileSync(out)));
      assert.equal(again.height, 480);
      assert.equal(again.pieces(1)[0].videoSamples, part.videoSamples);
    }
  }
});

function bufferReader(buf: Uint8Array): ByteReader {
  return {
    size: buf.length,
    async read(start, end) {
      return buf.subarray(start, end);
    },
  };
}
