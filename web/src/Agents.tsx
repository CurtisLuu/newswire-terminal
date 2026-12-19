import DOMPurify from "dompurify";
import { marked } from "marked";
import { useEffect, useMemo, useState } from "react";
import type { Agent, AppState, ProviderId, Run, RunDetail } from "../../shared/types.ts";
import type { Attempt } from "./App.tsx";
import { preferredProvider } from "./CommandLine.tsx";
import { api, duration, every, fullTime, href, shortTime, tokens, useEvents, useLoad } from "./lib.ts";

const LABEL: Record<Run["status"], string> = { queued: "Queued", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };
const isActive = (r: Run) => r.status === "running" || r.status === "queued";

interface FormProps {
  agent?: Agent;
  app: AppState;
  open: (detail: string) => void;
  attempt: Attempt;
}

export function AgentForm({ agent, app, open, attempt }: FormProps) {
  const first = preferredProvider(app);
  const [f, setF] = useState(() =>
    agent
      ? { ...agent }
      : { name: "", provider: first.id as ProviderId, model: first.defaultModel, task: "", canWrite: false, everyMinutes: null as number | null },
  );
  const set = (patch: Partial<typeof f>) => setF((old) => ({ ...old, ...patch }));
  const provider = app.providers.find((p) => p.id === f.provider)!;
  const ready = Boolean(f.task.trim());
  const body = () => ({ ...f, name: f.name.trim() || f.task.trim().split("\n")[0]!.slice(0, 60) });
  const save = () => api<Agent>(agent ? `/agents/${agent.id}` : "/agents", agent ? "PUT" : "POST", body());

  return (
    <article className="reader">
      <h2>{agent ? `Edit ${agent.name}` : "Put an agent to work"}</h2>
      {!agent && <p className="lede">Agents search your sources, read stories in full, check prices and write a report with links to every story they used.</p>}
      {!app.providers.some((p) => p.configured) && (
        <div className="note">
          Agents need an API key. Copy <code>.env.example</code> to <code>.env</code>, add a Claude or Gemini key, and restart the server.
        </div>
      )}
      {!agent && (
        <div className="presets">
          {app.presets.map((p) => (
            <button key={p.name} aria-pressed={f.name === p.name} onClick={() => set({ name: p.name, task: p.task, canWrite: p.canWrite, everyMinutes: p.everyMinutes })}>
              <b>{p.name}</b><span>{p.blurb}</span>
            </button>
          ))}
        </div>
      )}
      <form
        className="agentform"
        onSubmit={(e) => {
          e.preventDefault();
          void attempt(async () => open(`run:${(await api<Run>("/runs", "POST", { ...body(), everyMinutes: null })).id}`));
        }}
      >
        <label>Task
          <textarea rows={7} value={f.task} maxLength={20_000} onChange={(e) => set({ task: e.target.value })} placeholder="Summarize today’s news on chip export rules and which companies it affects." />
        </label>
        <div className="fields">
          <label>Name
            <input value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="Optional" />
          </label>
          <label>Provider
            <select
              value={f.provider}
              onChange={(e) => {
                const p = app.providers.find((p) => p.id === e.target.value)!;
                localStorage.setItem("provider", p.id);
                set({ provider: p.id, model: p.defaultModel });
              }}
            >
              {app.providers.map((p) => <option key={p.id} value={p.id}>{p.label}{p.configured ? "" : " (no key)"}</option>)}
            </select>
          </label>
          <label>Model
            <select value={f.model} onChange={(e) => set({ model: e.target.value })}>
              {[...new Set([provider.defaultModel, ...provider.models, f.model])].map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
          <label>Schedule
            <select value={f.everyMinutes ?? ""} onChange={(e) => set({ everyMinutes: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Only when I run it</option>
              {[...new Set([15, 30, 60, 120, 240, 720, 1440, 10080, ...(f.everyMinutes ? [f.everyMinutes] : [])])].map((m) => <option key={m} value={m}>{every(m)}</option>)}
            </select>
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={f.canWrite} onChange={(e) => set({ canWrite: e.target.checked })} />
          <span>Let it flag stories, edit the watchlist and add sources</span>
        </label>
        <div className="actions">
          <button className="primary" disabled={!ready || !provider.configured}>Run now</button>
          <button type="button" disabled={!ready} onClick={() => attempt(async () => open(`agent:${(await save()).id}`))}>{agent ? "Save changes" : "Save agent"}</button>
          {agent && (
            <button type="button" className="danger" onClick={() => attempt(async () => { await api(`/agents/${agent.id}`, "DELETE"); open(""); })}>Delete agent</button>
          )}
        </div>
        {f.everyMinutes && <p className="aside">Save the agent to start its schedule. Each scheduled run uses your API credit, and runs only while the server is on.</p>}
      </form>
    </article>
  );
}

interface RailProps {
  hide: () => void;
  app: AppState;
  runs: Run[];
  detail: string;
  open: (detail: string) => void;
  attempt: Attempt;
  run: (agentId: number) => void;
}

export function AgentsRail({ app, runs, detail, open, run, hide }: RailProps) {
  return (
    <section>
      <h2 className="railhead">Agents <span><button onClick={() => open("agent:new")}>New agent</button> <button className="plain" onClick={hide} aria-label="Hide agents">Hide</button></span></h2>
      {app.agents.map((a) => (
        <div key={a.id} className="agent" data-current={detail === `agent:${a.id}` || undefined}>
          <button onClick={() => open(`agent:${a.id}`)}>
            {a.name}
            <small>{app.providers.find((p) => p.id === a.provider)?.label}{a.everyMinutes ? `, ${every(a.everyMinutes)}${a.nextRunAt ? `, next ${shortTime(a.nextRunAt)}` : ""}` : ""}</small>
          </button>
          <button onClick={() => run(a.id)} aria-label={`Run ${a.name}`}>Run</button>
        </div>
      ))}
      <h3>Runs</h3>
      {runs.length === 0 && <p className="empty">Reports from your agents appear here.</p>}
      {runs.map((r) => <RunRow key={r.id} run={r} current={detail === `run:${r.id}`} open={open} />)}
    </section>
  );
}

function RunRow({ run: r, current, open }: { run: Run; current: boolean; open: (detail: string) => void }) {
  return (
    <button className="run" aria-current={current || undefined} onClick={() => open(`run:${r.id}`)}>
      <span>{r.name}</span>
      <small><i className={`status ${r.status}`}>{LABEL[r.status]}</i>, {r.provider === "claude" ? "Claude" : "Gemini"}, <time>{shortTime(r.createdAt)}</time></small>
    </button>
  );
}

/** Turns [#12] citations into links named after the outlet. Ids that match no story are marked, since a model can invent them. */
function Report({ text, cited, view, streaming }: { text: string; cited: RunDetail["cited"]; view: string; streaming?: boolean }) {
  const html = useMemo(() => {
    const byId = new Map(cited.map((c) => [c.id, c]));
    const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const linked = text.replace(/\[(#\d+(?:\s*,\s*#?\d+)*)\]/g, (_, ids: string) =>
      (ids.match(/\d+/g) ?? [])
        .map((id) => {
          const s = byId.get(Number(id));
          if (!s && !streaming) return `<span class="cite missing" title="No story has this id">unverified</span>`;
          return `<a class="cite" href="${escape(href({ view, detail: `story:${id}` }))}" title="${escape(s?.title ?? "")}">${escape(s?.outlet ?? `#${id}`)}</a>`;
        })
        .join(" "),
    );
    // Reports are built from third-party text: no images, forms or styles, so nothing can call out or imitate the app.
    return DOMPurify.sanitize(marked.parse(linked, { async: false }), {
      ALLOWED_TAGS: ["p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "strong", "em", "a", "span", "blockquote", "code", "pre", "hr", "br", "table", "thead", "tbody", "tr", "th", "td"],
      ALLOWED_ATTR: ["href", "title", "class"],
    });
  }, [text, cited, view, streaming]);
  return <div className="body report" dangerouslySetInnerHTML={{ __html: html }} />;
}

const TOOL: Record<string, string> = {
  top_stories: "Checked top stories", search_news: "Searched", read_story: "Read story", ticker_news: "Checked ticker news", get_quotes: "Got prices",
  get_watchlist: "Looked at your watchlist", flag_story: "Flagged", update_watchlist: "Changed the watchlist", add_source: "Added a source", delegate: "Started sub-agents",
};

export function RunView({ id, view, open, attempt }: { id: number; view: string; open: (detail: string) => void; attempt: Attempt }) {
  const { data: r, error, reload } = useLoad<RunDetail>(`/runs/${id}`);
  const [live, setLive] = useState("");
  const [question, setQuestion] = useState("");
  const [now, setNow] = useState(Date.now());
  const active = r ? isActive(r) : false;

  useEvents((e) => {
    if (e.type === "text" && e.runId === id) setLive((t) => t + e.delta);
    else if (e.type === "step" && e.runId === id) {
      setLive("");
      reload();
    } else if (e.type === "connected" || (e.type === "run" && (e.run.id === id || e.run.parentId === id))) reload();
  });
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  if (error && !r) return <p className="empty">{error}</p>;
  if (!r) return <p className="empty">Loading…</p>;
  const started = r.startedAt ?? r.createdAt;
  return (
    <article className="reader">
      <p className="byline">
        <b className={`status ${r.status}`}>{LABEL[r.status]}</b> {r.model}, {fullTime(r.createdAt)}, {duration((r.finishedAt ?? now) - started)}
        {r.inputTokens > 0 && <>, {tokens(r.inputTokens)} tokens in, {tokens(r.outputTokens)} out</>}
      </p>
      <h2>{r.name}</h2>
      <div className="actions">
        {active && <button onClick={() => attempt(() => api(`/runs/${id}/cancel`, "POST"))}>Cancel run</button>}
        {r.parentId && <button onClick={() => open(`run:${r.parentId}`)}>Back to lead agent</button>}
        {!active && !r.parentId && (
          <>
            {r.report && <button onClick={() => attempt(() => navigator.clipboard.writeText(r.report!))}>Copy report</button>}
            <button onClick={() => attempt(async () => open(`run:${(await api<Run>("/runs", "POST", { name: r.name, task: r.task, provider: r.provider, model: r.model, canWrite: r.canWrite, everyMinutes: null })).id}`))}>Run again</button>
            <button className="danger" onClick={() => attempt(async () => { await api(`/runs/${id}`, "DELETE"); open(""); })}>Delete</button>
          </>
        )}
      </div>
      {r.error && <p className="note bad">{r.error}</p>}
      {r.report ? <Report text={r.report} cited={r.cited} view={view} /> : active && live && <Report text={live} cited={[]} view={view} streaming />}
      {r.children.length > 0 && (
        <section className="related">
          <h3>Sub-agents</h3>
          {r.children.map((c) => <RunRow key={c.id} run={c} current={false} open={open} />)}
        </section>
      )}
      {(r.steps.length > 0 || active) && (
        <details className="steps" open={!r.report || undefined}>
          <summary>{active ? (r.status === "queued" ? "Waiting for a free slot" : "Working") : `${r.steps.length} steps`}</summary>
          <ol>
            {r.steps.map((s) => (
              <li key={s.id} className={s.ok ? "" : "bad"}>
                <time>{duration(s.at - started)}</time>
                <span>{s.kind === "tool" ? <><b>{TOOL[s.label] ?? s.label}</b> {s.detail}{!s.ok && " (failed)"}</> : s.label}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      <details className="steps"><summary>Task</summary><p className="task">{r.task}</p></details>
      {r.report && !r.parentId && (
        <form
          className="ask"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(async () => open(`run:${(await api<Run>(`/runs/${id}/follow-up`, "POST", { question })).id}`));
          }}
        >
          <label htmlFor="follow">Follow up on this report</label>
          <div className="row">
            <input id="follow" value={question} maxLength={4000} onChange={(e) => setQuestion(e.target.value)} placeholder="Go deeper on the second story" />
            <button className="primary" disabled={!question.trim()}>Ask</button>
          </div>
        </form>
      )}
    </article>
  );
}
