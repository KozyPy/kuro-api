/**
 * Catalog services: home, browse, search, anime details + episodes.
 * Metadata comes directly from the public AniList GraphQL API.
 * Canonical numeric ids are MAL ids when available (else 900000000 + AniList id),
 * so stream providers can resolve with the catalog id directly.
 */

const { httpJson, cached, UpstreamError } = require("./upstream");
const {
  GENRES,
  HENTAI_GENRE,
  ADULT_GENRE_NAME,
  FALLBACK_ID_OFFSET,
  isFallbackId,
  anilistIdFromFallback,
  mediaCard,
  heroFromMedia,
  top10FromMedia,
  normalizeAnime,
} = require("./parsers");
const {
  isMovieboxId,
  listMoviePage,
  searchMoviebox,
  getMovieboxDetail,
} = require("./providers/moviebox");

const ANILIST_URL = "https://graphql.anilist.co";
const SORTS = new Set(["trending", "popular", "top_rated", "score", "newest", "title"]);
const DEFAULT_SEED = "kurov1";
const GENRE_BY_ID = new Map(GENRES.map((g) => [g.id, g.name]));

const CARD_FIELDS = `
  id
  idMal
  title { romaji english native }
  coverImage { large extraLarge }
  averageScore
  format
  seasonYear
  episodes
`;

const ANIME_MEDIA_TYPES = new Set(["TV", "TV_SHORT", "MOVIE", "OVA", "ONA", "SPECIAL", "MUSIC"]);
const TYPE_ALIASES = {
  TV: "TV",
  TV_SHORT: "TV_SHORT",
  MOVIE: "MOVIE",
  FILM: "MOVIE",
  OVA: "OVA",
  ONA: "ONA",
  SPECIAL: "SPECIAL",
  MUSIC: "MUSIC",
};

async function anilist(query, variables = {}) {
  let payload;
  try {
    payload = await httpJson(ANILIST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      timeout: 11000,
      retries: 1,
      retryDelay: 900,
    });
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError("AniList metadata request failed", 503);
  }
  if (payload && Array.isArray(payload.errors) && payload.errors.length) {
    const msg = payload.errors.map((e) => e && e.message).filter(Boolean).join("; ");
    throw new UpstreamError(`AniList error: ${msg}`, 502);
  }
  if (!payload || !payload.data) throw new UpstreamError("AniList returned no data", 502);
  return payload.data;
}

function currentSeason(date = new Date()) {
  const month = date.getUTCMonth() + 1;
  const year = date.getUTCFullYear();
  let season = "WINTER";
  if (month >= 4 && month <= 6) season = "SPRING";
  else if (month >= 7 && month <= 9) season = "SUMMER";
  else if (month >= 10) season = "FALL";
  return { season, year };
}

function seasonTitle(season) {
  switch (season) {
    case "SPRING": return "Spring";
    case "SUMMER": return "Summer";
    case "FALL": return "Fall";
    default: return "Winter";
  }
}

function cardsFromMedia(list, limit) {
  const out = [];
  const seen = new Set();
  for (const media of Array.isArray(list) ? list : []) {
    const card = mediaCard(media);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    out.push(card);
    if (limit && out.length >= limit) break;
  }
  return out;
}

function resolveFilterId(raw) {
  const id = String(raw || "").trim();
  const byId = GENRE_BY_ID.get(id);
  if (byId) return { id, name: byId };
  const found = GENRES.find((g) => g.name.toLowerCase() === id.toLowerCase());
  return found ? { id: found.id, name: found.name } : null;
}

// --------------------------------------------------------------- home

