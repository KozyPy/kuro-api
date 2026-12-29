/**
 * HTML/JSON → clean JSON normalizers for the AniVault catalog pages.
 */

const cheerio = require("cheerio");

const GENRES = [
  { id: "1", name: "Action" },
  { id: "2", name: "Adventure" },
  { id: "3", name: "Avant Garde" },
  { id: "4", name: "Award Winning" },
  { id: "5", name: "Boys Love" },
  { id: "6", name: "Comedy" },
  { id: "7", name: "Drama" },
  { id: "8", name: "Ecchi" },
  { id: "9", name: "Fantasy" },
  { id: "10", name: "Girls Love" },
  { id: "11", name: "Gourmet" },
  { id: "12", name: "Horror" },
  { id: "13", name: "Mystery" },
  { id: "14", name: "Romance" },
  { id: "15", name: "Sci-Fi" },
  { id: "16", name: "Slice of Life" },
  { id: "17", name: "Sports" },
  { id: "18", name: "Supernatural" },
  { id: "19", name: "Suspense" },
  { id: "20", name: "Mystery" },
];
// AniList genre id 20 is Thriller — keep the list accurate.
GENRES[19] = { id: "20", name: "Thriller" };

function squash(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function imageFrom($img) {
  if (!$img || !$img.length) return "";
  const candidates = [
    $img.attr("data-deferred-src"),
    $img.attr("data-src"),
    $img.attr("data-original"),
    $img.attr("data-fallback-src"),
    $img.attr("data-srcset"),
    $img.attr("src"),
  ];
  for (const c of candidates) {
    if (c && !c.startsWith("data:")) return c.split(" ")[0];
  }
  return "";
}

function parseMeta(metaText) {
  const parts = squash(metaText)
    .split("·")
    .map((p) => p.trim())
    .filter(Boolean);
  let type = null;
  let year = null;
  let episodes = null;
  for (const part of parts) {
    const eps = part.match(/^(\d+)\s*eps?$/i);
    if (eps) {
      episodes = Number(eps[1]);
      continue;
    }
    if (/^\d{4}$/.test(part)) {
      year = Number(part);
      continue;
    }
    if (!type) type = part;
  }
  return { type, year, episodes };
}

function parseAudio($el) {
  const segs = $el
    .find(".anime-card-audio-seg")
    .map((_, s) => squash(cheerio.load(s).text()))
    .get();
  let raw = segs.length ? segs.join(" ") : squash($el.find(".anime-card-audio").text());
  if (!raw) return [];
  const out = [];
  if (/sub/i.test(raw)) out.push("sub");
  if (/dub/i.test(raw)) out.push("dub");
  if (!out.length && /hindi/i.test(raw)) out.push("hindi");
  return out;
}

function parseCard($, el) {
  const $el = $(el);
  const href = $el.attr("href") || $el.find("a").first().attr("href") || "";
  let id =
    $el.attr("data-hoshika-id") ||
    $el.find("[data-anime-id]").first().attr("data-anime-id") ||
    (href.match(/[?&]id=(\d+)/) || [])[1] ||
    "";
  id = String(id);
  if (!/^\d+$/.test(id)) return null;

  const $img = $el.find("img").first();
  const title = squash($el.find(".anime-card-title").text()) || squash($img.attr("alt")) || "";
  const metaText = squash($el.find(".anime-card-meta").first().text());
  const { type, year, episodes } = parseMeta(metaText);
  const scoreText =
    squash($el.find(".anime-card-rating").first().text()) ||
    squash($el.find(".anime-card-score").first().text());
  const scoreMatch = scoreText.match(/(\d+(?:\.\d+)?)/);
  const score = scoreMatch ? Number(scoreMatch[1]) : null;

  return {
    id,
    title,
    image: imageFrom($img),
    type,
    year,
    episodes,
    score,
    audio: parseAudio($el),
  };
}

function parseCards($, root = null) {
  const scope = root ? $(root) : $.root();
  const cards = [];
  const seen = new Set();
  scope.find(".anime-card").each((_, el) => {
    const card = parseCard($, el);
    if (card && !seen.has(card.id)) {
      seen.add(card.id);
      cards.push(card);
    }
  });
  return cards;
}

/** Parse the `/` homepage hero carousel. */
function parseHero(html) {
  const $ = cheerio.load(html);
  const hero = [];
  $(".hero-slide").each((_, el) => {
    const $el = $(el);
    const link = $el.find(".hero-actions a").first().attr("href") || "";
    const id = (link.match(/[?&]id=(\d+)/) || [])[1];
    if (!id) return;
    const title = squash($el.find(".hero-title").text());
    const $bgImg = $el.find(".hero-bg img").first();
    const desktopBg =
      ($bgImg.attr("data-src") && !$bgImg.attr("data-src").startsWith("data:")
        ? $bgImg.attr("data-src")
        : null) ||
      $bgImg.attr("data-original") ||
      $bgImg.attr("data-src") ||
      "";
    const mobileBg = $el.find(".hero-bg source").first().attr("data-srcset") || "";
    const logo = imageFrom($el.find(".hero-logo").first()) || null;
    const description = squash($el.find(".hero-desc").text());
    const genres = $el
      .find(".hero-genre-tag")
      .map((_, g) => squash($(g).text()))
      .get()
      .filter(Boolean);
    const stats = $el
      .find(".hero-stat-strip span")
      .map((_, s) => squash($(s).text()))
      .get()
      .filter(Boolean);
    let score = null;
    let episodes = null;
    let type = null;
    for (const s of stats) {
      const eps = s.match(/^(\d+)\s*eps?$/i);
      if (eps) episodes = Number(eps[1]);
      else if (/^\d+(\.\d+)?$/.test(s)) score = Number(s);
      else if (!type) type = s;
    }
    hero.push({
      id,
      title,
      banner: mobileBg || desktopBg,
      desktopBanner: desktopBg,
      logo,
      description,
      genres,
      score,
      episodes,
      type,
    });
  });
  return hero;
}

/** Parse `/api/home/catalog` sectionsHtml + sidebarHtml. */
function parseCatalog(catalog) {
  const sections = [];
  if (catalog && catalog.sectionsHtml) {
    const $ = cheerio.load(catalog.sectionsHtml);
    $("section.content-section").each((_, sec) => {
      const $sec = $(sec);
      const title = squash($sec.find(".section-title").text());
      const rowId = $sec.find(".scroll-row").attr("id") || "";
      const items = parseCards($, $sec);
      if (!title || !items.length) return;
      sections.push({
        id: rowId || title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        title,
        items,
      });
    });
  }

  let top10 = [];
  if (catalog && catalog.sidebarHtml) {
    const $ = cheerio.load(catalog.sidebarHtml);
    $(".sidebar-item").each((_, el) => {
      const $el = $(el);
      const href = $el.attr("href") || "";
      const id = (href.match(/[?&]id=(\d+)/) || [])[1];
      if (!id) return;
      const rankText = squash($el.find(".sidebar-rank").text());
      const metaText = squash($el.find(".sidebar-meta").text());
      const scoreMatch = metaText.match(/(\d+(?:\.\d+)?)/);
      const typeMatch = metaText.match(/·\s*([A-Za-z]+)/);
      top10.push({
        id,
        title: squash($el.find(".sidebar-title").text()) || squash($el.find("img").attr("alt")),
        image: imageFrom($el.find("img").first()),
        rank: Number((rankText.match(/\d+/) || [0])[0]) || top10.length + 1,
        score: scoreMatch ? Number(scoreMatch[1]) : null,
        type: typeMatch ? typeMatch[1] : null,
      });
    });
  }
  return { sections, top10 };
}

/** Parse a `/browse` results page. */
function parseBrowse(html) {
  const $ = cheerio.load(html);
  const items = parseCards($);
  const page = Number(squash($(".pagination .current").text())) || 1;
  let maxPage = page;
  let hasNext = false;
  $(".pagination a").each((_, a) => {
    const href = $(a).attr("href") || "";
    const label = squash($(a).text());
    const m = href.match(/[?&]page=(\d+)/);
    if (m) maxPage = Math.max(maxPage, Number(m[1]));
    if (label === "›" || label === "»" || label === ">") hasNext = true;
  });
  if (maxPage > page) hasNext = true;
  return { items, page, maxPage, hasNext };
}

/** Parse the `/search?q=` results page. */
function parseSearch(html) {
  const $ = cheerio.load(html);
  // Search result cards use the same .anime-card markup.
  return parseCards($);
}

/** Parse the deduplicated hoshika detail payload into the public anime shape. */
function normalizeAnime(payload, episodesPayload) {
  if (!payload || payload.ok === false || !payload.data) return null;
  const d = payload.data;
  const raw = d.raw || {};

  const genres = (Array.isArray(d.genres) ? d.genres : raw.genres || [])
    .map((g) => (typeof g === "string" ? g : g && g.name))
    .filter(Boolean);

  const studios = (raw.studios || [])
    .slice()
    .sort((a, b) => Number(Boolean(b.isMain)) - Number(Boolean(a.isMain)))
    .map((s) => s && s.name)
    .filter(Boolean);

  const characters = (raw.characters || []).slice(0, 12).map((c) => ({
    name: c.name || "",
    role: c.role || "",
    image: c.avatar || "",
    voice: (c.seiyuu && c.seiyuu.name) || null,
  }));

  const recommendations = (raw.recommendations || [])
    .map((r) => ({
      id: String(r.shortId || r.id || ""),
      title: r.title || "",
      image: r.coverImage || "",
      score: r.averageScore != null ? Math.round(Number(r.averageScore)) / 10 : null,
      type: r.format || null,
      year: r.seasonYear || null,
      episodes: r.episodes || null,
      audio: [],
    }))
    .filter((r) => /^\d+$/.test(r.id) && r.title);

  const relations = (raw.relations || [])
    .map((r) => ({
      id: String(r.shortId || r.id || ""),
      title: r.title || "",
      image: r.coverImage || "",
      score: null,
      type: r.format || null,
      year: r.seasonYear || null,
      episodes: r.episodes || null,
      audio: [],
      relation: r.relationType || null,
    }))
    .filter((r) => /^\d+$/.test(r.id) && r.title);

  const totalEpisodes = Number(d.episodes || raw.episodes || 0);

  // Episode list enrichment + padding (hoshika returns at most ~50 detailed rows).
  const rawEps = episodesPayload && Array.isArray(episodesPayload.data) ? episodesPayload.data : [];
  const byNumber = new Map();
  for (const e of rawEps) {
    const n = Number(e.number);
    if (!Number.isInteger(n) || n <= 0) continue;
    byNumber.set(n, {
      number: n,
      title: e.title || null,
      aired: e.aired || null,
      thumbnail: e.thumbnail || null,
      filler: Boolean(e.filler),
      recap: Boolean(e.recap),
    });
  }
  const maxDetailed = rawEps.reduce((m, e) => Math.max(m, Number(e.number) || 0), 0);
  const total = Math.max(totalEpisodes, maxDetailed, byNumber.size);
  let episodeList;
  if (total > 0 && total <= 4000) {
    episodeList = [];
    for (let n = 1; n <= total; n++) {
      episodeList.push(
        byNumber.get(n) || {
          number: n,
          title: null,
          aired: null,
          thumbnail: null,
          filler: false,
          recap: false,
        }
      );
    }
  } else {
    episodeList = Array.from(byNumber.values()).sort((a, b) => a.number - b.number);
  }

  const score =
    d.score != null
      ? Number(d.score)
      : raw.averageScore != null
      ? Math.round(Number(raw.averageScore)) / 10
      : null;

  return {
    id: String(d.shortId || raw.shortId || ""),
    title: d.titleEnglish || d.title || raw.titleEnglish || raw.titleRomaji || "",
    titleEnglish: d.titleEnglish || raw.titleEnglish || null,
    titleRomaji: d.titleRomaji || raw.titleRomaji || null,
    titleJapanese: d.titleJapanese || raw.titleJapanese || null,
    synopsis: d.synopsis || raw.synopsis || "",
    poster: d.poster || d.coverImage || raw.coverImage || "",
    cover: d.cover || raw.bannerImage || raw.coverImage || "",
    score,
    status: d.status || raw.status || null,
    type: d.type || raw.format || null,
    year: d.year || raw.seasonYear || null,
    season: d.season || raw.season || null,
    duration: raw.episodeDuration || null,
    rating: raw.rating || null,
    totalEpisodes: total,
    genres,
    studios,
    characters,
    recommendations,
    relations,
    startedAiring: raw.startedAiring || null,
    finishedAiring: raw.finishedAiring || null,
    trailer:
      raw.trailerId && raw.trailerSite === "youtube"
        ? { id: raw.trailerId, site: raw.trailerSite, url: `https://www.youtube.com/watch?v=${raw.trailerId}` }
        : null,
    episodes: episodeList,
  };
}

module.exports = {
  GENRES,
  squash,
  imageFrom,
  parseCard,
  parseCards,
  parseHero,
  parseCatalog,
  parseBrowse,
  parseSearch,
  normalizeAnime,
};
