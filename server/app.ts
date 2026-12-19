import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import type { AgentInput, AppState, Source } from "../shared/types.ts";
import { PRESETS } from "./agents/presets.ts";
import { isProvider, listProviders } from "./agents/providers.ts";
import {
  cancelRun, deleteAgent, deleteRun, followUp, getAgent, getRunDetail, listAgents, listRuns, saveAgent, startRun,
} from "./agents/runner.ts";
import { db } from "./db.ts";
import { publish, subscribe } from "./events.ts";
import { addSource, pollAll } from "./feeds.ts";
import { addToWatchlist, getQuote, getWatchlist, normalizeSymbol, RANGES, removeFromWatchlist, type Range } from "./markets.ts";
import { errorMessage } from "./net.ts";
import { flagStory, listStories, readStory, tickerNews, topStories } from "./stories.ts";

const bad = (message: string): never => {
  throw new HTTPException(400, { message });
};
const missing = (what: string): never => {
  throw new HTTPException(404, { message: `No such ${what}` });
};
const int = (v: string | undefined, fallback?: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isInteger(n) && n > 0 ? n : fallback;
};
const text = (v: unknown, name: string, max: number) =>
  typeof v === "string" && v.trim() && v.length <= max ? v.trim() : bad(`${name} is required, up to ${max} characters`);

/** Shared by saved agents and one-off runs. */
function agentInput(b: any): AgentInput {
  if (!isProvider(b?.provider)) return bad("Choose Claude or Gemini");
  const every = b.everyMinutes ?? null;
  if (every !== null && !(Number.isInteger(every) && every >= 15 && every <= 10_080)) bad("Schedules run every 15 minutes at most, every week at least");
  return {
    name: text(b.name, "A name", 80),
    provider: b.provider,
    model: text(b.model, "A model", 100),
    task: text(b.task, "A task", 20_000),
    canWrite: b.canWrite === true,
    everyMinutes: every,
  };
}

const allowedHosts = new Set(["localhost", "127.0.0.1", "[::1]", ...(process.env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean)]);

export const app = new Hono();

// There is no login, so these two checks are what stop other websites from driving the API through
// the user's browser: the Host check defeats DNS rebinding and the Origin check defeats cross-site requests.
app.use("/api/*", async (c, next) => {
  const hostname = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  if (!allowedHosts.has(hostname)) throw new HTTPException(403, { message: "Host not allowed. See ALLOWED_HOSTS in .env.example." });
  const origin = c.req.header("origin");
  if (origin && !allowedHosts.has(URL.canParse(origin) ? new URL(origin).hostname : "")) throw new HTTPException(403, { message: "Origin not allowed" });
  if (c.req.header("sec-fetch-site") === "cross-site") throw new HTTPException(403, { message: "Cross-site requests are not allowed" });
  await next();
});

app.onError((e, c) => c.json({ error: errorMessage(e) }, e instanceof HTTPException ? e.status : 400));

app.get("/api/state", (c) => {
  const sources = (db.prepare("SELECT id, name, outlet, url, category, enabled, last_ok AS lastOk, error FROM sources ORDER BY category, name").all() as any[]).map(
    (s): Source => ({ ...s, enabled: Boolean(s.enabled) }),
  );
  return c.json({
    sources,
    categories: [...new Set(sources.filter((s) => s.enabled).map((s) => s.category))],
    watchlist: getWatchlist(),
    agents: listAgents(),
    runs: listRuns(),
    providers: listProviders(),
    presets: PRESETS,
  } satisfies AppState);
});

app.get("/api/events", (c) =>
  streamSSE(c, async (stream) => {
    const stop = subscribe((event) => void stream.writeSSE({ data: JSON.stringify(event) }));
    stream.onAbort(stop);
    while (!stream.aborted) {
      await stream.writeSSE({ event: "ping", data: "" });
      await stream.sleep(25_000);
    }
  }),
);