async function getHome() {
  return cached("home:v1", 10 * 60 * 1000, async () => {
    const { season, year } = currentSeason();
    const query = `
      query ($season: MediaSeason, $seasonYear: Int) {
        trending: Page(page: 1, perPage: 16) {
          media(sort: TRENDING_DESC, type: ANIME, isAdult: false) {
            ${CARD_FIELDS}
            bannerImage
            description(asHtml: false)
            genres
          }
        }
        popular: Page(page: 1, perPage: 12) {
          media(sort: POPULARITY_DESC, type: ANIME, isAdult: false) { ${CARD_FIELDS} }
        }
        thisSeason: Page(page: 1, perPage: 12) {
          media(sort: POPULARITY_DESC, type: ANIME, isAdult: false, season: $season, seasonYear: $seasonYear) { ${CARD_FIELDS} }
        }
        topRated: Page(page: 1, perPage: 12) {
          media(sort: SCORE_DESC, type: ANIME, isAdult: false) { ${CARD_FIELDS} }
        }
        action: Page(page: 1, perPage: 12) {
          media(sort: POPULARITY_DESC, type: ANIME, isAdult: false, genre: "Action") { ${CARD_FIELDS} }
        }
        romance: Page(page: 1, perPage: 12) {
          media(sort: POPULARITY_DESC, type: ANIME, isAdult: false, genre: "Romance") { ${CARD_FIELDS} }
        }
        hentai: Page(page: 1, perPage: 14) {
          media(sort: POPULARITY_DESC, type: ANIME, isAdult: true, genre: "${ADULT_GENRE_NAME}") { ${CARD_FIELDS} }
        }
      }`;

    const [data, movieboxMovies, movieboxSeries] = await Promise.all([
      anilist(query, { season, seasonYear: year }),
      listMoviePage(1, 14, 1, "RECOMMEND").catch(() => null),
      listMoviePage(1, 14, 2, "RECOMMEND").catch(() => null),
    ]);
    const trending = (data.trending && data.trending.media) || [];
    const popular = (data.popular && data.popular.media) || [];
    const thisSeason = (data.thisSeason && data.thisSeason.media) || [];
    const topRated = (data.topRated && data.topRated.media) || [];
    const action = (data.action && data.action.media) || [];
    const romance = (data.romance && data.romance.media) || [];
    const hentai = (data.hentai && data.hentai.media) || [];

    const hero = trending
      .slice()
      .sort((a, b) => Number(Boolean(b.bannerImage)) - Number(Boolean(a.bannerImage)))
      .map(heroFromMedia)
      .filter(Boolean)
      .slice(0, 6);

    const top10 = top10FromMedia(popular).slice(0, 10);

    const sections = [];
    const addSection = (id, title, media, seeAll, limit = 14) => {
      const items = cardsFromMedia(media, limit);
      if (!items.length) return;
      sections.push({ id, title, items, seeAll });
    };

    addSection("row-trending", "Trending now", trending, { sort: "trending" });
    addSection(
      "row-popular-season",
      `Popular this ${seasonTitle(season).toLowerCase()}`,
      thisSeason,
      { sort: "popular" }
    );
    addSection("row-alltime", "All-time popular", popular, { sort: "popular" });
    addSection("row-toprated", "Top rated", topRated, { sort: "popular" });
    addSection("row-action", "Action", action, { sort: "popular", genres: ["1"] });
    addSection("row-romance", "Romance", romance, { sort: "popular", genres: ["14"] });
    if (movieboxMovies && movieboxMovies.items.length) {
      sections.push({
        id: "row-moviebox-movies",
        title: "Movies",
        items: movieboxMovies.items,
        seeAll: { sort: "popular", source: "moviebox", type: "MOVIE" },
      });
    }
    if (movieboxSeries && movieboxSeries.items.length) {
      sections.push({
        id: "row-moviebox-series",
        title: "Series & Shows",
        items: movieboxSeries.items,
        seeAll: { sort: "popular", source: "moviebox", type: "TV" },
      });
    }
    addSection(
      "row-hentai",
      "Hentai (18+)",
      hentai,
      { sort: "popular", genres: [HENTAI_GENRE] },
      14
    );

    if (!hero.length && !top10.length && !sections.length) {
      throw new UpstreamError("AniList home returned no content", 503);
    }

    return { hero, sections, top10, genres: GENRES };
  });
}

// --------------------------------------------------------------- browse

