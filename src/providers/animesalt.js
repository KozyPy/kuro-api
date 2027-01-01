/**
 * AnimeSalt + Ravok direct provider.
 *
 * AnimeSalt groups a franchise's episodes under `/series/<slug>/` with
 * season tabs fetched from WordPress admin-ajax. Episode pages embed a
 * Ravok player; Ravok's `do=getVideo` endpoint returns an HLS master with
 * per-language audio renditions (Japanese, English, Hindi, Tamil, Telugu,
 * Malayalam, Kannada, Bengali ...) that plays directly without special
 * Referer headers.
 *
 * AniList/MAL splits seasons into separate catalog entries, so we map a MAL
 * entry + episode to the right AnimeSalt season using AniList prequel
 * relations (cumulative episode offsets), with episode-count fallbacks.
 */

const { httpText, httpJson, cached } = require("../upstream");
const {
  ANIMESALT_BASE,
  normLang,
  normalizeSearchText,
  titleBase,
  parseAnimesaltSearch,
  parseAnimesaltSeries,
  parseAnimesaltSeasonEpisodes,
  parseAnimesaltEpisode,
  parseHlsAudioRenditions,
} = require("../parsers");
const { getAnimeMeta } = require("../catalog");

const QUALIFYING_FORMATS = new Set(["TV", "TV_SHORT", "ONA"]);
const RAVOK_BASE = "https://ravok.buzz";

function allTitles(meta) {
  const t = (meta && meta.titles) || {};
  return [t.english, t.romaji, t.native, ...((meta && meta.synonyms) || [])].filter(Boolean);
}

function searchVariants(meta) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    const v = String(value || "").replace(/\s+/g, " ").trim();
    if (v.length < 2) return;
    const key = normalizeSearchText(v);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(v);
  };
  const titles = allTitles(meta);
  for (const title of titles) {
    const noParen = String(title).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    const noSeason = noParen
      .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    add(noParen);
    const base = noSeason.split(/\s*[:–—-]\s*|\s+-\s+/)[0].trim();
    if (base && base.length >= 3) add(base);
    if (noSeason && noSeason.length >= 3) add(noSeason);
  }
  return out.slice(0, 8);
}

function scoreCandidate(candidate, meta) {
  const candTitle = normalizeSearchText(candidate.title);
  const candSlug = normalizeSearchText(candidate.slug);
  if (!candTitle && !candSlug) return 0;
  let best = 0;
  for (const raw of allTitles(meta)) {
    const title = normalizeSearchText(raw);
    const base = titleBase(raw);
    if (!title) continue;
    if (candTitle === title || candSlug === title) return 1;
    if (base && (candTitle === base || candSlug === base)) best = Math.max(best, 0.95);
    if (candTitle && (candTitle.startsWith(title + " ") || title.startsWith(candTitle + " "))) {
      best = Math.max(best, 0.82);
    }
    const candTokens = new Set(candTitle.split(" ").filter(Boolean));
    const titleTokens = new Set(title.split(" ").filter(Boolean));
    if (candTokens.size && titleTokens.size) {
      let inter = 0;
      for (const tok of candTokens) if (titleTokens.has(tok)) inter += 1;
      const union = candTokens.size + titleTokens.size - inter;
      const jaccard = inter / union;
      if (jaccard >= 0.6) best = Math.max(best, 0.6 + jaccard * 0.15);
      else if (base && inter >= 2) {
        const baseTokens = base.split(" ").filter(Boolean);
        const contained = baseTokens.every((tok) => candTokens.has(tok));
        if (contained) best = Math.max(best, 0.88);
      }
    }
  }
  return best;
}

async function fetchSearch(query) {
  return cached(
    `salt:search:${query.toLowerCase()}`,
    6 * 60 * 60 * 1000,
    async () => {
      try {
        const html = await httpText(`${ANIMESALT_BASE}/?s=${encodeURIComponent(query)}`, { timeout: 9000 });
        return parseAnimesaltSearch(html);
      } catch (_) {
        return [];
      }
    }
  );
}

async function findSaltSeries(meta) {
  if (!meta || !meta.id) return null;
  return cached(
    `salt:series-match:${meta.id}`,
    6 * 60 * 60 * 1000,
    async () => {
      let best = null;
      for (const variant of searchVariants(meta)) {
        const candidates = await fetchSearch(variant);
        for (const candidate of candidates) {
          const score = scoreCandidate(candidate, meta);
          if (!best || score > best.score) best = { ...candidate, score };
          if (score >= 1) break;
        }
        if (best && best.score >= 0.9) break;
      }
      if (!best || best.score < 0.7) return null;
      return best;
    },
    { cacheNull: true }
  );
}

