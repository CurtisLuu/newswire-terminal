import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { type FakeRequest, type Reply, startFakeProviders } from "./fake-providers.ts";

let respond: (r: FakeRequest) => Reply = () => ({ text: "ok" });
const fake = await startFakeProviders((r) => respond(r));
Object.assign(process.env, {
  DB_PATH: ":memory:",
  ANTHROPIC_API_KEY: "test",
  ANTHROPIC_BASE_URL: fake.url,
  GEMINI_API_KEY: "test",
  GOOGLE_GEMINI_BASE_URL: fake.url,
  MAX_AGENT_TURNS: "4",
  MAX_PARALLEL_RUNS: "2",
});
const { saveStories } = await import("../server/feeds.ts");
const { getStory } = await import("../server/stories.ts");
const runner = await import("../server/agents/runner.ts");

after(() => fake.close());
beforeEach(() => void (fake.requests.length = 0));

saveStories("bbc-world", "World", [
  { title: "Harbour bridge reopens after storm repairs", url: "https://example.com/bridge", summary: "Traffic resumes.", publishedAt: Date.now(), outlet: "BBC" },
]);
const models = { claude: "claude-opus-5-5", gemini: "gemini-4-hydrogen" } as const;
const input = (provider: "claude" | "gemini", task: string, canWrite = false) => ({ name: "Test", provider, model: models[provider], task, canWrite });

async function settled(id: number) {
  for (let i = 0; i < 400; i++) {
    const run = runner.getRunDetail(id)!;
    if (run.finishedAt) return run;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Run did not finish");
}

for (const provider of ["claude", "gemini"] as const) {
  test(`${provider} calls tools, replays its history unchanged and cites stories`, async () => {
    respond = ({ results }) =>
      results.length ? { text: "The bridge is open [#1]. Invented [#999]." } : { text: "Looking.", calls: [{ name: "search_news", args: { query: "bridge" } }] };
    const run = await settled(runner.startRun(input(provider, "What happened to the bridge?")).id);
    assert.equal(run.error, null);
    assert.equal(run.status, "done");
    assert.equal(run.report, "The bridge is open [#1]. Invented [#999].");
    assert.deepEqual(run.cited.map((c) => c.id), [1], "only citations that match a story resolve");
    assert.deepEqual([run.inputTokens, run.outputTokens], [200, 30]);
    assert.deepEqual(run.steps.map((s) => s.label), ["Looking.", "search_news"]);

    const [first, second] = fake.requests;
    assert.match(second!.results[0]!.output, /\[#1\].*Harbour bridge reopens/);
    const history = (r: FakeRequest) => r.body[provider === "claude" ? "messages" : "input"];
    assert.deepEqual(history(second!).slice(0, history(first!).length), history(first!));
    assert.match(JSON.stringify(history(second!)), /"signature":"sig_\d+"/, "thinking signatures go back to the model");
    assert.equal(first!.body.model, models[provider]);
  });
}

test("tools that change the terminal exist only when the run allows it", async () => {
  respond = ({ results }) => (results.length ? { text: "Done" } : { calls: [{ name: "flag_story", args: { id: 1, note: "Matters" } }] });
  const denied = await settled(runner.startRun(input("claude", "Flag it")).id);
  assert.equal(denied.steps[0]!.ok, false);
  assert.equal(getStory(1)!.flagNote, null);
  assert.ok(!fake.requests[0]!.body.tools.some((t: any) => ["flag_story", "add_source", "update_watchlist"].includes(t.name)));

  await settled(runner.startRun(input("claude", "Flag it", true)).id);
  assert.equal(getStory(1)!.flagNote, "Matters");
});

test("bad arguments go back to the model as an error instead of running", async () => {
  respond = ({ results }) => (results.length ? { text: "Recovered" } : { calls: [{ name: "read_story", args: { id: "one" } }] });
  const run = await settled(runner.startRun(input("gemini", "Read")).id);
  assert.equal(run.report, "Recovered");
  assert.equal(fake.requests[1]!.results[0]!.error, true);
  assert.match(fake.requests[1]!.results[0]!.output, /Invalid arguments/);
});

test("a lead agent runs sub-agents on both providers, and they cannot delegate further", async () => {
  respond = ({ task, results }) => {
    if (!task.includes("Lead")) return { text: task.includes("markets") ? "Markets report" : "World report" };
    return results.length
      ? { text: "Merged" }
      : { calls: [{ name: "delegate", args: { tasks: [{ name: "Markets", task: "Cover markets", provider: "gemini" }, { name: "World", task: "Cover world" }] } }] };
  };
  const run = await settled(runner.startRun(input("claude", "Lead the desk")).id);
  assert.equal(run.report, "Merged");
  assert.deepEqual(run.children.map((c) => [c.name, c.provider, c.status]), [["Markets", "gemini", "done"], ["World", "claude", "done"]]);
  assert.match(fake.requests.at(-1)!.results[0]!.output, /## Markets\nMarkets report\n\n## World\nWorld report/);
  for (const r of fake.requests.filter((r) => !r.task.includes("Lead"))) assert.ok(!r.body.tools.some((t: any) => t.name === "delegate"));
  assert.ok(!runner.listRuns().some((r) => r.parentId), "sub-agents stay out of the main list");
});

test("a run that never stops calling tools is warned, then ended", async () => {
  respond = () => ({ calls: [{ name: "get_watchlist", args: {} }] });
  const run = await settled(runner.startRun(input("claude", "Loop")).id);
  assert.equal(run.status, "failed");
  assert.equal(fake.requests.length, 4);
  assert.match(fake.requests[3]!.results.at(-1)!.output, /Write your report now/);
});

test("cancelling stops running and queued runs, and the queue respects its limit", async () => {
  respond = () => ({ text: "Late", delay: 300 });
  const ids = [1, 2, 3].map((n) => runner.startRun(input("claude", `Slow ${n}`)).id);
  assert.deepEqual(ids.map((id) => runner.getRun(id)!.status), ["running", "running", "queued"]);
  runner.cancelRun(ids[2]!);
  runner.cancelRun(ids[0]!);
  const done = await Promise.all(ids.map(settled));
  assert.deepEqual(done.map((r) => r.status), ["cancelled", "done", "cancelled"]);
});

test("scheduled agents run when due and then wait a full interval", async () => {
  respond = () => ({ text: "Scheduled report" });
  const agent = runner.saveAgent({ ...input("claude", "Watch"), everyMinutes: 60 });
  const before = runner.listRuns().length;
  runner.runDueAgents();
  assert.equal(runner.listRuns().length, before, "not due yet");
  const later = Date.now() + 5 * 3_600_000;
  runner.runDueAgents(later);
  runner.runDueAgents(later + 1000);
  assert.equal(runner.listRuns().length, before + 1, "missed slots collapse into one run");
  assert.equal(runner.getAgent(agent.id)!.nextRunAt, later + 3_600_000);
  await settled(runner.listRuns()[0]!.id);
});
