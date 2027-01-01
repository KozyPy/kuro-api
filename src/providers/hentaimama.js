/**
 * Hentaimama direct HLS/MP4 provider (adult catalog).
 *
 * The public site lists adult titles under /tvshows/<slug>/ and
 * /episodes/<slug>-episode-N/. Episode pages expose mirror ids through the
 * Dooplay admin-ajax action `get_player_contents`, and each mirror is an embed
 * page whose JW Player setup contains a signed direct HLS/MP4 URL
 * (hentaidoge.org). The signed URL lasts about an hour, so only the stable
 * page/match data is cached and the embed is re-read when needed.
 */

const { httpText, cached } = require("../upstream");
const {
  HENTAIMAMA_BASE,
  normalizeSearchText,
  titleBase,
  parseHentaimamaSearch,
  parseHentaimamaEpisodes,
  parseHentaimamaEpisode,
  parseHentaimamaEmbed,
} = require("../parsers");

const BASE = HENTAIMAMA_BASE;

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
  for (const raw of allTitles(meta)) {
    const title = String(raw);
    const noParen = title.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    add(title);
    add(noParen);
    const base = noParen.split(/\s*[:–—-]\s*/)[0].trim();
    if (base && base.length >= 3) add(base);
    const cleaned = noParen
      .replace(/\b(?:the animation|episode\s*\d+|ova|ona|special)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned && cleaned.length >= 3) add(cleaned);
  }
  return out.slice(0, 10);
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
      best = Math.max(best, 0.84);
    }
    if (candSlug && (candSlug.startsWith(title.replace(/\s+/g, "-")) || title.startsWith(candSlug.replace(/-/g, " ")))) {
      best = Math.max(best, 0.8);
    }
    const candTokens = new Set(candTitle.split(" ").filter(Boolean));
    const titleTokens = new Set(title.split(" ").filter(Boolean));
    if (candTokens.size && titleTokens.size) {
      let inter = 0;
      for (const tok of candTokens) if (titleTokens.has(tok)) inter += 1;
      const union = candTokens.size + titleTokens.size - inter;
      const jaccard = inter / union;
      if (jaccard >= 0.6) best = Math.max(best, 0.6 + jaccard * 0.2);
      else if (base && inter >= 2) {
        const baseTokens = base.split(" ").filter(Boolean);
        if (baseTokens.every((tok) => candTokens.has(tok))) best = Math.max(best, 0.86);
      }
    }
  }
  return best;
}

async function searchSite(query) {
  return cached(
    `hm:search:${query.toLowerCase()}`,
    6 * 60 * 60 * 1000,
    async () => {
      try {
        const html = await httpText(`${BASE}/?s=${encodeURIComponent(query)}`, {
          headers: { Referer: `${BASE}/`, "Accept-Language": "en-US,en;q=0.9" },
          timeout: 10000,
        });
        return parseHentaimamaSearch(html);
      } catch (_) {
        return [];
      }
    },
    { cacheNull: true }
  );
}

async function findShow(meta) {
  if (!meta || !meta.id) return null;
  return cached(
    `hm:match:${meta.id}`,
    6 * 60 * 60 * 1000,
    async () => {
      let best = null;
      for (const variant of searchVariants(meta)) {
        const results = await searchSite(variant);
        for (const candidate of results) {
          const score = scoreCandidate(candidate, meta);
          if (!best || score > best.score) best = { ...candidate, score };
          if (score >= 1) break;
        }
        if (best && best.score >= 0.88) break;
      }
      if (!best || best.score < 0.72) return null;
      return best;
    },
    { cacheNull: true }
  );
}

async function fetchEpisodeList(showUrl) {
  return cached(
    `hm:show:${showUrl}`,
    30 * 60 * 1000,
    async () => {
      try {
        const html = await httpText(showUrl, { headers: { Referer: `${BASE}/` }, timeout: 10000 });
        return parseHentaimamaEpisodes(html);
      } catch (_) {
        return [];
      }
    },
    { cacheNull: true }
  );
}