async function getBrowse(params = {}) {
  const sort = SORTS.has(String(params.sort || "").toLowerCase())
    ? String(params.sort).toLowerCase()
    : "trending";
  const page = Math.max(1, Math.min(200, Number(params.page) || 1));
  const seed = params.seed ? String(params.seed).slice(0, 24) : DEFAULT_SEED;

  let rawGenres = params.genres || params.genre || [];
  if (!Array.isArray(rawGenres)) rawGenres = [rawGenres];
  const parsedGenres = [];
  for (const raw of rawGenres.flatMap((g) => String(g).split(","))) {
    const resolved = resolveFilterId(raw);
    if (resolved && !parsedGenres.some((g) => g.id === resolved.id)) parsedGenres.push(resolved);
  }
  parsedGenres.sort((a, b) => Number(a.id) - Number(b.id));
  const genreIds = parsedGenres.map((g) => g.id);
  const genreNames = parsedGenres.map((g) => g.name);

  const rawType = String(params.type || "").trim().toUpperCase();
  const type = ANIME_MEDIA_TYPES.has(TYPE_ALIASES[rawType]) ? TYPE_ALIASES[rawType] : null;
  const year = /^\d{4}$/.test(String(params.year || "")) ? Number(params.year) : null;
  const q = String(params.q || "").trim().slice(0, 80);
  const source = String(params.source || "").trim().toLowerCase() === "moviebox" ? "moviebox" : "anilist";

  // Selecting the Hentai genre switches the query to adult titles; every other
  // browse/search request stays SFW.
  const adult = genreIds.includes(HENTAI_GENRE);
  const sortMap = {
    trending: ["TRENDING_DESC", "POPULARITY_DESC"],
    popular: ["POPULARITY_DESC", "SCORE_DESC"],
    top_rated: ["SCORE_DESC", "POPULARITY_DESC"],
    score: ["SCORE_DESC", "POPULARITY_DESC"],
    newest: ["START_DATE_DESC", "POPULARITY_DESC"],
    title: ["TITLE_ROMAJI"],
  };

  const key = `browse:${JSON.stringify({ source, sort, page, genreIds, type, year, q, adult })}`;
  return cached(key, 10 * 60 * 1000, async () => {
    if (source === "moviebox") {
      const subjectType = type && type !== "MOVIE" ? 2 : 1;
      const movieboxSort =
        sort === "top_rated" || sort === "score"
          ? "RATING"
          : sort === "newest"
            ? "LATEST"
            : "RECOMMEND";
      try {
        const result = await listMoviePage(page, 20, subjectType, movieboxSort);
        return {
          items: result.items,
          page: result.page,
          hasNext: result.hasNext,
          maxPage: result.maxPage,
          sort,
          seed,
          genres: genreIds,
          type: type || "MOVIE",
          year: year || null,
          q: q || null,
          source: "moviebox",
        };
      } catch (e) {
        // MovieBox is region-blocked from some hosts (e.g. Vercel). Fall back
        // to the AniList movie/series catalog so the Movies screen still works.
        if (q) throw e;
      }
    }
    const query = `
      query ($page: Int, $perPage: Int, $sort: [MediaSort], $genres: [String], $format: MediaFormat, $year: Int, $search: String, $isAdult: Boolean) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage lastPage total }
          media(
            sort: $sort,
            genre_in: $genres,
            type: ANIME,
            format: $format,
            seasonYear: $year,
            search: $search,
            isAdult: $isAdult
          ) { ${CARD_FIELDS} }
        }
      }`;

    const variables = {
      page,
      perPage: 30,
      sort: sortMap[sort] || sortMap.trending,
      isAdult: adult,
    };
    if (genreNames.length) variables.genres = genreNames;
    const fallbackFormat = type || (source === "moviebox" ? "MOVIE" : null);
    if (fallbackFormat) variables.format = fallbackFormat;
    if (year) variables.year = year;
    if (q) variables.search = q;

    const data = await anilist(query, variables);
    const pageData = (data && data.Page) || {};
    const pageInfo = pageData.pageInfo || {};
    const items = cardsFromMedia(pageData.media, 30);
    const lastPage = Number(pageInfo.lastPage) || page;
    return {
      items,
      page,
      hasNext: Boolean(pageInfo.hasNextPage),
      maxPage: Math.max(page, lastPage),
      sort,
      seed,
      genres: genreIds,
      type: type || null,
      year: year || null,
      q: q || null,
      source: "anilist",
    };
  });
}

// --------------------------------------------------------------- search

async function searchAnime(queryText, perPage) {
  const query = `
    query ($search: String, $perPage: Int) {
      Page(page: 1, perPage: $perPage) {
        media(search: $search, type: ANIME, isAdult: false, sort: SEARCH_MATCH) { ${CARD_FIELDS} }
      }
    }`;
  const data = await anilist(query, { search: queryText, perPage });
  return cardsFromMedia((data.Page && data.Page.media) || [], perPage);
}

