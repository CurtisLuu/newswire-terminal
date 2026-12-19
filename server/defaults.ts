export const DEFAULT_WATCHLIST = [
  "^GSPC", "^IXIC", "^DJI", "^TNX", "CL=F", "GC=F", "BTC-USD", "EURUSD=X", "NVDA", "AAPL",
];

const s = (id: string, name: string, outlet: string, category: string, url: string) => ({ id, name, outlet, category, url });

/** Public RSS feeds, each checked to respond without a key. */
export const DEFAULT_SOURCES = [
  s("cnbc-top", "CNBC Top News", "CNBC", "Markets", "https://www.cnbc.com/id/100003114/device/rss/rss.html"),
  s("cnbc-finance", "CNBC Finance", "CNBC", "Markets", "https://www.cnbc.com/id/10000664/device/rss/rss.html"),
  s("mw-top", "MarketWatch", "MarketWatch", "Markets", "https://feeds.content.dowjones.io/public/rss/mw_topstories"),
  s("wsj-markets", "WSJ Markets", "WSJ", "Markets", "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain"),
  s("oilprice", "OilPrice", "OilPrice", "Markets", "https://oilprice.com/rss/main"),
  s("bbc-business", "BBC Business", "BBC", "Business", "https://feeds.bbci.co.uk/news/business/rss.xml"),
  s("nyt-business", "NYT Business", "NYT", "Business", "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml"),
  s("ft-home", "Financial Times", "FT", "Business", "https://www.ft.com/rss/home"),
  s("economist-finance", "Economist Finance", "Economist", "Business", "https://www.economist.com/finance-and-economics/rss.xml"),
  s("bbc-world", "BBC World", "BBC", "World", "https://feeds.bbci.co.uk/news/world/rss.xml"),
  s("nyt-world", "NYT World", "NYT", "World", "https://rss.nytimes.com/services/xml/rss/nyt/World.xml"),
  s("aljazeera", "Al Jazeera", "Al Jazeera", "World", "https://www.aljazeera.com/xml/rss/all.xml"),
  s("npr", "NPR News", "NPR", "World", "https://feeds.npr.org/1001/rss.xml"),
  s("dw", "Deutsche Welle", "DW", "World", "https://rss.dw.com/rdf/rss-en-all"),
  s("france24", "France 24", "France 24", "World", "https://www.france24.com/en/rss"),
  s("sky-world", "Sky News World", "Sky News", "World", "https://feeds.skynews.com/feeds/rss/world.xml"),
  s("un-news", "UN News", "UN", "World", "https://news.un.org/feed/subscribe/en/news/all/rss.xml"),
  s("techcrunch", "TechCrunch", "TechCrunch", "Tech", "https://techcrunch.com/feed/"),
  s("verge", "The Verge", "The Verge", "Tech", "https://www.theverge.com/rss/index.xml"),
  s("ars", "Ars Technica", "Ars Technica", "Tech", "https://feeds.arstechnica.com/arstechnica/index"),
  s("hn", "Hacker News", "Hacker News", "Tech", "https://hnrss.org/frontpage"),
  s("nature", "Nature", "Nature", "Science", "https://www.nature.com/nature.rss"),
  s("fed", "Federal Reserve", "Federal Reserve", "Policy", "https://www.federalreserve.gov/feeds/press_all.xml"),
  s("ecb", "European Central Bank", "ECB", "Policy", "https://www.ecb.europa.eu/rss/press.html"),
  s("sec", "SEC Press Releases", "SEC", "Policy", "https://www.sec.gov/news/pressreleases.rss"),
];
