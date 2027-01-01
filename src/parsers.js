/**
 * Pure parsers/normalizers for:
 *   - AniList GraphQL metadata (catalog cards, anime detail)
 *   - ZokoAnime player configs
 *   - AnimeSalt HTML (search, series, seasons, episodes) and Ravok playlists
 */

/**
 * Cheerio is only needed by the AnimeSalt HTML parsers, which run on the
 * stream path — not on catalog reads. Loading it lazily keeps the catalog
 * handlers (home, browse, search) from paying the parse-table setup cost.
 */
let cheerioModule = null;
function cheerio() {
  if (!cheerioModule) cheerioModule = require("cheerio");
  return cheerioModule;
}

// Genre ids stay numeric so the Android app can keep sending `genres=1,14`.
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
  { id: "20", name: "Thriller" },
  { id: "21", name: "Hentai" },
];

const HENTAI_GENRE = "21";
const ADULT_GENRE_NAME = "Hentai";

// ------------------------------------------------------------- languages

const LANG_ALIASES = {
  en: "english", eng: "english", english: "english",
  hi: "hindi", hin: "hindi", hindi: "hindi",
  ja: "japanese", jpn: "japanese", japanese: "japanese",
  ta: "tamil", tam: "tamil", tamil: "tamil",
  te: "telugu", tel: "telugu", telugu: "telugu",
  ml: "malayalam", mal: "malayalam", malayalam: "malayalam",
  kn: "kannada", kan: "kannada", kannada: "kannada",
  bn: "bengali", ben: "bengali", bangla: "bengali", bengali: "bengali",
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
  zh: "chinese", zho: "chinese", chi: "chinese", chinese: "chinese",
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
  chinese: "Chinese",
  multi: "Multi Audio",
};

const LANG_ORDER = [
  "english", "hindi", "tamil", "telugu", "malayalam", "kannada", "bengali",
  "spanish", "german", "french", "portuguese", "korean", "arabic", "russian",
  "indonesian", "thai", "vietnamese", "urdu", "chinese", "multi",
];

const ISO2 = {
  english: "en", hindi: "hi", tamil: "ta", telugu: "te", malayalam: "ml",
  kannada: "kn", bengali: "bn", japanese: "ja", spanish: "es", german: "de",
  french: "fr", portuguese: "pt", korean: "ko", arabic: "ar", russian: "ru",
  indonesian: "id", thai: "th", vietnamese: "vi", urdu: "ur", chinese: "zh",
};

const ISO3 = {
  english: "eng", hindi: "hin", tamil: "tam", telugu: "tel", malayalam: "mal",
  kannada: "kan", bengali: "ben", japanese: "jpn", spanish: "spa", german: "ger",
  french: "fre", portuguese: "por", korean: "kor", arabic: "ara", russian: "rus",
  indonesian: "ind", thai: "tha", vietnamese: "vie", urdu: "urd", chinese: "zho",
};

