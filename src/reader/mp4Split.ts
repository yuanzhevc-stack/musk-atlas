/** Split a progressive MP4 into smaller files without re-encoding.

Grok's upload cap is about 100MB. 480p is the floor we keep: this only cuts,
it never scales the picture down. Sample bytes stay in the original file and
are referenced with slices, so a 380MB video is not copied into memory.
*/

export const UPLOAD_LIMIT = 100 * 1024 * 1024;
/** Stay under the cap after the new file header and a bit of keyframe slack. */
export const PART_BUDGET = 95 * 1024 * 1024;

export interface ByteReader {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export interface SplitPiece {
  index: number;
  startSec: number;
  endSec: number;
  bytes: number;
  videoSamples: number;
  audioSamples: number;
  header: Uint8Array;
  ranges: { start: number; end: number }[];
}

export interface OpenedMp4 {
  durationSec: number;
  width: number;
  height: number;
  pieces(parts: number): SplitPiece[];
}

interface Sample {
  offset: number;
  size: number;
  dts: number;
  dur: number;
  ctts: number;
  key: boolean;
  desc: number;
  /** Byte index of this sample's stco entry while the header is being written. */
  slot?: number;
}

interface Track {
  id: number;
  kind: "vide" | "soun";
  timescale: number;
  language: number;
  width: number;
  height: number;
  hdlr: Uint8Array;
  stsd: Uint8Array;
  samples: Sample[];
}

/** How many pieces a file needs so each one can clear a ~100MB upload. */
export function suggestParts(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 1;
  return Math.max(1, Math.ceil(bytes / PART_BUDGET));
}

export function clarityNote(height: number): string {
  if (!height) return "没有读到画面高度。只切开，不会重编码。";
  if (height < 480) return `画面高度 ${height}，已经低于 480p。只切开，不会放大，也不会再压。`;
  if (height === 480) return "480p。只切开，清晰度不变。";
  return `画面高度 ${height}，高于 480p。只切开，不会压到 480p 以下。`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const r = s % 60;
  if (h) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function readerFromFile(file: File): ByteReader {
  return {
    size: file.size,
    async read(start, end) {
      return new Uint8Array(await file.slice(start, end).arrayBuffer());
    },
  };
}

export function pieceBlob(source: Blob, piece: SplitPiece): Blob {
  const parts: BlobPart[] = [piece.header as BlobPart];
  for (const range of piece.ranges) parts.push(source.slice(range.start, range.end));
  return new Blob(parts, { type: "video/mp4" });
}

export async function openMp4(reader: ByteReader): Promise<OpenedMp4> {
  const { ftyp, moov } = await readAtoms(reader);
  const tracks = parseMoov(moov);
  const video = tracks.find((t) => t.kind === "vide");
  if (!video || !video.samples.length) throw new Error("这份 MP4 没有可用的视频轨。");
  const audio = tracks.find((t) => t.kind === "soun" && t.samples.length);
  const origin = video.samples[0].dts;
  const end = video.samples[video.samples.length - 1];
  const endTick = end.dts + end.dur;
  if (endTick <= origin || video.timescale <= 0) throw new Error("读不出视频时长。");
  return {
    durationSec: (endTick - origin) / video.timescale,
    width: video.width,
    height: video.height,
    pieces(parts: number) {
      const cuts = cutPoints(video, clampParts(parts));
      return cuts.slice(0, -1).map((start, index) => buildPiece(ftyp, video, audio, start, cuts[index + 1], index, index === cuts.length - 2));
    },
  };
}

function clampParts(parts: number): number {
  if (!Number.isFinite(parts)) return 1;
  return Math.max(1, Math.min(40, Math.floor(parts)));
}

async function readAtoms(reader: ByteReader): Promise<{ ftyp: Uint8Array; moov: Uint8Array }> {
  if (reader.size < 8) throw new Error("文件太小，不是视频。");
  let pos = 0;
  let ftyp: Uint8Array | null = null;
  let moov: Uint8Array | null = null;
  while (pos + 8 <= reader.size) {
    const head = await reader.read(pos, Math.min(reader.size, pos + 16));
    if (head.length < 8) break;
    let size = u32(head, 0);
    let headerLen = 8;
    if (size === 1) {
      if (head.length < 16) throw new Error("视频文件头坏了。");
      size = u64(head, 8);
      headerLen = 16;
    } else if (size === 0) size = reader.size - pos;
    if (!Number.isFinite(size) || size < headerLen) throw new Error("视频文件头坏了。");
    const type = fourccAt(head, 4);
    if (type === "moof") throw new Error("这是分段 MP4。请先存成普通 MP4 再切。");
    if (type === "ftyp" || type === "moov") {
      const box = await reader.read(pos, pos + size);
      if (box.length !== size) throw new Error("视频文件头不完整。");
      if (type === "ftyp") ftyp = box;
      else moov = box;
    }
    pos += size;
    if (ftyp && moov) break;
  }
  if (!ftyp || !moov) throw new Error("这不是普通 MP4。请先存成 MP4 再切。");
  return { ftyp, moov };
}

interface Box {
  type: string;
  start: number;
  size: number;
  headerLen: number;
}

function listBoxes(data: Uint8Array, start: number, end: number): Box[] {
  const out: Box[] = [];
  let i = start;
  while (i + 8 <= end) {
    let size = u32(data, i);
    let headerLen = 8;
    if (size === 1) {
      if (i + 16 > end) break;
      size = u64(data, i + 8);
      headerLen = 16;
    } else if (size === 0) size = end - i;
    if (size < headerLen || i + size > end) break;
    out.push({ type: fourccAt(data, i + 4), start: i, size, headerLen });
    i += size;
  }
  return out;
}

function children(data: Uint8Array, box: Box): Box[] {
  return listBoxes(data, box.start + box.headerLen, box.start + box.size);
}

function findChild(data: Uint8Array, box: Box, type: string): Box | undefined {
  return children(data, box).find((b) => b.type === type);
}

function parseMoov(moov: Uint8Array): Track[] {
  const root = { type: "moov", start: 0, size: moov.length, headerLen: moov[0] === 0 && u32(moov, 0) === 1 ? 16 : 8 };
  const tracks: Track[] = [];
  for (const trak of children(moov, root)) {
    if (trak.type !== "trak") continue;
    const track = parseTrak(moov, trak);
    if (track) tracks.push(track);
  }
  return tracks;
}

function parseTrak(data: Uint8Array, trak: Box): Track | null {
  const tkhd = findChild(data, trak, "tkhd");
  const mdia = findChild(data, trak, "mdia");
  if (!tkhd || !mdia) return null;
  const mdhd = findChild(data, mdia, "mdhd");
  const hdlr = findChild(data, mdia, "hdlr");
  const minf = findChild(data, mdia, "minf");
  const stbl = minf && findChild(data, minf, "stbl");
  if (!mdhd || !hdlr || !stbl) return null;
  const kind = handlerKind(data, hdlr);
  if (kind !== "vide" && kind !== "soun") return null;
  const stsd = findChild(data, stbl, "stsd");
  const stts = findChild(data, stbl, "stts");
  const stsc = findChild(data, stbl, "stsc");
  const stsz = findChild(data, stbl, "stsz");
  const stco = findChild(data, stbl, "stco") ?? findChild(data, stbl, "co64");
  if (!stsd || !stts || !stsc || !stsz || !stco) return null;
  const timing = readMdhd(data, mdhd);
  const wh = kind === "vide" ? readSize(data, tkhd, stsd) : { width: 0, height: 0 };
  const samples = readSamples(data, stts, stsc, stsz, stco, findChild(data, stbl, "stss"), findChild(data, stbl, "ctts"), kind === "vide");
  return {
    id: readTrackId(data, tkhd),
    kind,
    timescale: timing.timescale,
    language: timing.language,
    width: wh.width,
    height: wh.height,
    hdlr: data.slice(hdlr.start, hdlr.start + hdlr.size),
    stsd: data.slice(stsd.start, stsd.start + stsd.size),
    samples,
  };
}

function handlerKind(data: Uint8Array, hdlr: Box): string {
  const at = hdlr.start + hdlr.headerLen + 8;
  if (at + 4 > data.length) return "";
  return fourccAt(data, at);
}

function readTrackId(data: Uint8Array, tkhd: Box): number {
  const version = data[tkhd.start + tkhd.headerLen];
  const at = tkhd.start + tkhd.headerLen + (version === 1 ? 20 : 12);
  return u32(data, at);
}

function readMdhd(data: Uint8Array, mdhd: Box): { timescale: number; language: number } {
  const version = data[mdhd.start + mdhd.headerLen];
  const base = mdhd.start + mdhd.headerLen + 4;
  if (version === 1) return { timescale: u32(data, base + 16), language: u16(data, base + 28) };
  return { timescale: u32(data, base + 8), language: u16(data, base + 16) };
}

function readSize(data: Uint8Array, tkhd: Box, stsd: Box): { width: number; height: number } {
  const end = tkhd.start + tkhd.size;
  const width = u32(data, end - 8) >> 16;
  const height = u32(data, end - 4) >> 16;
  if (width && height) return { width, height };
  const entry = stsd.start + stsd.headerLen + 8;
  if (entry + 36 <= data.length) return { width: u16(data, entry + 32), height: u16(data, entry + 34) };
  return { width, height };
}

function readSamples(data: Uint8Array, stts: Box, stsc: Box, stsz: Box, stco: Box, stss: Box | undefined, ctts: Box | undefined, video: boolean): Sample[] {
  const deltas = runs(data, stts, 2);
  const chunks = runs(data, stsc, 3);
  const offsets = readChunkOffsets(data, stco);
  const cttsRuns = ctts ? runs(data, ctts, 2) : [];
  const sizes = readSizes(data, stsz);
  const keys = new Set(stss ? tableU32(data, stss) : []);
  const perChunk = new Array<number>(offsets.length).fill(0);
  const descChunk = new Array<number>(offsets.length).fill(1);
  for (let i = 0; i < chunks.length; i += 3) {
    const from = chunks[i] - 1;
    const to = i + 3 < chunks.length ? chunks[i + 3] - 1 : offsets.length;
    for (let c = from; c < to; c++) {
      perChunk[c] = chunks[i + 1];
      descChunk[c] = chunks[i + 2] || 1;
    }
  }
  const samples: Sample[] = [];
  let dts = 0;
  let si = 0;
  let di = 0;
  let left = deltas[0] ?? 0;
  let delta = deltas[1] ?? 0;
  let ci = 0;
  let cleft = cttsRuns[0] ?? 0;
  let coff = cttsRuns.length ? i32(u32n(cttsRuns[1] ?? 0)) : 0;
  for (let c = 0; c < offsets.length; c++) {
    let off = offsets[c];
    for (let k = 0; k < perChunk[c]; k++) {
      const size = sizes.def || sizes.list[si] || 0;
      samples.push({
        offset: off,
        size,
        dts,
        dur: delta,
        ctts: cleft ? coff : 0,
        key: keys.size ? keys.has(si + 1) : true,
        desc: descChunk[c],
      });
      off += size;
      dts += delta;
      si++;
      if (--left === 0 && di + 2 < deltas.length) {
        di += 2;
        left = deltas[di];
        delta = deltas[di + 1];
      }
      if (cttsRuns.length && --cleft === 0 && ci + 2 < cttsRuns.length) {
        ci += 2;
        cleft = cttsRuns[ci];
        coff = i32(u32n(cttsRuns[ci + 1]));
      }
    }
  }
  if (video && keys.size && samples[0] && !samples[0].key && keys.has(1)) samples[0].key = true;
  return samples;
}

function cutPoints(video: Track, parts: number): number[] {
  const origin = video.samples[0].dts;
  const endTick = video.samples[video.samples.length - 1].dts + video.samples[video.samples.length - 1].dur;
  const span = endTick - origin;
  const keys = video.samples.filter((s) => s.key).map((s) => s.dts);
  const cuts = [origin];
  for (let i = 1; i < parts; i++) {
    const target = origin + Math.round((span * i) / parts);
    let kf = -1;
    for (const t of keys) if (t <= target) kf = t;
    if (kf <= cuts[cuts.length - 1]) {
      const next = keys.find((t) => t > cuts[cuts.length - 1]);
      if (next == null || next >= endTick) break;
      kf = next;
    }
    if (kf > cuts[cuts.length - 1] && kf < endTick) cuts.push(kf);
  }
  cuts.push(endTick);
  return cuts;
}

function buildPiece(ftyp: Uint8Array, video: Track, audio: Track | undefined, start: number, end: number, index: number, last: boolean): SplitPiece {
  const vSamples = take(video, start, end, last).map((s) => ({ ...s, dts: s.dts - start }));
  const aOrigin = audio ? Math.round((start * audio.timescale) / video.timescale) : 0;
  const aEnd = audio ? Math.round((end * audio.timescale) / video.timescale) : 0;
  const aSamples = audio
    ? takeTicks(audio, aOrigin, aEnd, last).map((s) => ({ ...s, dts: s.dts - aOrigin }))
    : [];
  const payload = [...vSamples, ...aSamples].reduce((n, s) => n + s.size, 0);
  const header = writeMp4(ftyp, video, vSamples, audio, aSamples, payload);
  const ranges = mergeRanges([...vSamples, ...aSamples]);
  const media = ranges.reduce((n, r) => n + (r.end - r.start), 0);
  return {
    index,
    startSec: (start - video.samples[0].dts) / video.timescale,
    endSec: (end - video.samples[0].dts) / video.timescale,
    bytes: header.length + media,
    videoSamples: vSamples.length,
    audioSamples: aSamples.length,
    header,
    ranges,
  };
}

function take(track: Track, start: number, end: number, last: boolean): Sample[] {
  return track.samples.filter((s) => s.dts >= start && (last ? true : s.dts < end));
}

function takeTicks(track: Track, start: number, end: number, last: boolean): Sample[] {
  return track.samples.filter((s) => s.dts >= start && (last ? true : s.dts < end));
}

function mergeRanges(samples: Sample[]): { start: number; end: number }[] {
  const ordered = [...samples].sort((a, b) => a.offset - b.offset);
  const ranges: { start: number; end: number }[] = [];
  for (const s of ordered) {
    const prev = ranges[ranges.length - 1];
    if (prev && prev.end === s.offset) prev.end += s.size;
    else ranges.push({ start: s.offset, end: s.offset + s.size });
  }
  return ranges;
}

const MATRIX = Uint8Array.from([
  0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00,
]);

function writeMp4(ftyp: Uint8Array, video: Track, vSamples: Sample[], audio: Track | undefined, aSamples: Sample[], payload: number): Uint8Array {
  const w = new W();
  w.bytes(ftyp);
  const moovAt = w.start("moov");
  writeMvhd(w, movieDuration(video, vSamples, audio, aSamples));
  writeTrak(w, video, vSamples, 0);
  if (audio && aSamples.length) writeTrak(w, audio, aSamples, 0);
  w.end(moovAt);
  const moovEnd = w.pos();
  const mdat64 = payload + 8 >= 0x100000000;
  const dataStart = moovEnd + (mdat64 ? 16 : 8);
  placeSamples(w, dataStart, [...vSamples, ...aSamples]);
  if (mdat64) {
    w.u32(1);
    w.fourcc("mdat");
    w.u64(payload + 16);
  } else {
    w.u32(payload + 8);
    w.fourcc("mdat");
  }
  return w.done();
}

function movieDuration(video: Track, vSamples: Sample[], audio: Track | undefined, aSamples: Sample[]): number {
  const v = span(vSamples) / video.timescale;
  const a = audio && aSamples.length ? span(aSamples) / audio.timescale : 0;
  return Math.max(0, Math.round(Math.max(v, a) * 1000));
}

function span(samples: Sample[]): number {
  if (!samples.length) return 0;
  const last = samples[samples.length - 1];
  return last.dts + last.dur;
}

function writeMvhd(w: W, durationMs: number) {
  const at = w.start("mvhd");
  w.u32(0);
  w.u32(0);
  w.u32(0);
  w.u32(1000);
  w.u32(durationMs);
  w.u32(0x00010000);
  w.u16(0x0100);
  w.u16(0);
  w.u32(0);
  w.u32(0);
  w.bytes(MATRIX);
  for (let i = 0; i < 6; i++) w.u32(0);
  w.u32(3);
  w.end(at);
}

function writeTrak(w: W, track: Track, samples: Sample[], volume: number) {
  const at = w.start("trak");
  const seconds = span(samples) / track.timescale;
  const movieDur = Math.max(0, Math.round(seconds * 1000));
  const tk = w.start("tkhd");
  w.u32(0x00000003);
  w.u32(0);
  w.u32(0);
  w.u32(track.id || (track.kind === "vide" ? 1 : 2));
  w.u32(0);
  w.u32(movieDur);
  w.u32(0);
  w.u32(0);
  w.u16(0);
  w.u16(0);
  w.u16(track.kind === "soun" ? 0x0100 : volume);
  w.u16(0);
  w.bytes(MATRIX);
  w.u32((track.width || 0) << 16);
  w.u32((track.height || 0) << 16);
  w.end(tk);
  const mdia = w.start("mdia");
  writeMdhd(w, track, samples);
  w.bytes(track.hdlr);
  const minf = w.start("minf");
  if (track.kind === "vide") {
    const vm = w.start("vmhd");
    w.u32(1);
    w.u16(0);
    w.u16(0);
    w.u16(0);
    w.u16(0);
    w.end(vm);
  } else {
    const sm = w.start("smhd");
    w.u32(0);
    w.u16(0);
    w.u16(0);
    w.end(sm);
  }
  const dinf = w.start("dinf");
  const dref = w.start("dref");
  w.u32(0);
  w.u32(1);
  const url = w.start("url ");
  w.u32(1);
  w.end(url);
  w.end(dref);
  w.end(dinf);
  const stbl = w.start("stbl");
  w.bytes(track.stsd);
  writeStts(w, samples);
  if (samples.some((s) => s.ctts)) writeCtts(w, samples);
  writeStsc(w, samples);
  writeStsz(w, samples);
  writeStco(w, samples);
  if (track.kind === "vide" && samples.some((s) => !s.key)) writeStss(w, samples);
  w.end(stbl);
  w.end(minf);
  w.end(mdia);
  w.end(at);
}

function writeMdhd(w: W, track: Track, samples: Sample[]) {
  const dur = span(samples);
  const at = w.start("mdhd");
  if (dur > 0xffffffff) {
    w.u32(0x01000000);
    w.u32(0);
    w.u32(0);
    w.u32(0);
    w.u32(0);
    w.u32(track.timescale);
    w.u64(dur);
  } else {
    w.u32(0);
    w.u32(0);
    w.u32(0);
    w.u32(track.timescale);
    w.u32(dur);
  }
  w.u16(track.language || 0x55c4);
  w.u16(0);
  w.end(at);
}

function writeStts(w: W, samples: Sample[]) {
  const runs = pack(samples.map((s) => s.dur));
  const at = w.start("stts");
  w.u32(0);
  w.u32(runs.length / 2);
  for (const n of runs) w.u32(n);
  w.end(at);
}

function writeCtts(w: W, samples: Sample[]) {
  const version = samples.some((s) => s.ctts < 0) ? 1 : 0;
  const runs = pack(samples.map((s) => s.ctts));
  const at = w.start("ctts");
  w.u32(version << 24);
  w.u32(runs.length / 2);
  for (let i = 0; i < runs.length; i += 2) {
    w.u32(runs[i]);
    w.i32(runs[i + 1]);
  }
  w.end(at);
}

function writeStsc(w: W, samples: Sample[]) {
  const at = w.start("stsc");
  const runs: number[] = [];
  samples.forEach((s, i) => {
    if (i === 0 || s.desc !== samples[i - 1].desc) runs.push(i + 1, 1, s.desc || 1);
  });
  w.u32(0);
  w.u32(runs.length / 3);
  for (const n of runs) w.u32(n);
  w.end(at);
}

function writeStsz(w: W, samples: Sample[]) {
  const at = w.start("stsz");
  w.u32(0);
  w.u32(0);
  w.u32(samples.length);
  for (const s of samples) w.u32(s.size);
  w.end(at);
}

function writeStco(w: W, samples: Sample[]) {
  const at = w.start("stco");
  w.u32(0);
  w.u32(samples.length);
  for (const s of samples) {
    s.slot = w.pos();
    w.u32(0);
  }
  w.end(at);
}

function writeStss(w: W, samples: Sample[]) {
  const keys = samples.map((s, i) => (s.key ? i + 1 : 0)).filter((n) => n);
  const at = w.start("stss");
  w.u32(0);
  w.u32(keys.length || 1);
  if (!keys.length) w.u32(1);
  for (const n of keys) w.u32(n);
  w.end(at);
}

function placeSamples(w: W, dataStart: number, samples: Sample[]) {
  const ordered = [...samples].sort((a, b) => a.offset - b.offset);
  let cursor = dataStart;
  for (const s of ordered) {
    if (s.slot != null) w.patch32(s.slot, cursor);
    cursor += s.size;
  }
}

function pack(values: number[]): number[] {
  const out: number[] = [];
  for (const value of values) {
    if (out.length && out[out.length - 1] === value) out[out.length - 2]++;
    else out.push(1, value);
  }
  return out;
}

class W {
  private b = new Uint8Array(4096);
  len = 0;
  private grow(extra: number) {
    if (this.len + extra <= this.b.length) return;
    let n = this.b.length;
    while (n < this.len + extra) n *= 2;
    const next = new Uint8Array(n);
    next.set(this.b.subarray(0, this.len));
    this.b = next;
  }
  u8(v: number) {
    this.grow(1);
    this.b[this.len++] = v & 255;
  }
  u16(v: number) {
    this.u8(v >> 8);
    this.u8(v);
  }
  u32(v: number) {
    this.u8(v >>> 24);
    this.u8(v >>> 16);
    this.u8(v >>> 8);
    this.u8(v);
  }
  i32(v: number) {
    this.u32(v | 0);
  }
  u64(v: number) {
    this.u32(Math.floor(v / 4294967296));
    this.u32(v);
  }
  fourcc(s: string) {
    for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i) || 0);
  }
  bytes(u: Uint8Array) {
    this.grow(u.length);
    this.b.set(u, this.len);
    this.len += u.length;
  }
  start(type: string): number {
    const at = this.len;
    this.u32(0);
    this.fourcc(type);
    return at;
  }
  pos() {
    return this.len;
  }
  end(at: number) {
    this.patch32(at, this.len - at);
  }
  patch32(at: number, v: number) {
    this.b[at] = v >>> 24;
    this.b[at + 1] = (v >>> 16) & 255;
    this.b[at + 2] = (v >>> 8) & 255;
    this.b[at + 3] = v & 255;
  }
  done() {
    return this.b.slice(0, this.len);
  }
}

