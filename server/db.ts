import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_SOURCES, DEFAULT_WATCHLIST } from "./defaults.ts";

const path = process.env.DB_PATH ?? "data/newswire.db";
if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });

export const db = new DatabaseSync(path);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, outlet TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  etag TEXT, last_modified TEXT, last_ok INTEGER, error TEXT
);

-- source_id is NULL for stories that came from a search rather than a subscribed feed.
CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY, source_id TEXT REFERENCES sources(id) ON DELETE CASCADE,
  outlet TEXT NOT NULL, category TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
  summary TEXT NOT NULL, published_at INTEGER NOT NULL, cluster_id INTEGER NOT NULL,
  body TEXT, flag_note TEXT
);
CREATE INDEX IF NOT EXISTS stories_published ON stories(published_at DESC);
CREATE INDEX IF NOT EXISTS stories_cluster ON stories(cluster_id);
CREATE VIRTUAL TABLE IF NOT EXISTS stories_fts USING fts5(title, summary, tokenize = 'porter unicode61');
CREATE TRIGGER IF NOT EXISTS stories_ai AFTER INSERT ON stories BEGIN
  INSERT INTO stories_fts(rowid, title, summary) VALUES (new.id, new.title, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS stories_ad AFTER DELETE ON stories BEGIN
  DELETE FROM stories_fts WHERE rowid = old.id;
END;

CREATE TABLE IF NOT EXISTS watchlist (symbol TEXT PRIMARY KEY, added_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  task TEXT NOT NULL, can_write INTEGER NOT NULL, every_minutes INTEGER, next_run_at INTEGER
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  parent_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
  name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, task TEXT NOT NULL,
  can_write INTEGER NOT NULL, status TEXT NOT NULL, report TEXT, error TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS run_steps (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, detail TEXT NOT NULL, ok INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS run_steps_run ON run_steps(run_id);
`);

// Seed once, so anything the user later removes stays removed.
if (!db.prepare("SELECT 1 FROM meta WHERE key = 'seeded'").get()) {
  const source = db.prepare("INSERT OR IGNORE INTO sources (id, name, outlet, url, category) VALUES (?, ?, ?, ?, ?)");
  for (const s of DEFAULT_SOURCES) source.run(s.id, s.name, s.outlet, s.url, s.category);
  const symbol = db.prepare("INSERT OR IGNORE INTO watchlist VALUES (?, ?)");
  DEFAULT_WATCHLIST.forEach((s, i) => symbol.run(s, i));
  db.prepare("INSERT INTO meta VALUES ('seeded', '1')").run();
}

export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