function normLang(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  const base = s.split(/[-(]/)[0].trim();
  if (LANG_ALIASES[s]) return LANG_ALIASES[s];
  if (LANG_ALIASES[base]) return LANG_ALIASES[base];
  for (const key of LANG_ORDER) {
    if (key !== "multi" && s.includes(key)) return key;
  }
  if (s.includes("portug")) return "portuguese";
  return base || s;
}

function langLabel(key) {
  if (LANG_LABELS[key]) return LANG_LABELS[key];
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : "Dub";
}

function iso2(lang) {
  const key = normLang(lang);
  return ISO2[key] || "";
}

// ----------------------------------------------------------- text utils

function squash(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function decodeEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

/** AniList descriptions contain light HTML even with asHtml: false. */
function cleanDescription(html) {
  if (!html) return "";
  let s = String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeSearchText(text) {
  return decodeEntities(String(text || ""))
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleBase(text) {
  return normalizeSearchText(text)
    .split(/\b(?:season|part|cour|the final season)\b/)[0]
    .trim();
}

// ------------------------------------------------------- AniList mapping

const FALLBACK_ID_OFFSET = 900000000;

/** Canonical numeric catalog id: MAL id when present, else 900000000 + AniList id. */
function canonicalId(media) {
  if (!media) return "";
  if (media.idMal != null && Number.isFinite(Number(media.idMal))) return String(media.idMal);
  if (media.id != null && Number.isFinite(Number(media.id))) return String(FALLBACK_ID_OFFSET + Number(media.id));
  return "";
}

function isFallbackId(id) {
  return /^\d+$/.test(String(id)) && Number(id) >= FALLBACK_ID_OFFSET;
}

function anilistIdFromFallback(id) {
  return isFallbackId(id) ? Number(id) - FALLBACK_ID_OFFSET : null;
}

function friendlyStatus(status) {
  switch (String(status || "").toUpperCase()) {
    case "RELEASING": return "Releasing";
    case "FINISHED": return "Finished";
    case "NOT_YET_RELEASED": return "Not yet released";
    case "CANCELLED": return "Cancelled";
    case "HIATUS": return "Hiatus";
    default: return status || null;
  }
}

function friendlyRole(role) {
  const s = String(role || "").toLowerCase();
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function mediaTitle(m) {
  const t = (m && m.title) || {};
  return t.english || t.romaji || t.native || "";
}

function mediaCard(m) {
  if (!m) return null;
  const id = canonicalId(m);
  if (!/^\d+$/.test(id)) return null;
  const title = mediaTitle(m);
  if (!title) return null;
  const score = m.averageScore != null ? Math.round(Number(m.averageScore)) / 10 : null;
  return {
    id,
    title,
    image: (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || "",
    type: m.format || null,
    year: m.seasonYear != null ? Number(m.seasonYear) : null,
    episodes: m.episodes != null ? Number(m.episodes) : null,
    score: Number.isFinite(score) ? score : null,
    audio: ["sub"],
  };
}

function normalizeAnime(d, extras = {}) {
  if (!d || !d.id) return null;
  const rawEpisodes = Number(d.episodes) || 0;
  const nextEp = d.nextAiringEpisode && Number(d.nextAiringEpisode.episode)
    ? Number(d.nextAiringEpisode.episode) - 1
    : 0;
  let total = Math.max(rawEpisodes, nextEp);
  if (!total && String(d.format || "").toUpperCase() === "MOVIE") total = 1;
  if (total > 5000) total = 5000;

  const episodeList = [];
  for (let n = 1; n <= total; n += 1) {
    const meta = extras.episodeMeta && extras.episodeMeta.get(n);
    episodeList.push(
      meta || {
        number: n,
        title: null,
        aired: null,
        thumbnail: null,
        filler: false,
        recap: false,
      }
    );
  }

  const studioEdges = (d.studios && Array.isArray(d.studios.edges) ? d.studios.edges : [])
    .filter((e) => e && e.node && e.node.name)
    .slice()
    .sort((a, b) => Number(Boolean(b.isMain)) - Number(Boolean(a.isMain)));
  const studios = [...new Set(studioEdges.map((e) => e.node.name))];

  const characters = (d.characters && Array.isArray(d.characters.edges) ? d.characters.edges : [])
    .filter((e) => e && e.node)
    .slice(0, 14)
    .map((e) => ({
      name: (e.node.name && (e.node.name.full || e.node.name.native)) || "",
      role: friendlyRole(e.role),
      image: (e.node.image && (e.node.image.large || e.node.image.medium)) || "",
      voice: (Array.isArray(e.voiceActors) && e.voiceActors[0] && e.voiceActors[0].name && e.voiceActors[0].name.full) || null,
    }))
    .filter((c) => c.name);

  const recommendations = (d.recommendations && Array.isArray(d.recommendations.nodes)
    ? d.recommendations.nodes
    : []
  )
    .map((n) => mediaCard(n && n.mediaRecommendation))
    .filter(Boolean)
    .slice(0, 12);

  const relations = (d.relations && Array.isArray(d.relations.edges) ? d.relations.edges : [])
    .filter((e) => e && e.node && e.node.type === "ANIME")
    .map((e) => {
      const card = mediaCard(e.node);
      return card ? { ...card, relation: e.relationType || null } : null;
    })
    .filter(Boolean)
    .slice(0, 12);

  const score = d.averageScore != null ? Math.round(Number(d.averageScore)) / 10 : null;
  const trailer =
    d.trailer && d.trailer.site === "youtube" && d.trailer.id
      ? { id: d.trailer.id, site: "youtube", url: `https://www.youtube.com/watch?v=${d.trailer.id}` }
      : null;

  const titleObj = d.title || {};

  return {
    id: canonicalId(d),
    title: titleObj.english || titleObj.romaji || titleObj.native || "",
    titleEnglish: titleObj.english || null,
    titleRomaji: titleObj.romaji || null,
    titleJapanese: titleObj.native || null,
    synopsis: cleanDescription(d.description || ""),
    poster: (d.coverImage && (d.coverImage.extraLarge || d.coverImage.large)) || "",
    cover: d.bannerImage || (d.coverImage && (d.coverImage.extraLarge || d.coverImage.large)) || "",
    score: Number.isFinite(score) ? score : null,
    status: friendlyStatus(d.status),
    type: d.format || null,
    year: d.seasonYear != null ? Number(d.seasonYear) : (d.startDate && d.startDate.year) || null,
    season: d.season || null,
    duration: d.duration ? `${d.duration} min` : null,
    rating: null,
    totalEpisodes: total,
    genres: Array.isArray(d.genres) ? d.genres : [],
    studios,
    characters,
    recommendations,
    relations,
    startedAiring: yearFromDate(d.startDate),
    finishedAiring: yearFromDate(d.endDate),
    trailer,
    episodes: episodeList,
  };
}

function yearFromDate(date) {
  if (!date || !date.year) return null;
  const mm = String(date.month || 1).padStart(2, "0");
  const dd = String(date.day || 1).padStart(2, "0");
  return `${date.year}-${mm}-${dd}`;
}

function heroFromMedia(m) {
  if (!m) return null;
  const id = canonicalId(m);
  if (!/^\d+$/.test(id)) return null;
  const title = mediaTitle(m);
  if (!title) return null;
  const fallback = (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || "";
  const banner = m.bannerImage || fallback;
  const score = m.averageScore != null ? Math.round(Number(m.averageScore)) / 10 : null;
  return {
    id,
    title,
    banner,
    mobileBanner: banner,
    logo: null,
    description: cleanDescription(m.description || ""),
    genres: Array.isArray(m.genres) ? m.genres : [],
    score: Number.isFinite(score) ? score : null,
    episodes: m.episodes != null ? Number(m.episodes) : null,
    type: m.format || null,
  };
}

function top10FromMedia(list) {
  return (Array.isArray(list) ? list : [])
    .map((m, i) => {
      const card = mediaCard(m);
      if (!card) return null;
      return {
        id: card.id,
        title: card.title,
        image: card.image,
        rank: i + 1,
        score: card.score,
        type: card.type,
      };
    })
    .filter(Boolean);
}

// -------------------------------------------------------------- Zoko

const ZOKO_CONFIG_KEY = Buffer.from("otaku-embed-v1");

/** Decode `<script>window.__P = "..."</script>` XOR/base64 config. */
function decodeZokoConfig(html) {
  const match = String(html || "").match(/window\.__P\s*=\s*["']([^"']+)["']/);
  if (!match) return null;
  try {
    const raw = Buffer.from(match[1], "base64");
    const out = Buffer.alloc(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw[i] ^ ZOKO_CONFIG_KEY[i % ZOKO_CONFIG_KEY.length];
    return JSON.parse(out.toString("utf8"));
  } catch (_) {
    return null;
  }
}

/** Map Zoko `languages[]` entries to normalized dub entries. */
function parseZokoLanguages(languages) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(languages) ? languages : []) {
    if (!item || typeof item !== "object") continue;
    const key = String(item.key || "").toLowerCase();
    if (key === "sub" || key === "japanese") continue;
    let lang = "";
    if (key.startsWith("dub-")) lang = normLang(key.slice(4));
    if (!lang || lang === "dub") lang = normLang(item.label || item.audio || "");
    if (!lang || lang === "japanese" || lang === "sub") continue;
    if (seen.has(lang)) continue;
    seen.add(lang);
    out.push({
      key: lang,
      label: item.label || langLabel(lang),
      href: item.href ? String(item.href) : null,
      audio: item.audio || null,
      iso: iso2(lang),
    });
  }
  return out;
}

function parseHlsAttributes(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m;
  while ((m = re.exec(String(line)))) {
    out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  }
  return out;
}

/** Audio renditions from an HLS master playlist. */
function parseHlsAudioRenditions(m3u8) {
  const out = [];
  const seen = new Set();
  for (const line of String(m3u8 || "").split(/\r?\n/)) {
    if (!/^#EXT-X-MEDIA:/i.test(line) || !/TYPE=AUDIO/i.test(line)) continue;
    const attrs = parseHlsAttributes(line);
    const raw = attrs.LANGUAGE || attrs.NAME || "";
    const lang = normLang(raw);
    if (!lang || lang === "multi" || seen.has(lang)) continue;
    seen.add(lang);
    out.push({
      lang,
      language: attrs.LANGUAGE || null,
      name: attrs.NAME || langLabel(lang),
      uri: attrs.URI || null,
    });
  }
  return out;
}

// -------------------------------------------------------- AnimeSalt / Ravok

const ANIMESALT_BASE = "https://animesalt.pw";

function absoluteUrl(href, base = ANIMESALT_BASE) {
  if (!href) return "";
  try {
    return new URL(href, base).href;
  } catch (_) {
    return "";
  }
}

function parseAnimesaltSearch(html) {
  const $ = cheerio().load(String(html || ""));
  const out = [];
  const seen = new Set();
  $("article").each((_, el) => {
    const $el = $(el);
    const link =
      $el.find('a[href*="/series/"]').first().attr("href") ||
      $el.find("a.lnk-blk").first().attr("href") ||
      "";
    if (!link || !link.includes("/series/")) return;
    const url = absoluteUrl(link).split("#")[0];
    if (!url || seen.has(url)) return;
    seen.add(url);
    const title = squash($el.find(".entry-title").first().text()) || squash($el.find("img").first().attr("alt")) || "";
    const image =
      $el.find("img").first().attr("data-src") ||
      $el.find("img").first().attr("src") ||
      "";
    const slug = (url.match(/\/series\/([^/]+)\/?$/) || [])[1] || "";
    out.push({ url, slug, title, image: absoluteUrl(image, ANIMESALT_BASE) });
  });
  return out;
}

function parseAnimesaltSeries(html) {
  const $ = cheerio().load(String(html || ""));
  let postId = "";
  const seasons = [];
  const seen = new Set();
  $(".season-btn").each((_, el) => {
    const $el = $(el);
    const pid = String($el.attr("data-post") || "").trim();
    if (pid && !postId) postId = pid;
    const season = Number($el.attr("data-season"));
    if (!Number.isInteger(season) || season <= 0 || seen.has(season)) return;
    const label = squash($el.text());
    const range = label.match(/(\d+)\s*[-–]\s*(\d+)/);
    const countMatch = label.match(/\((\d+)\)/);
    let start = range ? Number(range[1]) : 1;
    let end = range ? Number(range[2]) : null;
    if (end == null && countMatch) end = start + Number(countMatch[1]) - 1;
    if (end == null) end = start;
    if (end < start) [start, end] = [end, start];
    seen.add(season);
    seasons.push({ season, start, end, count: end - start + 1, label });
  });
  if (!postId) {
    const bodyClass = $("body").attr("class") || "";
    postId = (bodyClass.match(/\bpostid-(\d+)\b/) || [])[1] || "";
  }
  seasons.sort((a, b) => a.season - b.season);
  return { postId, seasons };
}

function parseAnimesaltSeasonEpisodes(html) {
  const $ = cheerio().load(String(html || ""));
  const out = [];
  const seen = new Set();
  const re = /\/episode\/([^/?#]+)-(\d+)x(\d+)\/?/i;
  $("article").each((_, el) => {
    const $el = $(el);
    const href = $el.find('a[href*="/episode/"]').first().attr("href") || $el.find("a.lnk-blk").first().attr("href") || "";
    const m = String(href).match(re);
    const numText = squash($el.find(".num-epi").first().text());
    let number = m ? Number(m[3]) : Number(numText);
    if (!Number.isInteger(number) || number <= 0) return;
    const url = absoluteUrl(href).split("#")[0];
    if (!url || seen.has(url)) return;
    seen.add(url);
    const seasonInUrl = m ? Number(m[2]) : null;
    // Prefer the absolute episode label when the season uses global numbering.
    if (Number.isInteger(Number(numText)) && Number(numText) > 0) number = Number(numText);
    out.push({
      number,
      seasonInUrl,
      title: squash($el.find(".entry-title").first().text()) || null,
      url,
      thumbnail:
        absoluteUrl($el.find("img").first().attr("data-src") || $el.find("img").first().attr("src") || "", ANIMESALT_BASE) || null,
    });
  });
  return out;
}

function parseAnimesaltEpisode(html) {
  const $ = cheerio().load(String(html || ""));
  const iframes = [];
  $("iframe").each((_, el) => {
    const $el = $(el);
    const src =
      $el.attr("src") ||
      $el.attr("data-src") ||
      $el.attr("data-lazy-src") ||
      "";
    if (src) iframes.push(src);
  });
  let ravokHash = null;
  for (const src of iframes) {
    const m = src.match(/ravok\.buzz\/(?:video|embed)\/([a-zA-Z0-9]+)/);
    if (m) {
      ravokHash = m[1];
      break;
    }
  }
  let abyssData = null;
  const abyssIframe = iframes.find((src) => /player\.php\?data=/.test(src));
  if (abyssIframe) {
    try {
      const u = new URL(abyssIframe, ANIMESALT_BASE);
      abyssData = decodeURIComponent(u.searchParams.get("data") || "");
    } catch (_) {
      abyssData = null;
    }
  }
  return { iframes, ravokHash, abyssData };
}

// ------------------------------------------------------ Hentaimama (adult)

const HENTAIMAMA_BASE = "https://hentaimama.io";

function parseHentaimamaSearch(html) {
  const $ = cheerio().load(String(html || ""));
  const out = [];
  const seen = new Set();
  $("article.series-card, .dt-series-cards .sc-poster").each((_, el) => {
    const $el = $(el);
    const $root = $el.is("article") ? $el : $el.closest("article");
    const $link = $el.is("a") ? $el : $el.find('a.sc-poster, a[href*="/tvshows/"], a[href*="/movies/"]').first();
    const href = $link.attr("href") || "";
    if (!href || seen.has(href)) return;
    seen.add(href);
    const url = absoluteUrl(href, HENTAIMAMA_BASE).split("#")[0];
    if (!url) return;
    const title =
      squash($root.find(".sc-title a").first().text()) ||
      squash($root.find(".sc-title").first().text()) ||
      squash($link.attr("title")) ||
      squash($link.find("img").first().attr("alt")) ||
      "";
    const image =
      $root.find("img").first().attr("src") ||
      $root.find("img").first().attr("data-src") ||
      "";
    const slug = (url.match(/\/(?:tvshows|movies)\/([^/]+)\/?$/) || [])[1] || "";
    if (title || slug) out.push({ url, slug, title, image: absoluteUrl(image, HENTAIMAMA_BASE) });
  });
  return out;
}

function parseHentaimamaEpisodes(html) {
  const $ = cheerio().load(String(html || ""));
  const out = [];
  const seen = new Set();
  $('a[href*="/episodes/"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const m = href.match(/\/episodes\/([^/?#]+?)(?:-(\d+))?\/?(?:[?#].*)?$/i);
    if (!m) return;
    const epMatch = m[1].match(/-episode-(\d+)$/i) || m[1].match(/-(\d+)$/i);
    const number = Number(m[2] || (epMatch && epMatch[1]));
    if (!Number.isInteger(number) || number <= 0) return;
    const url = absoluteUrl(href, HENTAIMAMA_BASE).split("#")[0];
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ number, url, title: squash($(el).attr("title") || $(el).text()) || null });
  });
  out.sort((a, b) => a.number - b.number);
  return out;
}

function parseHentaimamaEpisode(html) {
  const text = String(html || "");
  const $ = cheerio().load(text);
  let postId = String($("#dt-dl-modal").attr("data-post") || "").trim();
  if (!postId) {
    const bodyClass = $("body").attr("class") || "";
    postId = (bodyClass.match(/\bpostid-(\d+)\b/) || [])[1] || "";
  }
  if (!postId) {
    const attr = text.match(/\bdata-post-id="(\d+)"/);
    postId = attr ? attr[1] : "";
  }
  const optionIds = [];
  $(".playex .play-box-shortcode, .playex [id^='option-']").each((_, el) => {
    const id = String($(el).attr("id") || "");
    const m = id.match(/^option-(\d+)$/);
    if (m) optionIds.push(Number(m[1]));
  });
  return { postId, optionIds: [...new Set(optionIds)].filter((n) => n > 0) };
}

function parseHentaimamaEmbed(html) {
  const text = String(html || "");
  const sources = [];
  const re = /\{"file":"((?:[^"\\]|\\.)*)"(?:,"type":"([^"]+)")?\}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    let file = m[1];
    try {
      file = JSON.parse(`"${file}"`);
    } catch (_) {
      file = file.replace(/\\\//g, "/");
    }
    if (!/^https?:\/\//i.test(file)) continue;
    const type = (m[2] || "").toLowerCase();
    if (!sources.some((s) => s.url === file)) sources.push({ url: file, type });
  }
  if (!sources.length) {
    const direct = text.match(/"file":"(https?:[^"]+\.(?:m3u8|mp4)[^"]*)"/i);
    if (direct) {
      const file = direct[1].replace(/\\\//g, "/").replace(/\\u0026/gi, "&");
      if (/^https?:\/\//i.test(file)) sources.push({ url: file, type: file.includes(".m3u8") ? "hls" : "mp4" });
    }
  }
  return { sources };
}

// ------------------------------------------------------ subtitles/timings

function mapSubtitles(list, fallbackLang) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    if (!s) continue;
    const url = typeof s === "string" ? s : s.url || s.file || s.src || "";
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const rawLang = typeof s === "object" ? s.lang || s.language || s.label || "" : "";
    const rawLabel = String(
      (typeof s === "object" && (s.label || s.name || s.lang)) || fallbackLang || "Subtitle"
    );
    const label = rawLabel.replace(/\s+/g, " ").trim();
    const lang = (normLang(rawLang) || String(rawLang) || "").toLowerCase();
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
  out.sort((a, b) => {
    const ae = /^english/i.test(a.label) || a.lang === "english" || a.lang === "en" ? 0 : 1;
    const be = /^english/i.test(b.label) || b.lang === "english" || b.lang === "en" ? 0 : 1;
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

module.exports = {
  GENRES,
  HENTAI_GENRE,
  ADULT_GENRE_NAME,
  LANG_ALIASES,
  LANG_LABELS,
  LANG_ORDER,
  normLang,
  langLabel,
  iso2,
  squash,
  decodeEntities,
  cleanDescription,
  normalizeSearchText,
  titleBase,
  canonicalId,
  isFallbackId,
  anilistIdFromFallback,
  FALLBACK_ID_OFFSET,
  friendlyStatus,
  mediaTitle,
  mediaCard,
  normalizeAnime,
  heroFromMedia,
  top10FromMedia,
  decodeZokoConfig,
  parseZokoLanguages,
  parseHlsAttributes,
  parseHlsAudioRenditions,
  ANIMESALT_BASE,
  absoluteUrl,
  parseAnimesaltSearch,
  parseAnimesaltSeries,
  parseAnimesaltSeasonEpisodes,
  parseAnimesaltEpisode,
  HENTAIMAMA_BASE,
  parseHentaimamaSearch,
  parseHentaimamaEpisodes,
  parseHentaimamaEpisode,
  parseHentaimamaEmbed,
  mapSubtitles,
  mapTiming,
};
