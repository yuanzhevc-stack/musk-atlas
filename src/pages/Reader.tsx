import { ArrowLeft, BookOpen, Bookmark, Youtube, X as Close, Check, ChevronLeft, Columns3, Languages, ChevronRight, ExternalLink, LayoutGrid, Pause, Play, Plus, Scissors, Search, SlidersHorizontal, Table2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { go } from "../lib/router";
import { speak, translate } from "../reader/dict";
import { muskLookup } from "../reader/MuskSays";
import { prefetch, RATES, tts, useTts } from "../reader/tts";
import { StatusPicker, WordCard, type Sel } from "../reader/WordCard";
export { StatusPicker };
import { useAccount } from "../reader/cloud";
import { forgetLesson } from "../reader/gone";
import { DESK_VIEWS, KIND_FILTERS, KIND_LABEL, LANES, LANE_LABEL, LESSON_SORTS, SHELVES, SHELF_LABEL, SORT_LABEL, VIEW_LABEL, deskRows, lessonProgress, videoAuthors, type DeskView, type KindFilter, type Lane, type LessonRow, type LessonSort, type Shelf } from "../reader/libraryViews";
import { unmarkedWords, highlightRuns, resumeSid } from "../reader/lessonDesk";
import { normalize, parse, phraseIndex, reader, useReader, type Context, type Item, type Lesson, type Status, type Token } from "../reader/model";
import { lessonMedia } from "../reader/sync";
import { cutStudy, studyFileOk } from "../reader/studyUpload";
import { dismissStudyJob, enqueueStudy, retryStudyJob, useStudyJobs } from "../reader/studyJobs";
import { VideoStudy } from "../reader/VideoStudy";
import { gsel } from "../reader/select";
import { captionsToLesson, clockOf, fetchCaptions, watchUrl, youtubeIdIn } from "../reader/youtube";
import { fullMediaUrl, readFullCache, rememberReady, rememberedReady, retryFullCache } from "../reader/fullCache";
import { SplitSheet } from "../reader/SplitSheet";
import { retainMedia } from "../reader/mediaCache";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";

const SAMPLE = {
  title: "示例 · 关于第一性原理",
  text: `I think it's important to reason from first principles rather than by analogy. The normal way we conduct our lives is we reason by analogy. We are doing this because it's like something else that was done, or it is like what other people are doing.

With first principles, you boil things down to the most fundamental truths you can imagine, and then you reason up from there. Look at the materials a rocket is made of: aluminum, titanium, copper, carbon fiber. What is the value of those materials on the commodity market? It turned out that the materials cost was only around two percent of the typical price.

So the question is: why is it so expensive? It's not that people are stupid. It's just that the industry got stuck doing things the way they had always been done. If you want to make a big change, you have to actually look at the problem and figure out what's true.`,
};

export function ReaderPage({ l, s }: { l?: string; s?: string }) {
  const st = useReader();
  const lesson = l ? st.lessons.find((x) => x.id === l) : undefined;
  return (
    <>
      {l && lesson ? <LessonView key={lesson.id} lesson={lesson} focusSid={s ? Number(s) : undefined} /> : <Library missing={!!l} />}
      <StudyTray />
    </>
  );
}

/* ---------- library ---------- */

const DESK_KEY = "musk-atlas:reader:desk";

function readDesk() {
  const fallback = { view: "gallery" as DeskView, kind: "all" as KindFilter, lane: "all" as Lane | "all", author: "", sort: "opened" as LessonSort, shelf: "all" as Shelf };
  try {
    const raw = JSON.parse(localStorage.getItem(DESK_KEY) || "{}") as Partial<typeof fallback>;
    return {
      view: DESK_VIEWS.includes(raw.view as DeskView) ? (raw.view as DeskView) : fallback.view,
      kind: KIND_FILTERS.includes(raw.kind as KindFilter) ? (raw.kind as KindFilter) : fallback.kind,
      lane: raw.lane === "all" || LANES.includes(raw.lane as Lane) ? (raw.lane as Lane | "all") : fallback.lane,
      author: typeof raw.author === "string" ? raw.author.trim() : "",
      sort: LESSON_SORTS.includes(raw.sort as LessonSort) ? (raw.sort as LessonSort) : fallback.sort,
      shelf: SHELVES.includes(raw.shelf as Shelf) ? (raw.shelf as Shelf) : fallback.shelf,
    };
  } catch {
    return fallback;
  }
}

function openedLabel(ts: number) {
  if (!ts) return "—";
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function Library({ missing }: { missing: boolean }) {
  const st = useReader();
  const account = useAccount();
  const saved = useMemo(readDesk, []);
  const [importing, setImporting] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [view, setView] = useState<DeskView>(saved.view);
  const [kind, setKind] = useState<KindFilter>(saved.kind);
  const [lane, setLane] = useState<Lane | "all">(saved.lane);
  const [author, setAuthor] = useState(saved.author);
  const [sort, setSort] = useState<LessonSort>(saved.sort);
  const [shelf, setShelf] = useState<Shelf>(saved.shelf);
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState<"filter" | "sort" | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const videoIds = st.lessons.map((ls) => ls.yt?.v || "").join("|");
  useEffect(() => {
    const ids = videoIds.split("|").filter(Boolean);
    if (!ids.length) return;
    let dead = false;
    void (async () => {
      const ready: { id: string; bytes: number }[] = [];
      for (const id of ids) {
        const mem = rememberedReady(id);
        if (mem) {
          ready.push({ id, bytes: mem.bytes });
          continue;
        }
        const view = await readFullCache(id);
        if (dead) return;
        if (view.verified && view.bytes) ready.push({ id, bytes: view.bytes });
      }
      ready.sort((a, b) => a.bytes - b.bytes);
      if (dead) return;
      for (const row of ready) retainMedia(fullMediaUrl(row.id));
    })();
    return () => {
      dead = true;
    };
  }, [videoIds]);
  useEffect(() => {
    try {
      localStorage.setItem(DESK_KEY, JSON.stringify({ view, kind, lane, author, sort, shelf }));
    } catch {
      /* a private window can refuse the write; the choice still applies now */
    }
  }, [view, kind, lane, author, sort, shelf]);
  const authors = useMemo(() => videoAuthors(st.lessons), [st.lessons]);
  const rows = useMemo(() => deskRows(st.lessons, st.items, { q, kind, lane, author, sort, shelf }), [st.lessons, st.items, q, kind, lane, author, sort, shelf]);
  const filtering = !!q.trim() || kind !== "all" || lane !== "all" || !!author;
  const narrowed = filtering || shelf !== "all";
  const drop = (id: string) => {
    if (armed !== id) {
      setArmed(id);
      return;
    }
    forgetLesson(id);
    setArmed(null);
  };
  const trySample = () => {
    const ls = reader.addLesson(SAMPLE);
    go({ page: "reader", l: ls.id });
  };
  return (
    <div className="page rd-page" onClick={() => { setMenu(null); setArmed(null); }}>
      <header className="rd-head">
        <div>
          <p className="rd-eyebrow">阅读</p>
          <h1 className="rd-title">课程</h1>
        </div>
        <p className="rd-dim rd-head-meta">{narrowed ? `${rows.length} / ${st.lessons.length}` : st.lessons.length} 节</p>
      </header>
      {missing && <p className="rd-dim">这节课不在这个账号里。</p>}
      {!account.session && <p className="rd-dim">还没登录。这些课只在这台浏览器，到「我的」登录后才会跟着账号走。</p>}
      {account.session && account.status === "error" && <p className="rd-dim">{account.detail}</p>}

      <div className="rd-deskbar" onClick={(e) => e.stopPropagation()}>
        <label className="rd-search">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索标题或作者" data-testid="lesson-search" />
          {q && (
            <button className="rd-icon" type="button" onClick={() => setQ("")} aria-label="清空搜索">
              <Close size={15} />
            </button>
          )}
        </label>
        <div className="rd-tabs" role="tablist" aria-label="视图">
          {([
            ["gallery", LayoutGrid],
            ["table", Table2],
            ["board", Columns3],
          ] as const).map(([id, Icon]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? "is-on" : ""} onClick={() => setView(id)} data-testid={`view-${id}`}>
              <Icon size={14} /> {VIEW_LABEL[id]}
            </button>
          ))}
        </div>
        <div className="rd-tabs" role="tablist" aria-label="课单">
          {SHELVES.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={shelf === id}
              className={shelf === id ? "is-on" : ""}
              onClick={() => {
                setShelf(id);
                if (id === "added") setSort("created");
                if (id === "studied") setSort("opened");
              }}
              data-testid={`shelf-${id}`}
            >
              {SHELF_LABEL[id]}
            </button>
          ))}
        </div>
        <div className="rd-menu">
          <button type="button" className={`rd-btn ${filtering ? "is-on" : ""}`} aria-expanded={menu === "filter"} onClick={() => setMenu(menu === "filter" ? null : "filter")} data-testid="lesson-filter">
            <SlidersHorizontal size={15} /> 筛选
          </button>
          {menu === "filter" && (
            <div className="rd-popover" role="dialog" aria-label="筛选">
              <p>类型</p>
              <div>
                {KIND_FILTERS.map((id) => (
                  <button key={id} type="button" className={kind === id ? "is-on" : ""} onClick={() => setKind(id)}>{KIND_LABEL[id]}</button>
                ))}
              </div>
              <p>进度</p>
              <div>
                <button type="button" className={lane === "all" ? "is-on" : ""} onClick={() => setLane("all")}>全部</button>
                {LANES.map((id) => (
                  <button key={id} type="button" className={lane === id ? "is-on" : ""} onClick={() => setLane(id)}>{LANE_LABEL[id]}</button>
                ))}
              </div>
              {authors.length > 0 && (
                <>
                  <p>作者</p>
                  <div className="rd-author-picks">
                    <button type="button" className={!author ? "is-on" : ""} onClick={() => setAuthor("")}>全部</button>
                    {authors.map((name) => (
                      <button key={name} type="button" className={author === name ? "is-on" : ""} onClick={() => setAuthor(name)} data-testid="author-filter">{name}</button>
                    ))}
                  </div>
                </>
              )}
              {filtering && (
                <button type="button" className="rd-link" onClick={() => { setKind("all"); setLane("all"); setAuthor(""); setQ(""); }}>清除筛选</button>
              )}
            </div>
          )}
        </div>
        <div className="rd-menu">
          <button type="button" className="rd-btn" aria-expanded={menu === "sort"} onClick={() => setMenu(menu === "sort" ? null : "sort")} data-testid="lesson-sort">
            排序 · {SORT_LABEL[sort]}
          </button>
          {menu === "sort" && (
            <div className="rd-popover" role="menu" aria-label="排序">
              {LESSON_SORTS.map((id) => (
                <button key={id} type="button" role="menuitem" className={sort === id ? "is-on" : ""} onClick={() => { setSort(id); setMenu(null); }}>{SORT_LABEL[id]}</button>
              ))}
            </div>
          )}
        </div>
        <button className="rd-btn" type="button" onClick={() => setSplitting(true)} data-testid="split-open">
          <Scissors size={16} /> 切开
        </button>
        <button className="rd-btn rd-btn-primary" type="button" onClick={() => setImporting(true)} data-testid="import-open">
          <Plus size={16} /> 导入
        </button>
      </div>

      {!rows.length ? (
        <div className="rd-empty rd-empty-lg">
          <p>{st.lessons.length ? (shelf === "added" && !filtering ? "没有还没打开的课。" : shelf === "studied" && !filtering ? "还没有学过的课。" : "没有符合筛选的课。") : "还没有课。导入一个 YouTube 链接，或先看示例。"}</p>
          {!st.lessons.length && (
            <button className="rd-btn" type="button" onClick={trySample}>
              <BookOpen size={16} /> 试试示例
            </button>
          )}
        </div>
      ) : view === "table" ? (
        <div className="rd-table-wrap">
          <table className="rd-table">
            <thead>
              <tr>
                <th>标题</th>
                <th>作者</th>
                <th>类型</th>
                <th>词</th>
                <th>已知</th>
                <th>打开</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-testid="lesson-card">
                  <td>
                    <a href={`#/reader?l=${row.id}`}>{row.title}</a>
                  </td>
                  <td>{row.author || "—"}</td>
                  <td>{row.video ? "视频" : "文本"}</td>
                  <td className="num">{row.unique}</td>
                  <td className="num">{row.known}%</td>
                  <td>{row.video ? lessonProgress(row).label : openedLabel(row.opened || row.created)}</td>
                  <td><DeleteButton armed={armed === row.id} onClick={() => drop(row.id)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : view === "board" ? (
        <div className="rd-board">
          {LANES.map((id) => {
            const laneRows = rows.filter((row) => row.lane === id);
            return (
              <section key={id}>
                <header>
                  {LANE_LABEL[id]} <span>{laneRows.length}</span>
                </header>
                {laneRows.map((row) => (
                  <LessonTile key={row.id} row={row} armed={armed === row.id} onDelete={() => drop(row.id)} />
                ))}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="rd-lib">
          {rows.map((row) => (
            <LessonTile key={row.id} row={row} armed={armed === row.id} onDelete={() => drop(row.id)} />
          ))}
        </div>
      )}
      <SplitSheet open={splitting} onClose={() => setSplitting(false)} />
      <ImportSheet open={importing} onClose={() => setImporting(false)} />
    </div>
  );
}

function LessonTile({ row, armed, onDelete }: { row: LessonRow; armed: boolean; onDelete: () => void }) {
  const progress = lessonProgress(row);
  return (
    <article className="rd-card" data-testid="lesson-card">
      <a className="rd-card-hit" href={`#/reader?l=${row.id}`}>
        <b>{row.title}</b>
        <span className="rd-card-meta">
          {row.video ? "视频 · " : ""}
          {row.author ? `${row.author} · ` : ""}
          {row.unique} 词 · <i className="dot dot-blue" />
          {row.blue} · <i className="dot dot-yellow" />
          {row.learning}
        </span>
        <span className="rd-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.pct} aria-label={progress.label}>
          <span style={{ width: `${progress.pct}%` }} />
        </span>
        <span className="rd-card-foot">
          <span>{progress.label}</span>
          {row.video && <Youtube size={12} />}
        </span>
      </a>
      <DeleteButton armed={armed} onClick={onDelete} />
    </article>
  );
}

function DeleteButton({ armed, onClick }: { armed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`rd-del ${armed ? "is-armed" : ""}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      aria-label={armed ? "确认删除" : "删除课程"}
      data-testid="lesson-delete"
    >
      {armed ? "删除" : <Trash2 size={14} />}
    </button>
  );
}

function StudyTray() {
  const jobs = useStudyJobs();
  const account = useAccount();
  if (!jobs.length) return null;
  return (
    <div className="rd-jobs" data-testid="study-jobs">
      {jobs.map((job) => (
        <div key={job.id} className={`rd-job is-${job.phase}`} role="status">
          <div className="rd-job-row">
            <b>{job.title}</b>
            {job.phase !== "work" && (
              <button type="button" className="rd-job-x" aria-label="关闭提醒" onClick={() => dismissStudyJob(job.id)}>
                <Close size={14} />
              </button>
            )}
          </div>
          <span>{job.phase === "done" && job.sentences ? `${job.sentences} 句，已放进课程` : job.note}</span>
          {job.phase === "done" && job.lessonId ? <a href={`#/reader?l=${job.lessonId}`}>去学习</a> : null}
          {job.phase === "error" && job.v ? (
            <button type="button" className="rd-btn" onClick={() => void retryStudyJob(job.id, account.session?.token || "")}>
              再转写一次
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function ImportSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const account = useAccount();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [retryV, setRetryV] = useState("");
  // Any YouTube id in the link or the pasted text becomes a video lesson, same as the ones already on the desk.
  const vid = youtubeIdIn(url) || youtubeIdIn(text);
  const ok = !busy && (!!vid || text.trim().length > 0);
  const reset = () => {
    setTitle("");
    setUrl("");
    setText("");
    setErr("");
    setNote("");
    setRetryV("");
  };
  const finishUpload = (v: string, body: string, times: number[], name: string, duration: number, bytes: number, ends?: number[]) => {
    const ls = reader.addLesson({
      title: title.trim() || name,
      text: body,
      yt: { v, times, ...(ends?.length === times.length ? { ends } : {}), kind: "asr" },
    });
    if (bytes >= 100_000 && duration >= 3) rememberReady(v, bytes, duration, true);
    reset();
    onClose();
    go({ page: "reader", l: ls.id });
  };
  const onFile = async (file: File | undefined) => {
    if (!file || busy) return;
    const token = account.session?.token;
    if (!token) {
      setErr("先到「我的」登录，再上传。");
      return;
    }
    if (!/\.mp4$/i.test(file.name) && file.type !== "video/mp4") {
      setErr("只收 mp4。");
      return;
    }
    const name = title.trim() || file.name.replace(/\.mp4$/i, "").replace(/[_]+/g, " ").slice(0, 120) || "上传的视频";
    setErr("");
    setNote("正在读视频…");
    try {
      const meta = await probeVideo(file);
      const refused = studyFileOk({ size: file.size, height: meta.height, duration: meta.duration });
      if (refused) throw new Error(refused);
      enqueueStudy({ file, token, meta, title: name });
      reset();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setNote("");
    }
  };
  const retryCut = async () => {
    const token = account.session?.token;
    const v = retryV;
    if (!token || !v || v === "pending" || busy) return;
    setBusy(true);
    setErr("");
    try {
      const lesson = await cutStudy(v, token, setNote);
      finishUpload(lesson.v, lesson.text, lesson.times, "上传的视频", 0, 0, lesson.ends);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    if (!ok) return;
    if (vid) {
      setBusy(true);
      setErr("");
      try {
        const c = await fetchCaptions(vid);
        const { text: body, times } = captionsToLesson(c);
        if (!body.trim()) throw new Error("字幕是空的");
        const ls = reader.addLesson({ title: title.trim() || c.title || vid, url: watchUrl(vid), text: body, yt: { v: vid, times, kind: c.kind, author: c.author } });
        await retryFullCache(vid);
        reset();
        onClose();
        go({ page: "reader", l: ls.id });
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    const firstLine = text.trim().split("\n")[0].slice(0, 48);
    const ls = reader.addLesson({ title: title.trim() || firstLine, url: url.trim() || undefined, text: text.trim() });
    reset();
    onClose();
    go({ page: "reader", l: ls.id });
  };
  return (
    <Sheet open={open} onClose={onClose} label="导入课程" className="rd-sheet">
        <h2 className="rd-sheet-title">导入课程</h2>
        <div className="rd-upload">
          <label className={`rd-btn ${busy ? "is-off" : ""}`}>
            上传 mp4
            <input
              type="file"
              accept="video/mp4,.mp4"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                void onFile(file);
              }}
              data-testid="import-file"
            />
          </label>
          <p>选好就可以关掉这个窗口，接着学别的。传完会在页面下方提醒。先别关掉整个网站。</p>
          {note && <p data-testid="import-note">{note}</p>}
          {retryV && (
            <button className="rd-btn" type="button" disabled={busy} onClick={() => void retryCut()}>
              再转写一次
            </button>
          )}
        </div>
        <div className="rd-form">
        <label>
          <span>标题</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="可留空" data-testid="import-title" />
        </label>
        <label>
          <span>来源链接</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://（可选）· YouTube 链接可直接导入字幕" inputMode="url" autoCapitalize="off" data-testid="import-url" />
        </label>
        {vid ? (
          <p className="rd-yt-hint" data-testid="import-yt">
            <Youtube size={16} /> YouTube 视频 · 自动读取英文字幕（优先人工字幕）
          </p>
        ) : null}
        <label>
          <span>正文</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="粘贴英文文本，或一个 YouTube 链接…" rows={vid ? 4 : 9} data-testid="import-text" />
        </label>
        {err && <p className="rd-err" data-testid="import-err">{err}</p>}
        <button className="rd-btn rd-btn-primary" disabled={!ok} onClick={() => void submit()} data-testid="import-save">
          {busy ? "读取字幕…" : vid ? "导入字幕并学习" : "开始阅读"}
        </button>
      </div>
    </Sheet>
  );
}

function probeVideo(file: File): Promise<{ height: number; duration: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const height = video.videoHeight;
      const duration = video.duration;
      URL.revokeObjectURL(url);
      resolve({ height, duration });
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("这个文件打不开。"));
    };
    video.src = url;
  });
}

/* ---------- lesson ---------- */

const isWord = (t: Token) => !!t.key;
const VIEW_KEY = "musk-atlas:reader:view";
const TR_KEY = "musk-atlas:reader:tr";
const statusClass = (it?: Item) => (!it ? "s-new" : it.status === 5 ? "s-known" : it.status === -1 ? "s-ign" : `s-${it.status}`);

function LessonView({ lesson, focusSid }: { lesson: Lesson; focusSid?: number }) {
  const st = useReader();
  const doc = useMemo(() => parse(lesson.text), [lesson.text]);
  const startPage = useMemo(() => {
    if (focusSid == null) return Math.min(lesson.page ?? 0, doc.pages.length - 1);
    const pi = doc.paragraphs.findIndex((p) => p.tokens.some((t) => t.sid === focusSid));
    return Math.max(0, doc.pages.findIndex((pg) => pi >= pg.from && pi < pg.to));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [page, setPage] = useState(Math.max(0, startPage));
  const [sel, setSel] = useState<Sel | null>(null);
  const [flash, setFlash] = useState<number | undefined>(focusSid);
  const [size, setSize] = useState(() => Number(localStorage.getItem("musk-atlas:reader:size")) || 21);
  const [autoMusk, setAutoMusk] = useState(0);
  const [video, setVideo] = useState<{ t: number; n: number } | null>(null);
  const [mode, setModeRaw] = useState<"sentence" | "page">(() => (localStorage.getItem(VIEW_KEY) === "page" ? "page" : "sentence"));
  const [study, setStudy] = useState<"video" | "read">(() => (lesson.yt || youtubeIdIn(`${lesson.url ?? ""}\n${lesson.text}`) ? "video" : "read"));
  useEffect(() => {
    const toRead = () => setStudy("read");
    window.addEventListener("musk-atlas:study-read", toRead);
    return () => window.removeEventListener("musk-atlas:study-read", toRead);
  }, []);
  useEffect(() => {
    if (lesson.yt?.v) return;
    const id = youtubeIdIn(`${lesson.url ?? ""}\n${lesson.text}`);
    if (!id) return;
    let live = true;
    void fetchCaptions(id)
      .then((c) => {
        if (!live) return;
        const next = captionsToLesson(c);
        if (!next.text.trim() || !next.times.length) return;
        reader.updateLesson(lesson.id, {
          url: watchUrl(id),
          text: next.text,
          yt: { v: id, times: next.times, kind: c.kind, author: c.author },
        });
        setStudy("video");
        void retryFullCache(id);
      })
      .catch(() => {
        /* a text lesson with no public captions stays on the reader */
      });
    return () => {
      live = false;
    };
  }, [lesson.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [cur, setCur] = useState(() => resumeSid(lesson.sid, doc.sentences.length, focusSid));
  const curRef = useRef(cur);
  const pageRef = useRef(page);
  curRef.current = cur;
  pageRef.current = page;
  const [showTr, setShowTr] = useState(() => localStorage.getItem(TR_KEY) === "1");
  const [tr, setTr] = useState<Record<number, string>>({});
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const anchor = useRef<number | null>(null);
  const drag = useRef<{ start: number; moved: boolean } | null>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const best = useRef("");
  const tt = useTts();

  const pg = doc.pages[page] ?? { from: 0, to: 0, words: 0 };
  const paras = doc.paragraphs.slice(pg.from, pg.to);
  const all = useMemo(() => doc.paragraphs.flatMap((p) => p.tokens), [doc]);
  const tokens = useMemo(
    () => (mode === "sentence" ? all.filter((t) => t.sid === cur) : paras.flatMap((p) => p.tokens)),
    [mode, cur, all, paras],
  );

  useEffect(() => reader.updateLesson(lesson.id, { page, sid: cur, opened: Date.now() }), [page, cur, lesson.id]);
  useEffect(() => {
    const id = lesson.id;
    return () => {
      reader.updateLesson(id, { page: pageRef.current, sid: curRef.current, opened: Date.now() });
    };
  }, [lesson.id]);
  useEffect(() => localStorage.setItem(TR_KEY, showTr ? "1" : "0"), [showTr]);
  useEffect(() => {
    if (!showTr || mode !== "sentence" || tr[cur] != null) return;
    let live = true;
    const at = cur;
    translate(doc.sentences[at]).then((t) => live && setTr((m) => ({ ...m, [at]: t ?? "翻译暂不可用" })));
    return () => {
      live = false;
    };
  }, [showTr, cur, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => localStorage.setItem("musk-atlas:reader:size", String(size)), [size]);
  useEffect(() => {
    if (flash == null) return;
    requestAnimationFrame(() => document.querySelector(`[data-sid="${flash}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
    const t = setTimeout(() => setFlash(undefined), 2400);
    return () => clearTimeout(t);
  }, [flash]);

  // Saved phrases found in this page's text: token index -> phrase range.
  const phraseAt = useMemo(() => {
    const idx = phraseIndex(st.items);
    const map = new Map<number, { from: number; to: number; key: string }>();
    if (!idx.size) return map;
    const words = tokens.filter(isWord);
    words.forEach((t, j) => {
      for (const ws of idx.get(t.key!) ?? []) {
        if (j + ws.length > words.length) continue;
        if (!ws.every((w, k) => words[j + k].key === w && words[j + k].sid === t.sid)) continue;
        const r = { from: t.i, to: words[j + ws.length - 1].i, key: ws.join(" ") };
        for (let i = r.from; i <= r.to; i++) if (!map.has(i) || map.get(i)!.key.length < r.key.length) map.set(i, r);
      }
    });
    return map;
  }, [tokens, st.items]);

  const selText = sel ? all.slice(sel.from, sel.to + 1).map((t) => t.text).join("").replace(/\s+/g, " ").trim() : "";
  const selKey = normalize(selText);
  const ctxAt = (sid: number): Context => {
    const media = lessonMedia(lesson.yt, sid);
    return { lesson: lesson.id, title: lesson.title, sid, sentence: doc.sentences[sid] ?? "", ...(media ? { media } : {}) };
  };
  const selCtx: Context | undefined = sel ? ctxAt(all[sel.from].sid) : undefined;

  const selectWord = (i: number, extend = false) => {
    if (extend && anchor.current != null) {
      const a = Math.min(anchor.current, i);
      const b = Math.max(anchor.current, i);
      if (all[a].sid !== all[b].sid && b - a > 40) return;
      setSel({ from: a, to: b });
    } else {
      anchor.current = i;
      setSel({ from: i, to: i });
    }
  };

  const nav = (dir: 1 | -1, onlyBlue = false) => {
    const cur = sel ? (dir > 0 ? sel.to : sel.from) : dir > 0 ? tokens[0]?.i - 1 : tokens[tokens.length - 1]?.i + 1;
    const list = dir > 0 ? tokens : [...tokens].reverse();
    const next = list.find((t) => {
      if (!isWord(t) || (dir > 0 ? t.i <= cur : t.i >= cur)) return false;
      const it = st.items[t.key!];
      return onlyBlue ? !it : !it || (it.status >= 1 && it.status <= 4);
    });
    if (next) {
      selectWord(next.i);
      document.querySelector(`[data-ti="${next.i}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  };

  const setStatus = (s: Status) => {
    if (!sel || !selKey) return;
    const prev = reader.item(selKey);
    const gloss = (prev?.meaning || best.current).trim();
    if (!prev && !gloss) {
      (document.querySelector("[data-testid=panel] [data-meaning]") as HTMLTextAreaElement | null)?.focus();
      return;
    }
    reader.upsert(selText, { status: s, ...(!prev?.meaning && gloss ? { meaning: gloss } : {}) }, selCtx);
    if (s === 5 || s === -1) nav(1);
  };

  const blueOnPage = () => [...new Set(tokens.filter((t) => isWord(t) && !st.items[t.key!]).map((t) => t.text))];
  const turn = (d: 1 | -1) => {
    const n = page + d;
    if (n < 0 || n >= doc.pages.length) return;
    if (d > 0) reader.markKnown(unmarkedWords(tokens, new Set(Object.keys(st.items)), phraseAt, sel));
    setSel(null);
    setPage(n);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const pageDone = () => {
    const blue = blueOnPage();
    reader.markKnown(blue);
    toast(blue.length ? `${blue.length} 个蓝词已标为已知` : "本页没有蓝词", "ok");
    if (page < doc.pages.length - 1) turn(1);
    else {
      setSel(null);
      go({ page: "reader" });
    }
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) {
        if (e.key === "Escape") t.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || gsel.get()) return;
      const k = e.key;
      // Video study owns sentence transport. Don't also turn the page or start a second narration.
      if (study === "video" && lesson.yt && (k === "ArrowRight" || k === "ArrowLeft" || k === " " || k === "r" || k === "t" || k === "p")) return;
      let hit = true;
      if (mode === "sentence" && (k === "ArrowRight" || k === "ArrowLeft")) goSent(k === "ArrowRight" ? 1 : -1);
      else if (mode === "sentence" && (k === "ArrowDown" || k === "ArrowUp")) nav(k === "ArrowDown" ? 1 : -1);
      else if (mode === "sentence" && k === "t") setShowTr((x) => !x);
      else if (k === "ArrowRight" && e.shiftKey) turn(1);
      else if (k === "ArrowLeft" && e.shiftKey) turn(-1);
      else if (k === "ArrowRight") nav(1);
      else if (k === "ArrowLeft") nav(-1);
      else if (k === "b") nav(1, true);
      else if (k === "p") toggleAuto();
      else if (k === "+" || k === "=") setSize((x) => Math.min(30, x + 1));
      else if (k === "-") setSize((x) => Math.max(15, x - 1));
      else if (!sel) hit = false;
      else if (k >= "1" && k <= "4") setStatus(Number(k) as Status);
      else if (k === "k" || k === "5") setStatus(5);
      else if (k === "x") setStatus(-1);
      else if (k === "s") speak(selText);
      else if (k === "m") setAutoMusk(Date.now());
      else if (k === "h") document.querySelector<HTMLTextAreaElement>("[data-meaning]")?.focus();
      else if (k === "Escape") setSel(null);
      else hit = false;
      if (hit) e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  useEffect(() => {
    const up = () => {
      setTimeout(() => (drag.current = null), 0);
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);

  const blueCount = blueOnPage().length;

  // ---- sentence TTS (xAI stock voice via Worker; browser speech fallback) ----
  const sidPage = useMemo(() => {
    const m = new Map<number, number>();
    doc.pages.forEach((pg2, pi) => doc.paragraphs.slice(pg2.from, pg2.to).forEach((p) => p.tokens.forEach((t) => !m.has(t.sid) && m.set(t.sid, pi))));
    return m;
  }, [doc]);
  const playFrom = async (sid: number, auto: boolean) => {
    tts.setAuto(auto);
    for (let s = sid; s < doc.sentences.length; s++) {
      const pi = sidPage.get(s);
      if (pi != null) setPage(pi);
      if (modeRef.current === "sentence") setCur(s);
      else requestAnimationFrame(() => document.querySelector(`[data-sid="${s}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
      if (auto && s + 1 < doc.sentences.length) prefetch(doc.sentences[s + 1]).catch(() => null);
      const done = await tts.play(s, doc.sentences[s]);
      if (!done || !auto) return done && tts.stop();
    }
    tts.stop();
  };
  useEffect(() => () => tts.stop(), []);
  const firstSid = tokens[0]?.sid ?? 0;

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const goSent = (d: 1 | -1) => {
    const n = cur + d;
    if (n < 0 || n >= doc.sentences.length) return;
    if (d > 0) reader.markKnown(unmarkedWords(tokens, new Set(Object.keys(st.items)), phraseAt, sel));
    setSel(null);
    setCur(n);
    const pi = sidPage.get(n);
    if (pi != null) setPage(pi);
    if (tt.auto) playFrom(n, true);
    else if (tt.sid != null) tts.stop();
  };
  const switchMode = (m: "sentence" | "page") => {
    if (m === mode) return;
    localStorage.setItem(VIEW_KEY, m);
    if (m === "sentence") {
      let s = sel ? all[sel.from].sid : tt.sid;
      if (s == null) {
        const vis = [...document.querySelectorAll<HTMLElement>("[data-sent]")].find((el) => el.getBoundingClientRect().bottom > 90);
        s = vis ? Number(vis.dataset.sent) : firstSid;
      }
      setCur(s);
      window.scrollTo({ top: 0 });
    } else {
      const pi = sidPage.get(cur);
      if (pi != null) setPage(pi);
      setFlash(cur);
    }
    setModeRaw(m);
  };
  const lessonDone = () => {
    const blue = [...new Set(all.filter((t) => isWord(t) && !st.items[t.key!]).map((t) => t.text))];
    reader.markKnown(blue);
    toast(blue.length ? `读完了 · ${blue.length} 个蓝词已标为已知` : "读完了", "ok");
    tts.stop();
    setSel(null);
    go({ page: "reader" });
  };
  const toggleAuto = () => (tt.auto ? tts.stop() : playFrom(sel ? all[sel.from].sid : tt.sid ?? firstSid, true));

  // Learning words / phrases in the sentence being read that Musk has verified clips for.
  const [muskChips, setMuskChips] = useState<{ key: string; from: number; to: number }[]>([]);
  useEffect(() => {
    setMuskChips((c) => (c.length ? [] : c));
    if (tt.sid == null) return;
    const cands = new Map<string, { key: string; from: number; to: number }>();
    for (const t of tokens) {
      if (t.sid !== tt.sid) continue;
      const ph = phraseAt.get(t.i);
      if (ph && ph.from === t.i) {
        const it = st.items[ph.key];
        if (it && it.status >= 1 && it.status <= 4) cands.set(ph.key, ph);
      }
      if (!isWord(t)) continue;
      const it = st.items[t.key!];
      if (it && it.status >= 1 && it.status <= 4 && !cands.has(t.key!)) cands.set(t.key!, { key: t.key!, from: t.i, to: t.i });
    }
    let live = true;
    const list = [...cands.values()].sort((a, b) => b.key.length - a.key.length).slice(0, 4);
    Promise.all(list.map((c) => muskLookup(c.key, 1).then((r) => (r.musk > 0 && r.hits.length ? c : null), () => null))).then(
      (r) => live && setMuskChips(r.filter((x): x is { key: string; from: number; to: number } => !!x).slice(0, 2)),
    );
    return () => {
      live = false;
    };
  }, [tt.sid, page, cur, mode, st.items]); // eslint-disable-line react-hooks/exhaustive-deps

  const renderSent = (g: Token[], bare = false) => (
                <span key={g[0].sid} className={`rd-sent${tt.sid === g[0].sid ? " is-on" : ""}`} data-sent={g[0].sid} data-testid="sent">
                  {!bare && <button
                    className={`rd-say ${tt.sid === g[0].sid ? "is-on" : ""}`}
                    onClick={() => (tt.sid === g[0].sid && !tt.loading ? tts.stop() : playFrom(g[0].sid, tt.auto))}
                    aria-label="朗读这句"
                    data-testid="say"
                  >
                    {tt.sid === g[0].sid ? <Pause size={10} fill="currentColor" /> : <Play size={10} fill="currentColor" />}
                  </button>}
                  {!bare && (() => {
                    const text = doc.sentences[g[0].sid];
                    if (normalize(text).split(" ").length < 2) return null;
                    const on = st.items[normalize(text)]?.kind === "sentence";
                    return (
                      <button
                        className={`rd-keep ${on ? "is-on" : ""}`}
                        onClick={() => {
                          const saved = reader.toggleSentence(text, ctxAt(g[0].sid));
                          toast(saved ? "已存为句子" : "已移出语料", "ok");
                        }}
                        aria-label={on ? "移出语料" : "存这句到语料"}
                        title={on ? "移出语料" : "存这句"}
                        data-testid="keep"
                      >
                        <Bookmark size={10} fill={on ? "currentColor" : "none"} />
                      </button>
                    );
                  })()}
                {(() => {
                  const renderTok = (t: Token) => {
                    const ph = phraseAt.get(t.i);
                    const inSel = !!sel && t.i >= sel.from && t.i <= sel.to;
                    const fl = (flash === t.sid ? " is-flash" : "") + (tt.sid === t.sid ? " is-say" : "");
                    if (!isWord(t))
                      return (
                        <span key={t.i} data-sid={t.sid} className={`${ph && t.i > ph.from && t.i < ph.to ? "ph" : ""}${inSel ? " in-sel" : ""}${fl}`}>
                          {t.text}
                        </span>
                      );
                    const it = st.items[t.key!];
                    return (
                      <span
                        key={t.i}
                        data-ti={t.i}
                        data-sid={t.sid}
                        data-testid="tok"
                        className={`w ${statusClass(it)}${ph ? " ph" : ""}${inSel ? " in-sel" : ""}${sel && sel.from === t.i ? " sel-a" : ""}${sel && sel.to === t.i ? " sel-b" : ""}${fl}`}
                        onPointerDown={(e) => {
                          if (e.pointerType === "mouse" && e.button === 0 && !e.shiftKey) drag.current = { start: t.i, moved: false };
                        }}
                        onPointerEnter={() => {
                          const d = drag.current;
                          if (!d || t.i === d.start) return;
                          d.moved = true;
                          anchor.current = d.start;
                          setSel({ from: Math.min(d.start, t.i), to: Math.max(d.start, t.i) });
                        }}
                        onClick={(e) => {
                          if (drag.current?.moved) return;
                          selectWord(t.i, e.shiftKey);
                        }}
                      >
                        {t.text}
                      </span>
                    );
                  };
                  const marked = (t: Token) => {
                    if (!t.key) return false;
                    if (phraseAt.get(t.i)) return true;
                    const it = st.items[t.key];
                    return !!it && it.status >= 1 && it.status <= 4;
                  };
                  const runs = highlightRuns(g, marked);
                  const nodes: ReactNode[] = [];
                  let cursor = 0;
                  for (const run of runs) {
                    for (; cursor < run.from; cursor++) nodes.push(renderTok(g[cursor]));
                    nodes.push(
                      <span key={`hl-${g[run.from].i}`} className="hl-run">
                        {g.slice(run.from, run.to + 1).map(renderTok)}
                      </span>,
                    );
                    cursor = run.to + 1;
                  }
                  for (; cursor < g.length; cursor++) nodes.push(renderTok(g[cursor]));
                  return nodes;
                })()}
                {!bare && lesson.yt?.times[g[0].sid] != null && (
                  <button className="rd-ts" onClick={() => setVideo({ t: lesson.yt!.times[g[0].sid], n: Date.now() })} data-testid="ts" title="跳到视频这里">
                    {clockOf(lesson.yt.times[g[0].sid])}
                  </button>
                )}
                </span>
  );

  return (
    <div className={`page rd-page rd-lesson ${sel ? "has-sel" : ""} ${lesson.yt && study === "video" ? "is-video" : ""}`}>
      <header className="rd-lesson-head">
        <a href="#/reader" className="rd-back" aria-label="返回课程">
          <ArrowLeft size={18} />
          课程
        </a>
        <div className="rd-lesson-tools">
          {lesson.yt && (
            <div className="rd-seg" role="tablist" aria-label="学习方式" data-testid="study-toggle">
              <button
                type="button"
                role="tab"
                aria-selected={study === "video"}
                className={study === "video" ? "is-on" : ""}
                onClick={() => {
                  tts.stop();
                  setStudy("video");
                }}
                data-testid="study-video"
              >
                视频
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={study === "read"}
                className={study === "read" ? "is-on" : ""}
                onClick={() => setStudy("read")}
                data-testid="study-read"
              >
                阅读
              </button>
            </div>
          )}
          {study === "read" && (
            <>
          <div className="rd-seg" role="tablist" aria-label="阅读视图" data-testid="view-toggle">
            <button role="tab" aria-selected={mode === "sentence"} className={mode === "sentence" ? "is-on" : ""} onClick={() => switchMode("sentence")} data-testid="view-sentence">
              单句
            </button>
            <button role="tab" aria-selected={mode === "page"} className={mode === "page" ? "is-on" : ""} onClick={() => switchMode("page")} data-testid="view-page">
              整页
            </button>
          </div>
          <button className={`rd-tts-auto ${tt.auto ? "is-on" : ""}`} onClick={toggleAuto} data-testid="tts-auto" aria-pressed={tt.auto} aria-label="连续播放" title="连续播放">
            {tt.auto ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
            <span className="rd-tts-auto-label">连续播放</span>
          </button>
          <button
            className="rd-tts-rate"
            onClick={() => tts.setRate(RATES[(RATES.indexOf(tt.rate) + 1) % RATES.length] ?? 1)}
            aria-label="语速"
            title="语速"
            data-testid="tts-rate"
          >
            {tt.rate}×
          </button>
          <button className="rd-icon" onClick={() => setSize((x) => Math.max(15, x - 1))} aria-label="缩小字号">
            A<small>-</small>
          </button>
          <button className="rd-icon" onClick={() => setSize((x) => Math.min(30, x + 1))} aria-label="放大字号">
            A<small>+</small>
          </button>
            </>
          )}
          <button
            className="rd-icon"
            onClick={() => {
              if (confirm("删除这节课？语料库里的词会保留。")) {
                forgetLesson(lesson.id);
                go({ page: "reader" });
              }
            }}
            aria-label="删除课程"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </header>

      <div className="rd-grid">
        <article className="rd-article">
        {lesson.yt && study === "video" ? (
          <VideoStudy lesson={lesson} doc={doc} items={st.items} sel={sel} setSel={setSel} cur={cur} setCur={setCur} />
        ) : (
        <>
          <h1 className="rd-lesson-title">{lesson.title}</h1>
          {lesson.yt ? (
            <p className="rd-source rd-yt-meta">
              <Youtube size={14} /> {lesson.yt.author ? `${lesson.yt.author} · ` : ""}
              {lesson.yt.kind === "asr" ? "自动字幕" : "人工字幕"} ·{" "}
              <a href={watchUrl(lesson.yt.v)} target="_blank" rel="noreferrer">
                YouTube <ExternalLink size={12} />
              </a>
              {!video && (
                <button className="rd-link" onClick={() => setVideo({ t: 0, n: Date.now() })} data-testid="yt-open">
                  看视频
                </button>
              )}
            </p>
          ) : (
            lesson.url && (
              <a className="rd-source" href={lesson.url} target="_blank" rel="noreferrer">
                {lesson.url.replace(/^https?:\/\//, "").slice(0, 60)} <ExternalLink size={12} />
              </a>
            )
          )}
          {lesson.yt && video && (
            <div className="rd-yt" data-testid="yt-panel">
              <div className="rd-yt-frame">
                <iframe
                  key={video.n}
                  src={`https://www.youtube-nocookie.com/embed/${lesson.yt.v}?start=${Math.floor(video.t)}&autoplay=1&playsinline=1&rel=0&cc_load_policy=0`}
                  title={lesson.title}
                  allow="autoplay; encrypted-media; picture-in-picture"
                  allowFullScreen
                  data-testid="yt-embed"
                />
              </div>
              <div className="rd-yt-bar">
                <span className="rd-dim">放不了或要验证？</span>
                <a href={watchUrl(lesson.yt.v, video.t)} target="_blank" rel="noreferrer" data-testid="yt-out">
                  在 YouTube 打开 {clockOf(video.t)} <ExternalLink size={12} />
                </a>
                <button className="rd-icon" onClick={() => setVideo(null)} aria-label="关闭视频">
                  <Close size={15} />
                </button>
              </div>
            </div>
          )}
          {mode === "sentence" ? (
            <div
              className="rd-sv"
              data-testid="sentence-view"
              onTouchStart={(e) => {
                const t = e.touches[0];
                swipe.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
              }}
              onTouchEnd={(e) => {
                const a = swipe.current;
                swipe.current = null;
                const t = e.changedTouches[0];
                if (!a || !t) return;
                const dx = t.clientX - a.x;
                const dy = t.clientY - a.y;
                if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.6) goSent(dx < 0 ? 1 : -1);
              }}
            >
              <div className="rd-sv-count" data-testid="sv-count">
                {cur + 1} / {doc.sentences.length}
              </div>
              <div className="rd-sv-bar" aria-hidden>
                <i style={{ width: `${((cur + 1) / Math.max(1, doc.sentences.length)) * 100}%` }} />
              </div>
              <div
                key={cur}
                ref={textRef}
                className="rd-text rd-sv-text"
                style={{ fontSize: Math.round(size * 1.3) }}
                data-testid="reader-text"
              >
                {renderSent(tokens, true)}
              </div>
              {showTr && (
                <p className="rd-sv-tr" data-testid="sv-tr">
                  {tr[cur] ?? "翻译中…"}
                </p>
              )}
              <div className="rd-sv-acts">
                <button
                  className={`rd-sv-act rd-sv-play ${tt.sid === cur ? "is-on" : ""}`}
                  onClick={() => (tt.sid === cur && !tt.loading ? tts.stop() : playFrom(cur, tt.auto))}
                  aria-label="朗读这句"
                  data-testid="say"
                >
                  {tt.sid === cur ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
                </button>
                {normalize(doc.sentences[cur] ?? "").split(" ").length >= 2 &&
                  (() => {
                    const text = doc.sentences[cur];
                    const on = st.items[normalize(text)]?.kind === "sentence";
                    return (
                      <button
                        className={`rd-sv-act ${on ? "is-on" : ""}`}
                        onClick={() => {
                          const saved = reader.toggleSentence(text, ctxAt(cur));
                          toast(saved ? "已存为句子" : "已移出语料", "ok");
                        }}
                        aria-label={on ? "移出语料" : "存这句到语料"}
                        title={on ? "移出语料" : "存这句"}
                        data-testid="keep"
                      >
                        <Bookmark size={17} fill={on ? "currentColor" : "none"} />
                      </button>
                    );
                  })()}
                {lesson.yt?.times[cur] != null && (
                  <button className="rd-sv-act rd-sv-ts" onClick={() => setVideo({ t: lesson.yt!.times[cur], n: Date.now() })} data-testid="ts" title="跳到视频这里">
                    <Youtube size={16} /> {clockOf(lesson.yt.times[cur])}
                  </button>
                )}
                <button className={`rd-sv-act rd-sv-trbtn ${showTr ? "is-on" : ""}`} onClick={() => setShowTr((x) => !x)} aria-pressed={showTr} data-testid="sv-tr-toggle">
                  <Languages size={16} /> {showTr ? "隐藏翻译" : "显示翻译"}
                </button>
              </div>
              <footer className="rd-sv-nav">
                <button className="rd-sv-step" onClick={() => goSent(-1)} disabled={cur === 0} aria-label="上一句" data-testid="sv-prev">
                  <ChevronLeft size={22} />
                </button>
                <button
                  className="rd-sv-step is-next"
                  onClick={() => (cur < doc.sentences.length - 1 ? goSent(1) : lessonDone())}
                  aria-label={cur < doc.sentences.length - 1 ? "下一句" : "读完课程"}
                  data-testid="sv-next"
                >
                  {cur < doc.sentences.length - 1 ? <ChevronRight size={22} /> : <Check size={20} />}
                </button>
              </footer>
              <p className="rd-keys hide-touch">
                <kbd>←</kbd>
                <kbd>→</kbd> 切句 · <kbd>↑</kbd>
                <kbd>↓</kbd> 切词 · <kbd>b</kbd> 下个蓝词 · <kbd>1</kbd>–<kbd>4</kbd> 等级 · <kbd>k</kbd> 已知 · <kbd>x</kbd> 忽略 · <kbd>h</kbd> 写释义 · <kbd>s</kbd> 发音 · <kbd>m</kbd> Musk ·{" "}
                <kbd>⇧</kbd>+拖动/点击 选短语 · <kbd>t</kbd> 翻译 · <kbd>p</kbd> 连续播放
              </p>
              <p className="rd-keys show-touch">左右滑动切句</p>
            </div>
          ) : (
          <>
          <div ref={textRef} className={`rd-text ${tt.sid != null ? "is-reading" : ""}`} style={{ fontSize: size }} data-testid="reader-text">
            {paras.map((p, pi) => (
              <p key={pg.from + pi} className={p.cont ? "rd-cont" : undefined}>
                {bySentence(p.tokens).map((g) => renderSent(g))}
              </p>
            ))}
          </div>

          <footer className="rd-pager">
            <button className="rd-icon" onClick={() => turn(-1)} disabled={page === 0} aria-label="上一页">
              <ChevronLeft size={18} />
            </button>
            <span>
              {page + 1} / {doc.pages.length}
            </span>
            <button className="rd-icon" onClick={() => turn(1)} disabled={page >= doc.pages.length - 1} aria-label="下一页">
              <ChevronRight size={18} />
            </button>
          </footer>
          <button className="rd-btn rd-btn-done" onClick={pageDone} data-testid="page-done">
            <Check size={17} />
            {page < doc.pages.length - 1 ? "本页读完" : "读完课程"}
            {blueCount > 0 && <small> · {blueCount} 个蓝词标为已知</small>}
          </button>
          <p className="rd-keys hide-touch">
            <kbd>←</kbd>
            <kbd>→</kbd> 切词 · <kbd>b</kbd> 下个蓝词 · <kbd>1</kbd>–<kbd>4</kbd> 等级 · <kbd>k</kbd> 已知 · <kbd>x</kbd> 忽略 · <kbd>h</kbd> 写释义 · <kbd>s</kbd> 发音 · <kbd>m</kbd>{" "}
            Musk · <kbd>⇧</kbd>+拖动/点击 选短语 · <kbd>⇧</kbd>
            <kbd>←</kbd>
            <kbd>→</kbd> 翻页 · <kbd>p</kbd> 连续播放
          </p>
          </>
          )}
          {tt.sid != null && (
            <div className="rd-np" data-testid="now-playing">
              <button className="rd-icon" onClick={() => tts.stop()} aria-label="停止">
                <Pause size={15} fill="currentColor" />
              </button>
              <span className="rd-np-meta">
                第 {tt.sid + 1}/{doc.sentences.length} 句{tt.loading ? " · 加载中…" : tt.src === "browser" ? " · 系统语音" : ""}
              </span>
              {muskChips.map((c) => (
                <button
                  key={c.key}
                  className="rd-np-musk"
                  data-testid="np-musk"
                  onClick={() => {
                    tts.stop();
                    anchor.current = c.from;
                    setSel({ from: c.from, to: c.to });
                    setAutoMusk(Date.now());
                  }}
                >
                  听 Musk 原声 · {c.key}
                </button>
              ))}
            </div>
          )}
        </>
        )}
        </article>

        {lesson.yt && study === "video"
          ? sel && createPortal(
            <aside className="rd-aside is-open rd-study-card" aria-label="词卡" data-testid="study-card">
              <WordCard
                key={selKey}
                text={selText}
                k={selKey!}
                ctx={selCtx!}
                phrase={phraseAt.get(sel.from)}
                autoMusk={autoMusk}
                canExtend={{ left: sel.from > 0, right: sel.to < all.length - 1 }}
                onExtend={(d) => {
                  const list = d > 0 ? all.slice(sel.to + 1) : all.slice(0, sel.from).reverse();
                  const w = list.find(isWord);
                  if (w) setSel(d > 0 ? { from: sel.from, to: w.i } : { from: w.i, to: sel.to });
                }}
                onPick={(r) => setSel(r)}
                onStatus={setStatus}
                onClose={() => setSel(null)}
                best={best}
              />
            </aside>,
            document.body,
          )
          : (
        <aside className={`rd-aside ${sel ? "is-open" : ""}`} aria-label="词卡">
          {sel && selKey ? (
            <WordCard
              key={selKey}
              text={selText}
              k={selKey}
              ctx={selCtx!}
              phrase={phraseAt.get(sel.from)}
              autoMusk={autoMusk}
              canExtend={{ left: sel.from > 0, right: sel.to < all.length - 1 }}
              onExtend={(d) => {
                const list = d > 0 ? all.slice(sel.to + 1) : all.slice(0, sel.from).reverse();
                const w = list.find(isWord);
                if (w) setSel(d > 0 ? { from: sel.from, to: w.i } : { from: w.i, to: sel.to });
              }}
              onPick={(r) => setSel(r)}
              onStatus={setStatus}
              onClose={() => setSel(null)}
              best={best}
            />
          ) : (
            <div className="rd-empty">
              <p>点一个词查看释义</p>
              <p className="rd-dim">拖动或按住 ⇧ 点击可以选短语</p>
              <div className="rd-legend">
                <span>
                  <i className="w s-new">新词</i>
                </span>
                <span>
                  <i className="w s-1">1</i>
                  <i className="w s-2">2</i>
                  <i className="w s-3">3</i>
                  <i className="w s-4">4</i> 学习中
                </span>
                <span>已知不标色</span>
              </div>
            </div>
          )}
        </aside>
          )}
      </div>
    </div>
  );
}

/** Group a paragraph's tokens into sentences (one line each in the reader). */
function bySentence(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  for (const t of tokens) {
    const g = out[out.length - 1];
    if (g && g[0].sid === t.sid) g.push(t);
    else out.push([t]);
  }
  return out;
}
