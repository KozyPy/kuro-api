/**
 * Stream aggregation: turns a (catalogId, episode, audio, language) request
 * into a ranked list of directly playable MP4 / HLS sources with subtitles,
 * intro/outro markers and available dub languages.
 *
 * Providers (all via public AniVault stream endpoints):
 *   Hydrax  MP4   direct_stream.php?server=hydrax
 *   Flux    MP4   direct_stream.php?server=alibaba        (Aliyun OSS)
 *   Void    MP4   animeheaven_stream.php
 *   Zen     HLS   mapped_provider_stream.php?source=megaplay
 *   Zenx    HLS   mapped_provider_stream.php?source=zokoanime
 *   Nova    HLS   reanime_stream.php?server=Hd-2
 *   Kage    HLS   reanime_stream.php?server=H-SUB          (sub only)
 *   Puls    HLS   animesalt_stream.php (Japanese / English / Hindi / Tamil / ...)
 */

const cheerio = require("cheerio");
const { AV, avText, avJson, cached } = require("./upstream");

const LANG_ALIASES = {
  en: "english", eng: "english", english: "english",
  hi: "hindi", hin: "hindi", hindi: "hindi",
  ja: "japanese", jpn: "japanese", japanese: "japanese",
  ta: "tamil", tam: "tamil", tamil: "tamil",
  te: "telugu", tel: "telugu", telugu: "telugu",
  ml: "malayalam", mal: "malayalam", malayalam: "malayalam",
  kn: "kannada", kan: "kannada", kannada: "kannada",
  bn: "bengali", ben: "bengali", bengali: "bengali",
  es: "spanish", spa: "spanish", spanish: "spanish",
  de: "german", ger: "german", deu: "german", german: "german",
  fr: "french", fre: "french", fra: "french", french: "french",
  pt: "portuguese", por: "portuguese", portuguese: "portuguese",
  ko: "korean", kor: "korean", korean: "korean",
  ar: "arabic", ara: "arabic", arabic: "arabic",
  ru: "russian", rus: "russian", russian: "russian",
  id: "indonesian", ind: "indonesian", indonesian: "indonesian",
  th: "thai", tha: "thai", thai: "thai",
  vi: "vietnamese", vie: "vietnamese", vietnamese: "vietnamese",
  ur: "urdu", urd: "urdu", urdu: "urdu",
  multi: "multi",
};

const LANG_LABELS = {
  english: "English",
  hindi: "Hindi",
  tamil: "Tamil",
  telugu: "Telugu",
  malayalam: "Malayalam",
  kannada: "Kannada",
  bengali: "Bengali",
  japanese: "Japanese",
  spanish: "Spanish",
  german: "German",
  french: "French",
  portuguese: "Portuguese",
  korean: "Korean",
  arabic: "Arabic",
  russian: "Russian",
  indonesian: "Indonesian",
  thai: "Thai",
  vietnamese: "Vietnamese",
  urdu: "Urdu",
  multi: "Multi Audio",
};

const LANG_ORDER = [
  "english", "hindi", "tamil", "telugu", "malayalam", "kannada", "bengali",
  "spanish", "german", "french", "portuguese", "korean", "arabic", "russian",
  "indonesian", "thai", "vietnamese", "urdu", "multi",
];

function normLang(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  return LANG_ALIASES[s] || s;
}

function langLabel(key) {
  if (LANG_LABELS[key]) return LANG_LABELS[key];
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : "Dub";
}

function guessLangFromName(name) {
  const s = String(name || "").toLowerCase();
  for (const key of LANG_ORDER) {
    if (key !== "multi" && s.includes(key)) return key;
  }
  return "";
}

// ------------------------------------------- VdoHide server catalog

/**
 * Parses VdoHide audio buttons from an AniVault watch page. Each button carries
 * a stream id (`data-vdohide-id`) and a track key such as
 * `label|hin|hindi|0` (label | ISO language | dub group | occurrence).
 */