function runs(data: Uint8Array, box: Box, width: number): number[] {
  const body = box.start + box.headerLen + 4;
  const count = u32(data, body);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < width; k++) out.push(u32(data, body + 4 + (i * width + k) * 4));
  }
  return out;
}

function tableU32(data: Uint8Array, box: Box): number[] {
  const body = box.start + box.headerLen + 4;
  const count = u32(data, body);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(u32(data, body + 4 + i * 4));
  return out;
}

function readSizes(data: Uint8Array, stsz: Box): { def: number; list: number[] } {
  const body = stsz.start + stsz.headerLen + 4;
  const def = u32(data, body);
  const count = u32(data, body + 4);
  const list: number[] = [];
  if (!def) for (let i = 0; i < count; i++) list.push(u32(data, body + 8 + i * 4));
  return { def, list };
}

function readChunkOffsets(data: Uint8Array, stco: Box): number[] {
  const body = stco.start + stco.headerLen + 4;
  const count = u32(data, body);
  const out: number[] = [];
  if (stco.type === "co64") {
    for (let i = 0; i < count; i++) out.push(u64(data, body + 4 + i * 8));
  } else {
    for (let i = 0; i < count; i++) out.push(u32(data, body + 4 + i * 4));
  }
  return out;
}

function u16(data: Uint8Array, i: number) {
  return (data[i] << 8) | data[i + 1];
}
function u32(data: Uint8Array, i: number) {
  return ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]) >>> 0;
}
function u64(data: Uint8Array, i: number) {
  return u32(data, i) * 4294967296 + u32(data, i + 4);
}
function u32n(n: number) {
  return n >>> 0;
}
function i32(n: number) {
  return n > 0x7fffffff ? n - 0x100000000 : n;
}
function fourccAt(data: Uint8Array, i: number) {
  return String.fromCharCode(data[i], data[i + 1], data[i + 2], data[i + 3]);
}