/** Returns the episode page HTML for the requested episode, or a movie page itself. */
async function resolveEpisodeUrl(show, ep) {
  const showUrl = show.url;
  if (/\/episodes\//.test(showUrl)) return showUrl;
  const episodes = await fetchEpisodeList(showUrl);
  if (episodes.length) {
    const hit = episodes.find((item) => item.number === ep);
    return hit ? hit.url : null;
  }
  // Movie-style entries keep the player on the /movies/<slug>/ page itself.
  return ep === 1 ? showUrl : null;
}

async function readPlayer(episodeUrl) {
  const html = await httpText(episodeUrl, { headers: { Referer: `${BASE}/` }, timeout: 10000 });
  const { postId, optionIds } = parseHentaimamaEpisode(html);
  if (!postId) return { postId: null, iframes: [] };
  const options = optionIds.length ? optionIds : [1, 3, 5];
  const results = await Promise.all(
    options.slice(0, 5).map(async (option) => {
      try {
        const raw = await httpText(`${BASE}/wp-admin/admin-ajax.php`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            Referer: episodeUrl,
            Origin: BASE,
          },
          body: new URLSearchParams({ action: "get_player_contents", a: postId, i: String(option) }).toString(),
          timeout: 9000,
        });
        let arr;
        try {
          arr = JSON.parse(raw);
        } catch (_) {
          arr = [];
        }
        if (!Array.isArray(arr)) return [];
        return arr
          .map((item) => {
            const m = String(item || "").match(/<iframe[^>]+src=["']([^"']+)["']/i);
            if (!m) return "";
            return m[1].replace(/&#0?38;/g, "&").replace(/&amp;/g, "&");
          })
          .filter(Boolean);
      } catch (_) {
        return [];
      }
    })
  );
  return { postId, iframes: [...new Set(results.flat())] };
}

async function resolvePlayableSources(episodeUrl) {
  const { iframes } = await readPlayer(episodeUrl);
  if (!iframes.length) return [];
  // Prefer the HLS mirror, then direct MP4 mirror. Ignore RTMP-only mirrors
  // ExoPlayer can't play natively.
  const ranked = iframes
    .map((url) => {
      const score = /dt_embed=hls/i.test(url)
        ? 0
        : /dt_embed=r2-mp4/i.test(url) || /r2-mp4/i.test(url)
          ? 1
          : /dt_embed=rtmp/i.test(url)
            ? 2
            : 3;
      return { url, score };
    })
    .filter((item) => item.score < 2)
    .sort((a, b) => a.score - b.score);

  const out = [];
  for (const item of ranked) {
    try {
      const embedHtml = await httpText(item.url, {
        headers: { Referer: episodeUrl, "Accept-Language": "en-US,en;q=0.9" },
        timeout: 10000,
      });
      const parsed = parseHentaimamaEmbed(embedHtml);
      for (const source of parsed.sources) {
        const isHls = source.type === "hls" || /\.m3u8(?:\?|$)/i.test(source.url);
        const isMp4 = source.type === "mp4" || /\.mp4(?:\?|$)/i.test(source.url);
        if (!isHls && !isMp4) continue;
        if (out.some((s) => s.url === source.url)) continue;
        out.push({ ...source, kind: isHls ? "hls" : "mp4", score: item.score });
      }
    } catch (_) {
      // try the next mirror
    }
  }
  return out;
}

/**
 * Resolve Hentaimama sources for a catalog meta + episode.
 * @returns {Promise<{sources: Array}|null>}
 */
async function resolveHentaimama({ meta, ep, audioMode, language, rank = 25 }) {
  if (!meta) return null;
  if (audioMode === "dub") return null; // Hentaimama streams are Japanese audio with subs.
  const show = await findShow(meta);
  if (!show) return null;
  const cacheKey = `hm:ep:${show.url}:${ep}`;
  const sources = await cached(
    cacheKey,
    10 * 60 * 1000,
    async () => {
      try {
        const epUrl = await resolveEpisodeUrl(show, ep);
        if (!epUrl) return [];
        return await resolvePlayableSources(epUrl);
      } catch (_) {
        return [];
      }
    },
    { cacheNull: true }
  );
  if (!sources.length) return null;
  const mapped = sources.map((s, idx) => ({
    id: s.kind === "hls" ? "hm-hls" : "hm-mp4",
    provider: "hentaimama",
    server: "Hentaimama",
    detail: "Japanese",
    kind: s.kind,
    url: s.url,
    language: "japanese",
    subtitles: [],
    intro: null,
    outro: null,
    embedUrl: show.url,
    resolver: null,
    hash: null,
    rank: rank + idx,
  }));
  return { sources: mapped };
}

module.exports = {
  resolveHentaimama,
  _private: { searchVariants, scoreCandidate },
};
