/**
 * Catalog services: home, browse, search, anime details + episodes.
 * Everything is backed by the public AniVault catalog with short TTL caches.
 */

const { avText, avJson, cached, withDeadline, UpstreamError } = require("./upstream");
const {
  GENRES,
  squash,
  parseHero,
  parseCatalog,
  parseBrowse,
  parseCards,
  normalizeAnime,
} = require("./parsers");
const cheerio = require("cheerio");

const SORTS = new Set(["trending", "popular"]);
const DEFAULT_SEED = "kurov1";

function suggestionsToCards(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((it) => {
      const id = String(it.shortId || it.id || "");
      if (!/^\d+$/.test(id)) return null;
      const scoreNum = it.score != null ? Number(it.score) : null;
      return {
        id,
        title: it.title || "",
        image: it.image || "",
        type: it.type || null,
        year: it.year != null ? Number(it.year) : null,
        episodes: it.episodes != null ? Number(it.episodes) : null,
        score: Number.isFinite(scoreNum) ? scoreNum : null,
        audio: Array.isArray(it.audio) ? it.audio : [],
      };
    })
    .filter(Boolean);
}

function mergeCards(primary, extra) {
  const seen = new Set(primary.map((c) => c.id));
  const out = primary.slice();
  for (const c of extra) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const existing = primary.find((p) => p.id === c.id);
    out.push(existing || c);
  }
  return out;
}

// --------------------------------------------------------------- browse

async function getBrowse(params = {}) {
  const sort = SORTS.has(String(params.sort || "").toLowerCase())
    ? String(params.sort).toLowerCase()
    : "trending";
  const page = Math.max(1, Math.min(500, Number(params.page) || 1));
  const seed = params.seed ? String(params.seed).slice(0, 24) : DEFAULT_SEED;

  let genres = params.genres || params.genre || [];
  if (!Array.isArray(genres)) genres = [genres];
  genres = genres
    .flatMap((g) => String(g).split(","))
    .map((g) => g.trim())
    .filter((g) => /^\d+$/.test(g) && GENRES.some((x) => x.id === g));
  genres = [...new Set(genres)].sort((a, b) => Number(a) - Number(b));

  const type = String(params.type || "").trim();
  const year = /^\d{4}$/.test(String(params.year || "")) ? String(params.year) : "";
  const q = String(params.q || "").trim().slice(0, 80);

  const qs = new URLSearchParams();
  qs.set("sort", sort);
  qs.set("seed", seed);
  qs.set("page", String(page));
  for (const g of genres) qs.append("genres[]", g);
  if (type) qs.set("type", type);
  if (year) qs.set("year", year);
  if (q) qs.set("q", q);

  const key = `browse:${qs.toString()}`;
  return cached(key, 10 * 60 * 1000, async () => {
    const html = await avText(`/browse?${qs.toString()}`, { timeout: 12000 });
    const parsed = parseBrowse(html);
    return {
      items: parsed.items,
      page,
      hasNext: parsed.hasNext,
      maxPage: parsed.maxPage,
      sort,
      seed,
      genres,
      type: type || null,
      year: year ? Number(year) : null,
      q: q || null,
    };
  });
}

// ----------------------------------------------------------------- home