async function getSeriesInfo(seriesUrl) {
  return cached(
    `salt:series-info:${seriesUrl}`,
    6 * 60 * 60 * 1000,
    async () => {
      try {
        const html = await httpText(seriesUrl, { timeout: 10000 });
        const info = parseAnimesaltSeries(html);
        if (!info.postId) return null;
        return { ...info, url: seriesUrl };
      } catch (_) {
        return null;
      }
    },
    { cacheNull: true }
  );
}

async function getSeasonEpisodes(seriesInfo, season) {
  return cached(
    `salt:season:${seriesInfo.postId}:${season}`,
    30 * 60 * 1000,
    async () => {
      try {
        const url = `${ANIMESALT_BASE}/wp-admin/admin-ajax.php?action=action_select_season&season=${encodeURIComponent(season)}&post=${encodeURIComponent(seriesInfo.postId)}`;
        const html = await httpText(url, {
          headers: { Referer: seriesInfo.url || ANIMESALT_BASE + "/" },
          timeout: 9000,
        });
        return parseAnimesaltSeasonEpisodes(html);
      } catch (_) {
        return [];
      }
    }
  );
}

async function sumPrequelEpisodes(meta, visited, depth) {
  if (!meta || depth > 6) return 0;
  let total = 0;
  for (const rel of Array.isArray(meta.relations) ? meta.relations : []) {
    if (!rel || rel.relation !== "PREQUEL") continue;
    if (!rel.id || visited.has(rel.id)) continue;
    if (!QUALIFYING_FORMATS.has(String(rel.format || "").toUpperCase())) continue;
    visited.add(rel.id);
    total += Number(rel.episodes) || 0;
    let parent = null;
    try {
      parent = await getAnimeMeta(rel.id);
    } catch (_) {
      parent = null;
    }
    if (parent) total += await sumPrequelEpisodes(parent, visited, depth + 1);
  }
  return total;
}

/** Total episodes in earlier TV/ONA entries of the same franchise. */
async function getPrequelOffset(meta) {
  return cached(
    `salt:prequel-offset:${meta.id}`,
    6 * 60 * 60 * 1000,
    async () => {
      const visited = new Set([meta.id]);
      return sumPrequelEpisodes(meta, visited, 0);
    }
  );
}

function explicitSeasonNumber(meta) {
  const titles = allTitles(meta).join(" | ");
  const ordinal = titles.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/i);
  if (ordinal) return Number(ordinal[1]);
  const season = titles.match(/\bseason\s*(\d+)\b/i);
  if (season) return Number(season[1]);
  return null;
}

function mapEpisodeToSeason(seasons, meta, ep, prequelOffset) {
  if (!seasons.length) return { season: 1, localEp: ep, fallback: true };

  // Long-running shows (Naruto, One Piece, Hunter x Hunter, Black Clover ...)
  // use contiguous/global numbering across their AnimeSalt season tabs.
  const combined =
    seasons.length > 1 &&
    seasons[0].start === 1 &&
    seasons.every((s, i) => i === 0 || s.start === seasons[i - 1].end + 1);
  if (combined) {
    const hit = seasons.find((s) => ep >= s.start && ep <= s.end);
    if (hit) return { season: hit.season, localEp: ep, combined: true };
  }

  // Prefer cumulative franchise offset when we know earlier TV seasons exist.
  if (prequelOffset > 0) {
    let cum = 0;
    for (const s of seasons) {
      if (prequelOffset >= cum && prequelOffset < cum + s.count) {
        const within = prequelOffset - cum + ep;
        if (within >= 1 && within <= s.count) {
          return { season: s.season, localEp: within, offset: true };
        }
      }
      cum += s.count;
    }
  }

  // Explicit "Season N" / "2nd Season" in the title.
  const explicit = explicitSeasonNumber(meta);
  if (explicit) {
    const hit = seasons.find((s) => s.season === explicit);
    if (hit && ep <= hit.count) return { season: hit.season, localEp: ep, explicit: true };
  }

  // Episode count match (unique or first candidate).
  if (meta.episodes) {
    const matches = seasons.filter((s) => s.count === meta.episodes);
    if (matches.length === 1 && ep <= matches[0].count) {
      return { season: matches[0].season, localEp: ep, countMatch: true };
    }
    if (matches.length > 1) {
      const hit = matches.find((s) => ep <= s.count);
      if (hit) return { season: hit.season, localEp: ep, countMatch: true };
    }
  }

  // Next best: a season long enough to contain the local episode number.
  const fit = seasons.find((s) => ep <= s.count);
  if (fit) return { season: fit.season, localEp: ep };
  return { season: seasons[0].season, localEp: ep };
}

