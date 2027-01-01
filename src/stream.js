/**
 * Stream aggregation: turns a (catalogId, episode, audio, language) request
 * into a ranked list of directly playable HLS sources with subtitles,
 * intro/outro markers and available dub languages.
 *
 * Direct providers (no third-party aggregator backend):
 *   Puls  (AnimeSalt -> Ravok)  HLS master with per-language audio renditions
 *                               (Japanese, English, Hindi, Tamil, Telugu,
 *                               Malayalam, Kannada, Bengali ...) that plays
 *                               without special headers.
 *   ZokoAnime                   HLS for sub / English dub (direct, no headers).
 *                               Multi-audio dub masters require a Referer and
 *                               are skipped because the current Android client
 *                               cannot send custom headers.
 */

const { cached } = require("./upstream");
const { getAnimeMeta } = require("./catalog");
const {
  normLang,
  langLabel,
  iso2,
  LANG_ORDER,
  mapSubtitles,
  mapTiming,
  isFallbackId,
} = require("./parsers");
const { resolveAnimesalt } = require("./providers/animesalt");
const { resolveZoko } = require("./providers/zoko");
const { resolveHentaimama } = require("./providers/hentaimama");
const { isMovieboxId, resolveMovieboxStream } = require("./providers/moviebox");

function enc(v) {
  return encodeURIComponent(String(v));
}

function langRank(key) {
  const idx = LANG_ORDER.indexOf(key);
  return idx < 0 ? 99 : idx;
}

/**
 * Build the dub-language tabs shown in the app. `sub`/`japanese` are excluded
 * by design. English is always exposed so users can always pick a dub tab.
 */
function buildLanguages({ saltLangs = [], zokoLangs = [] } = {}) {
  const byLang = new Map();
  const add = (lang, provider) => {
    const key = normLang(lang);
    if (!key || key === "japanese" || key === "sub" || key === "multi") return;
    if (!byLang.has(key)) byLang.set(key, []);
    const list = byLang.get(key);
    if (provider && !list.includes(provider)) list.push(provider);
  };
  for (const lang of saltLangs) add(lang, "Puls");
  for (const entry of zokoLangs) add(entry && (entry.key || entry.lang), "ZokoAnime");
  if (!byLang.has("english")) byLang.set("english", []);

  return [...byLang.keys()]
    .sort((a, b) => langRank(a) - langRank(b) || a.localeCompare(b))
    .map((key) => ({
      key,
      label: langLabel(key),
      servers: byLang.get(key) || [],
    }));
}

function makeSource(base) {
  return {
    id: base.id,
    provider: base.provider,
    server: base.server,
    detail: base.detail || null,
    kind: base.kind,
    url: base.url || "",
    language: base.language || null,
    subtitles: base.subtitles || [],
    intro: base.intro || null,
    outro: base.outro || null,
    embedUrl: base.embedUrl || null,
    resolver: base.resolver || null,
    hash: base.hash || null,
    rank: base.rank,
  };
}

/**
 * @param {object} p
 * @param {string} p.id      catalog id (MAL id, or 900000000 + AniList id)
 * @param {number} p.ep      episode number
 * @param {string} p.audio   "sub" | "dub"
 * @param {string} p.lang    language key ("english", "hindi", ...)
 * @param {string} [p.mal]   optional MAL id override
 * @param {string} [p.only]  optional provider id filter
 */
