import { Ajv } from "ajv";
import type { ProviderId, Story } from "../../shared/types.ts";
import { publish } from "../events.ts";
import { addSource } from "../feeds.ts";
import { addToWatchlist, getQuote, getWatchlist, RANGES, removeFromWatchlist, type Range } from "../markets.ts";
import { errorMessage } from "../net.ts";
import { flagStory, listStories, readStory, tickerNews, topStories } from "../stories.ts";
import type { ToolSpec } from "./providers.ts";

export interface SubTask {
  name: string;
  task: string;
  provider?: ProviderId;
}
export interface ToolContext {
  canWrite: boolean;
  /** Present only on top-level runs, so a sub-agent cannot start more agents. */
  delegate?: (tasks: SubTask[]) => Promise<string>;
}
interface Tool extends ToolSpec {
  write?: boolean;
  run: (args: any, ctx: ToolContext) => Promise<string> | string;
}

const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  run: Tool["run"],
  write = false,
): Tool => ({ name, description, schema: { type: "object", properties, required, additionalProperties: false }, run, write });

const line = (s: Story) =>
  `[#${s.id}] ${new Date(s.publishedAt).toISOString().slice(0, 16)}Z | ${s.outlet}${s.outlets > 1 ? ` (+${s.outlets - 1} more outlets)` : ""} | ${s.title}` +
  (s.summary ? `\n    ${s.summary.slice(0, 220)}` : "");
const lines = (stories: Story[]) => (stories.length ? stories.map(line).join("\n") : "No matching stories.");

const hours = { type: "integer", minimum: 1, maximum: 720, description: "How far back to look, in hours" };
const limit = { type: "integer", minimum: 1, maximum: 80 };
const storyId = { type: "integer", description: "Story id, the number in [#id]" };