function parseVdoHideServers(html) {
  const out = [];
  const seen = new Set();
  const $ = cheerio.load(String(html || ""));
  $("button.vdohide-server-btn").each((_, el) => {
    const $el = $(el);
    const server = String($el.attr("data-server") || "");
    const match = server.match(/^vdohide:(\d+)$/);
    const id = String($el.attr("data-vdohide-id") || (match ? match[1] : "")).trim();
    if (!/^\d+$/.test(id)) return;
    const trackKey = String($el.attr("data-vdo-track-key") || "").trim();
    const parts = trackKey.split("|");
    const rawLang = parts[1] || "";
    const group = (parts[2] || "").trim().toLowerCase();
    const lang = normLang(rawLang) || guessLangFromName(parts[0] || $el.text());
    if (!lang || lang === "multi") return;
    const name = (parts[0] || $el.text() || `VdoHide ${id}`).replace(/\s+/g, " ").trim();
    const key = `${id}::${trackKey}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id, name, lang, group, trackKey });
  });
  return out;
}

async function getVdoHideServers(id, ep) {
  return cached(`vdolist:${id}:${ep}`, 5 * 60 * 1000, async () => {
    try {
      const html = await avText(`/watch?anime=${enc(id)}&ep=${enc(ep)}`, {
        timeout: 12000,
      });
      return parseVdoHideServers(html);
    } catch (_) {
      return [];
    }
  });
}

function enc(v) {
  return encodeURIComponent(String(v));
}

function watchReferer(id, ep) {
  return `${AV}/watch?anime=${id}&ep=${ep}`;
}

// --------------------------------------------------------- subtitle utils

function mapSubtitles(list, language) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    if (!s) continue;
    const url = typeof s === "string" ? s : s.url || s.file || "";
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const rawLabel = String(
      (typeof s === "object" && (s.label || s.name || s.lang)) || language || "Subtitle"
    );
    const label = rawLabel.replace(/\s+/g, " ").trim();
    const lang = String((typeof s === "object" && (s.lang || s.label)) || "").toLowerCase();
    // Some providers repeat the same track (signs & songs variants, etc.)
    const key = label.toLowerCase() + "|" + url;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label,
      lang,
      url,
      default: Boolean(typeof s === "object" && s.default),
    });
  }
  // Put English tracks first for readability; keep provider order otherwise.
  out.sort((a, b) => {
    const ae = /^english/i.test(a.label) ? 0 : 1;
    const be = /^english/i.test(b.label) ? 0 : 1;
    return ae - be;
  });
  return out.slice(0, 30);
}

function mapTiming(t) {
  if (!t || typeof t !== "object") return null;
  const start = Number(t.start);
  const end = Number(t.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

function cleanUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u.trim()) ? u.trim() : null;
}

// ------------------------------------------------------------- mal id

async function getMalId(id) {
  return cached(
    `mal:${id}`,
    6 * 60 * 60 * 1000,
    async () => {
      const html = await avText(`/watch?anime=${id}&ep=1`, { timeout: 12000 });
      const m = html.match(/const\s+ANIME_ID\s*=\s*(\d+)/);
      return m ? m[1] : null;
    },
    { cacheNull: true }
  );
}

// ------------------------------------------- animesalt language catalog

async function getAnimeSaltServers(id, ep, mal) {
  return cached(`aslist:${id}:${ep}:${mal}`, 5 * 60 * 1000, async () => {
    try {
      const d = await avJson(
        `${AV}/api/animesalt_stream.php?anime=${mal}&ep=${ep}&audio=dub&hoshikaId=${id}`,
        { referer: watchReferer(id, ep), timeout: 8000 }
      );
      const servers = Array.isArray(d && d.servers) ? d.servers : [];
      return servers
        .filter((s) => s && s.name)
        .map((s) => {
          const name = String(s.name).trim();
          const lang = normLang(s.lang) || guessLangFromName(name) || "english";
          return { name, lang };
        });
    } catch (_) {
      return [];
    }
  });
}

function buildLanguages(servers) {
  const byLang = new Map();
  for (const s of servers) {
    if (!s || !s.lang || s.lang === "japanese") continue;
    if (!byLang.has(s.lang)) byLang.set(s.lang, []);
    byLang.get(s.lang).push(s.name);
  }
  // Always expose English; Hindi/multi dubs are exposed when listed upstream.
  if (!byLang.has("english")) byLang.set("english", []);

  const keys = [...byLang.keys()].sort((a, b) => {
    const ia = LANG_ORDER.indexOf(a);
    const ib = LANG_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  return keys.map((key) => ({
    key,
    label: langLabel(key),
    servers: byLang.get(key) || [],
  }));
}

// ---------------------------------------------------------- source builders

function makeSource(base) {
  return {
    id: base.id,
    provider: base.provider,
    server: base.server,
    detail: base.detail || null,
    kind: base.kind,
    url: base.url,
    language: base.language || null,
    subtitles: base.subtitles || [],
    intro: base.intro || null,
    outro: base.outro || null,
    embedUrl: base.embedUrl || null,
    rank: base.rank,
  };
}

async function directMp4({ id, ep, audio, server, providerId, serverLabel, providerLabel, rank, language }) {
  const d = await avJson(
    `${AV}/api/direct_stream.php?hoshikaId=${enc(id)}&ep=${enc(ep)}&audio=${enc(audio)}&server=${enc(server)}`,
    { referer: watchReferer(id, ep), timeout: 7500 }
  );
  const url = cleanUrl(d && d.mp4);
  if (!url) return null;
  return makeSource({
    id: providerId,
    provider: providerLabel,
    server: serverLabel,
    detail: d.server || null,
    kind: "mp4",
    url,
    language,
    rank,
  });
}

async function animeHeaven({ id, ep, audio, mal, rank }) {
  const d = await avJson(
    `${AV}/api/animeheaven_stream.php?anime=${enc(mal)}&ep=${enc(ep)}&audio=${enc(audio)}&hoshikaId=${enc(id)}`,
    { referer: watchReferer(id, ep), timeout: 7500 }
  );
  const url = cleanUrl(d && d.mp4);
  if (!url || (d && d.iframeOnly === true)) return null;
  return makeSource({
    id: "void",
    provider: "animeheaven",
    server: "Void",
    detail: d.server || null,
    kind: "mp4",
    url,
    language: audio === "sub" ? "japanese" : "english",
    rank,
  });
}

async function reanime({ id, ep, audio, mal, serverName, providerId, label, rank, language }) {
  const d = await avJson(
    `${AV}/api/reanime_stream.php?anime=${enc(mal)}&ep=${enc(ep)}&audio=${enc(audio)}&hoshikaId=${enc(id)}&server=${enc(serverName)}&strict=1`,
    { referer: watchReferer(id, ep), timeout: 8000 }
  );
  const url = cleanUrl(d && (d.m3u8 || d.mp4));
  if (!url) return null;
  return makeSource({
    id: providerId,
    provider: "reanime",
    server: label,
    detail: d.server || serverName,
    kind: cleanUrl(d.m3u8) ? "hls" : "mp4",
    url,
    language,
    subtitles: mapSubtitles(d.subtitles, language),
    intro: mapTiming(d.intro),
    outro: mapTiming(d.outro),
    rank,
  });
}

async function mappedProvider({ id, ep, audio, source, providerId, serverLabel, providerLabel, rank, language }) {
  const d = await avJson(
    `${AV}/api/mapped_provider_stream.php?hoshikaId=${enc(id)}&source=${enc(source)}&ep=${enc(ep)}&audio=${enc(audio)}`,
    { referer: watchReferer(id, ep), timeout: 8000 }
  );
  const hlsUrl = cleanUrl(d && (d.m3u8 || d.hlsProxyUrl));
  const mp4Url = cleanUrl(d && d.mp4);
  const url = hlsUrl || mp4Url;
  if (!url || (d && d.iframeOnly === true)) return null;
  return makeSource({
    id: providerId,
    provider: providerLabel,
    server: serverLabel,
    detail: d.server || null,
    kind: hlsUrl ? "hls" : "mp4",
    url,
    language,
    subtitles: mapSubtitles(d.subtitles, language),
    intro: mapTiming(d.intro),
    outro: mapTiming(d.outro),
    embedUrl: cleanUrl(d.embedUrl) || null,
    rank,
  });
}

async function animeSalt({ id, ep, audioParam, mal, server, lang, providerId, rank, language, labelDetail }) {
  let url = `${AV}/api/animesalt_stream.php?anime=${enc(mal)}&ep=${enc(ep)}&audio=${enc(audioParam)}&hoshikaId=${enc(id)}`;
  if (server) url += `&server=${enc(server)}`;
  if (lang) url += `&lang=${enc(lang)}`;
  const d = await avJson(url, { referer: watchReferer(id, ep), timeout: 8000 });
  const hlsUrl = cleanUrl(d && d.m3u8);
  const mp4Url = cleanUrl(d && d.mp4);
  const finalUrl = hlsUrl || mp4Url;
  if (!finalUrl || (d && d.iframeOnly === true)) return null;
  return makeSource({
    id: providerId,
    provider: "animesalt",
    server: "Puls",
    detail: d.server || labelDetail || server || null,
    kind: hlsUrl ? "hls" : "mp4",
    url: finalUrl,
    language,
    subtitles: mapSubtitles(d.subtitles, language),
    intro: mapTiming(d.intro),
    outro: mapTiming(d.outro),
    rank,
  });
}

async function vdoHideSource({ id, ep, vdoId, language, providerId, rank, serverLabel }) {
  const d = await cached(`vdostream:${vdoId}`, 25 * 1000, async () => {
    try {
      return await avJson(`${AV}/api/vdohide_stream.php?id=${enc(vdoId)}`, {
        referer: watchReferer(id, ep),
        timeout: 8000,
      });
    } catch (_) {
      return null;
    }
  });
  if (!d) return null;
  const hlsUrl = cleanUrl(d.m3u8 || d.masterUrl);
  if (!hlsUrl || d.iframeOnly === true) return null;
  const tracks = Array.isArray(d.audioTracks) ? d.audioTracks : [];
  if (tracks.length && language) {
    const found = tracks.some((t) => {
      const code = normLang(t && t.lang);
      const group = normLang(t && t.group);
      return code === language || group === language;
    });
    if (!found) return null;
  }
  return makeSource({
    id: providerId,
    provider: "vdohide",
    server: serverLabel,
    detail: d.label || null,
    kind: "hls",
    url: hlsUrl,
    language,
    subtitles: mapSubtitles(d.subtitles, language),
    intro: mapTiming(d.intro),
    outro: mapTiming(d.outro),
    embedUrl: cleanUrl(d.embedUrl) || null,
    rank,
  });
}

// ---------------------------------------------------------------- main

/**
 * @param {object} p
 * @param {string} p.id      catalog (hoshika) id
 * @param {number} p.ep      episode number
 * @param {string} p.audio   "sub" | "dub"
 * @param {string} p.lang    normalized language key ("english", "hindi", ...)
 * @param {string} [p.mal]   optional MAL id (avoids an extra watch-page fetch)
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

  let malId = /^\d+$/.test(String(mal || "")) ? String(mal) : null;
  if (!malId) {
    try {
      malId = await getMalId(id);
    } catch (_) {
      malId = null;
    }
  }

  const cacheKey = `stream:${id}:${episode}:${audioMode}:${language}:${only || ""}`;
  return cached(cacheKey, 35 * 1000, async () => {
    const referer = watchReferer(id, episode);
    const audioParam = audioMode;

    // Kick off the VdoHide audio-track list immediately; it runs in parallel
    // with every other provider probe and drives the dub language tabs.
    const listPromise = getVdoHideServers(id, episode).catch(() => []);

    const collected = [];
    const pending = [];
    const schedule = (promise) => {
      const p = Promise.resolve(promise)
        .then((res) => {
          if (Array.isArray(res)) {
            for (const item of res) if (item) collected.push(item);
          } else if (res) {
            collected.push(res);
          }
        })
        .catch(() => {});
      pending.push(p);
      return p;
    };

    const general = audioMode === "sub" || language === "english";
    const langForGeneral = audioMode === "sub" ? "japanese" : "english";

    if (general) {
      // 1-2. Direct MP4s (fast, seekable, downloadable to gallery)
      schedule(directMp4({ id, ep: episode, audio: audioParam, server: "hydrax", providerId: "hydrax", serverLabel: "Hydrax", providerLabel: "directmp4", rank: 10, language: langForGeneral }));
      schedule(directMp4({ id, ep: episode, audio: audioParam, server: "alibaba", providerId: "flux", serverLabel: "Flux", providerLabel: "directmp4", rank: 20, language: langForGeneral }));

      // 3. AnimeHeaven MP4 (via proxy)
      if (malId) {
        schedule(animeHeaven({ id, ep: episode, audio: audioParam, mal: malId, rank: 30 }));
      }

      // 4-5. MegaPlay + ZokoAnime HLS
      schedule(mappedProvider({ id, ep: episode, audio: audioParam, source: "megaplay", providerId: "zen", serverLabel: "Zen", providerLabel: "megaplay", rank: 40, language: langForGeneral }));
      schedule(mappedProvider({ id, ep: episode, audio: audioParam, source: "zokoanime", providerId: "zenx", serverLabel: "Zenx", providerLabel: "zokoanime", rank: 50, language: langForGeneral }));

      // 6-7. ReAnime HLS
      if (malId) {
        schedule(reanime({ id, ep: episode, audio: audioParam, mal: malId, serverName: "Hd-2", providerId: "nova", label: "Nova", rank: 60, language: langForGeneral }));
        if (audioMode === "sub") {
          schedule(reanime({ id, ep: episode, audio: audioParam, mal: malId, serverName: "H-SUB", providerId: "kage", label: "Kage", rank: 70, language: langForGeneral }));
        }
      }

      // 8. AnimeSalt
      if (malId) {
        if (audioMode === "sub") {
          schedule(animeSalt({ id, ep: episode, audioParam: "sub", mal: malId, server: "Japanese", providerId: "puls", rank: 80, language: "japanese", labelDetail: "Japanese" }));
        } else {
          // Listed English servers (plus a generic fallback probe).
          schedule(
            listPromise.then((servers) => {
              const names = [...new Set(servers.filter((s) => s.lang === "english").map((s) => s.name))].slice(0, 4);
              const probes = names.length ? names : ["English"];
              return Promise.allSettled(
                probes.map((name, i) =>
                  animeSalt({ id, ep: episode, audioParam: "dub", mal: malId, server: name, lang: "english", providerId: i === 0 ? "puls" : `puls-en-${i + 1}`, rank: 80 + i, language: "english", labelDetail: name })
                )
              ).then((rs) => rs.map((r) => (r.status === "fulfilled" ? r.value : null)).filter(Boolean));
            })
          );
        }
      }
    } else if (malId) {
      // Language-specific dub: probe the listed AnimeSalt servers for that language.
      schedule(
        listPromise.then((servers) => {
          const names = [...new Set(servers.filter((s) => s.lang === language).map((s) => s.name))].slice(0, 5);
          return Promise.allSettled(
            names.map((name, i) =>
              animeSalt({ id, ep: episode, audioParam: "dub", mal: malId, server: name, lang: language, providerId: i === 0 ? `puls-${language}` : `puls-${language}-${i + 1}`, rank: 100 + i, language, labelDetail: name })
            )
          ).then((rs) => rs.map((r) => (r.status === "fulfilled" ? r.value : null)).filter(Boolean));
        })
      );
    }

    // VdoHide multiplexes several dub languages (Hindi, Tamil, Telugu,
    // English, Japanese...) into one HLS master. Probe the ids whose listed
    // track matches the requested language and expose them as fallback
    // sources; the app selects the matching audio rendition on playback.
    const vdoLang = audioMode === "sub" ? "japanese" : language;
    schedule(
      listPromise.then((servers) => {
        const ids = [];
        for (const s of Array.isArray(servers) ? servers : []) {
          if (!s || s.lang !== vdoLang || ids.includes(s.id)) continue;
          ids.push(s.id);
          if (ids.length >= 4) break;
        }
        return Promise.allSettled(
          ids.map((vdoId, i) =>
            vdoHideSource({
              id,
              ep: episode,
              vdoId,
              language: vdoLang,
              providerId: i === 0 ? `vdo-${vdoLang}` : `vdo-${vdoLang}-${i + 1}`,
              rank: 90 + i,
              serverLabel: i === 0 ? "VdoHide" : `VdoHide ${i + 1}`,
            })
          )
        ).then((rs) => rs.map((r) => (r.status === "fulfilled" ? r.value : null)).filter(Boolean));
      })
    );

    // Wait for all probes, but never longer than ~9.5s: return whatever has
    // resolved by then so a single slow provider can't stall playback.
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) => setTimeout(resolve, 9500)),
    ]);

    const asServers = await Promise.race([
      listPromise,
      new Promise((resolve) => setTimeout(() => resolve([]), 2500)),
    ]);
    const languages = buildLanguages(asServers);

    // De-duplicate identical media URLs (ReAnime mirrors can hand back the
    // same stream under two server names) and sort by rank.
    const seen = new Set();
    let sources = collected
      .filter((s) => {
        if (!s || !s.url) return false;
        const key = `${s.kind}:${s.url}`;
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
  getMalId,
  parseVdoHideServers,
  vdoHideSource,
  normLang,
  langLabel,
  LANG_LABELS,
  LANG_ALIASES,
  mapSubtitles,
  buildLanguages,
};