app.get("/api/top", (c) => c.json(topStories(int(c.req.query("hours"), 24))));
app.get("/api/stories", (c) => {
  const q = c.req.query();
  return c.json(
    listStories({ q: q.q, category: q.category, hours: int(q.hours), flagged: q.flagged === "1", before: int(q.before), limit: int(q.limit) }),
  );
});
app.get("/api/stories/:id", async (c) => c.json((await readStory(int(c.req.param("id"), 0)!)) ?? missing("story")));
app.post("/api/stories/:id/flag", async (c) => {
  const { note } = await c.req.json<any>();
  flagStory(int(c.req.param("id"), 0)!, typeof note === "string" ? note.slice(0, 200) : null);
  publish({ type: "stories", added: 0 });
  return c.json({ ok: true });
});

const range = (v = "1d"): Range => (Object.hasOwn(RANGES, v) ? (v as Range) : bad("Unknown range"));
app.get("/api/quote/:symbol", async (c) => c.json(await getQuote(c.req.param("symbol"), range(c.req.query("range")))));
app.get("/api/ticker/:symbol", async (c) => c.json(await tickerNews(normalizeSymbol(c.req.param("symbol")))));
app.post("/api/watchlist", async (c) => {
  const symbol = await addToWatchlist(text((await c.req.json<any>()).symbol, "A symbol", 20));
  publish({ type: "state" });
  return c.json({ symbol });
});
app.delete("/api/watchlist/:symbol", (c) => {
  removeFromWatchlist(c.req.param("symbol"));
  publish({ type: "state" });
  return c.json({ ok: true });
});

app.post("/api/refresh", async (c) => c.json({ added: await pollAll() }));
app.post("/api/sources", async (c) => {
  const b = await c.req.json<any>();
  return c.json({ id: await addSource({ url: text(b.url, "A feed URL", 2000), name: b.name, category: b.category }) });
});
app.patch("/api/sources/:id", async (c) => {
  const { enabled } = await c.req.json<any>();
  db.prepare("UPDATE sources SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, c.req.param("id"));
  publish({ type: "state" });
  return c.json({ ok: true });
});
app.delete("/api/sources/:id", (c) => {
  db.prepare("DELETE FROM sources WHERE id = ?").run(c.req.param("id"));
  publish({ type: "state" });
  publish({ type: "stories", added: 0 });
  return c.json({ ok: true });
});

app.post("/api/agents", async (c) => c.json(saveAgent(agentInput(await c.req.json<any>()))));
app.put("/api/agents/:id", async (c) => {
  const agent = getAgent(int(c.req.param("id"), 0)!) ?? missing("agent");
  return c.json(saveAgent(agentInput(await c.req.json<any>()), agent.id));
});
app.delete("/api/agents/:id", (c) => {
  deleteAgent(int(c.req.param("id"), 0)!);
  return c.json({ ok: true });
});
app.post("/api/agents/:id/run", (c) => {
  const agent = getAgent(int(c.req.param("id"), 0)!) ?? missing("agent");
  return c.json(startRun(agent, agent.id));
});

app.post("/api/runs", async (c) => c.json(startRun(agentInput(await c.req.json<any>()))));
app.get("/api/runs/:id", (c) => c.json(getRunDetail(int(c.req.param("id"), 0)!) ?? missing("run")));
app.post("/api/runs/:id/cancel", (c) => {
  cancelRun(int(c.req.param("id"), 0)!);
  return c.json({ ok: true });
});
app.post("/api/runs/:id/follow-up", async (c) =>
  c.json(followUp(int(c.req.param("id"), 0)!, text((await c.req.json<any>()).question, "A question", 4000))),
);
app.delete("/api/runs/:id", (c) => {
  deleteRun(int(c.req.param("id"), 0)!);
  return c.json({ ok: true });
});

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
app.use("*", serveStatic({ root: "./dist" }));
