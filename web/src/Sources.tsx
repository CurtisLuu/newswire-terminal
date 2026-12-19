import { useState } from "react";
import type { AppState } from "../../shared/types.ts";
import type { Attempt } from "./App.tsx";
import { commandsFor } from "./CommandLine.tsx";
import { api, shortTime } from "./lib.ts";

export function Sources({ app, attempt }: { app: AppState; attempt: Attempt }) {
  const [f, setF] = useState({ url: "", name: "", category: "" });
  const [busy, setBusy] = useState(false);
  const input = (key: keyof typeof f, label: string, placeholder: string) => (
    <label>{label}
      <input value={f[key]} placeholder={placeholder} list={key === "category" ? "categories" : undefined} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
    </label>
  );
  return (
    <article className="reader">
      <h2>Sources</h2>
      <p className="lede">Feeds refresh every five minutes.</p>
      <form
        className="agentform"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void attempt(() => api("/sources", "POST", f).then(() => setF({ url: "", name: "", category: "" }))).finally(() => setBusy(false));
        }}
      >
        <div className="fields">
          {input("url", "Feed URL", "https://example.com/feed.xml")}
          {input("name", "Name", "Optional")}
          {input("category", "Category", "Custom")}
          <datalist id="categories">{app.categories.map((c) => <option key={c} value={c} />)}</datalist>
        </div>
        <div className="actions"><button className="primary" disabled={!f.url.trim() || busy}>{busy ? "Checking the feed…" : "Add source"}</button></div>
      </form>
      <div className="sources">
        {app.sources.map((s) => (
          <div key={s.id}>
            <label className="check">
              <input type="checkbox" checked={s.enabled} onChange={(e) => attempt(() => api(`/sources/${s.id}`, "PATCH", { enabled: e.target.checked }))} />
              <span>{s.name}<small>{s.category}</small></span>
            </label>
            <span className={s.error ? "down" : "dim"}>{s.error ?? (s.lastOk ? `Updated ${shortTime(s.lastOk)}` : "Not fetched yet")}</span>
            <button
              className="danger"
              aria-label={`Remove ${s.name}`}
              onClick={() => confirm(`Remove ${s.name} and its stories?`) && attempt(() => api(`/sources/${s.id}`, "DELETE"))}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </article>
  );
}

export function Help({ app, agents }: { app: AppState; agents: boolean }) {
  return (
    <article className="reader">
      <h2>Commands</h2>
      <p className="lede">Type any of these in the bar at the top. Anything else searches all stories.</p>
      <dl className="help">
        {commandsFor(app, agents).map((c) => <div key={c.code}><dt>{c.code}{c.arg && <i> {c.arg}</i>}</dt><dd>{c.hint}</dd></div>)}
      </dl>
      <h3>Keys</h3>
      <dl className="help">
        <div><dt>/</dt><dd>Jump to the command bar</dd></div>
        <div><dt>J, K</dt><dd>Next and previous story</dd></div>
        <div><dt>Esc</dt><dd>Close what’s open</dd></div>
      </dl>
    </article>
  );
}
