# Newswire Terminal

A news terminal in the spirit of a Bloomberg screen. It pulls 25 public feeds into one live list, groups the same story across outlets, tracks markets beside it, and lets you put Claude or Gemini agents to work on all of it.

## Run it

Needs Node 24 or later.

```sh
npm install
cp .env.example .env    # add a Claude or Gemini key, or both
npm run build
npm start               # http://localhost:4010
```

News and markets work without a key. Agents need one:

- **Claude:** run `ant auth login`, or set `ANTHROPIC_API_KEY`
- **Gemini:** set `GEMINI_API_KEY`

For development, `npm run dev` serves the app with live reload on http://localhost:5180. `npm test` runs the tests, which use local stand-ins for both model APIs and cost nothing.

## Using it

Press `/` and type a command, or anything else to search.

| Command | Does |
|---|---|
| `TOP`, `LIVE` | Biggest stories by number of outlets and recency, or everything as it arrives |
| `MARKETS`, `WORLD`, `TECH`, … | One category |
| `Q NVDA` | Chart and headlines for a symbol |
| `RUN <task>` | Start an agent on a task |
| `AGENT`, `SOURCES`, `FLAG`, `HELP` | Set up an agent, manage feeds, see flagged stories, list commands |

`J` and `K` move through stories. `Esc` closes what's open.

Drag the lines between panels to resize them, or double-click a line to reset it. **Layout** in the top bar shows and hides panels and news tabs. Hiding Agents removes every agent feature from the screen, but scheduled agents keep running. The layout is saved in your browser.

## Agents

An agent gets a task and a model, and works with the terminal's own tools: top stories, search, full story text, ticker headlines, prices and your watchlist. It ends with a report whose citations link to the stories. A citation that matches no story is marked **unverified**.

- **Run several at once.** Four run in parallel by default and the rest queue.
- **Delegate.** A lead agent can split work across up to four sub-agents and mix Claude and Gemini. Try the "News desk" preset.
- **Schedule.** Saved agents can run every 15 minutes up to weekly, while the server is on.
- **Permission to change things.** Flagging stories, editing the watchlist and adding sources are off unless you tick the box for that agent.

Runs use your own API credit. Each run shows its token count and stops after 20 model calls (`MAX_AGENT_TURNS`). A sub-agent's tokens and calls count on its own run, not its parent's.

## Before you host it publicly

There is no login. The server listens on localhost only and refuses other hosts and origins. Anyone who can reach it can spend your API credit, so put it behind a proxy that authenticates, then set `HOST` and `ALLOWED_HOSTS`.

Prices and ticker headlines come from Yahoo Finance endpoints that are unofficial, may be delayed, and can change without notice. Check each publisher's terms before using their feeds beyond personal reading.

## Layout

- `server/`: API, feed polling, story grouping and markets, stored in SQLite at `data/newswire.db`
- `server/agents/`: model adapters (`providers.ts`), tools (`tools.ts`), run loop and scheduler (`runner.ts`), prompts (`presets.ts`)
- `web/`: the React interface
- `shared/types.ts`: types used by both
