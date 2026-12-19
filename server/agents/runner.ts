import type { Agent, AgentInput, ProviderId, Run, RunDetail, RunStatus, RunStep } from "../../shared/types.ts";
import { db } from "../db.ts";
import { publish } from "../events.ts";
import { errorMessage } from "../net.ts";
import { SYSTEM_PROMPT } from "./presets.ts";
import { createSession, providerInfo, type ToolResult } from "./providers.ts";
import { runTool, toolsFor, type SubTask, type ToolContext } from "./tools.ts";

const positive = (v: string | undefined, fallback: number) => (Number(v) >= 1 ? Math.floor(Number(v)) : fallback);
const MAX_TURNS = positive(process.env.MAX_AGENT_TURNS, 20);
const MAX_PARALLEL = positive(process.env.MAX_PARALLEL_RUNS, 4);

const RUN = `id, agent_id AS agentId, parent_id AS parentId, name, provider, model, task, can_write AS canWrite, status, report,
  error, input_tokens AS inputTokens, output_tokens AS outputTokens, created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt`;
const toRun = (r: any): Run => ({ ...r, canWrite: Boolean(r.canWrite) });

export const getRun = (id: number): Run | undefined => {
  const row = db.prepare(`SELECT ${RUN} FROM runs WHERE id = ?`).get(id);
  return row && toRun(row);
};
export const listRuns = (limit = 60): Run[] =>
  db.prepare(`SELECT ${RUN} FROM runs WHERE parent_id IS NULL ORDER BY id DESC LIMIT ?`).all(limit).map(toRun);

