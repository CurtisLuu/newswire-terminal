import { XMLParser } from "fast-xml-parser";
import { db, transaction } from "./db.ts";
import { publish } from "./events.ts";
import { errorMessage, fetchText } from "./net.ts";

const DAY = 86_400_000;
const MAX_AGE = 14 * DAY;
const MAX_ITEMS = 80;
const CLUSTER_WINDOW = 2 * DAY;

export interface FeedItem {
  title: string;
  url: string;
  summary: string;
  publishedAt: number;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", pound: "£", euro: "€", copy: "©", reg: "®", trade: "™",
  eacute: "é", egrave: "è", uuml: "ü", ouml: "ö", auml: "ä", ccedil: "ç", ntilde: "ñ", bull: "•", middot: "·",
};
const decode = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, code: string) => {
    if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? match;
    const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });

/** Feeds carry HTML either in CDATA or escaped, so decode, strip tags, then decode what is left. */
export const toText = (s: string) =>
  decode(decode(s).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<\/?[a-z!][^>]*>/gi, " "))
    .replace(/\s+/g, " ")
    .trim();

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  processEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => name === "item" || name === "entry" || name === "link",
});

const str = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return str(v[0]);
  if (v && typeof v === "object") return str((v as Record<string, unknown>)["#text"]);
  return "";
};

const linkOf = (links: unknown): string => {
  const list = Array.isArray(links) ? links : [];
  const atom = list.find((l) => l?.["@href"] && (l["@rel"] ?? "alternate") === "alternate");
  return decode(atom?.["@href"] ?? str(list[0])).trim();
};

export function parseFeed(xml: string, now = Date.now()): FeedItem[] {
  const doc = parser.parse(xml);
  const raw = doc.rss?.channel?.item ?? doc["rdf:RDF"]?.item ?? doc.feed?.entry;
  if (!raw && !doc.rss && !doc["rdf:RDF"] && !doc.feed) throw new Error("Not an RSS or Atom feed");
  const items: FeedItem[] = [];
  for (const it of raw ?? []) {
    const title = toText(str(it.title));
    const url = linkOf(it.link);
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const date = Date.parse(str(it.pubDate ?? it["dc:date"] ?? it.published ?? it.updated));
    items.push({
      title,
      url,
      summary: toText(str(it.description ?? it.summary ?? it["content:encoded"] ?? it.content)).slice(0, 600),
      // Some feeds post-date embargoed items. A story cannot be newer than the moment it was read.
      publishedAt: Number.isNaN(date) ? now : Math.min(date, now),
    });
  }
  return items;
}

const STOP = new Set(
  ("a an and are as at be but by for from has have he her his how in into is it its more new not of on or over s say says " +
    "she than that the their they this to up us was what when who why will with after amid live updates news year").split(" "),
);

export const titleTokens = (title: string) =>
  new Set(
    title.toLowerCase().replace(/[’']s\b/g, "").split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 1 && !STOP.has(w))
      .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w)),
  );

/** Two headlines describe one story when they share most of their meaningful words. */
export function sameStory(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared >= 3 && shared / (a.size + b.size - shared) >= 0.36;
}

const insertStory = db.prepare(
  `INSERT INTO stories (source_id, outlet, category, title, url, summary, published_at, cluster_id)
   VALUES (?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT (url) DO NOTHING`,
);
const setCluster = db.prepare("UPDATE stories SET cluster_id = ? WHERE id = ?");

