import { useEffect, useRef, useState } from "react";
import type { AppState, Run, Story, StoryDetail } from "../../shared/types.ts";
import type { Attempt } from "./App.tsx";
import { preferredProvider } from "./CommandLine.tsx";
import { api, fullTime, href, shortTime, useEvents, useLoad } from "./lib.ts";

const PAGE = 100;
const pathFor = (view: string, limit: number) => {
  const p = new URLSearchParams({ limit: String(limit) });
  if (view === "top") return "/top";
  if (view === "flagged") p.set("flagged", "1");
  if (view.startsWith("cat:")) p.set("category", view.slice(4));
  if (view.startsWith("q:")) p.set("q", view.slice(2));
  return `/stories?${p}`;
};

interface ListProps {
  view: string;
  detail: string;
  categories: string[];
  hiddenTabs: string[];
  onView: (view: string) => void;
  open: (detail: string) => void;
  attempt: Attempt;
}

export function NewsList({ view, detail, categories, hiddenTabs, onView, open, attempt }: ListProps) {
  const [limit, setLimit] = useState({ view, n: PAGE });
  const n = limit.view === view ? limit.n : PAGE;
  const { data, error, loading, reload } = useLoad<Story[]>(pathFor(view, n));
  const [refreshing, setRefreshing] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  // A poll reports each feed separately, so wait for the burst to settle before reloading.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEvents((e) => {
    if (e.type !== "stories" && e.type !== "connected") return;
    clearTimeout(timer.current);
    timer.current = setTimeout(reload, 400);
  });
  useEffect(() => void list.current?.scrollTo(0, 0), [view]);

  const selected = detail.startsWith("story:") ? Number(detail.slice(6)) : 0;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "j" && e.key !== "k") || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest?.("input, textarea, select")) return;
      if (!data?.length) return;
      const at = data.findIndex((s) => s.id === selected);
      const next = data[at < 0 ? 0 : Math.min(data.length - 1, Math.max(0, at + (e.key === "j" ? 1 : -1)))]!;
      open(`story:${next.id}`);
      list.current?.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [data, selected, open]);

  const tabs = [["top", "Top"], ["live", "Live"], ...categories.map((c) => [`cat:${c}`, c]), ["flagged", "Flagged"]] as [string, string][];
  const query = view.startsWith("q:") ? view.slice(2) : null;
  return (
    <section className="news" aria-label="News">
      <div className="tabs">
        {tabs.filter(([v, label]) => v === view || !hiddenTabs.includes(label)).map(([v, label]) => (
          <button key={v} aria-pressed={v === view} onClick={() => onView(v)}>{label}</button>
        ))}
      </div>
      <div className="listhead">
        <h1>{query ? <>Results for “{query}”</> : view === "top" ? "Top stories, last 24 hours" : tabs.find(([v]) => v === view)?.[1]}</h1>
        <button
          disabled={refreshing}
          onClick={() => { setRefreshing(true); void attempt(() => api("/refresh", "POST").then(reload)).finally(() => setRefreshing(false)); }}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <div className="list" ref={list}>
        {error && <p className="empty">{error}</p>}
        {loading && <p className="empty">Loading…</p>}
        {data?.length === 0 && (
          <p className="empty">
            {query ? "No stories match every word. Try fewer words." : view === "flagged" ? "Nothing flagged yet. Flag a story while reading it, or let an agent flag stories for you." : "No stories yet. The first refresh takes a few seconds."}
          </p>
        )}
        {data?.map((s) => (
          <a key={s.id} data-id={s.id} className="story" href={href({ view, detail: `story:${s.id}` })} aria-current={s.id === selected || undefined}>
            <time dateTime={new Date(s.publishedAt).toISOString()}>{shortTime(s.publishedAt)}</time>
            <span className="headline">
              {s.title}
              {s.flagNote !== null && <small className="flagnote">{s.flagNote || "Flagged"}</small>}
            </span>
            <span className="outlet">{s.outlet}{s.outlets > 1 && <b title={`Carried by ${s.outlets} outlets`}> +{s.outlets - 1}</b>}</span>
          </a>
        ))}
        {view !== "top" && data && data.length === n && n < 300 && (
          <button className="more" onClick={() => setLimit({ view, n: n + PAGE })}>Show older stories</button>
        )}
      </div>
    </section>
  );
}

interface StoryProps {
  id: number;
  view: string;
  app: AppState;
  agents: boolean;
  open: (detail: string) => void;
  attempt: Attempt;
}

export function StoryView({ id, view, app, agents, open, attempt }: StoryProps) {
  const { data: s, error, reload } = useLoad<StoryDetail>(`/stories/${id}`);
  const [question, setQuestion] = useState("");
  if (error && !s) return <p className="empty">{error}</p>;
  if (!s) return <p className="empty">Fetching the story…</p>;
  const provider = preferredProvider(app);

  const ask = (q: string) =>
    attempt(async () => {
      const run = await api<Run>("/runs", "POST", {
        name: q.slice(0, 80),
        task: `${q}\n\nThis is about story [#${s.id}], "${s.title}" (${s.outlet}). Read it first, then look for related coverage if the question needs it.`,
        provider: provider.id,
        model: provider.defaultModel,
        canWrite: false,
        everyMinutes: null,
      });
      open(`run:${run.id}`);
    });

  return (
    <article className="reader">
      <p className="byline"><b>{s.outlet}</b> {fullTime(s.publishedAt)}</p>
      <h2>{s.title}</h2>
      <div className="actions">
        <a className="button" href={s.url} target="_blank" rel="noreferrer">Open original</a>
        <button onClick={() => attempt(() => api(`/stories/${id}/flag`, "POST", { note: s.flagNote === null ? "" : null }).then(reload))}>
          {s.flagNote === null ? "Flag" : "Remove flag"}
        </button>
      </div>
      {s.flagNote && <p className="note">{s.flagNote}</p>}
      <div className="body">
        {s.body ? s.body.split("\n\n").map((p, i) => <p key={i}>{p}</p>) : (
          <>
            {s.summary && <p>{s.summary}</p>}
            <p className="aside">{s.outlet} doesn’t let the terminal load the full text. Open the original to read it.</p>
          </>
        )}
      </div>
      {s.related.length > 0 && (
        <section className="related">
          <h3>Same story elsewhere</h3>
          {s.related.map((r) => (
            <a key={r.id} href={href({ view, detail: `story:${r.id}` })}><span className="outlet">{r.outlet}</span> {r.title}</a>
          ))}
        </section>
      )}
      {agents && <form className="ask" onSubmit={(e) => { e.preventDefault(); if (question.trim()) void ask(question.trim()); }}>
        <label htmlFor="ask">Ask {provider.label} about this story</label>
        <div className="row">
          <input id="ask" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={2000} placeholder="What led up to this?" />
          <button className="primary" disabled={!provider.configured || !question.trim()}>Ask</button>
        </div>
        {!provider.configured && <p className="aside">Add a Claude or Gemini key to .env to ask questions.</p>}
      </form>}
    </article>
  );
}
