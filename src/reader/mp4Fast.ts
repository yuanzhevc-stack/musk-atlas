/** Move an MP4 index to the front so speech-to-text can see the audio. */

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "udta", "mvex"]);

function typeAt(data: Uint8Array, offset: number): string {
  return String.fromCharCode(data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7]);
}

function sizeAt(data: Uint8Array, offset: number): { size: number; header: number } | null {
  if (offset + 8 > data.length) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let size = view.getUint32(offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > data.length) return null;
    const hi = view.getUint32(offset + 8);
    const lo = view.getUint32(offset + 12);
    size = hi * 4294967296 + lo;
    header = 16;
  } else if (size === 0) {
    size = data.length - offset;
  }
  if (size < header) return null;
  return { size, header };
}

function patchMoov(moov: Uint8Array, delta: number): void {
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const walk = (start: number, end: number) => {
    let i = start;
    while (i + 8 <= end) {
      const box = sizeAt(moov, i);
      if (!box || i + box.size > end) return;
      const typ = typeAt(moov, i);
      const body = i + box.header;
      if (CONTAINERS.has(typ)) walk(body, i + box.size);
      else if (typ === "stco" || typ === "co64") {
        const wide = typ === "co64";
        const count = view.getUint32(body + 4);
        let at = body + 8;
        const step = wide ? 8 : 4;
        for (let n = 0; n < count; n++) {
          if (at + step > i + box.size) return;
          if (wide) {
            const hi = view.getUint32(at);
            const lo = view.getUint32(at + 4);
            const next = hi * 4294967296 + lo + delta;
            view.setUint32(at, Math.floor(next / 4294967296));
            view.setUint32(at + 4, next >>> 0);
          } else {
            view.setUint32(at, view.getUint32(at) + delta);
          }
          at += step;
        }
      }
      i += box.size;
    }
  };
  walk(0, moov.length);
}

async function bytes(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** Returns the same file when the index is already first. */
export async function faststartMp4(file: Blob): Promise<Blob> {
  const head = await bytes(file, 0, Math.min(file.size, 64));
  let offset = 0;
  let mdatAt = -1;
  let mdatSize = 0;
  while (offset + 8 <= head.length) {
    const box = sizeAt(head, offset);
    if (!box) break;
    const typ = typeAt(head, offset);
    if (typ === "moov") return file;
    if (typ === "mdat") {
      mdatAt = offset;
      mdatSize = box.size;
      break;
    }
    if (box.size < 8 || offset + box.size > head.length) break;
    offset += box.size;
  }
  if (mdatAt < 0 || mdatSize < 8) return file;
  const moovAt = mdatAt + mdatSize;
  if (moovAt >= file.size) return file;
  const moovHead = await bytes(file, moovAt, Math.min(file.size, moovAt + 16));
  if (typeAt(moovHead, 0) !== "moov") return file;
  const moovBox = sizeAt(moovHead, 0);
  if (!moovBox || moovAt + moovBox.size > file.size) return file;
  const moov = await bytes(file, moovAt, moovAt + moovBox.size);
  patchMoov(moov, moov.byteLength);
  const index = new ArrayBuffer(moov.byteLength);
  new Uint8Array(index).set(moov);
  return new Blob([file.slice(0, mdatAt), index, file.slice(mdatAt, moovAt)], { type: file.type || "video/mp4" });
}
