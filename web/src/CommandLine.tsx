import { type Ref, useState } from "react";
import type { AppState, Run } from "../../shared/types.ts";
import type { Attempt } from "./App.tsx";
import { api } from "./lib.ts";

interface Command {
  code: string;
  hint: string;
  arg?: string;
}
export const commandsFor = (app: AppState, agents: boolean): Command[] => [
  { code: "TOP", hint: "Biggest stories, ranked by outlets and recency" },
  { code: "LIVE", hint: "Every story as it arrives" },
  ...app.categories.map((c) => ({ code: c.toUpperCase(), hint: `${c} stories` })),
  { code: "FLAG", hint: "Stories you or your agents flagged" },
  { code: "N", arg: "words", hint: "Search all stories" },
  { code: "Q", arg: "symbol", hint: "Price chart and news for a symbol" },
  ...(agents ? [{ code: "RUN", arg: "task", hint: "Start an agent on a task" }, { code: "AGENT", hint: "Set up a new agent" }] : []),
  { code: "SOURCES", hint: "Manage feeds" },
  { code: "HELP", hint: "Commands and shortcuts" },
];

interface Props {
  ref: Ref<HTMLInputElement>;
  app: AppState;
  /** When off, agent commands are gone and those words search instead. */
  agents: boolean;
  onView: (view: string) => void;
  onDetail: (detail: string) => void;
  onRun: (run: Run) => void;
  attempt: Attempt;
}

export const preferredProvider = (app: AppState) => {
  const saved = localStorage.getItem("provider");
  return app.providers.find((p) => p.configured && p.id === saved) ?? app.providers.find((p) => p.configured) ?? app.providers[0]!;
};

export function CommandLine({ ref, app, agents, onView, onDetail, onRun, attempt }: Props) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const [picked, setPicked] = useState(-1);
  const commands = commandsFor(app, agents);
  const typed = value.trim().toUpperCase();
  const matches = !focused || value.includes(" ") ? [] : commands.filter((c) => c.code.startsWith(typed));

  const submit = (raw: string) => {
    const [word = "", ...rest] = raw.trim().split(/\s+/);
    const arg = rest.join(" ");
    const code = word.toUpperCase();
    const category = app.categories.find((c) => c.toUpperCase() === raw.trim().toUpperCase());
    if (!word) return;
    if (category) onView(`cat:${category}`);
    else if (!arg && code === "TOP") onView("top");
    else if (!arg && code === "LIVE") onView("live");
    else if (!arg && code === "FLAG") onView("flagged");
    else if (agents && !arg && code === "AGENT") onDetail("agent:new");
    else if (!arg && code === "SOURCES") onDetail("sources");
    else if (!arg && code === "HELP") onDetail("help");
    else if (code === "Q" && rest.length === 1) onDetail(`quote:${arg.toUpperCase()}`);
    else if (agents && code === "RUN" && arg) {
      const p = preferredProvider(app);
      void attempt(async () =>
        onRun(await api<Run>("/runs", "POST", { name: arg.slice(0, 80), task: arg, provider: p.id, model: p.defaultModel, canWrite: false, everyMinutes: null })),
      );
    } else onView(`q:${code === "N" && arg ? arg : raw.trim()}`);
    setValue("");
    setPicked(-1);
    (document.activeElement as HTMLElement | null)?.blur();
  };
  const choose = (c: Command) => {
    if (c.arg) {
      setValue(`${c.code} `);
      setPicked(-1);
    } else submit(c.code);
  };

  return (
    <form
      className="command"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const c = matches[picked];
        if (c) choose(c);
        else submit(value);
      }}
    >
      <input
        ref={ref}
        value={value}
        placeholder="Search, or type a command"
        aria-label="Search or command"
        role="combobox"
        aria-expanded={matches.length > 0}
        aria-controls="commands"
        aria-activedescendant={matches[picked] ? `command-${picked}` : undefined}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => { setValue(e.target.value); setPicked(-1); }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") e.currentTarget.blur();
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length) {
            e.preventDefault();
            setPicked((i) => (e.key === "ArrowDown" ? (i + 1) % matches.length : (i <= 0 ? matches.length : i) - 1));
          }
        }}
      />
      <kbd>/</kbd>
      {matches.length > 0 && (
        <ul id="commands" role="listbox">
          {matches.map((c, i) => (
            <li
              key={c.code}
              id={`command-${i}`}
              role="option"
              aria-selected={i === picked}
              onMouseDown={(e) => { e.preventDefault(); choose(c); }}
            >
              <b>{c.code}{c.arg && <i> {c.arg}</i>}</b><span>{c.hint}</span>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