const TOOLS: Tool[] = [
  tool(
    "top_stories",
    "The biggest stories across all sources, ranked by how many outlets carry them and how recent they are. Start here for an overview.",
    { hours, limit },
    [],
    (a) => lines(topStories(a.hours ?? 24, a.limit ?? 40)),
  ),
  tool(
    "search_news",
    "Search collected headlines and summaries. Every word must match, so use one to three distinctive words and try variants. Omit query to list the latest stories.",
    { query: { type: "string" }, category: { type: "string", description: "For example Markets, Business, World, Tech, Science or Policy" }, hours, limit },
    [],
    (a) => lines(listStories({ q: a.query || undefined, category: a.category, hours: a.hours, limit: a.limit ?? 30 })),
  ),
  tool(
    "read_story",
    "Read the full text of a story. Some publishers block this, in which case you get only the feed summary.",
    { id: storyId },
    ["id"],
    async (a) => {
      const s = await readStory(a.id);
      if (!s) throw new Error(`No story with id ${a.id}`);
      const related = s.related.length ? `\n\nAlso covered by:\n${lines(s.related)}` : "";
      const text = s.body ? s.body.slice(0, 16_000) : `${s.summary}\n\n(Full text unavailable. This is the feed summary only.)`;
      return `[#${s.id}] ${s.title}\n${s.outlet}, ${new Date(s.publishedAt).toISOString()}\n${s.url}\n\n${text}${related}`;
    },
  ),
  tool(
    "ticker_news",
    "Recent headlines about one listed company, fund, currency or commodity, by Yahoo Finance symbol.",
    { symbol: { type: "string", description: "For example NVDA, ^GSPC, CL=F or BTC-USD" } },
    ["symbol"],
    async (a) => lines(await tickerNews(a.symbol.toUpperCase())),
  ),
  tool(
    "get_quotes",
    "Latest price for one or more Yahoo Finance symbols, with the change over the chosen range. Prices may be delayed.",
    {
      symbols: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20 },
      range: { type: "string", enum: Object.keys(RANGES), description: "Period the change is measured over. Defaults to 1d" },
    },
    ["symbols"],
    async (a) =>
      (
        await Promise.all(
          (a.symbols as string[]).map((s) =>
            getQuote(s, (a.range ?? "1d") as Range).then(
              (q) =>
                `${q.symbol} (${q.name}): ${q.price} ${q.currency}, ${q.change >= 0 ? "+" : ""}${q.changePercent.toFixed(2)}% over ${a.range ?? "1d"}, as of ${new Date(q.time).toISOString()}`,
              (e) => `${s}: ${errorMessage(e)}`,
            ),
          ),
        )
      ).join("\n"),
  ),
  tool("get_watchlist", "The symbols the user is watching.", {}, [], () => getWatchlist().join(", ") || "The watchlist is empty."),
  tool(
    "flag_story",
    "Flag a story for the user's attention. It appears in their Flagged list with your note.",
    { id: storyId, note: { type: "string", maxLength: 200, description: "One sentence on why it matters to the user" } },
    ["id", "note"],
    (a) => {
      flagStory(a.id, a.note);
      publish({ type: "stories", added: 0 });
      return `Flagged #${a.id}.`;
    },
    true,
  ),
  tool(
    "update_watchlist",
    "Add or remove watchlist symbols.",
    { add: { type: "array", items: { type: "string" }, maxItems: 10 }, remove: { type: "array", items: { type: "string" }, maxItems: 10 } },
    [],
    async (a) => {
      const out: string[] = [];
      for (const s of a.add ?? []) {
        await addToWatchlist(s).then((sym) => out.push(`Added ${sym}.`), (e) => out.push(`${s}: ${errorMessage(e)}`));
      }
      for (const s of a.remove ?? []) out.push(removeFromWatchlist(s) ? `Removed ${s}.` : `${s} was not on the watchlist.`);
      publish({ type: "state" });
      return out.join("\n") || "Nothing to change.";
    },
    true,
  ),
  tool(
    "add_source",
    "Subscribe the terminal to a new RSS or Atom feed. The URL must be the feed itself. Only add feeds the user's task calls for.",
    { url: { type: "string" }, name: { type: "string" }, category: { type: "string" } },
    ["url", "name", "category"],
    async (a) => {
      await addSource(a);
      return `Added ${a.name}.`;
    },
    true,
  ),
  tool(
    "delegate",
    "Run up to four sub-agents at the same time and get their reports back. Each starts with no knowledge of your task, so write self-contained instructions. Use it when the work splits into independent parts.",
    {
      tasks: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Short title for the sub-agent" },
            task: { type: "string" },
            provider: { type: "string", enum: ["claude", "gemini"], description: "Which model family runs it. Defaults to yours" },
          },
          required: ["name", "task"],
          additionalProperties: false,
        },
      },
    },
    ["tasks"],
    (a, ctx) => ctx.delegate!(a.tasks),
  ),
];

const ajv = new Ajv({ allErrors: true });
const validators = new Map(TOOLS.map((t) => [t.name, ajv.compile(t.schema)]));

const allowed = (t: Tool, ctx: ToolContext) => (!t.write || ctx.canWrite) && (t.name !== "delegate" || Boolean(ctx.delegate));

export const toolsFor = (ctx: ToolContext): ToolSpec[] =>
  TOOLS.filter((t) => allowed(t, ctx)).map(({ name, description, schema }) => ({ name, description, schema }));

export async function runTool(name: string, args: unknown, ctx: ToolContext): Promise<{ output: string; ok: boolean }> {
  const t = TOOLS.find((t) => t.name === name);
  if (!t || !allowed(t, ctx)) return { output: `There is no tool called ${name}.`, ok: false };
  const validate = validators.get(name)!;
  const input = args ?? {};
  if (!validate(input)) return { output: `Invalid arguments: ${ajv.errorsText(validate.errors)}`, ok: false };
  try {
    return { output: await t.run(input, ctx), ok: true };
  } catch (e) {
    return { output: errorMessage(e), ok: false };
  }
}
