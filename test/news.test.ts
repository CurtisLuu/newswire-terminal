import assert from "node:assert/strict";
import { test } from "node:test";

process.env.DB_PATH = ":memory:";
const { parseFeed, sameStory, saveStories, titleTokens, toText } = await import("../server/feeds.ts");
const { assertPublicUrl, isPrivateAddress } = await import("../server/net.ts");
const { extractArticle, ftsQuery, listStories, topStories } = await import("../server/stories.ts");
const { normalizeSymbol } = await import("../server/markets.ts");
const { app } = await import("../server/app.ts");

const now = Date.parse("2026-12-18T12:00:00Z");

test("parses RSS, RDF and Atom", () => {
  const rss = `<rss><channel><item><title><![CDATA[Banks &amp; bonds]]></title><link>https://a.com/1?x=1&amp;y=2</link>
    <description>&lt;p&gt;Yields &lt;b&gt;rose&lt;/b&gt;.&lt;/p&gt;</description><pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
  assert.deepEqual(parseFeed(rss, now), [
    { title: "Banks & bonds", url: "https://a.com/1?x=1&y=2", summary: "Yields rose .", publishedAt: Date.parse("2026-12-18T10:00:00Z") },
  ]);
  const atom = `<feed><entry><title type="html">One</title><link rel="self" href="https://a.com/self"/><link href="https://a.com/one"/><updated>2026-12-18T09:00:00Z</updated></entry></feed>`;
  assert.equal(parseFeed(atom, now)[0]!.url, "https://a.com/one");
  const rdf = `<rdf:RDF><channel/><item><title>Two</title><link>https://a.com/two</link><dc:date>2026-12-18T08:00:00Z</dc:date></item></rdf:RDF>`;
  assert.equal(parseFeed(rdf, now)[0]!.publishedAt, Date.parse("2026-12-18T08:00:00Z"));
});

test("rejects non-feeds and unsafe links, and clamps future dates", () => {
  assert.throws(() => parseFeed("<html><body>Hi</body></html>"), /Not an RSS/);
  const item = (link: string) => `<rss><channel><item><title>T</title><link>${link}</link><pubDate>Fri, 18 Dec 2099 10:00:00 GMT</pubDate></item></channel></rss>`;
  assert.deepEqual(parseFeed(item("javascript:alert(1)"), now), []);
  assert.equal(parseFeed(item("https://a.com"), now)[0]!.publishedAt, now);
});

test("decodes entities and drops markup", () => {
  assert.equal(toText("It&#8217;s <script>x()</script>5 &lt; 6 &bogus;"), "It’s 5 < 6 &bogus;");
});

test("groups one story across outlets and keeps different stories apart", () => {
  const same = (a: string, b: string) => sameStory(titleTokens(a), titleTokens(b));
  assert.ok(same("German states back motion to ban far-right AfD", "German states vote to explore a ban on the far-right AfD party"));
  assert.ok(!same("Fed holds rates steady as inflation cools", "Fed minutes show split over balance sheet"));

  const at = Date.now();
  const story = (outlet: string, title: string) => [{ outlet, title, url: `https://${outlet}.com/${title.length}`, summary: "", publishedAt: at }];
  saveStories("cnbc-top", "Markets", story("cnbc", "Copper prices hit record high on mine closures"));
  saveStories("bbc-world", "World", story("bbc", "Copper prices reach record high after mine closures"));
  saveStories("npr", "World", story("npr", "Orchestra wins national music award"));
  assert.equal(saveStories("npr", "World", story("npr", "Orchestra wins national music award")), 0, "the same URL is stored once");
  const top = topStories();
  assert.equal(top.length, 2);
  assert.equal(top[0]!.outlets, 2);
});

test("search matches stems and prefixes and survives query syntax", () => {
  assert.equal(ftsQuery('copper" OR -x*'), '"copper" "OR" "x"*');
  assert.equal(listStories({ q: "closure cop" }).length, 2);
  assert.deepEqual(listStories({ q: '"*()' }), []);
});

test("extracts article text without page furniture", () => {
  const para = "The council approved the plan on Friday after a long debate about its cost and timing. ".repeat(4);
  const html = `<html><head><title>T</title></head><body><nav><a href="/">Home</a></nav><article><h1>T</h1><p>${para}</p><p>${para}</p></article></body></html>`;
  const text = extractArticle(html)!;
  assert.match(text, /council approved/);
  assert.doesNotMatch(text, /Home/);
});

test("refuses private addresses", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1", "fd00::1", "::ffff:127.0.0.1"]) assert.ok(isPrivateAddress(ip), ip);
  assert.ok(!isPrivateAddress("8.8.8.8"));
  await assert.rejects(assertPublicUrl("http://[::ffff:127.0.0.1]/"), /private/);
  await assert.rejects(assertPublicUrl("http://localhost:4010/"), /private/);
  await assert.rejects(assertPublicUrl("file:///etc/passwd"), /http/);
});

test("validates symbols", () => {
  assert.equal(normalizeSymbol(" cl=f "), "CL=F");
  assert.throws(() => normalizeSymbol("../x"));
});

test("the API refuses other hosts and origins", async () => {
  const get = async (headers: Record<string, string>) => (await app.request("http://localhost/api/state", { headers })).status;
  assert.equal(await get({ host: "localhost:4010" }), 200);
  assert.equal(await get({ host: "evil.example" }), 403);
  assert.equal(await get({ host: "localhost", origin: "https://evil.example" }), 403);
  assert.equal(await get({ host: "localhost", "sec-fetch-site": "cross-site" }), 403);
});
