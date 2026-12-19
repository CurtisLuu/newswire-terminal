import type { Quote } from "../shared/types.ts";
import { db } from "./db.ts";
import { fetchText } from "./net.ts";

export const RANGES = { "1d": "5m", "5d": "30m", "1mo": "1d", "6mo": "1d", "1y": "1wk" } as const;
export type Range = keyof typeof RANGES;

const cache = new Map<string, { at: number; quote: Promise<Quote> }>();

export const normalizeSymbol = (s: string) => {
  const symbol = s.trim().toUpperCase();
  if (!/^[\^A-Z0-9][A-Z0-9.=\-^]{0,14}$/.test(symbol)) throw new Error(`"${s}" is not a valid symbol`);
  return symbol;
};

async function load(symbol: string, range: Range): Promise<Quote> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${RANGES[range]}`;
  const res = await fetchText(url, { timeout: 10_000 });
  if (res.status === 404) throw new Error(`No market data for ${symbol}`);
  if (res.status !== 200) throw new Error(`Yahoo Finance returned HTTP ${res.status}`);
  const result = JSON.parse(res.text).chart?.result?.[0];
  const meta = result?.meta;
  if (typeof meta?.regularMarketPrice !== "number") throw new Error(`No market data for ${symbol}`);
  const closes: (number | null)[] = result.indicators?.quote?.[0]?.close ?? [];
  const points = ((result.timestamp ?? []) as number[]).flatMap((t, i) => {
    const p = closes[i];
    return typeof p === "number" ? [{ t: t * 1000, p }] : [];
  });
  const price: number = meta.regularMarketPrice;
  // chartPreviousClose is the close before the charted range, so change is always over that range.
  const previousClose: number = meta.chartPreviousClose ?? meta.previousClose ?? points[0]?.p ?? price;
  return {
    symbol,
    name: meta.shortName ?? meta.longName ?? symbol,
    currency: meta.currency ?? "",
    price,
    previousClose,
    change: price - previousClose,
    changePercent: previousClose ? ((price - previousClose) / previousClose) * 100 : 0,
    time: (meta.regularMarketTime ?? 0) * 1000,
    points,
  };
}

export function getQuote(raw: string, range: Range = "1d"): Promise<Quote> {
  const symbol = normalizeSymbol(raw);
  const key = `${symbol}:${range}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 55_000) return hit.quote;
  const quote = load(symbol, range);
  cache.set(key, { at: Date.now(), quote });
  quote.catch(() => cache.delete(key));
  return quote;
}

export const getWatchlist = () =>
  (db.prepare("SELECT symbol FROM watchlist ORDER BY added_at, symbol").all() as { symbol: string }[]).map((r) => r.symbol);

/** Checks the symbol trades before saving it, so a typo fails here and not as a dead row. */
export async function addToWatchlist(raw: string) {
  const { symbol } = await getQuote(raw);
  db.prepare("INSERT OR IGNORE INTO watchlist VALUES (?, ?)").run(symbol, Date.now());
  return symbol;
}

export const removeFromWatchlist = (raw: string) =>
  db.prepare("DELETE FROM watchlist WHERE symbol = ?").run(normalizeSymbol(raw)).changes > 0;
