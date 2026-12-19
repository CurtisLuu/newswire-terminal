import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ServerEvent } from "../../shared/types.ts";

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error("Can't reach the Newswire Terminal server");
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `The server returned ${res.status}`);
  return data as T;
}

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Loads when `path` changes and again on `reload`, keeping the old data on screen during a reload. */
export function useLoad<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path });
  const latest = useRef(0);
  const reload = useCallback(() => {
    if (!path) return;
    const call = ++latest.current;
    api<T>(path).then(
      (data) => call === latest.current && setState({ path, data }),
      (e) => call === latest.current && setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: message(e) })),
    );
  }, [path]);
  useEffect(reload, [reload]);
  const current = state.path === path ? state : { data: undefined, error: undefined };
  return { data: current.data, error: current.error, loading: !current.data && !current.error, reload };
}

type Handler = (event: ServerEvent | { type: "connected" }) => void;
const handlers = new Set<Handler>();
let online = true;
const onlineListeners = new Set<() => void>();
const setOnline = (v: boolean) => {
  if (v === online) return;
  online = v;
  onlineListeners.forEach((f) => f());
};

const source = new EventSource("/api/events");
source.onmessage = (e) => handlers.forEach((h) => h(JSON.parse(e.data)));
source.onerror = () => setOnline(false);
source.onopen = () => {
  setOnline(true);
  // Events sent while disconnected are lost, so everything on screen reloads.
  handlers.forEach((h) => h({ type: "connected" }));
};

export function useEvents(handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const h: Handler = (e) => ref.current(e);
    handlers.add(h);
    return () => void handlers.delete(h);
  }, []);
}
export const useOnline = () =>
  useSyncExternalStore((f) => (onlineListeners.add(f), () => void onlineListeners.delete(f)), () => online);

/** `view` is the list on the left, `detail` is what is open beside it. Both live in the URL so Back works. */
export interface Route {
  view: string;
  detail: string;
}
const readRoute = (): Route => {
  const p = new URLSearchParams(location.hash.slice(1));
  return { view: p.get("v") || "top", detail: p.get("d") || "" };
};
export const href = (r: Route) => `#${new URLSearchParams(r.detail ? { v: r.view, d: r.detail } : { v: r.view })}`;
export function useRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = useCallback((r: Partial<Route>) => void (location.hash = href({ ...readRoute(), ...r })), []);
  return [route, go] as const;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
export const shortTime = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? clock.format(t) : day.format(t));
export const fullTime = (t: number) => `${day.format(t)}, ${clock.format(t)}`;
export const price = (n: number) =>
  n.toLocaleString(undefined, Math.abs(n) < 10 ? { minimumFractionDigits: 4, maximumFractionDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const signed = (n: number, digits = 2) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(digits)}`;
export const tone = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : "");
export const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
export const tokens = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);
export const every = (m: number) => (m % 1440 === 0 ? (m === 1440 ? "daily" : m === 10080 ? "weekly" : `every ${m / 1440} days`) : m % 60 === 0 ? (m === 60 ? "hourly" : `every ${m / 60}h`) : `every ${m}m`);
