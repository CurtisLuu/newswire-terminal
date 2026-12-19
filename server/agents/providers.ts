import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, type Interactions } from "@google/genai";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderId, ProviderInfo } from "../../shared/types.ts";

export interface ToolSpec {
  name: string;
  description: string;
  schema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
}
export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}
export interface ToolResult {
  id: string;
  name: string;
  output: string;
  ok: boolean;
}
export interface Turn {
  text: string;
  calls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
}
/** One conversation with a model. Each `next` call sends the results of the calls the last turn asked for. */
export interface Session {
  next(results: ToolResult[], onText: (delta: string) => void): Promise<Turn>;
}
export interface SessionOptions {
  model: string;
  system: string;
  task: string;
  tools: ToolSpec[];
  signal: AbortSignal;
}

const MAX_OUTPUT = 32_000;

function claudeSession({ model, system, task, tools, signal }: SessionOptions): Session {
  // Resolves ANTHROPIC_API_KEY, then ANTHROPIC_AUTH_TOKEN, then an `ant auth login` profile.
  const client = new Anthropic();
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: task }];
  const haiku = model.includes("haiku");
  return {
    async next(results, onText) {
      if (results.length) {
        messages.push({
          role: "user",
          content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.output, is_error: !r.ok })),
        });
      }
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: MAX_OUTPUT,
          system,
          messages,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
          cache_control: { type: "ephemeral" },
          // News is full of security and health topics, which safety classifiers sometimes decline.
          // This retries a declined turn on another Claude model. Haiku does not support it.
          ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        },
        { signal },
      );
      stream.on("text", onText);
      const message = await stream.finalMessage();
      if (message.stop_reason === "refusal") throw new Error("Claude declined this task");
      if (message.stop_reason === "max_tokens") throw new Error("The response hit the output limit before it finished");
      // Replayed unchanged: thinking blocks are only valid in the exact conversation that produced them.
      messages.push({ role: "assistant", content: message.content });
      const u = message.usage;
      return {
        text: message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
        calls: message.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, args: b.input }] : [])),
        inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        outputTokens: u.output_tokens,
      };
    },
  };
}

function geminiSession({ model, system, task, tools, signal }: SessionOptions): Session {
  const ai = new GoogleGenAI({ apiKey: geminiKey() });
  const steps: Interactions.Step[] = [{ type: "user_input", content: [{ type: "text", text: task }] }];
  return {
    async next(results, onText) {
      for (const r of results) {
        steps.push({ type: "function_result", call_id: r.id, name: r.name, result: r.output, is_error: !r.ok });
      }
      const res = await ai.interactions.create(
        {
          model,
          system_instruction: system,
          input: steps,
          tools: tools.map((t) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.schema })),
          generation_config: { max_output_tokens: MAX_OUTPUT },
          store: false,
        },
        { signal },
      );
      const calls = (res.steps ?? []).flatMap((s) => (s.type === "function_call" ? [{ id: s.id, name: s.name, args: s.arguments }] : []));
      if (res.status !== "completed" && res.status !== "requires_action") throw new Error(`Gemini stopped with status "${res.status}"`);
      // Thought signatures live on these steps, so they go back exactly as received.
      steps.push(...(res.steps ?? []));
      const text = res.output_text ?? "";
      if (text) onText(text);
      return {
        text,
        calls,
        inputTokens: res.usage?.total_input_tokens ?? 0,
        outputTokens: (res.usage?.total_output_tokens ?? 0) + (res.usage?.total_thought_tokens ?? 0),
      };
    },
  };
}

const geminiKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

const claudeConfigured = () =>
  Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE) ||
  existsSync(join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "anthropic"));

const PROVIDERS: Record<ProviderId, { create: (o: SessionOptions) => Session; info: () => ProviderInfo }> = {
  claude: {
    create: claudeSession,
    info: () => ({
      id: "claude",
      label: "Claude",
      configured: claudeConfigured(),
      defaultModel: process.env.CLAUDE_MODEL || "claude-opus-5-5",
      models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
    }),
  },
  gemini: {
    create: geminiSession,
    info: () => ({
      id: "gemini",
      label: "Gemini",
      configured: Boolean(geminiKey()),
      defaultModel: process.env.GEMINI_MODEL || "gemini-4-hydrogen",
      models: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-3.8-flash", "gemini-3.5-flash-lite"],
    }),
  },
};

// An empty ANTHROPIC_API_KEY= line copied from .env.example would otherwise shadow a signed-in profile.
for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) if (process.env[key] === "") delete process.env[key];

export const providerInfo = (id: ProviderId) => PROVIDERS[id].info();
export const listProviders = () => (Object.keys(PROVIDERS) as ProviderId[]).map(providerInfo);
export const isProvider = (v: unknown): v is ProviderId => typeof v === "string" && Object.hasOwn(PROVIDERS, v);
export const createSession = (id: ProviderId, options: SessionOptions) => PROVIDERS[id].create(options);
