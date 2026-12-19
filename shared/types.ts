export type ProviderId = "claude" | "gemini";
export type RunStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface Source {
  id: string;
  name: string;
  outlet: string;
  url: string;
  category: string;
  enabled: boolean;
  lastOk: number | null;
  error: string | null;
}

export interface Story {
  id: number;
  outlet: string;
  category: string;
  title: string;
  url: string;
  summary: string;
  publishedAt: number;
  clusterId: number;
  /** Distinct outlets carrying the same story, including this one. */
  outlets: number;
  flagNote: string | null;
}

export interface StoryDetail extends Story {
  body: string | null;
  related: Story[];
}

export interface Quote {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  time: number;
  points: { t: number; p: number }[];
}

export interface Agent {
  id: number;
  name: string;
  provider: ProviderId;
  model: string;
  task: string;
  canWrite: boolean;
  everyMinutes: number | null;
  nextRunAt: number | null;
}

export type AgentInput = Omit<Agent, "id" | "nextRunAt">;

export interface RunStep {
  id: number;
  at: number;
  kind: "tool" | "note";
  label: string;
  detail: string;
  ok: boolean;
}

export interface Run {
  id: number;
  agentId: number | null;
  parentId: number | null;
  name: string;
  provider: ProviderId;
  model: string;
  task: string;
  canWrite: boolean;
  status: RunStatus;
  report: string | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface RunDetail extends Run {
  steps: RunStep[];
  children: Run[];
  /** Story ids cited in the report that exist locally. */
  cited: Pick<Story, "id" | "title" | "outlet">[];
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  configured: boolean;
  defaultModel: string;
  models: string[];
}

export interface Preset extends Omit<AgentInput, "provider" | "model"> {
  blurb: string;
}

export interface AppState {
  sources: Source[];
  categories: string[];
  watchlist: string[];
  agents: Agent[];
  runs: Run[];
  providers: ProviderInfo[];
  presets: Preset[];
}

export type ServerEvent =
  | { type: "stories"; added: number }
  | { type: "state" }
  | { type: "run"; run: Run }
  | { type: "step"; runId: number; step: RunStep }
  | { type: "text"; runId: number; delta: string };
