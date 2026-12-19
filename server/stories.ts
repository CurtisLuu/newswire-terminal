import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import type { Story, StoryDetail } from "../shared/types.ts";
import { db } from "./db.ts";
import { parseFeed, saveStories } from "./feeds.ts";
import { fetchText } from "./net.ts";

const COLUMNS = `s.id, s.outlet, s.category, s.title, s.url, s.summary, s.published_at AS publishedAt,
  s.cluster_id AS clusterId, s.flag_note AS flagNote,
  (SELECT COUNT(DISTINCT c.outlet) FROM stories c WHERE c.cluster_id = s.cluster_id) AS outlets`;

const rows = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as unknown as Story[];

/** Turns free text into an FTS query: every word must match, and the last may be a prefix. */
export function ftsQuery(text: string): string {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}

export interface StoryFilter {
  q?: string;
  category?: string;
  hours?: number;
  flagged?: boolean;
  before?: number;
  limit?: number;
}

export function listStories({ q, category, hours, flagged, before, limit = 100 }: StoryFilter): Story[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q !== undefined) {
    const match = ftsQuery(q);
    if (!match) return [];
    where.push("s.id IN (SELECT rowid FROM stories_fts WHERE stories_fts MATCH ?)");
    args.push(match);
  } else if (!flagged) where.push("s.source_id IS NOT NULL");
  if (category) where.push("s.category = ?"), args.push(category);
  if (hours) where.push("s.published_at > ?"), args.push(Date.now() - hours * 3_600_000);
  if (flagged) where.push("s.flag_note IS NOT NULL");
  if (before) where.push("s.published_at < ?"), args.push(before);
  return rows(
    `SELECT ${COLUMNS} FROM stories s ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY s.published_at DESC, s.id DESC LIMIT ?`,
    ...args,
    Math.min(limit, 300),
  );
}

/** One story per cluster, ranked by how many outlets carry it and how recent it is. */
export function topStories(hours = 24, limit = 60): Story[] {
  const seen = new Set<number>();
  const now = Date.now();
  return rows(
    `SELECT ${COLUMNS} FROM stories s WHERE s.source_id IS NOT NULL AND s.published_at > ? ORDER BY s.published_at DESC`,
    now - hours * 3_600_000,
  )
    .filter((s) => !seen.has(s.clusterId) && seen.add(s.clusterId))
    .map((s) => ({ s, score: (1 + 2 * Math.log2(s.outlets)) * Math.exp((s.publishedAt - now) / (hours * 1_800_000)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}

export const getStory = (id: number): Story | undefined => rows(`SELECT ${COLUMNS} FROM stories s WHERE s.id = ?`, id)[0];

export function extractArticle(html: string, title = ""): string | null {
  const { document } = parseHTML(html);
  const article = new Readability(document as unknown as Document, { charThreshold: 250 }).parse();
  if (!article?.content) return null;
  const { document: body } = parseHTML(`<html><body>${article.content}</body></html>`);
  const blocks = [...body.querySelectorAll("p, h2, h3, li, blockquote")]
    .filter((el) => !el.querySelector("p, li, blockquote"))
    .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter((t) => t && t !== title);
  const text = blocks.join("\n\n").slice(0, 40_000);
  return text.length > 200 ? text : null;
}

/** Reads a story, fetching its text from the publisher the first time. The body is null when the page won't give it. */
export async function readStory(id: number): Promise<StoryDetail | undefined> {
  const story = getStory(id);
  if (!story) return;
  let body = (db.prepare("SELECT body FROM stories WHERE id = ?").get(id) as { body: string | null }).body;
  if (!body) {
    try {
      const res = await fetchText(story.url, { headers: { accept: "text/html" } });
      if (res.status === 200 && /html/i.test(res.headers.get("content-type") ?? "html")) body = extractArticle(res.text, story.title);
      if (body) db.prepare("UPDATE stories SET body = ? WHERE id = ?").run(body, id);
    } catch {
      // Paywalls, bot checks and timeouts are routine. The reader falls back to the feed summary.
    }
  }
  const related = rows(
    `SELECT ${COLUMNS} FROM stories s WHERE s.cluster_id = ? AND s.id != ? ORDER BY s.published_at DESC LIMIT 20`,
    story.clusterId,
    id,
  );
  return { ...story, body, related };
}

export function flagStory(id: number, note: string | null) {
  const res = db.prepare("UPDATE stories SET flag_note = ? WHERE id = ?").run(note, id);
  if (!res.changes) throw new Error(`No story with id ${id}`);
}

const tickerFetched = new Map<string, number>();

/** Headlines for one symbol, kept out of the main feed but searchable and readable like any other story. */
export async function tickerNews(symbol: string): Promise<Story[]> {
  const category = `$${symbol}`;
  if (Date.now() - (tickerFetched.get(symbol) ?? 0) > 5 * 60_000) {
    const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
    const res = await fetchText(url);
    if (res.status !== 200) throw new Error(`Yahoo Finance returned HTTP ${res.status}`);
    saveStories(
      null,
      category,
      parseFeed(res.text).map((i) => ({ ...i, outlet: new URL(i.url).hostname.replace(/^(www|finance)\./, "") })),
    );
    tickerFetched.set(symbol, Date.now());
  }
  return rows(`SELECT ${COLUMNS} FROM stories s WHERE s.category = ? ORDER BY s.published_at DESC LIMIT 40`, category);
}
