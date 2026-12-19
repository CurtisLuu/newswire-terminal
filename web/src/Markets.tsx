import { type PointerEvent, useEffect, useState } from "react";
import type { AppState, Quote, Story } from "../../shared/types.ts";
import type { Attempt } from "./App.tsx";
import { api, fullTime, href, price, shortTime, signed, tone, useLoad } from "./lib.ts";

/** Maps points to SVG coordinates, with the previous close kept in view so the baseline always shows. */
function scale(q: Quote, w: number, h: number, pad: number) {
  const prices = [...q.points.map((p) => p.p), q.previousClose];
  const lo = Math.min(...prices);
  const span = Math.max(...prices) - lo || 1;
  const y = (p: number) => h - pad - ((p - lo) / span) * (h - pad * 2);
  // Evenly spaced by sample, so nights and weekends do not leave gaps.
  const x = (i: number) => (q.points.length > 1 ? (i / (q.points.length - 1)) * w : w / 2);
  return { x, y, lo, hi: lo + span, line: q.points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.p).toFixed(1)}`).join("") };
}

function QuoteRow({ symbol, current, open }: { symbol: string; current: boolean; open: (d: string) => void }) {
  const { data: q, error, reload } = useLoad<Quote>(`/quote/${encodeURIComponent(symbol)}`);
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && reload(), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  const s = q && scale(q, 64, 22, 2);
  return (
    <button className="quote" aria-current={current || undefined} onClick={() => open(`quote:${symbol}`)}>
      <span className="sym">{symbol}<small>{q?.name ?? (error ? "Unavailable" : "")}</small></span>
      <svg viewBox="0 0 64 22" aria-hidden="true" className={q && tone(q.change)}>
        {s && <><line x1="0" x2="64" y1={s.y(q.previousClose)} y2={s.y(q.previousClose)} /><path d={s.line} /></>}
      </svg>
      <span className="num">{q ? price(q.price) : "–"}<small className={q && tone(q.change)}>{q ? `${signed(q.changePercent)}%` : ""}</small></span>
    </button>
  );
}

export function MarketsRail({ watchlist, detail, open, attempt, hide }: { hide: () => void; watchlist: string[]; detail: string; open: (d: string) => void; attempt: Attempt }) {
  const [symbol, setSymbol] = useState("");
  return (
    <section>
      <h2 className="railhead">Markets <button className="plain" onClick={hide} aria-label="Hide markets">Hide</button></h2>
      {watchlist.map((s) => <QuoteRow key={s} symbol={s} current={detail === `quote:${s}`} open={open} />)}
      <form
        className="row add"
        onSubmit={(e) => {
          e.preventDefault();
          if (symbol.trim()) void attempt(() => api("/watchlist", "POST", { symbol: symbol.trim() }).then(() => setSymbol("")));
        }}
      >
        <input aria-label="Symbol to watch" placeholder="Add a symbol, like MSFT" value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={15} />
        <button disabled={!symbol.trim()}>Add</button>
      </form>
    </section>
  );
}

const W = 720;
const H = 260;
function Chart({ q }: { q: Quote }) {
  const [at, setAt] = useState<number | null>(null);
  if (q.points.length < 2) return <p className="empty">No price history for this range.</p>;
  const { x, y, line, lo, hi } = scale(q, W, H, 14);
  const hover = at === null ? null : q.points[Math.min(at, q.points.length - 1)]!;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (q.points.length - 1)));
  };
  return (
    <figure className="chart">
      <figcaption>
        {hover ? <><b>{price(hover.p)}</b> {fullTime(hover.t)}</> : <>Range {price(lo)} to {price(hi)}. Dashed line is the close before this period, {price(q.previousClose)}.</>}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className={tone(q.change)}
        role="img"
        aria-label={`${q.symbol} from ${price(q.points[0]!.p)} to ${price(q.points.at(-1)!.p)}`}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => setAt(null)}
      >
        <line className="base" x1="0" x2={W} y1={y(q.previousClose)} y2={y(q.previousClose)} />
        <path d={line} />
        {hover && <line className="cross" x1={x(at!)} x2={x(at!)} y1="0" y2={H} />}
      </svg>
      <div className="axis"><span>{fullTime(q.points[0]!.t)}</span><span>{fullTime(q.points.at(-1)!.t)}</span></div>
    </figure>
  );
}

const RANGES = [["1d", "1 day"], ["5d", "5 days"], ["1mo", "1 month"], ["6mo", "6 months"], ["1y", "1 year"]] as const;

export function QuoteView({ symbol, view, app, attempt }: { symbol: string; view: string; app: AppState; attempt: Attempt }) {
  const [range, setRange] = useState("1d");
  const { data: q, error } = useLoad<Quote>(`/quote/${encodeURIComponent(symbol)}?range=${range}`);
  const news = useLoad<Story[]>(`/ticker/${encodeURIComponent(symbol)}`);
  const watched = app.watchlist.includes(symbol);
  return (
    <article className="reader">
      <p className="byline"><b>{symbol}</b> {q && <>as of {fullTime(q.time)}</>}</p>
      <h2>{q?.name ?? symbol}</h2>
      {error && <p className="empty">{error}</p>}
      {q && <p className="bigprice">{price(q.price)} <small>{q.currency}</small> <span className={tone(q.change)}>{signed(q.change, Math.abs(q.price) < 10 ? 4 : 2)} ({signed(q.changePercent)}%)</span></p>}
      <div className="actions">
        <div className="tabs">
          {RANGES.map(([r, label]) => <button key={r} aria-pressed={r === range} onClick={() => setRange(r)}>{label}</button>)}
        </div>
        {(q || watched) && (
          <button onClick={() => attempt(() => (watched ? api(`/watchlist/${encodeURIComponent(symbol)}`, "DELETE") : api("/watchlist", "POST", { symbol })))}>
            {watched ? "Stop watching" : "Watch"}
          </button>
        )}
      </div>
      {q ? <Chart q={q} /> : !error && <div className="chart pending" />}
      <section className="related">
        <h3>Headlines</h3>
        {news.error && <p className="empty">{news.error}</p>}
        {news.data?.length === 0 && <p className="empty">No recent headlines for {symbol}.</p>}
        {news.data?.map((s) => (
          <a key={s.id} href={href({ view, detail: `story:${s.id}` })}><span className="outlet">{shortTime(s.publishedAt)} {s.outlet}</span> {s.title}</a>
        ))}
      </section>
    </article>
  );
}