async function resolveEpisodePage(meta, ep) {
  const series = await findSaltSeries(meta);
  if (!series) return null;
  const info = await getSeriesInfo(series.url);
  if (!info) return null;

  const seasons = info.seasons.length
    ? info.seasons
    : [{ season: 1, start: 1, end: Math.max(Number(meta.episodes) || ep, ep), count: Math.max(Number(meta.episodes) || ep, ep), label: "Season 1" }];

  let prequelOffset = 0;
  try {
    prequelOffset = await getPrequelOffset(meta);
  } catch (_) {
    prequelOffset = 0;
  }

  const mapped = mapEpisodeToSeason(seasons, meta, ep, prequelOffset);
  if (!mapped) return null;
  const episodes = await getSeasonEpisodes(info, mapped.season);
  if (!episodes.length) return null;

  let found = episodes.find((item) => item.number === mapped.localEp);
  if (!found && mapped.combined) {
    // Some global-numbered seasons may include the URL number in the slug only.
    found = episodes.find((item) => item.number === ep);
  }
  if (!found) {
    // If a season's list switched between global and local numbering, fall back
    // to the expected position in the sorted list.
    const sorted = episodes.slice().sort((a, b) => a.number - b.number);
    if (mapped.localEp >= 1 && mapped.localEp <= sorted.length) {
      const candidate = sorted[mapped.localEp - 1];
      if (candidate) found = candidate;
    }
  }
  if (!found) return null;
  return { series, episode: found, mapped };
}

async function resolveRavokHash(episodeUrl) {
  return cached(
    `salt:hash:${episodeUrl}`,
    15 * 60 * 1000,
    async () => {
      try {
        const html = await httpText(episodeUrl, {
          headers: { Referer: ANIMESALT_BASE + "/" },
          timeout: 10000,
        });
        const parsed = parseAnimesaltEpisode(html);
        return parsed.ravokHash || null;
      } catch (_) {
        return null;
      }
    },
    { cacheNull: true }
  );
}

async function resolveRavok(hash) {
  return cached(
    `ravok:video:${hash}`,
    3 * 60 * 1000,
    async () => {
      try {
        const body = new URLSearchParams({ hash, r: RAVOK_BASE + "/" }).toString();
        const data = await httpJson(
          `${RAVOK_BASE}/player/index.php?data=${encodeURIComponent(hash)}&do=getVideo`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "X-Requested-With": "XMLHttpRequest",
              Referer: `${RAVOK_BASE}/video/${hash}`,
            },
            body,
            timeout: 9000,
            retries: 1,
            retryDelay: 500,
          }
        );
        const masterUrl = data && (data.videoSource || data.securedLink);
        if (!masterUrl || !/^https?:\/\//i.test(masterUrl)) return null;
        let audioLangs = [];
        try {
          const m3u8 = await httpText(masterUrl, { timeout: 8000 });
          audioLangs = [...new Set(parseHlsAudioRenditions(m3u8).map((t) => t.lang).filter(Boolean))];
        } catch (_) {
          return null;
        }
        return {
          url: masterUrl,
          audioLangs,
          image: (data && data.videoImage) || null,
        };
      } catch (_) {
        return null;
      }
    },
    { cacheNull: true }
  );
}

/**
 * Resolve AnimeSalt/Ravok stream info for a catalog meta + episode.
 * @returns {{url:string, audioLangs:string[], pageUrl:string}|null}
 */
async function resolveAnimesalt({ meta, ep }) {
  if (!meta || !meta.id) return null;
  const resolved = await cached(
    `salt:epurl:${meta.id}:${ep}`,
    30 * 60 * 1000,
    async () => {
      try {
        const hit = await resolveEpisodePage(meta, ep);
        return hit ? hit.episode.url : null;
      } catch (_) {
        return null;
      }
    },
    { cacheNull: true }
  );
  if (!resolved) return null;
  const hash = await resolveRavokHash(resolved);
  if (!hash) return null;
  const ravok = await resolveRavok(hash);
  if (!ravok) return null;
  return { ...ravok, pageUrl: resolved, hash };
}

module.exports = {
  resolveAnimesalt,
  // exported for tests
  _private: {
    searchVariants,
    scoreCandidate,
    mapEpisodeToSeason,
    explicitSeasonNumber,
  },
};