async function getHome() {
  return cached("home:v4", 10 * 60 * 1000, async () => {
    // Keep the fan-out small: AniVault rate-limits bursts from one IP.
    const [homeRes, catRes, trendingRes] = await Promise.allSettled([
      avText("/", { timeout: 12000 }),
      avJson("/api/home/catalog", { timeout: 12000 }),
      getBrowse({ sort: "trending", seed: "kurohome1" }),
    ]);

    if (
      homeRes.status === "rejected" &&
      catRes.status === "rejected" &&
      trendingRes.status === "rejected"
    ) {
      throw catRes.reason || homeRes.reason || new UpstreamError("Home upstream unavailable", 503);
    }

    const hero = homeRes.status === "fulfilled" ? parseHero(homeRes.value) : [];
    const catalog =
      catRes.status === "fulfilled"
        ? parseCatalog(catRes.value)
        : { sections: [], top10: [] };

    // Prefer wide banner artwork for app playback / headers.
    const heroOut = hero.map((h) => ({
      id: h.id,
      title: h.title,
      banner: h.desktopBanner || h.banner,
      mobileBanner: h.banner,
      logo: h.logo,
      description: h.description,
      genres: h.genres,
      score: h.score,
      episodes: h.episodes,
      type: h.type,
    }));

    const sections = catalog.sections.map((s) => ({
      ...s,
      seeAll: s.id === "row-popular" ? { sort: "popular" } : { sort: "trending" },
    }));

    const seen = new Set();
    for (const s of sections) for (const c of s.items) seen.add(c.id);
    for (const h of catalog.top10) seen.add(String(h.id));

    const addRow = (id, title, result, seeAll, dedupe) => {
      if (result.status !== "fulfilled" || !result.value.items.length) return;
      let items = result.value.items;
      if (dedupe) items = items.filter((c) => !seen.has(c.id));
      if (items.length < 6) return;
      for (const c of items) seen.add(c.id);
      sections.push({ id, title, items: items.slice(0, 20), seeAll });
    };
    addRow("row-trending", "Trending now", trendingRes, { sort: "trending" }, true);

    if (!heroOut.length && !sections.length && !catalog.top10.length) {
      // Never cache/serve a blank home page as a successful response.
      throw new UpstreamError("AniVault home returned no content", 503);
    }

    return { hero: heroOut, sections, top10: catalog.top10, genres: GENRES };
  });
}

// --------------------------------------------------------------- search

async function getSearch(q) {
  const query = String(q || "").trim().slice(0, 80);
  if (!query) return { query: "", results: [] };

  return cached(`search:${query.toLowerCase()}`, 5 * 60 * 1000, async () => {
    const [pageRes, suggestRes] = await Promise.allSettled([
      avText(`/search?q=${encodeURIComponent(query)}`, { timeout: 12000 }),
      avJson(`/api/search_suggest.php?q=${encodeURIComponent(query)}`, { timeout: 10000 }),
    ]);

    let cards = [];
    if (pageRes.status === "fulfilled") {
      try {
        cards = parseCards(cheerio.load(pageRes.value));
      } catch (_) {
        cards = [];
      }
    }
    if (suggestRes.status === "fulfilled") {
      cards = mergeCards(cards, suggestionsToCards(suggestRes.value));
    }
    if (!cards.length && pageRes.status === "rejected" && suggestRes.status === "rejected") {
      throw new UpstreamError("Search upstream unavailable", 503);
    }
    return { query, results: cards };
  });
}

async function getSuggest(q) {
  const query = String(q || "").trim().slice(0, 80);
  if (!query) return { query: "", results: [] };
  return cached(`suggest:${query.toLowerCase()}`, 10 * 60 * 1000, async () => {
    const list = await avJson(`/api/search_suggest.php?q=${encodeURIComponent(query)}`, { timeout: 8000 });
    return { query, results: suggestionsToCards(list) };
  });
}

// ---------------------------------------------------------------- anime

async function getAnime(id) {
  if (!/^\d+$/.test(String(id))) return null;
  const key = `anime:${id}`;
  return cached(key, 15 * 60 * 1000, async () => {
    const [detailRes, episodesRes] = await Promise.allSettled([
      avJson(`/api/hoshika/anime/${id}`, { timeout: 12000 }),
      withDeadline(avJson(`/api/hoshika/anime/${id}/episodes`, { timeout: 12000 }), 12000, null),
    ]);
    if (detailRes.status !== "fulfilled") {
      const err = detailRes.reason;
      if (err && err.status === 404) return null;
      throw err;
    }
    const payload = detailRes.value;
    if (!payload || payload.ok === false || !payload.data) return null;
    return normalizeAnime(payload, episodesRes.status === "fulfilled" ? episodesRes.value : null);
  });
}

function getGenres() {
  return GENRES;
}

module.exports = {
  SORTS,
  getHome,
  getBrowse,
  getSearch,
  getSuggest,
  getAnime,
  getGenres,
  suggestionsToCards,
};
