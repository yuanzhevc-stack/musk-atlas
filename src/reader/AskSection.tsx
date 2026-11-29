/** Ask about the word in front of you. The answer is a pyramid and stays on the corpus item. */
import { useState } from "react";
import { ASK_ERROR, askWord } from "./ask";
import { reader, useReader, normalize, type AskNote, type Context } from "./model";

function notesOf(raw: AskNote[] | undefined): AskNote[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((row) => row && typeof row.q === "string" && typeof row.lead === "string" && Array.isArray(row.points));
}

function Pyramid({ note }: { note: AskNote }) {
  return (
    <article className="rd-ask-card" data-testid="ask-card">
      <p className="rd-ask-q">{note.q}</p>
      <p className="rd-ask-lead">{note.lead}</p>
      <ol className="rd-ask-points">
        {note.points.map((point) => (
          <li key={`${point.head}:${point.body}`}>
            <b>{point.head}</b>
            <span>{point.body}</span>
          </li>
        ))}
      </ol>
      {note.example ? (
        <p className="rd-ask-ex">
          <span>{note.example.en}</span>
          <span>{note.example.zh}</span>
        </p>
      ) : null}
    </article>
  );
}

export function AskSection({ text, sentence, ctx }: { text: string; sentence?: string; ctx?: Context }) {
  const st = useReader();
  const item = st.items[normalize(text)];
  const notes = notesOf(item?.asks).slice().reverse();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const send = async () => {
    const question = q.trim();
    if (!question || busy) return;
    setBusy(true);
    setError("");
    const result = await askWord(text, question, sentence ?? "");
    setBusy(false);
    if (!result.ok) {
      setError(ASK_ERROR[result.error]);
      return;
    }
    reader.rememberAsk(text, { q: question, lead: result.data.lead, points: result.data.points, ...(result.data.example ? { example: result.data.example } : {}) }, ctx);
    setQ("");
  };

  return (
    <section className="rd-ask" data-testid="ask-section">
      <span>问 AI</span>
      <form
        className="rd-ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="比如：和 come across 的区别是什么"
          aria-label="问这个词"
          maxLength={160}
          data-testid="ask-q"
        />
        <button type="submit" disabled={busy || !q.trim()} data-testid="ask-send">
          {busy ? "…" : "问"}
        </button>
      </form>
      {error ? <p className="rd-ask-err">{error}</p> : null}
      {notes.map((note) => (
        <Pyramid key={`${note.at}:${note.q}`} note={note} />
      ))}
    </section>
  );
}