async function getStream({ id, ep, audio, lang, mal, only }) {
  if (!/^\d+$/.test(String(id))) {
    const err = new Error("Invalid anime id");
    err.status = 400;
    throw err;
  }
  const episode = Number(ep);
  if (!Number.isInteger(episode) || episode < 1 || episode > 5000) {
    const err = new Error("Invalid episode");
    err.status = 400;
    throw err;
  }

  const audioMode = String(audio || "sub").toLowerCase() === "dub" ? "dub" : "sub";
  let language = normLang(lang);
  if (audioMode === "sub") language = "japanese";
  else if (!language) language = "english";
  if (language === "multi") language = "english";

  if (isMovieboxId(id)) {
    const movieboxKey = `moviebox-stream:${id}:${episode}:${audioMode}:${language}:${only || ""}`;
    return cached(movieboxKey, 35 * 1000, () =>
      resolveMovieboxStream({ id: String(id), ep: episode, audio: audioMode, lang: language })
    );
  }

  let meta;
  try {
    meta = await getAnimeMeta(String(id));
  } catch (err) {
    if (err && err.status === 404) {
      const notFound = new Error("Anime not found");
      notFound.status = 404;
      throw notFound;
    }
    throw err;
  }
  if (!meta) {
    const err = new Error("Anime not found");
    err.status = 404;
    throw err;
  }

  let malId = meta.malId;
  if (!malId && !isFallbackId(id) && /^\d+$/.test(String(id))) malId = String(id);
  if (!malId && /^\d+$/.test(String(mal || ""))) malId = String(mal);

  const cacheKey = `stream:${id}:${episode}:${audioMode}:${language}:${only || ""}`;
  return cached(cacheKey, 35 * 1000, async () => {
    const [saltResult, zokoResult, hentaiResult] = await Promise.allSettled([
      resolveAnimesalt({ meta, ep: episode }).catch(() => null),
      resolveZoko({ malId, ep: episode, audioMode, language, rank: 20 }).catch(() => null),
      meta.isAdult
        ? resolveHentaimama({ meta, ep: episode, audioMode, language, rank: 25 }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const salt = saltResult.status === "fulfilled" ? saltResult.value : null;
    const zoko =
      zokoResult.status === "fulfilled" && zokoResult.value
        ? zokoResult.value
        : { source: null, languages: [], requiresReferer: false, audioTracks: [], intro: null, outro: null };
    const hentaimama = hentaiResult.status === "fulfilled" ? hentaiResult.value : null;

    const saltLangs = salt && Array.isArray(salt.audioLangs) ? salt.audioLangs : [];
    const languages = buildLanguages({ saltLangs, zokoLangs: zoko.languages || [] });
    const intro = (zoko && zoko.intro) || null;
    const outro = (zoko && zoko.outro) || null;

    const collected = [];

    // 1. AnimeSalt -> Ravok. The master carries every available dub audio
    //    rendition as #EXT-X-MEDIA tracks, so one URL serves all languages.
    //    Ravok binds the signed master URL to the IP that calls getVideo, so
    //    we return the episode hash and the app redeems its own device-bound
    //    URL directly (the server-fetched URL would 403 on the phone).
    if (salt && salt.url && salt.hash) {
      const wanted = audioMode === "sub" ? "japanese" : language;
      const hasTrack = saltLangs.length === 0 || saltLangs.includes(wanted);
      if (hasTrack) {
        collected.push(
          makeSource({
            id: audioMode === "sub" ? "puls-sub" : `puls-${language}`,
            provider: "ravok",
            server: "Puls",
            detail: audioMode === "sub" ? "Japanese" : langLabel(language),
            kind: "hls",
            url: "",
            resolver: "ravok",
            hash: salt.hash,
            language: wanted,
            subtitles: [],
            intro,
            outro,
            embedUrl: salt.pageUrl || null,
            rank: 5,
          })
        );
      }
    }

    // 2. ZokoAnime. Only direct (header-free) streams are exposed; protected
    //    multi-audio masters would 403 inside the current Android player.
    if (zoko.source && !zoko.requiresReferer) {
      collected.push(zoko.source);
    }

    // 3. Hentaimama (adult titles). Direct signed HLS/MP4 mirrors, no headers.
    if (hentaimama && Array.isArray(hentaimama.sources)) {
      for (const source of hentaimama.sources) collected.push(source);
    }

    // De-duplicate identical media URLs and sort by rank.
    const seen = new Set();
    let sources = collected
      .filter((s) => {
        if (!s || (!s.url && !s.hash)) return false;
        const key = s.url ? `${s.kind}:${s.url}` : `resolver:${s.resolver}:${s.hash}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.rank - b.rank || String(a.id).localeCompare(String(b.id)));

    if (only) {
      sources = sources.filter((s) => s.id === only || s.provider === only);
    }

    return {
      id: String(id),
      malId,
      episode,
      audio: audioMode,
      lang: language,
      languages,
      sources,
      fetchedAt: new Date().toISOString(),
    };
  });
}

module.exports = {
  getStream,
  buildLanguages,
  normLang,
  langLabel,
  mapSubtitles,
  mapTiming,
  iso2,
  enc,
};
