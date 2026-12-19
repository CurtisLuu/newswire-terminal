import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { AppState, Run } from "../../shared/types.ts";
import { AgentForm, AgentsRail, RunView } from "./Agents.tsx";
import { CommandLine } from "./CommandLine.tsx";
import { Divider, gridVars, LayoutMenu, useLayout } from "./layout.tsx";
import { api, message, useEvents, useLoad, useOnline, useRoute } from "./lib.ts";
import { MarketsRail, QuoteView } from "./Markets.tsx";
import { NewsList, StoryView } from "./News.tsx";
import { Help, Sources } from "./Sources.tsx";

export type Pane = "news" | "detail" | "rail";

export function App() {
  const state = useLoad<AppState>("/state");
  const [route, go] = useRoute();
  const [runs, setRuns] = useState<Run[]>([]);
  const [pane, setPane] = useState<Pane>(route.detail ? "detail" : "news");
  const [notice, setNotice] = useState<string | null>(null);
  const [layout, setLayout] = useLayout();
  const online = useOnline();
  const command = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state.data) setRuns(state.data.runs);
  }, [state.data]);
  useEvents((e) => {
    if (e.type === "state" || e.type === "connected") state.reload();
    if (e.type === "run" && e.run.parentId === null) setRuns((rs) => [e.run, ...rs.filter((r) => r.id !== e.run.id)].sort((a, b) => b.id - a.id));
  });

  // On narrow screens only one pane shows, so opening something has to bring its pane forward.
  useEffect(() => {
    if (route.detail) setPane("detail");
  }, [route.detail]);
  useEffect(() => {
    if (!route.detail) setPane("news");
  }, [route.view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.("input, textarea, select");
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        command.current?.focus();
      } else if (e.key === "Escape" && !typing && !document.querySelector(":popover-open")) go({ detail: "" });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [go]);

  /** Runs an action and shows its error, if any, in the notice bar. */
  const attempt = async (fn: () => Promise<unknown>) => {
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice(message(e));
    }
  };

  if (!state.data) {
    return <div className="boot">{state.error ? <><p>{state.error}</p><button onClick={state.reload}>Try again</button></> : <p>Loading…</p>}</div>;
  }
  const app = state.data;
  const open = (detail: string) => {
    go({ detail });
    setPane("detail");
  };
  const [kind, ...rest] = route.detail.split(":");
  const id = rest.join(":");
  const activeRuns = runs.filter((r) => r.status === "running" || r.status === "queued").length;

  const detail = () => {
    switch (kind) {
      case "story":
        return <StoryView key={id} id={Number(id)} view={route.view} app={app} agents={layout.agents} open={open} attempt={attempt} />;
      case "run":
        return <RunView key={id} id={Number(id)} view={route.view} open={open} attempt={attempt} />;
      case "quote":
        return <QuoteView key={id} symbol={id} view={route.view} app={app} attempt={attempt} />;
      case "sources":
        return <Sources app={app} attempt={attempt} />;
      case "help":
        return <Help app={app} agents={layout.agents} />;
      default:
        if (!kind && !layout.agents) return <p className="empty placeholder">Pick a story or a symbol to open it here.</p>;
        // A just-saved agent arrives a moment after its route does, so the key changes when it lands.
        const agent = app.agents.find((a) => a.id === Number(id));
        return <AgentForm key={`${id}:${Boolean(agent)}`} agent={agent} app={app} open={open} attempt={attempt} />;
    }
  };

  const rail = layout.markets || layout.agents;
  const railLabel = [layout.markets && "Markets", layout.agents && "Agents"].filter(Boolean).join(" & ");
  const panes: [Pane, string][] = [["detail", "Open"]];
  if (layout.news) panes.unshift(["news", "News"]);
  if (rail) panes.push(["rail", layout.agents && activeRuns ? `${railLabel} (${activeRuns})` : railLabel]);
  const shown = panes.some(([p]) => p === pane) ? pane : panes[0]![0];

  return (
    <div className="app" data-pane={shown} style={gridVars(layout) as CSSProperties}>
      <header className="top">
        <a className="brand" href="#v=top">Newswire Terminal</a>
        <CommandLine
          ref={command}
          app={app}
          agents={layout.agents}
          onView={(view) => { setLayout({ news: true }); go({ view, detail: "" }); setPane("news"); }}
          onDetail={open}
          onRun={(run) => open(`run:${run.id}`)}
          attempt={attempt}
        />
        <nav className="menu">
          <LayoutMenu layout={layout} set={setLayout} categories={app.categories} />
          <button onClick={() => open("sources")} aria-current={kind === "sources" || undefined}>Sources</button>
          <button onClick={() => open("help")} aria-current={kind === "help" || undefined}>Help</button>
        </nav>
      </header>
      <div className="notices" aria-live="polite">
        {!online && <div className="notice">Disconnected from the server. Reconnecting…</div>}
        {notice && <div className="notice">{notice}<button onClick={() => setNotice(null)}>Dismiss</button></div>}
      </div>
      <nav className="panes" aria-label="Panes">
        {panes.map(([p, label]) => (
          <button key={p} aria-pressed={shown === p} onClick={() => setPane(p)}>{label}</button>
        ))}
      </nav>
      {layout.news && <NewsList hiddenTabs={layout.hiddenTabs} view={route.view} detail={route.detail} categories={app.categories} onView={(view) => go({ view })} open={open} attempt={attempt} />}
      <main className="detail">{detail()}</main>
      {layout.news && <Divider edge="news" set={setLayout} />}
      {rail && <Divider edge="rail" set={setLayout} />}
      {rail && <aside className="rail">
        {layout.markets && <MarketsRail hide={() => setLayout({ markets: false })} watchlist={app.watchlist} detail={route.detail} open={open} attempt={attempt} />}
        {layout.markets && layout.agents && <Divider edge="split" set={setLayout} />}
        {layout.agents && <AgentsRail hide={() => setLayout({ agents: false })} app={app} runs={runs} detail={route.detail} open={open} attempt={attempt} run={(agentId) => attempt(async () => open(`run:${(await api<Run>(`/agents/${agentId}/run`, "POST")).id}`))} />}
      </aside>}
    </div>
  );
}

export type Attempt = (fn: () => Promise<unknown>) => Promise<void>;
