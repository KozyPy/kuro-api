/**
 * ZokoAnime direct provider.
 * The embed page carries an XOR/base64 config with an HLS master URL, subtitle
 * tracks, intro/outro markers and the list of available dub languages.
 *
 * Sub and English-dub HLS chains are directly playable (no special headers).
 * Multi-audio dub masters sit behind a Referer check on the CDN; they are still
 * returned here so newer app builds (and headered clients) can use them, and
 * are ranked behind Ravok so older builds fall back cleanly.
 */

const { httpText, cached } = require("../upstream");
const {
  decodeZokoConfig,
  parseZokoLanguages,
  parseHlsAudioRenditions,
  mapSubtitles,
  mapTiming,
  normLang,
  iso2,
  langLabel,
} = require("../parsers");

const ZOKO_BASE = "https://zokoanime.video";
const REFERER = ZOKO_BASE + "/";

async function fetchConfig(url) {
  const html = await httpText(url, {
    headers: { Referer: REFERER },
    timeout: 9000,
  });
  return decodeZokoConfig(html);
}

async function getSubConfig(malId, ep) {
  return cached(
    `zoko:subcfg:${malId}:${ep}`,
    3 * 60 * 1000,
    async () => {
      try {
        return await fetchConfig(`${ZOKO_BASE}/stream/mal/${malId}/${ep}/sub`);
      } catch (_) {
        return null;
      }
    },
    { cacheNull: true }
  );
}

async function getDubConfig(malId, ep, lang, subConfig) {
  const target = normLang(lang);
  const entries = parseZokoLanguages(subConfig && subConfig.languages);
  let entry = entries.find((e) => e.key === target);
  if (!entry && target === "english") {
    entry = entries.find((e) => e.key === "english") || { key: "english", href: `/stream/mal/${malId}/${ep}/dub` };
  }
  if (!entry) {
    const code = iso2(target);
    if (!code) return null;
    entry = { key: target, href: `/stream/mal/${malId}/${ep}/dub/${code}` };
  }
  if (!entry.href) return null;

  let path = entry.href;
  try {
    const u = new URL(entry.href, ZOKO_BASE);
    path = u.pathname + u.search;
  } catch (_) {
    // keep raw path
  }
  return cached(
    `zoko:dubcfg:${malId}:${ep}:${target}`,
    3 * 60 * 1000,
    async () => {
      try {
        return await fetchConfig(ZOKO_BASE + path);
      } catch (_) {
        return null;
      }
    },
    { cacheNull: true }
  );
}

/**
 * Resolve a Zoko source + the episode's available dub languages.
 * @returns {{source: object|null, languages: Array, requiresReferer: boolean, audioTracks: Array}}
 */
async function resolveZoko({ malId, ep, audioMode, language, rank = 30 }) {
  const empty = { source: null, languages: [], requiresReferer: false, audioTracks: [], intro: null, outro: null };
  if (!malId) return empty;

  const subConfig = await getSubConfig(malId, ep);
  if (!subConfig) return empty;

  const languages = parseZokoLanguages(subConfig.languages);
  const intro = mapTiming(subConfig.skip && subConfig.skip.intro);
  const outro = mapTiming(subConfig.skip && subConfig.skip.outro);
  const base = { ...empty, languages, intro, outro };
  let config = subConfig;
  if (audioMode === "dub") {
    config = await getDubConfig(malId, ep, language, subConfig);
    if (!config || !config.src) return base;
  }
  if (!config || !config.src) return base;

  let masterText = null;
  const masterCandidates = [config.src];
  const knownHosts = Array.isArray(config.edges && config.edges.known) ? config.edges.known : [];
  for (const host of knownHosts) {
    try {
      const candidate = new URL(config.src);
      const replacement = new URL(host);
      candidate.protocol = replacement.protocol;
      candidate.host = replacement.host;
      const value = candidate.href;
      if (!masterCandidates.includes(value)) masterCandidates.push(value);
    } catch (_) {
      // Ignore a malformed alternate host and keep the original URL.
    }
  }
  for (const candidate of masterCandidates) {
    try {
      masterText = await httpText(candidate, {
        headers: { Referer: REFERER },
        timeout: 14000,
        retries: 1,
      });
      if (masterText != null) {
        if (candidate !== config.src) config.src = candidate;
        break;
      }
    } catch (_) {
      masterText = null;
    }
  }
  // When the master cannot be inspected, still return simple single-audio
  // Zoko players (the normal sub/English-dub case). Complex multi-audio
  // masters remain behind unless their audio renditions were verified.
  if (masterText == null) {
    const simplePlayer =
      Array.isArray(languages) &&
      languages.length <= 2 &&
      languages.every((entry) => ["sub", "japanese", "english", "dub"].includes(String(entry.key || "").toLowerCase()));
    if (!simplePlayer) return base;
    const sourceLang = audioMode === "sub" ? "japanese" : language;
    const source = {
      id: audioMode === "sub" ? "zoko-sub" : `zoko-${language}`,
      provider: "zokoanime",
      server: "ZokoAnime",
      detail: config.default_audio || (audioMode === "sub" ? "Japanese" : langLabel(language)),
      kind: "hls",
      url: config.src,
      language: sourceLang,
      subtitles: mapSubtitles(config.subtitles, sourceLang),
      intro: mapTiming(config.skip && config.skip.intro) || intro,
      outro: mapTiming(config.skip && config.skip.outro) || outro,
      embedUrl: null,
      rank,
    };
    return { source, languages, requiresReferer: false, audioTracks: [], intro, outro };
  }
  const audioTracks = parseHlsAudioRenditions(masterText);
  const trackLangs = audioTracks.map((t) => t.lang);

  // Verify the requested dub language is really present when the master has
  // separate audio renditions. A master without audio renditions is a muxed
  // single-language stream (the normal case for /sub and /dub).
  if (audioMode === "dub" && trackLangs.length && !trackLangs.includes(language)) {
    return { ...base, audioTracks };
  }

  const requiresReferer = audioTracks.length > 0;
  const sourceLang = audioMode === "sub" ? "japanese" : language;
  const source = {
    id: audioMode === "sub" ? "zoko-sub" : `zoko-${language}`,
    provider: "zokoanime",
    server: "ZokoAnime",
    detail: config.default_audio || (audioMode === "sub" ? "Japanese" : langLabel(language)),
    kind: "hls",
    url: config.src,
    language: sourceLang,
    subtitles: mapSubtitles(config.subtitles, sourceLang),
    intro: mapTiming(config.skip && config.skip.intro) || intro,
    outro: mapTiming(config.skip && config.skip.outro) || outro,
    embedUrl: null,
    rank,
  };
  return { source, languages, requiresReferer, audioTracks, intro, outro };
}

/** Available dub languages for an episode without resolving a source. */
async function getZokoLanguages(malId, ep) {
  if (!malId) return [];
  const cfg = await getSubConfig(malId, ep);
  if (!cfg) return [];
  return parseZokoLanguages(cfg.languages);
}

module.exports = { resolveZoko, getZokoLanguages };