async function getSearch(q) {
  const query = String(q || "").trim().slice(0, 80);
  if (!query) return { query: "", results: [] };
  return cached(`search:${query.toLowerCase()}`, 5 * 60 * 1000, async () => {
    const [animeResults, movieResults] = await Promise.all([
      searchAnime(query, 24).catch(() => []),
      searchMoviebox(query, 12).catch(() => []),
    ]);
    const seen = new Set();
    const results = [...animeResults, ...movieResults].filter((card) => {
      const key = `${card.provider || "anilist"}:${card.id}:${card.title.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { query, results };
  });
}

async function getSuggest(q) {
  const query = String(q || "").trim().slice(0, 80);
  if (!query) return { query: "", results: [] };
  return cached(`suggest:${query.toLowerCase()}`, 10 * 60 * 1000, async () => {
    const [animeResults, movieResults] = await Promise.all([
      searchAnime(query, 10).catch(() => []),
      searchMoviebox(query, 6).catch(() => []),
    ]);
    const seen = new Set();
    const results = [...animeResults, ...movieResults].filter((card) => {
      const key = `${card.provider || "anilist"}:${card.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 12);
    return { query, results };
  });
}

// ---------------------------------------------------------------- anime

const DETAIL_QUERY = `
  query ($idMal: Int, $id: Int) {
    Media(idMal: $idMal, id: $id, type: ANIME) {
      id
      idMal
      isAdult
      title { romaji english native }
      synonyms
      description(asHtml: false)
      coverImage { large extraLarge }
      bannerImage
      genres
      averageScore
      status
      format
      seasonYear
      season
      duration
      episodes
      studios { edges { isMain node { name } } }
      trailer { id site }
      startDate { year month day }
      endDate { year month day }
      nextAiringEpisode { episode airingAt }
      relations {
        edges {
          relationType
          node {
            ${CARD_FIELDS}
            type
          }
        }
      }
      recommendations(perPage: 12, sort: RATING_DESC) {
        nodes {
          mediaRecommendation { ${CARD_FIELDS} }
        }
      }
      characters(perPage: 14, sort: [ROLE, RELEVANCE]) {
        edges {
          role
          node { name { full native } image { large medium } }
          voiceActors(language: JAPANESE) { name { full } }
        }
      }
    }
  }`;

function detailVariables(id) {
  const numId = Number(id);
  if (isFallbackId(id)) {
    const anilistId = anilistIdFromFallback(id);
    return anilistId ? { id: anilistId } : null;
  }
  return Number.isInteger(numId) && numId > 0 ? { idMal: numId } : null;
}

async function getAnime(id) {
  const sid = String(id || "");
  if (!/^\d+$/.test(sid)) return null;
  if (isMovieboxId(sid)) {
    try {
      return await getMovieboxDetail(sid);
    } catch (_) {
      return null;
    }
  }
  const variables = detailVariables(sid);
  if (!variables) return null;
  return cached(
    `anime:${sid}`,
    15 * 60 * 1000,
    async () => {
      const data = await anilist(DETAIL_QUERY, variables);
      if (!data || !data.Media) return null;
      return normalizeAnime(data.Media);
    },
    { cacheNull: true }
  );
}

/**
 * Lightweight metadata used by the stream resolver (MAL id, titles, synonyms
 * and relation hints). Cached for 6 hours.
 */
const META_QUERY = `
  query ($idMal: Int, $id: Int) {
    Media(idMal: $idMal, id: $id, type: ANIME) {
      id
      idMal
      isAdult
      title { romaji english native }
      synonyms
      episodes
      format
      seasonYear
      season
      startDate { year month day }
      relations {
        edges {
          relationType
          node {
            id
            idMal
            type
            title { romaji english native }
            episodes
            format
            seasonYear
            startDate { year month day }
          }
        }
      }
    }
  }`;

async function getAnimeMeta(id) {
  const sid = String(id || "");
  if (!/^\d+$/.test(sid)) return null;
  const variables = detailVariables(sid);
  if (!variables) return null;
  return cached(
    `meta:${sid}`,
    6 * 60 * 60 * 1000,
    async () => {
      const data = await anilist(META_QUERY, variables);
      const m = data && data.Media;
      if (!m) return null;
      const canonical = m.idMal != null ? String(m.idMal) : String(FALLBACK_ID_OFFSET + Number(m.id));
      const relationEdges = (m.relations && Array.isArray(m.relations.edges) ? m.relations.edges : [])
        .filter((e) => e && e.node && e.node.type === "ANIME")
        .map((e) => ({
          relation: e.relationType,
          id: e.node.idMal != null ? String(e.node.idMal) : String(FALLBACK_ID_OFFSET + Number(e.node.id)),
          anilistId: e.node.id,
          malId: e.node.idMal != null ? Number(e.node.idMal) : null,
          title: e.node.title || {},
          episodes: e.node.episodes != null ? Number(e.node.episodes) : null,
          format: e.node.format || null,
          year: e.node.seasonYear || (e.node.startDate && e.node.startDate.year) || null,
        }));
      return {
        id: canonical,
        anilistId: m.id,
        malId: m.idMal != null ? String(m.idMal) : null,
        isAdult: Boolean(m.isAdult),
        titles: {
          romaji: (m.title && m.title.romaji) || null,
          english: (m.title && m.title.english) || null,
          native: (m.title && m.title.native) || null,
        },
        synonyms: Array.isArray(m.synonyms) ? m.synonyms : [],
        episodes: m.episodes != null ? Number(m.episodes) : null,
        format: m.format || null,
        seasonYear: m.seasonYear || (m.startDate && m.startDate.year) || null,
        season: m.season || null,
        startDate: m.startDate || null,
        relations: relationEdges,
      };
    },
    { cacheNull: true }
  );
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
  getAnimeMeta,
  getGenres,
  searchAnime,
  isMovieboxId,
  _private: { currentSeason, resolveFilterId, anilist },
};