/** Saves new stories and returns how many were added. */
export function saveStories(sourceId: string | null, category: string, items: (FeedItem & { outlet: string })[]): number {
  const now = Date.now();
  const recent = (
    db.prepare("SELECT outlet, title, cluster_id FROM stories WHERE published_at > ? AND source_id IS NOT NULL")
      .all(now - CLUSTER_WINDOW) as { outlet: string; title: string; cluster_id: number }[]
  ).map((r) => ({ outlet: r.outlet, cluster: r.cluster_id, tokens: titleTokens(r.title) }));

  return transaction(() => {
    let added = 0;
    for (const it of items) {
      if (it.publishedAt < now - MAX_AGE) continue;
      const res = insertStory.run(sourceId, it.outlet, category, it.title, it.url, it.summary, it.publishedAt);
      if (!res.changes) continue;
      added++;
      const id = Number(res.lastInsertRowid);
      const tokens = titleTokens(it.title);
      // Only match across outlets: one outlet's recurring headline formats are not the same story.
      const match =
        it.publishedAt > now - CLUSTER_WINDOW
          ? recent.find((r) => r.outlet !== it.outlet && sameStory(r.tokens, tokens))
          : undefined;
      const cluster = match?.cluster ?? id;
      setCluster.run(cluster, id);
      if (sourceId) recent.push({ outlet: it.outlet, cluster, tokens });
    }
    return added;
  });
}

interface SourceRow {
  id: string;
  outlet: string;
  url: string;
  category: string;
  etag: string | null;
  last_modified: string | null;
}

async function pollSource(s: SourceRow): Promise<number> {
  try {
    const headers: Record<string, string> = { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" };
    if (s.etag) headers["if-none-match"] = s.etag;
    if (s.last_modified) headers["if-modified-since"] = s.last_modified;
    const res = await fetchText(s.url, { headers });
    let added = 0;
    if (res.status !== 304) {
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const items = parseFeed(res.text).sort((a, b) => b.publishedAt - a.publishedAt).slice(0, MAX_ITEMS);
      added = saveStories(s.id, s.category, items.map((i) => ({ ...i, outlet: s.outlet })));
    }
    db.prepare("UPDATE sources SET last_ok = ?, error = NULL, etag = ?, last_modified = ? WHERE id = ?").run(
      Date.now(),
      res.headers.get("etag") ?? s.etag,
      res.headers.get("last-modified") ?? s.last_modified,
      s.id,
    );
    return added;
  } catch (e) {
    db.prepare("UPDATE sources SET error = ? WHERE id = ?").run(errorMessage(e), s.id);
    return 0;
  }
}

let polling: Promise<number> | null = null;

/** Polls every enabled source. Calls made while a poll is under way share it. */
export function pollAll(): Promise<number> {
  polling ??= (async () => {
    const queue = db.prepare("SELECT * FROM sources WHERE enabled = 1").all() as unknown as SourceRow[];
    let added = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let s = queue.shift(); s; s = queue.shift()) {
          const n = await pollSource(s);
          added += n;
          if (n) publish({ type: "stories", added: n });
        }
      }),
    );
    // Flagged stories are kept for as long as the flag is.
    db.prepare("DELETE FROM stories WHERE published_at < ? AND flag_note IS NULL").run(Date.now() - 30 * DAY);
    publish({ type: "state" });
    return added;
  })().finally(() => (polling = null));
  return polling;
}

export async function addSource(input: { url: string; name?: string; category?: string }): Promise<string> {
  const url = new URL(input.url).href;
  if (db.prepare("SELECT 1 FROM sources WHERE url = ?").get(url)) throw new Error("That feed is already in your sources");
  const res = await fetchText(url);
  if (res.status !== 200) throw new Error(`The feed returned HTTP ${res.status}`);
  if (!parseFeed(res.text).length) throw new Error("The feed has no readable stories");
  const name = input.name?.trim() || new URL(url).hostname.replace(/^www\./, "");
  const id = `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const row: SourceRow = { id, outlet: name, url, category: input.category?.trim() || "Custom", etag: null, last_modified: null };
  db.prepare("INSERT INTO sources (id, name, outlet, url, category) VALUES (?, ?, ?, ?, ?)").run(id, name, name, url, row.category);
  const added = await pollSource(row);
  publish({ type: "stories", added });
  publish({ type: "state" });
  return id;
}
