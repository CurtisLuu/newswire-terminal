import { type KeyboardEvent, type PointerEvent, useCallback, useState } from "react";

/** How this browser arranges the screen. A null size means the default proportion. */
export interface Layout {
  news: boolean;
  markets: boolean;
  agents: boolean;
  hiddenTabs: string[];
  newsWidth: number | null;
  railWidth: number | null;
  /** Share of the right column given to Markets when Agents is below it. */
  split: number | null;
}
export type SetLayout = (patch: Partial<Layout>) => void;

export const DEFAULT_LAYOUT: Layout = { news: true, markets: true, agents: true, hiddenTabs: [], newsWidth: null, railWidth: null, split: null };
const MIN = { news: 280, detail: 360, rail: 220 };

function load(): Layout {
  try {
    const s = JSON.parse(localStorage.getItem("layout") ?? "{}");
    const on = (v: unknown) => v !== false;
    const size = (v: unknown) => (typeof v === "number" && v > 0 ? v : null);
    return {
      news: on(s.news), markets: on(s.markets), agents: on(s.agents),
      hiddenTabs: Array.isArray(s.hiddenTabs) ? s.hiddenTabs.filter((t: unknown) => typeof t === "string") : [],
      newsWidth: size(s.newsWidth), railWidth: size(s.railWidth), split: size(s.split),
    };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function useLayout() {
  const [layout, setState] = useState(load);
  const set = useCallback<SetLayout>((patch) => {
    setState((old) => {
      const next = { ...old, ...patch };
      try {
        localStorage.setItem("layout", JSON.stringify(next));
      } catch {
        // Storage can be blocked. The layout then lasts until the page closes.
      }
      return next;
    });
  }, []);
  return [layout, set] as const;
}

/** The wide-screen grid. Saved widths are maximums, so panes still shrink to fit a smaller window. */
export function gridVars(l: Layout): Record<string, string> {
  const rail = l.markets || l.agents;
  const areas = [l.news && "news", "detail", rail && "rail"].filter(Boolean) as string[];
  const row = (name: string) => `"${areas.map(() => name).join(" ")}"`;
  return {
    "--areas": `${row("top")} ${row("notices")} "${areas.join(" ")}"`,
    "--cols": [
      l.news && `minmax(${MIN.news}px, ${l.newsWidth ? `${l.newsWidth}px` : "1.05fr"})`,
      `minmax(${MIN.detail}px, 1.25fr)`,
      rail && `minmax(${MIN.rail}px, ${l.railWidth ?? 310}px)`,
    ].filter(Boolean).join(" "),
    "--split": `${(l.split ?? 0.62) * 100}%`,
  };
}

type Edge = "news" | "rail" | "split";
const KEY = { news: "newsWidth", rail: "railWidth", split: "split" } as const;
const LABEL = { news: "Resize news", rail: "Resize right column", split: "Resize markets and agents" };

export function Divider({ edge, set }: { edge: Edge; set: SetLayout }) {
  const vertical = edge === "split";
  const resize = (el: HTMLElement, x: number, y: number) => {
    const app = el.closest(".app")!;
    const width = (name: string) => app.querySelector(`.${name}`)?.getBoundingClientRect().width ?? 0;
    const box = (vertical ? el.parentElement! : app).getBoundingClientRect();
    if (vertical) return set({ split: Math.min(0.85, Math.max(0.15, (y - box.top) / box.height)) });
    const other = width(edge === "news" ? "rail" : "news");
    const size = edge === "news" ? x - box.left : box.right - x;
    set({ [KEY[edge]]: Math.round(Math.max(MIN[edge], Math.min(box.width - other - MIN.detail - 2, size))) });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[e.key];
    if (!step || (vertical ? !step[1] : !step[0])) return;
    e.preventDefault();
    const b = e.currentTarget.getBoundingClientRect();
    resize(e.currentTarget, b.left + b.width / 2 + step[0]!, b.top + b.height / 2 + step[1]!);
  };
  return (
    <div
      className={`divider at-${edge}`}
      role="separator"
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-label={LABEL[edge]}
      title="Drag to resize. Double-click to reset."
      tabIndex={0}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && resize(e.currentTarget, e.clientX, e.clientY)}
      onDoubleClick={() => set({ [KEY[edge]]: null })}
      onKeyDown={onKeyDown}
    />
  );
}

export function LayoutMenu({ layout, set, categories }: { layout: Layout; set: SetLayout; categories: string[] }) {
  const tabs = ["Live", ...categories, "Flagged"];
  return (
    <>
      <button popoverTarget="layout">Layout</button>
      <div id="layout" popover="auto" className="layoutmenu">
        <fieldset>
          <legend>Panels</legend>
          {([["news", "News"], ["markets", "Markets"], ["agents", "Agents"]] as const).map(([key, label]) => (
            <label key={key} className="check"><input type="checkbox" checked={layout[key]} onChange={(e) => set({ [key]: e.target.checked })} />{label}</label>
          ))}
          {!layout.agents && <p className="aside">Agent features are hidden. Scheduled agents still run.</p>}
        </fieldset>
        {layout.news && (
          <fieldset>
            <legend>News tabs</legend>
            {tabs.map((t) => (
              <label key={t} className="check">
                <input
                  type="checkbox"
                  checked={!layout.hiddenTabs.includes(t)}
                  onChange={(e) => set({ hiddenTabs: e.target.checked ? layout.hiddenTabs.filter((h) => h !== t) : [...layout.hiddenTabs, t] })}
                />
                {t}
              </label>
            ))}
          </fieldset>
        )}
        <button onClick={() => set(DEFAULT_LAYOUT)}>Reset layout</button>
      </div>
    </>
  );
}
