import { Scissors } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Sheet } from "../ui/Sheet";
import {
  UPLOAD_LIMIT,
  clarityNote,
  formatBytes,
  formatClock,
  openMp4,
  pieceBlob,
  readerFromFile,
  suggestParts,
  type OpenedMp4,
  type SplitPiece,
} from "./mp4Split";

export function SplitSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [opened, setOpened] = useState<OpenedMp4 | null>(null);
  const [n, setN] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!file) {
      setOpened(null);
      return;
    }
    let dead = false;
    setBusy(true);
    setErr("");
    setOpened(null);
    void openMp4(readerFromFile(file))
      .then((next) => {
        if (dead) return;
        setOpened(next);
        setN(suggestParts(file.size));
      })
      .catch((e: unknown) => {
        if (!dead) setErr(e instanceof Error ? e.message : "切不开这个文件。");
      })
      .finally(() => {
        if (!dead) setBusy(false);
      });
    return () => {
      dead = true;
    };
  }, [file]);
  const pieces = useMemo(() => (opened ? opened.pieces(n) : []), [opened, n]);
  const suggested = file ? suggestParts(file.size) : 1;
  const stem = (file?.name || "video").replace(/\.[^.]+$/, "") || "video";
  const save = (piece: SplitPiece) => {
    if (!file) return;
    saveBlob(pieceBlob(file, piece), `${stem}-part${piece.index + 1}of${pieces.length}.mp4`);
  };
  const saveAll = async () => {
    for (const piece of pieces) {
      save(piece);
      await new Promise((r) => setTimeout(r, 400));
    }
  };
  return (
    <Sheet open={open} onClose={onClose} label="切开视频" className="rd-sheet" wide>
      <h2 className="rd-sheet-title">切开视频</h2>
      <div className="rd-form">
        <p className="rd-split-note">上传大约限 100MB。按大小选段数，只切开，不重编码。480p 以及更高都原样保留。</p>
        <label>
          <span>视频文件</span>
          <input
            type="file"
            accept="video/mp4,video/quicktime,.mp4,.m4v,.mov"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            data-testid="split-file"
          />
        </label>
        {busy && <p className="rd-split-note">正在读文件头…</p>}
        {err && <p className="rd-err">{err}</p>}
        {file && opened && (
          <>
            <p className="rd-split-note">
              {formatBytes(file.size)} · {formatClock(opened.durationSec)}
              {opened.width && opened.height ? ` · ${opened.width}×${opened.height}` : ""}
              <br />
              {clarityNote(opened.height)}
              {file.size <= UPLOAD_LIMIT ? " 已经小于 100MB，可以直接上传。" : ` 建议 ${suggested} 段，每段大约 ${formatBytes(Math.round(file.size / suggested))}。`}
            </p>
            <div className="rd-split-step">
              <button type="button" className="rd-btn" onClick={() => setN((v) => Math.max(1, v - 1))} disabled={n <= 1} aria-label="少切一段">−</button>
              <input
                type="number"
                min={1}
                max={40}
                value={n}
                onChange={(e) => setN(Math.max(1, Math.min(40, Math.floor(Number(e.target.value) || 1))))}
                aria-label="段数"
                data-testid="split-count"
              />
              <button type="button" className="rd-btn" onClick={() => setN((v) => Math.min(40, v + 1))} disabled={n >= 40} aria-label="多切一段">+</button>
              <span className="rd-split-note">{pieces.length === n ? `${n} 段` : `对齐关键帧后是 ${pieces.length} 段`}</span>
            </div>
            <div className="rd-split-list">
              {pieces.map((piece) => {
                const over = piece.bytes > UPLOAD_LIMIT;
                return (
                  <div key={piece.index} className={`rd-split-row${over ? " is-over" : ""}`}>
                    <span>
                      第 {piece.index + 1} 段 · {formatClock(piece.startSec)}–{formatClock(piece.endSec)} · {formatBytes(piece.bytes)}
                      {over ? " · 超过 100MB" : ""}
                    </span>
                    <button type="button" className="rd-btn" onClick={() => save(piece)}>下载</button>
                  </div>
                );
              })}
            </div>
            {pieces.some((piece) => piece.bytes > UPLOAD_LIMIT) && <p className="rd-err">有的段还超过 100MB。把段数加大一点。</p>}
            <button className="rd-btn rd-btn-primary" type="button" onClick={() => void saveAll()} disabled={!pieces.length}>
              <Scissors size={16} /> 下载全部 {pieces.length} 段
            </button>
            <p className="rd-split-note">段与段在关键帧对齐，内容不会漏。浏览器如果拦住连续下载，就一段一段下。</p>
          </>
        )}
      </div>
    </Sheet>
  );
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}