export const citedIds = (report: string) => [
  ...new Set([...report.matchAll(/\[(#\d+(?:\s*,\s*#?\d+)*)\]/g)].flatMap((m) => (m[1]!.match(/\d+/g) ?? []).map(Number))),
];

export function getRunDetail(id: number): RunDetail | undefined {
  const run = getRun(id);
  if (!run) return;
  const steps = db.prepare("SELECT id, at, kind, label, detail, ok FROM run_steps WHERE run_id = ? ORDER BY id").all(id) as any[];
  const ids = citedIds(run.report ?? "").slice(0, 200);
  return {
    ...run,
    steps: steps.map((s) => ({ ...s, ok: Boolean(s.ok) })),
    children: db.prepare(`SELECT ${RUN} FROM runs WHERE parent_id = ? ORDER BY id`).all(id).map(toRun),
    cited: ids.length
      ? (db.prepare(`SELECT id, title, outlet FROM stories WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) as any[])
      : [],
  };
}

const active = new Map<number, AbortController>();
const queue: number[] = [];
let running = 0;

function update(id: number, fields: Record<string, string | number | null>) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(fields), id);
  const run = getRun(id);
  if (run) publish({ type: "run", run });
}

function addStep(runId: number, kind: RunStep["kind"], label: string, detail: string, ok = true) {
  const at = Date.now();
  const { lastInsertRowid } = db
    .prepare("INSERT INTO run_steps (run_id, at, kind, label, detail, ok) VALUES (?, ?, ?, ?, ?, ?)")
    .run(runId, at, kind, label, detail, ok ? 1 : 0);
  publish({ type: "step", runId, step: { id: Number(lastInsertRowid), at, kind, label, detail, ok } });
}

type RunInput = Pick<AgentInput, "name" | "provider" | "model" | "task" | "canWrite">;

function createRun(input: RunInput, link: { agentId?: number; parentId?: number } = {}): Run {
  const info = providerInfo(input.provider);
  if (!info.configured) throw new Error(`${info.label} has no API key. Add one to .env and restart the server.`);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO runs (agent_id, parent_id, name, provider, model, task, can_write, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
    )
    .run(link.agentId ?? null, link.parentId ?? null, input.name, input.provider, input.model, input.task, input.canWrite ? 1 : 0, Date.now());
  const run = getRun(Number(lastInsertRowid))!;
  publish({ type: "run", run });
  return run;
}

export function startRun(input: RunInput, agentId?: number): Run {
  const run = createRun(input, { agentId });
  queue.push(run.id);
  pump();
  return run;
}

function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const id = queue.shift()!;
    running++;
    void execute(id).finally(() => {
      running--;
      pump();
    });
  }
}

const summarizeArgs = (args: unknown) => {
  if (!args || typeof args !== "object") return "";
  return Object.entries(args)
    .map(([k, v]) => (k === "tasks" && Array.isArray(v) ? v.map((t) => t?.name).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v)))
    .join(" · ")
    .slice(0, 200);
};

async function execute(id: number, parentSignal?: AbortSignal): Promise<Run> {
  const run = getRun(id)!;
  const abort = new AbortController();
  active.set(id, abort);
  const signal = parentSignal ? AbortSignal.any([abort.signal, parentSignal]) : abort.signal;
  let inputTokens = 0;
  let outputTokens = 0;
  const finish = (status: RunStatus, extra: { report?: string; error?: string } = {}) =>
    update(id, { status, finished_at: Date.now(), input_tokens: inputTokens, output_tokens: outputTokens, ...extra });

  try {
    update(id, { status: "running", started_at: Date.now() });
    const ctx: ToolContext = {
      canWrite: run.canWrite,
      delegate: run.parentId ? undefined : (tasks) => delegate(run, tasks, signal),
    };
    const session = createSession(run.provider, {
      model: run.model,
      system: SYSTEM_PROMPT,
      // The date goes here and not in the system prompt, which stays constant so it can be cached.
      task: `Current time: ${new Date().toISOString()}\n\nTask: ${run.task}`,
      tools: toolsFor(ctx),
      signal,
    });

    let results: ToolResult[] = [];
    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const reply = await session.next(results, (delta) => publish({ type: "text", runId: id, delta }));
      inputTokens += reply.inputTokens;
      outputTokens += reply.outputTokens;
      if (!reply.calls.length) {
        if (!reply.text.trim()) throw new Error("The model finished without writing a report");
        finish("done", { report: reply.text.trim() });
        return getRun(id)!;
      }
      update(id, { input_tokens: inputTokens, output_tokens: outputTokens });
      if (reply.text.trim()) addStep(id, "note", reply.text.trim(), "");
      results = await Promise.all(
        reply.calls.map(async (call) => {
          const { output, ok } = await runTool(call.name, call.args, ctx);
          signal.throwIfAborted();
          addStep(id, "tool", call.name, ok ? summarizeArgs(call.args) : `${summarizeArgs(call.args)} — ${output}`.slice(0, 500), ok);
          return { id: call.id, name: call.name, output, ok };
        }),
      );
      if (turn === MAX_TURNS - 1) {
        const last = results[results.length - 1]!;
        last.output += "\n\n[Terminal notice: you have reached the tool limit. Write your report now from what you have, without calling more tools.]";
      }
    }
    throw new Error(`Stopped after ${MAX_TURNS} model calls without finishing`);
  } catch (e) {
    if (signal.aborted) finish("cancelled");
    else finish("failed", { error: errorMessage(e) });
    return getRun(id)!;
  } finally {
    active.delete(id);
  }
}

/** Sub-agents run beside their parent and not through the queue, where a full queue of waiting parents would deadlock. */
async function delegate(parent: Run, tasks: SubTask[], signal: AbortSignal): Promise<string> {
  const reports = await Promise.all(
    tasks.map(async (t) => {
      const provider: ProviderId = t.provider ?? parent.provider;
      const model = provider === parent.provider ? parent.model : providerInfo(provider).defaultModel;
      try {
        const child = createRun({ name: t.name, task: t.task, provider, model, canWrite: parent.canWrite }, { parentId: parent.id });
        const done = await execute(child.id, signal);
        return `## ${t.name}\n${done.report ?? `No report: ${done.error ?? done.status}`}`;
      } catch (e) {
        return `## ${t.name}\nNot started: ${errorMessage(e)}`;
      }
    }),
  );
  return reports.join("\n\n");
}

export function cancelRun(id: number) {
  const at = queue.indexOf(id);
  if (at >= 0) {
    queue.splice(at, 1);
    update(id, { status: "cancelled", finished_at: Date.now() });
  } else active.get(id)?.abort();
}

/** Starts a new run that has read an earlier one's report. */
export function followUp(id: number, question: string): Run {
  const prev = getRun(id);
  if (!prev?.report) throw new Error("That run has no report to follow up on");
  return startRun({
    ...prev,
    name: question.length > 60 ? `${question.slice(0, 57)}…` : question,
    task: `${question}\n\nThis follows an earlier report, written ${new Date(prev.finishedAt!).toISOString()}:\n\n<earlier_report>\n${prev.report}\n</earlier_report>`,
  });
}

export function deleteRun(id: number) {
  if (active.has(id) || queue.includes(id)) throw new Error("Cancel the run before deleting it");
  db.prepare("DELETE FROM runs WHERE id = ?").run(id);
  publish({ type: "state" });
}

const AGENT = `id, name, provider, model, task, can_write AS canWrite, every_minutes AS everyMinutes, next_run_at AS nextRunAt`;
const toAgent = (r: any): Agent => ({ ...r, canWrite: Boolean(r.canWrite) });

export const listAgents = (): Agent[] => db.prepare(`SELECT ${AGENT} FROM agents ORDER BY name COLLATE NOCASE`).all().map(toAgent);
export const getAgent = (id: number): Agent | undefined => {
  const row = db.prepare(`SELECT ${AGENT} FROM agents WHERE id = ?`).get(id);
  return row && toAgent(row);
};

export function saveAgent(a: AgentInput, id?: number): Agent {
  const next = a.everyMinutes ? Date.now() + a.everyMinutes * 60_000 : null;
  const values = [a.name, a.provider, a.model, a.task, a.canWrite ? 1 : 0, a.everyMinutes, next] as const;
  if (id) {
    db.prepare("UPDATE agents SET name=?, provider=?, model=?, task=?, can_write=?, every_minutes=?, next_run_at=? WHERE id=?").run(...values, id);
  } else {
    id = Number(
      db.prepare("INSERT INTO agents (name, provider, model, task, can_write, every_minutes, next_run_at) VALUES (?,?,?,?,?,?,?)").run(...values).lastInsertRowid,
    );
  }
  publish({ type: "state" });
  const saved = getAgent(id);
  if (!saved) throw new Error("No such agent");
  return saved;
}

export function deleteAgent(id: number) {
  db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  publish({ type: "state" });
}

/** Starts every scheduled agent that is due. One that missed several slots while the server was off runs once. */
export function runDueAgents(now = Date.now()) {
  const due = listAgents().filter((a) => a.everyMinutes && a.nextRunAt && a.nextRunAt <= now);
  for (const a of due) {
    db.prepare("UPDATE agents SET next_run_at = ? WHERE id = ?").run(now + a.everyMinutes! * 60_000, a.id);
    const busy = db.prepare("SELECT 1 FROM runs WHERE agent_id = ? AND status IN ('queued', 'running')").get(a.id);
    // Skipped without a key, so an unconfigured provider does not fill the list with failures.
    if (!busy && providerInfo(a.provider).configured) startRun(a, a.id);
  }
  if (due.length) publish({ type: "state" });
}

/** Runs cannot survive a restart, so close out any the last process left open. */
export const closeInterruptedRuns = () =>
  db
    .prepare("UPDATE runs SET status = 'failed', error = 'The server stopped during this run', finished_at = ? WHERE status IN ('queued', 'running')")
    .run(Date.now());
