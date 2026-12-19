import { serve } from "@hono/node-server";
import { listProviders } from "./agents/providers.ts";
import { closeInterruptedRuns, runDueAgents } from "./agents/runner.ts";
import { app } from "./app.ts";
import { pollAll } from "./feeds.ts";

const port = Number(process.env.PORT ?? 4010);
const hostname = process.env.HOST ?? "127.0.0.1";

closeInterruptedRuns();
serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`Newswire Terminal API on http://${hostname}:${port}`);
  for (const p of listProviders()) console.log(`  ${p.label}: ${p.configured ? p.defaultModel : "no API key, agents disabled"}`);
});

void pollAll();
setInterval(() => void pollAll(), 5 * 60_000);
setInterval(() => runDueAgents(), 30_000);
