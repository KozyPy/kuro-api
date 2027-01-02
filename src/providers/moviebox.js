/**
 * MovieBox provider (reverse-engineered mobile BFF).
 *
 * The public web play API often returns a 23-second "update your app" MP4 for
 * guests. This provider therefore combines the signed mobile API metadata with
 * the UGC download path, resource catalogue, signed DASH/HLS cookies and the
 * external source URLs exposed by MovieBox. Short placeholder clips are filtered
 * before they reach the Android player.
 */

const crypto = require("crypto");
const { request, httpJson, httpText, cached, cacheDel, cacheSet, UpstreamError } = require("../upstream");
const { normLang, langLabel, LANG_ORDER } = require("../parsers");

const DEFAULT_MB_API_BASES = [
  "https://api.inmoviebox.com",
  "https://api6.aoneroom.com",
  "https://apig.inmoviebox.com",
  "https://apii.inmoviebox.com",
];
const MB_API_BASES = (process.env.MB_API_BASES
  ? process.env.MB_API_BASES.split(",").map((h) => h.trim()).filter(Boolean)
  : DEFAULT_MB_API_BASES);
let MB_API_BASE = process.env.MB_API_BASE || MB_API_BASES[0];
const MB_BFF = "/wefeed-mobile-bff";
const MB_SEARCH_PATH = `${MB_BFF}/subject-api/search/v2`;
const MB_LIST_PATH = `${MB_BFF}/subject-api/list`;
const MB_GET_PATH = `${MB_BFF}/subject-api/get`;
const MB_SEASON_PATH = `${MB_BFF}/subject-api/season-info`;
const MB_RESOURCE_PATH = `${MB_BFF}/subject-api/resource`;
const MB_RESOURCE_V2_PATH = `${MB_BFF}/subject-api/resource/v2`;
const MB_PLAY_INFO_PATH = `${MB_BFF}/subject-api/play-info/v2`;
const MB_RESOURCE_POSITION_PATH = `${MB_BFF}/subject-api/resource-position/v2`;
const MB_EXT_CAPTIONS_PATH = `${MB_BFF}/subject-api/get-ext-captions`;
const MB_STREAM_CAPTIONS_PATH = `${MB_BFF}/subject-api/get-stream-captions`;
const MB_UGC_FIRST_PATH = `${MB_BFF}/ugc/video/first-by-subject`;
const MB_UGC_DOWNLOAD_PATH = `${MB_BFF}/ugc/video/download`;
const MB_UGC_COLLECTION_PATH = `${MB_BFF}/ugc/collection/download-list`;

// ----- H5 web API (reachable from cloud hosts where the mobile pool is
// region-blocked). Catalog, detail, captions and the unlocked web play lane.
const H5_API_ORIGIN = "https://h5-api.aoneroom.com";
const H5_API = `${H5_API_ORIGIN}/wefeed-h5api-bff`;
const H5_POST_LIST_URL = "https://h5.aoneroom.com/wefeed-h5-bff/web/post/list/subject";
const H5_SITE = "https://moviebox01.com";
const H5_REFERER_SITE = "https://moviebox.ph";
const H5_UA =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
const H5_TOKEN_URL = `${H5_API}/app/get-latest-app-pkgs?app_name=moviebox`;
const NBSP = "\u00a0";

// Public MovieBox app signing key found in the APK. It is not a Kuro secret.
const MB_SECRET_OUTER_B64 =
  "NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw==";
const MB_SECRET = Buffer.from(
  Buffer.from(MB_SECRET_OUTER_B64, "base64").toString("utf8"),
  "base64"
);

const MB_UA =
  "com.community.oneroom/50020126 (Linux; U; Android 14; en_US; Pixel 7; Build/UP1A.231005.007; Cronet/135.0.7012.3)";

const device = {
  deviceId: crypto.randomBytes(16).toString("hex"),
  gaid: crypto.randomUUID(),
};

function md5(buffer) {
  return crypto.createHash("md5").update(buffer).digest("hex");
}

function canonicalString(method, url, body, timestamp) {
  const parsed = new URL(url);
  const query = [...parsed.searchParams.entries()]
    .map(([key, value]) => [key, value])
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const bodyBuffer = body ? Buffer.from(body) : Buffer.alloc(0);
  const canonicalPath =
    parsed.pathname + (query ? `?${query}` : "");
  return [
    method.toUpperCase(),
    "application/json",
    "application/json",
    bodyBuffer.length ? String(bodyBuffer.length) : "",
    String(timestamp),
    bodyBuffer.length ? md5(bodyBuffer) : "",
    canonicalPath,
  ].join("\n");
}

function signedHeaders(method, url, body, token) {
  const timestamp = Date.now();
  const canonical = canonicalString(method, url, body, timestamp);
  const signature = crypto
    .createHmac("md5", MB_SECRET)
    .update(canonical)
    .digest("base64");
  const clientInfo = {
    package_name: "com.community.oneroom",
    version_name: "4.0.02",
    version_code: 50020126,
    os: "android",
    os_version: "14",
    install_ch: "ps",
    device_id: device.deviceId,
    install_store: "ps",
    gaid: device.gaid,
    brand: "Google",
    model: "Pixel 7",
    system_language: "en",
    net: "NETWORK_WIFI",
    region: "US",
    timezone: "Asia/Kolkata",
    sp_code: "40401",
    "X-Play-Mode": "2",
  };
  const headers = {
    "User-Agent": MB_UA,
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Client-Token": `${timestamp},${md5(Buffer.from(String(timestamp).split("").reverse().join("")))}`,
    "X-Tr-Signature": `${timestamp}|2|${signature}`,
    "X-Client-Info": JSON.stringify(clientInfo),
    "X-Client-Status": "0",
    "X-Play-Mode": "2",
    Referer: `${new URL(url).origin}/`,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchGuestToken(base = MB_API_BASE) {
  const url = `${base}${MB_BFF}/user-api/visitor-login`;
  const body = JSON.stringify({});
  return httpJson(url, {
    method: "POST",
    headers: signedHeaders("POST", url, body, null),
    body,
    timeout: 12000,
    retries: 1,
  }).then((json) => {
    const token = json && json.data && json.data.token;
    if (!token) throw new UpstreamError("MovieBox visitor login returned no token", 502);
    return token;
  });
}

let activeBase = null;

async function ensureApiBase() {
  if (activeBase) return activeBase;
  if (process.env.MB_API_BASE) {
    activeBase = MB_API_BASE;
    return activeBase;
  }
  for (const base of MB_API_BASES) {
    try {
      await fetchGuestToken(base);
      activeBase = base;
      MB_API_BASE = base;
      return activeBase;
    } catch (_) {
      // Try the next known MovieBox host.
    }
  }
  activeBase = MB_API_BASE;
  return activeBase;
}

async function getToken() {
  await ensureApiBase();
  return cached("moviebox:guest-token", 24 * 60 * 60 * 1000, async () => fetchGuestToken(activeBase));
}

async function mbRequest(path, method = "GET", bodyObject = null, retryAuth = true) {
  const token = await getToken();
  const url = `${MB_API_BASE}${path}`;
  const body = bodyObject == null ? null : JSON.stringify(bodyObject);
  let json;
  try {
    json = await httpJson(url, {
      method,
      headers: signedHeaders(method, url, body, token),
      body: body || undefined,
      timeout: 13000,
      retries: 1,
    });
  } catch (err) {
    if (retryAuth && err && (err.status === 401 || err.status === 441)) {
      // The cached guest token can expire; force one fresh login and retry.
      cacheDel("moviebox:guest-token");
      const fresh = await fetchGuestToken((await ensureApiBase()));
      cacheSet("moviebox:guest-token", fresh, 24 * 60 * 60 * 1000);
      return mbRequest(path, method, bodyObject, false);
    }
    throw err;
  }
  const code = json && json.code;
  if (code != null && Number(code) !== 0 && Number(code) !== 200) {
    throw new UpstreamError(`MovieBox API ${code}: ${json.message || "request failed"}`, 502);
  }
  return json;
}

// --------------------------------------------------------------- H5 web API

function h5BaseHeaders(extra = {}) {
  return {
    "User-Agent": H5_UA,
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Client-Info": '{"timezone":"Asia/Kolkata"}',
    "X-Request-Lang": "en",
    Referer: `${H5_REFERER_SITE}/`,
    Origin: H5_REFERER_SITE,
    ...extra,
  };
}

async function getH5Token() {
  return cached("moviebox:h5-token", 12 * 60 * 60 * 1000, async () => {
    const res = await request(H5_TOKEN_URL, {
      headers: { "User-Agent": H5_UA, Accept: "application/json", Referer: `${H5_REFERER_SITE}/` },
      timeout: 12000,
      retries: 1,
    });
    const raw = res.headers.get("x-user");
    let token = "";
    try {
      token = (JSON.parse(raw || "{}") || {}).token || "";
    } catch (_) {
      token = "";
    }
    if (!token) {
      try {
        const body = await res.json();
        token = (body && body.data && body.data.token) || "";
      } catch (_) {
        token = "";
      }
    }
    if (!token) throw new UpstreamError("MovieBox web token missing", 502);
    return token;
  });
}

async function h5Request(path, method = "GET", bodyObject = null, retryAuth = true) {
  const token = await getH5Token();
  const url = /^https?:\/\//i.test(path) ? path : `${H5_API}${path}`;
  const body = bodyObject == null ? null : JSON.stringify(bodyObject);
  let json;
  try {
    json = await httpJson(url, {
      method,
      headers: h5BaseHeaders({ Authorization: `Bearer ${token}` }),
      body: body || undefined,
      timeout: 13000,
      retries: 1,
    });
  } catch (err) {
    if (retryAuth && err && (err.status === 401 || err.status === 403)) {
      cacheDel("moviebox:h5-token");
      return h5Request(path, method, bodyObject, false);
    }
    throw err;
  }
  const code = json && json.code;
  if (code != null && Number(code) !== 0 && Number(code) !== 200) {
    throw new UpstreamError(`MovieBox web API ${code}: ${json.message || "request failed"}`, 502);
  }
  return json;
}

function rememberDetailPath(subjectId, detailPath) {
  const sid = String(subjectId || "");
  const dp = String(detailPath || "").trim();
  if (!isMovieboxId(sid) || !dp) return;
  cacheSet(`moviebox:dp:${sid}`, dp, 12 * 60 * 60 * 1000);
}

function h5DetailPath(subjectId) {
  const sid = String(subjectId || "");
  if (!isMovieboxId(sid)) return Promise.resolve(null);
  return cached(
    `moviebox:dp:${sid}`,
    12 * 60 * 60 * 1000,
    async () => {
      try {
        const json = await httpJson(`${H5_POST_LIST_URL}?id=${encodeURIComponent(sid)}`, {
          headers: { "User-Agent": H5_UA, Accept: "application/json", Referer: `${H5_SITE}/` },
          timeout: 10000,
          retries: 1,
        });
        const items = (json && json.data && json.data.items) || [];
        for (const item of items) {
          const subject = item && item.subject;
          if (subject && subject.detailPath) return String(subject.detailPath);
          if (item && item.detailPath) return String(item.detailPath);
        }
      } catch (_) {
        // The web post-list mirror is best-effort; callers still have cached
        // detail paths from search/list responses.
      }
      return null;
    },
    { cacheNull: true }
  );
}

function h5PlayHeaders(detailPath) {
  return {
    Accept: "application/json",
    Referer: `${H5_SITE}/detail/${detailPath}`,
    Origin: H5_SITE,
    "User-Agent": H5_UA,
    // The web player sends these fetch headers with a trailing non-breaking
    // space. Without the exact shape the endpoint answers a 23-second
    // "update your app" placeholder clip instead of the real movie files.
    "x-fetc-url": `h5sec${NBSP}`,
    "x-fetch-thief": `everyday${NBSP}`,
    "x-fetch-thief1": `everyday1${NBSP}`,
    "X-Vip-Restrict": "0",
  };
}

async function h5PlayStreams(subjectId, detailPath, season = 0, episode = 0) {
  const params = new URLSearchParams({
    seep: "all",
    subjectId: String(subjectId),
    detailPath: String(detailPath),
    streamSignType: "1",
  });
  if (season > 0 || episode > 0) {
    params.set("se", String(season));
    params.set("ep", String(episode));
  }
  const json = await httpJson(`${H5_API}/subject/play?${params.toString()}`, {
    headers: h5PlayHeaders(detailPath),
    timeout: 15000,
    retries: 1,
  });
  const data = (json && json.data) || {};
  return Array.isArray(data.streams) ? data.streams : [];
}

/**
 * True only when a stream row looks like the real title and not a trailer,
 * teaser or the 23-second ad/upgrade placeholder (usually ~0.8 MB on
 * macdn.../other/). Expected duration comes from the subject metadata.
 */
function isVerifiedMovieStream(stream, expectedDurationSec = 0) {
  const url = String((stream && stream.url) || "");
  if (!url || isDecoyUrl(url)) return false;
  if (stream && stream.vipLocked) return false;
  const duration = Number(stream && stream.duration) || 0;
  const size = Number(stream && stream.size) || 0;
  const expected = Number(expectedDurationSec) || 0;
  if (expected >= 300) {
    if (duration > 0 && duration < Math.max(240, expected * 0.5)) return false;
    // Reject implausibly small files for a feature-length runtime (< ~64 kbps).
    if (size > 0 && size < Math.max(5 * 1024 * 1024, expected * 8 * 1024)) return false;
  } else {
    // Unknown runtime (e.g. series episode metadata missing): reject short
    // teaser/trailer clips that are far shorter than even a TV episode.
    if (duration > 0 && duration < 180) return false;
    if (size > 0 && size < 4 * 1024 * 1024) return false;
  }
  return true;
}

async function h5Captions(subjectId, detailPath, stream) {
  const streamId = stream && (stream.id || stream.streamId);
  if (!streamId) return [];
  try {
    const params = new URLSearchParams({
      format: String((stream && stream.format) || "MP4"),
      id: String(streamId),
      subjectId: String(subjectId),
      detailPath: String(detailPath),
    });
    const json = await h5Request(`/subject/caption?${params.toString()}`);
    const captions = (json && json.data && json.data.captions) || [];
    const seen = new Set();
    return captions
      .filter((c) => c && c.url && !seen.has(c.url) && (seen.add(c.url), true))
      .map((c) => {
        const key = normLang(c.lan || c.language || c.lanName) || "en";
        return {
          label: c.lanName || langLabel(key) || "Subtitle",
          lang: key,
          url: String(c.url),
          default: false,
        };
      })
      .slice(0, 12);
  } catch (_) {
    return [];
  }
}

async function h5HomeOps() {
  return cached("moviebox:h5-home", 10 * 60 * 1000, async () => {
    const json = await h5Request("/home?host=moviebox.ph");
    return (json && json.data && json.data.operatingList) || [];
  });
}

function h5ItemCard(item) {
  if (!item) return null;
  const id = String(item.subjectId || item.id || "");
  if (!isMovieboxId(id)) return null;
  const st = Number(item.subjectType);
  if (![1, 2, 7].includes(st)) return null;
  const title = String(item.title || item.postTitle || item.name || "").trim();
  if (!title) return null;
  rememberDetailPath(id, item.detailPath);
  const type = st === 1 ? "MOVIE" : "TV";
  const update = item.updateInfo || {};
  let episodes = type === "MOVIE" ? 1 : null;
  if (type === "TV") {
    const maxEp = Number(update.maxEp || item.maxEp || 0);
    if (maxEp > 0) episodes = maxEp;
  }
  const cleanTitle =
    title.replace(/\s*\[(?:CAM|HD|HDCAM|4K|1080p|720p|480p|WEB-DL|WEBRip)\]\s*$/i, "").trim() || title;
  return {
    id,
    title: cleanTitle,
    image: (item.cover && item.cover.url) || (item.stills && item.stills.url) || item.image || "",
    type,
    year: yearFrom(item.releaseDate),
    episodes,
    score: scoreFrom(item.imdbRatingValue),
    audio: ["sub", "dub"],
    provider: "moviebox",
  };
}

const H5_MOVIE_ROW_ORDER = ["🔥Trending Now", "🔥Cinema", "Bollywood", "South Indian", "Hollywood", "🆓Free Now!"];
const H5_SERIES_ROW_ORDER = ["Indian Drama", "Original K-Dramas", "Original C-Dramas", "Original Western TV", "Top Anime", "🔥Trending Now"];

async function h5HomeCards(subjectType) {
  const wantTv = Number(subjectType) === 2;
  const ops = await h5HomeOps();
  const order = wantTv ? H5_SERIES_ROW_ORDER : H5_MOVIE_ROW_ORDER;
  const rankOf = (title) => {
    const t = String(title || "").toLowerCase();
    const i = order.findIndex((x) => t.includes(x.toLowerCase()));
    return i < 0 ? 50 : i;
  };
  const rows = ops
    .filter((op) => op && ["SUBJECTS_MOVIE", "BANNER", "APPOINTMENT_LIST"].includes(op.type))
    .map((op, idx) => {
      const raw = [];
      if (op.type === "BANNER") {
        for (const it of (op.banner && op.banner.items) || []) {
          if (!it) continue;
          raw.push(
            it.subject
              ? {
                  ...it.subject,
                  title: it.subject.title || it.title,
                  detailPath: it.subject.detailPath || it.detailPath,
                }
              : it
          );
        }
      }
      for (const it of op.subjects || op.items || []) raw.push(it);
      return { rank: rankOf(op.title), idx, raw };
    })
    .filter((r) => r.raw.length)
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  const seen = new Set();
  const cards = [];
  for (const row of rows) {
    for (const it of row.raw) {
      const card = h5ItemCard(it);
      if (!card || card.type !== (wantTv ? "TV" : "MOVIE")) continue;
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
  }
  return cards;
}

async function h5Search(query, perPage) {
  const json = await h5Request("/subject/search", "POST", {
    keyword: query,
    page: 1,
    perPage: Math.max(12, perPage),
    subjectType: 0,
  });
  const data = (json && json.data) || {};
  const raw = data.items || data.list || data.results || [];
  const list = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (entry && Array.isArray(entry.subjects)) list.push(...entry.subjects);
    else if (entry) list.push(entry);
  }
  const seen = new Set();
  return list
    .map(h5ItemCard)
    .filter((card) => {
      if (!card || seen.has(card.id)) return false;
      seen.add(card.id);
      return true;
    })
    .slice(0, perPage);
}

function isMovieboxId(id) {
  return /^\d{15,20}$/.test(String(id || ""));
}

function yearFrom(date) {
  const match = String(date || "").match(/(\d{4})/);
  return match ? Number(match[1]) : null;
}

function scoreFrom(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
}

function movieboxType(subjectType) {
  const n = Number(subjectType);
  if (n === 2 || n === 7) return "TV";
  return "MOVIE";
}

function movieboxCard(subject) {
  if (!subject || !subject.subjectId) return null;
  const id = String(subject.subjectId);
  if (!isMovieboxId(id)) return null;
  const title = subject.title || subject.postTitle || "";
  if (!title) return null;
  const type = movieboxType(subject.subjectType);
  const update = subject.updateInfo || {};
  let episodes = null;
  if (type === "MOVIE") episodes = 1;
  else if (update.maxEp) episodes = Number(update.maxEp) || null;
  return {
    id,
    title: String(title).replace(/\s*\[.*?\]\s*$/, "").trim() || String(title),
    image:
      (subject.cover && subject.cover.url) ||
      (subject.stills && subject.stills.url) ||
      "",
    type,
    year: yearFrom(subject.releaseDate),
    episodes,
    score: scoreFrom(subject.imdbRatingValue),
    audio: ["sub", "dub"],
    provider: "moviebox",
  };
}

async function listMovies(page = 1, perPage = 14, subjectType = 1, sort = "RECOMMEND") {
  const result = await listMoviePage(page, perPage, subjectType, sort);
  return result.items;
}

async function listMobilePage(page = 1, perPage = 14, subjectType = 1, sort = "RECOMMEND") {
  const json = await mbRequest(MB_LIST_PATH, "POST", {
    page,
    perPage,
    subjectType,
    sort,
  });
  const data = (json && json.data) || {};
  const raw = data.items || data.list || [];
  const items = raw.map(movieboxCard).filter(Boolean);
  const pager = data.pager || {};
  const hasNext = Boolean(pager.hasMore);
  const maxPage = hasNext ? page + 1 : page;
  return { items, page, hasNext, maxPage, total: Number(pager.totalCount) || items.length };
}

async function listMoviePage(page = 1, perPage = 14, subjectType = 1, sort = "RECOMMEND") {
  const safePage = Math.max(1, Number(page) || 1);
  const per = Math.max(1, Math.min(50, Number(perPage) || 14));
  try {
    const all = await h5HomeCards(subjectType);
    if (all.length) {
      const start = (safePage - 1) * per;
      const items = all.slice(start, start + per);
      const hasNext = start + items.length < all.length;
      return {
        items,
        page: safePage,
        hasNext,
        maxPage: hasNext ? safePage + 1 : safePage,
        total: all.length,
      };
    }
  } catch (_) {
    // Fall through to the signed mobile API.
  }
  return listMobilePage(safePage, per, subjectType, sort);
}

async function searchMobileMoviebox(text, perPage) {
  const json = await mbRequest(MB_SEARCH_PATH, "POST", {
    keyword: text,
    page: 1,
    perPage,
    subjectType: 0,
  });
  const data = (json && json.data) || {};
  let raw = data.items || data.list || [];
  if (!raw.length && Array.isArray(data.results) && data.results[0]) {
    raw = data.results[0].subjects || [];
  }
  const seen = new Set();
  return raw
    .map(movieboxCard)
    .filter((card) => {
      if (!card || seen.has(card.id)) return false;
      seen.add(card.id);
      return true;
    })
    .slice(0, perPage);
}

async function searchMoviebox(query, perPage = 12) {
  const text = String(query || "").trim().slice(0, 80);
  if (!text) return [];
  return cached(`moviebox:search:${text.toLowerCase()}:${perPage}`, 10 * 60 * 1000, async () => {
    try {
      const results = await h5Search(text, perPage);
      if (results.length) return results;
    } catch (_) {
      // Mobile fallback below.
    }
    return searchMobileMoviebox(text, perPage).catch(() => []);
  });
}

async function getSubject(id) {
  return cached(`moviebox:subject:${id}`, 30 * 60 * 1000, async () => {
    const json = await mbRequest(`${MB_GET_PATH}?subjectId=${encodeURIComponent(id)}`);
    const subject = (json && json.data) || null;
    if (!subject || !subject.subjectId) return null;
    return subject;
  });
}

async function getSeasons(id) {
  return cached(`moviebox:seasons:${id}`, 30 * 60 * 1000, async () => {
    try {
      const json = await mbRequest(`${MB_SEASON_PATH}?subjectId=${encodeURIComponent(id)}`);
      const seasons = (json && json.data && json.data.seasons) || [];
      return seasons
        .map((s) => ({
          season: Number(s.se) || 1,
          episodes: Math.max(1, Number(s.maxEp) || 1),
        }))
        .slice(0, 100);
    } catch (_) {
      return [];
    }
  });
}

function episodePlan(subject, seasons) {
  const type = movieboxType(subject.subjectType);
  if (type === "MOVIE") {
    return { type, seasons: [{ season: 0, episodes: 1 }], total: 1 };
  }
  const clean = (seasons && seasons.length
    ? seasons
    : [{ season: 1, episodes: Math.max(1, Number(subject.season) || 10) }]
  ).map((s, i) => ({
    season: Number(s.season) || i + 1,
    episodes: Math.max(1, Number(s.episodes) || 10),
  }));
  const total = clean.reduce((sum, s) => sum + s.episodes, 0);
  return { type, seasons: clean, total: Math.min(total, 5000) };
}

function mapEpisode(plan, ep) {
  if (plan.type === "MOVIE") return { season: 0, episode: 0 };
  let remaining = Math.max(1, Number(ep) || 1);
  for (const season of plan.seasons) {
    if (remaining <= season.episodes) {
      return { season: season.season, episode: remaining };
    }
    remaining -= season.episodes;
  }
  const last = plan.seasons[plan.seasons.length - 1];
  return { season: last.season, episode: last.episodes };
}

function formatDurationText(seconds) {
  const s = Number(seconds) || 0;
  if (s <= 0) return null;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m} min`;
}

function detailFromSubject({ subject, stars, resource, detailPath }) {
  const card = movieboxCard(subject) || h5ItemCard(subject) || {};
  const sid = String(subject.subjectId || card.id || "");
  const rawSeasons = Array.isArray(resource && resource.seasons) ? resource.seasons : [];
  const seasons = rawSeasons
    .map((s) => ({
      season: Number(s.se) || 1,
      episodes: Math.max(1, Number(s.maxEp) || 1),
    }))
    .filter((s) => s.episodes > 0);
  const plan = episodePlan(subject, seasons);
  const staff =
    Array.isArray(stars) && stars.length ? stars : Array.isArray(subject.staffList) ? subject.staffList : [];
  const characters = staff
    .filter((s) => s && s.name)
    .slice(0, 14)
    .map((s) => ({
      name: String(s.name),
      role: s.character ? String(s.character) : s.staffType === 2 ? "Director" : "Cast",
      image: s.avatarUrl || "",
      voice: null,
    }));
  const episodes = [];
  for (let n = 1; n <= plan.total; n += 1) {
    const local = mapEpisode(plan, n);
    episodes.push({
      number: n,
      title: plan.type === "MOVIE" ? "Movie" : `Episode ${n}`,
      aired: null,
      thumbnail: null,
      filler: false,
      recap: false,
      description: null,
      overview: plan.type === "MOVIE" ? null : `Season ${local.season} · Episode ${local.episode}`,
    });
  }
  const endStatus = Number(subject.updateInfo && subject.updateInfo.endStatus);
  const title = String(subject.title || card.title || subject.postTitle || "").trim();
  const durationSec = Number(subject.duration) || 0;
  return {
    id: sid,
    title,
    titleEnglish: subject.postTitle || card.title || title,
    titleRomaji: null,
    titleJapanese: null,
    synopsis: String(subject.description || "").trim(),
    poster: (subject.cover && subject.cover.url) || card.image || "",
    cover: (subject.stills && subject.stills.url) || (subject.cover && subject.cover.url) || card.image || "",
    score: card.score ?? scoreFrom(subject.imdbRatingValue),
    status: endStatus === 1 ? "Finished" : endStatus === 2 ? "Airing" : null,
    type: card.type || movieboxType(subject.subjectType),
    year: card.year ?? yearFrom(subject.releaseDate),
    season: plan.type === "TV" ? `${plan.seasons.length} season${plan.seasons.length === 1 ? "" : "s"}` : null,
    duration: formatDurationText(durationSec) || subject.duration || null,
    rating: subject.imdbRatingValue ? `IMDb ${subject.imdbRatingValue}` : null,
    totalEpisodes: plan.total,
    genres: String(subject.genre || "")
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean),
    studios: [],
    characters,
    recommendations: [],
    relations: [],
    trailer:
      subject.trailer && subject.trailer.videoAddress && subject.trailer.videoAddress.url
        ? { id: null, site: "moviebox", url: subject.trailer.videoAddress.url }
        : null,
    episodes,
    provider: "moviebox",
    _seasons: plan.seasons,
    _dubs: Array.isArray(subject.dubs) ? subject.dubs : [],
    _detailPath: detailPath || (subject && subject.detailPath) || "",
    _durationSec: durationSec || null,
  };
}

async function mobileMovieboxDetail(sid) {
  const subject = await getSubject(sid);
  if (!subject) return null;
  const seasons = await getSeasons(sid);
  return detailFromSubject({
    subject,
    stars: subject.staffList || [],
    resource: { seasons },
    detailPath: null,
  });
}

async function h5MovieboxDetail(sid) {
  const dp = await h5DetailPath(sid);
  if (!dp) return null;
  const json = await h5Request(`/detail?detailPath=${encodeURIComponent(dp)}`);
  const data = (json && json.data) || {};
  const subject = data.subject;
  if (!subject || !subject.subjectId) return null;
  rememberDetailPath(sid, subject.detailPath || dp);
  return detailFromSubject({
    subject,
    stars: data.stars || subject.staffList || [],
    resource: data.resource || {},
    detailPath: subject.detailPath || dp,
  });
}

async function getMovieboxDetail(id) {
  const sid = String(id || "");
  if (!isMovieboxId(sid)) return null;
  return cached(`moviebox:detail:${sid}`, 30 * 60 * 1000, async () => {
    try {
      const h5 = await h5MovieboxDetail(sid);
      if (h5) return h5;
    } catch (_) {
      // Fall through to the signed mobile API when it is reachable.
    }
    return mobileMovieboxDetail(sid).catch(() => null);
  });
}

function isDecoyUrl(url) {
  const value = String(url || "");
  if (!value) return true;
  try {
    const u = new URL(value);
    if (u.hostname === "macdn.aoneroom.com" && u.pathname.includes("/other/")) return true;
  } catch (_) {
    return true;
  }
  return false;
}

function decodeBase64Url(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function streamFromSignCookie(stream) {
  const cookie = String((stream && stream.signCookie) || "");
  if (!cookie) return null;
  const edge = cookie.match(/Edge-Cache-Cookie=urlprefix=([^:;\s]+)/);
  if (edge) {
    try {
      const base = decodeBase64Url(edge[1]).replace(/\/+$/, "");
      const format = String((stream && stream.format) || "").toUpperCase();
      return base + (format === "HLS" || base.includes(".m3u8") ? "/index.m3u8" : "/index.mpd");
    } catch (_) {
      // fall through to direct URL
    }
  }
  const cf = cookie.match(/CloudFront-Policy=([^;]+)/);
  if (cf) {
    try {
      const policy = JSON.parse(decodeBase64Url(cf[1]));
      const resource = policy.Statement && policy.Statement[0] && policy.Statement[0].Resource;
      if (resource) return String(resource).replace(/\*$/, "").replace(/\/+$/, "") + "/index.mpd";
    } catch (_) {
      // fall through to direct URL
    }
  }
  return null;
}

function mediaUrlFromHtml(html) {
  const text = String(html || "");
  const found = new Set();
  const re = /https?:\\?\/\\?\/[^\s"'<>]+?\.(?:mp4|m3u8|mkv|webm|mov)(?:\?[^\s"'<>\\]*)?/gi;
  let match;
  while ((match = re.exec(text)) && found.size < 12) {
    const url = match[0].replace(/\\u002F/gi, "/").replace(/\\\//g, "/");
    if (!isDecoyUrl(url)) found.add(url);
  }
  return [...found];
}

async function resolveSourcePageUrls(url, depth = 0) {
  if (!url || depth > 2) return [];
  try {
    const html = await httpText(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      timeout: 10000,
      retries: 1,
    });
    const direct = mediaUrlFromHtml(html);
    if (direct.length) return direct;
    const iframe = html.match(/<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/i);
    if (iframe && iframe[1]) {
      const absolute = new URL(iframe[1], url).href;
      return resolveSourcePageUrls(absolute, depth + 1);
    }
  } catch (_) {
    // Unreachable or non-HTML page; nothing to extract.
  }
  return [];
}

async function resolveSourcePage(url, depth = 0) {
  const urls = await resolveSourcePageUrls(url, depth);
  return urls.length ? urls[0] : null;
}

// External source pages (resource item sourceUrl / detector resourceLink)
// are collected from the resource catalogue and the subject detail.
function sourcePageCandidates(subject, resources) {
  const pages = new Set();
  for (const item of Array.isArray(resources) ? resources : []) {
    if (item && item.sourceUrl && !isDecoyUrl(item.sourceUrl)) pages.add(item.sourceUrl);
  }
  if (subject && Array.isArray(subject.resourceDetectors)) {
    for (const det of subject.resourceDetectors) {
      if (det && det.resourceLink && !isDecoyUrl(det.resourceLink)) pages.add(det.resourceLink);
      for (const r of Array.isArray(det.resolutionList) ? det.resolutionList : []) {
        if (!r) continue;
        if (r.sourceUrl && !isDecoyUrl(r.sourceUrl)) pages.add(r.sourceUrl);
        if (r.resourceLink && !isDecoyUrl(r.resourceLink)) pages.add(r.resourceLink);
      }
    }
  }
  return [...pages].slice(0, 5);
}

function pickBestResource(resources) {
  const playable = (Array.isArray(resources) ? resources : [])
    .filter((r) => r && r.url && !isDecoyUrl(r.url))
    .filter((r) => {
      const duration = Number(r.duration);
      return !Number.isFinite(duration) || duration <= 0 || duration >= 120;
    })
    .map((r) => ({
      ...r,
      resolutionValue: Number(r.resolution || r.resolutions) || 0,
      sizeValue: Number(r.size || r.sizeBytes) || 0,
    }))
    .sort((a, b) => b.resolutionValue - a.resolutionValue || b.sizeValue - a.sizeValue);
  return playable[0] || null;
}

function resourceToStream(item) {
  const url = item.url || item.resourceLink || "";
  if (!url || isDecoyUrl(url)) return null;
  const resolution = Number(item.resolution || item.resolutions) || 0;
  const kind = /\.m3u8(?:\?|$)/i.test(url) ? "hls" : "mp4";
  return {
    url,
    kind,
    detail: [
      resolution ? `${resolution}p` : null,
      item.codecName || item.codec,
      item.duration ? `${Math.round(Number(item.duration) / 60)} min` : null,
    ].filter(Boolean).join(" · ") || "MovieBox source",
    resourceId: item.resourceId || item.id || null,
    streamId: item.id || item.streamId || null,
    format: item.format || (kind === "hls" ? "HLS" : "MP4"),
  };
}

async function ugcResources(subjectId, season, episode) {
  try {
    const first = await mbRequest(`${MB_UGC_FIRST_PATH}?subjectId=${encodeURIComponent(subjectId)}`);
    const data = (first && first.data) || {};
    const ugcId = String(data.ugcVideoId || "");
    if (!ugcId || ugcId === "0") return [];
    if (season > 0 && episode > 0 && data.belongToCollection && data.belongToCollection.collectionId) {
      const collectionId = String(data.belongToCollection.collectionId);
      for (let page = 1; page <= 5; page += 1) {
        const listed = await mbRequest(
          `${MB_UGC_COLLECTION_PATH}?collectionId=${encodeURIComponent(collectionId)}&page=${page}&perPage=20`
        );
        const items = (listed && listed.data && listed.data.items) || [];
        for (const item of items) {
          const title = String(item.epTitle || "");
          const normalized = title.toUpperCase().replace(/\s+/g, "");
          if (
            normalized.includes(`S${season}EP${episode}`) ||
            normalized.includes(`S${season}EP${String(episode).padStart(2, "0")}`)
          ) {
            return item.resources || [];
          }
        }
        const pager = (listed && listed.data && listed.data.pager) || {};
        if (!pager.hasMore) break;
      }
    }
    const download = await mbRequest(`${MB_UGC_DOWNLOAD_PATH}?ugcVideoId=${encodeURIComponent(ugcId)}`);
    const items = (download && download.data && download.data.items) || [];
    return items.flatMap((item) => item.resources || []);
  } catch (_) {
    return [];
  }
}

async function resourceList(subjectId, season, episode, resolution) {
  const params = new URLSearchParams({
    subjectId: String(subjectId),
    page: "1",
    perPage: "20",
    isVip: "true",
  });
  if (resolution) params.set("resolution", String(resolution));
  let path;
  if (season > 0 || episode > 0) {
    params.set("se", String(season));
    params.set("epFrom", String(episode || 1));
    params.set("epTo", String(episode || 1));
    path = MB_RESOURCE_V2_PATH;
  } else {
    path = MB_RESOURCE_PATH;
  }
  const json = await mbRequest(`${path}?${params.toString()}`);
  const data = (json && json.data) || {};
  return data.list || data.items || [];
}

async function recoverResourcePosition(subjectId, item) {
  if (!item) return null;
  const resourceId = item.resourceId || item.id;
  if (!resourceId) return null;
  const failUrl = item.resourceLink || item.url || "";
  if (!failUrl) return null;
  const raw = String(resourceId);
  const ridCandidates = [raw];
  const stripped = raw.replace(/-/g, "");
  if (stripped !== raw) ridCandidates.push(stripped);
  try {
    const n = BigInt(raw);
    if (n < 0n) {
      const unsigned = (n + (1n << 64n)).toString();
      if (!ridCandidates.includes(unsigned)) ridCandidates.push(unsigned);
    }
  } catch (_) {
    // Not a bigint-compatible id; skip the unsigned variant.
  }
  for (const rid of ridCandidates) {
    try {
      const params = new URLSearchParams({
        subjectId: String(subjectId),
        resourceId: rid,
        failUrl,
        failCode: "404",
        resourceNum: "0",
        isVip: "true",
      });
      const json = await mbRequest(`${MB_RESOURCE_POSITION_PATH}?${params.toString()}`);
      const data = (json && json.data) || {};
      const list = data.list || [];
      const match =
        list.find((x) => String(x.resourceId || x.id || "") === String(resourceId)) || list[0];
      const stream = resourceToStream(match || {});
      if (stream) return stream;
    } catch (_) {
      // Try the next id shape.
    }
  }
  return null;
}

async function playInfoStream(subjectId, season, episode) {
  try {
    const params = new URLSearchParams({ subjectId: String(subjectId) });
    if (season > 0 || episode > 0) {
      params.set("se", String(season));
      params.set("ep", String(episode));
    }
    const json = await mbRequest(`${MB_PLAY_INFO_PATH}?${params.toString()}`);
    const data = (json && json.data) || {};
    const streams = data.streams || [];
    for (const stream of streams) {
      const signed = streamFromSignCookie(stream);
      const url = signed && !isDecoyUrl(signed) ? signed : stream.url;
      const mapped = resourceToStream({
        url,
        resolution: Array.isArray(stream.resolutions)
          ? stream.resolutions[0]
          : String(stream.resolutions || "").split(",")[0],
        codecName: stream.codecName,
        duration: stream.duration,
        format: stream.format,
        id: stream.id,
      });
      if (mapped) return { ...mapped, streamId: stream.id || mapped.streamId };
    }
  } catch (_) {
    return null;
  }
  return null;
}

async function captionsFor(subjectId, resource) {
  if (!resource) return [];
  const params = new URLSearchParams({ subjectId: String(subjectId) });
  let path = MB_EXT_CAPTIONS_PATH;
  if (resource.resourceId) params.set("resourceId", String(resource.resourceId));
  else if (resource.streamId) {
    path = MB_STREAM_CAPTIONS_PATH;
    params.set("streamId", String(resource.streamId));
  } else return [];
  try {
    const json = await mbRequest(`${path}?${params.toString()}`);
    const data = json && json.data;
    const captions = Array.isArray(data)
      ? data
      : (data && (data.extCaptions || data.captions)) || [];
    const seen = new Set();
    return captions
      .filter((c) => c && c.url && !seen.has(c.url))
      .map((c) => {
        seen.add(c.url);
        const rawLang = c.lan || c.language || c.lanName || "";
        const key = normLang(rawLang);
        return {
          label: c.lanName || langLabel(key) || "Subtitle",
          lang: key || String(rawLang).toLowerCase(),
          url: String(c.url),
          default: false,
        };
      })
      .slice(0, 12);
  } catch (_) {
    return [];
  }
}

function h5DubKey(dub) {
  if (!dub) return "";
  const code = String(dub.lanCode || "").trim().toLowerCase();
  if (code === "esla" || code === "es-la") return "spanish";
  if (code === "ptbr" || code === "pt-br") return "portuguese";
  const rawName = String(dub.lanName || "").replace(/\b(dub|audio|original)\b/gi, " ").trim();
  let key = normLang(code) || normLang(rawName) || normLang(dub.lanName);
  if (!key || key === "original") key = normLang(rawName);
  return key;
}

function pickDubEntry(dubs, audio, lang) {
  const list = (Array.isArray(dubs) ? dubs : []).filter(
    (d) => d && d.subjectId && (d.type == null || Number(d.type) === 0)
  );
  if (audio === "sub" || !lang || lang === "japanese") {
    const original = list.find((d) => d.original) || list.find((d) => h5DubKey(d) === "english");
    return original || null;
  }
  const target = normLang(lang);
  const match =
    list.find((d) => h5DubKey(d) === target) ||
    list.find(
      (d) =>
        d.lanName &&
        normLang(String(d.lanName).replace(/\b(dub|audio|original)\b/gi, " ").trim()) === target
    ) ||
    list.find((d) => d.lanName && String(d.lanName).toLowerCase().includes(target));
  return match || null;
}

function chooseDubSubject(detail, audio, lang) {
  const entry = pickDubEntry(detail && detail._dubs, audio, lang);
  if (entry && entry.subjectId) return String(entry.subjectId);
  return detail.id;
}

function movieboxLanguages(detail) {
  const dubs = Array.isArray(detail._dubs) ? detail._dubs : [];
  const byKey = new Map();
  for (const dub of dubs) {
    if (!dub) continue;
    if (dub.type != null && Number(dub.type) !== 0) continue; // subtitle-only variant
    const key = h5DubKey(dub);
    if (!key || key === "japanese" || key === "sub" || key === "multi") continue;
    if (LANG_ORDER.indexOf(key) < 0) continue;
    if (!byKey.has(key)) byKey.set(key, []);
  }
  if (!byKey.has("english")) byKey.set("english", []);
  const order = (key) => {
    const i = LANG_ORDER.indexOf(key);
    return i < 0 ? 99 : i;
  };
  return [...byKey.keys()]
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map((key) => ({ key, label: langLabel(key), servers: byKey.get(key) || [] }));
}

/** Resolve one MovieBox movie/series episode into the Kuro stream shape. */
async function resolveMovieboxStream({ id, ep, audio = "sub", lang = "japanese" }) {
  const detail = await getMovieboxDetail(id);
  if (!detail) {
    const err = new Error("Movie not found");
    err.status = 404;
    throw err;
  }
  const episode = Math.max(1, Number(ep) || 1);
  const local = mapEpisode(episodePlan(detail, detail._seasons), episode);
  const isSub = audio !== "dub";
  const entry = pickDubEntry(detail._dubs, audio, lang);
  const subjectId = entry && entry.subjectId ? String(entry.subjectId) : String(detail.id);
  const selectedLanguage = isSub
    ? "japanese" // Kuro's SUB tab means "original audio" for movies too.
    : h5DubKey(entry) || normLang(lang) || "english";
  const expectedDuration = Number(detail._durationSec) || 0;
  const languages = movieboxLanguages(detail);

  let detailPath = entry && entry.detailPath ? String(entry.detailPath) : null;
  if (detailPath) rememberDetailPath(subjectId, detailPath);
  if (!detailPath) {
    detailPath =
      (subjectId === String(detail.id) && detail._detailPath) || (await h5DetailPath(subjectId).catch(() => null));
  }

  const candidates = [];
  // Primary lane: unlocked H5 web player. Returns the real MP4 files; dummy
  // clips (23s / 0.8 MB upgrade notice, trailers) are rejected by verification.
  if (detailPath) {
    try {
      const streams = await h5PlayStreams(subjectId, detailPath, local.season, local.episode);
      for (const stream of streams) {
        if (!isVerifiedMovieStream(stream, expectedDuration)) continue;
        const res =
          Number(String(stream.resolutions || stream.resolution || "").split(",")[0]) || 0;
        candidates.push({
          url: String(stream.url),
          resolution: res,
          codec: stream.codecName || null,
          size: Number(stream.size) || 0,
          duration: Number(stream.duration) || 0,
          streamId: stream.id || null,
          format: stream.format || "MP4",
          detailPath,
          subjectId,
        });
      }
    } catch (_) {
      // Fall through to the mobile resource lane below.
    }
  }

  // Secondary lane: signed mobile resource list (works where the mobile pool
  // is reachable; same verification applies so placeholders never leak).
  if (!candidates.length) {
    const resources = await resourceList(subjectId, local.season, local.episode, 0).catch(() => []);
    for (const item of resources) {
      const verified = isVerifiedMovieStream(
        {
          url: item.resourceLink || item.url || "",
          duration: item.duration,
          size: item.size,
          vipLocked: item.vipLocked,
        },
        expectedDuration
      );
      if (!verified) continue;
      const mapped = resourceToStream(item);
      if (!mapped) continue;
      candidates.push({
        url: mapped.url,
        resolution: Number(item.resolution || item.resolutions) || 0,
        codec: item.codecName || null,
        size: Number(item.size) || 0,
        duration: Number(item.duration) || 0,
        streamId: item.resourceId || item.id || null,
        format: "MP4",
        detailPath: null,
        subjectId,
      });
    }
  }

  const seenRes = new Set();
  const verified = candidates
    .sort((a, b) => b.resolution - a.resolution || b.size - a.size)
    .filter((c) => {
      const key = c.resolution || c.url;
      if (seenRes.has(key)) return false;
      seenRes.add(key);
      return true;
    });

  if (!verified.length) {
    const err = new Error(
      "No verified MovieBox stream found: only trailer/ad placeholder clips were returned for this title."
    );
    err.status = 502;
    throw err;
  }

  const first = verified[0];
  const subtitles = first.detailPath
    ? await h5Captions(first.subjectId, first.detailPath, {
        id: first.streamId,
        format: first.format,
      })
    : [];

  const sources = verified.map((candidate, idx) => {
    const sizeMb = candidate.size ? `${Math.round(candidate.size / 1048576)} MB` : null;
    const mins = candidate.duration ? `${Math.round(candidate.duration / 60)} min` : null;
    return {
      id: `moviebox-${selectedLanguage}-${candidate.resolution || idx + 1}p`,
      provider: "moviebox",
      server: candidate.resolution ? `MovieBox ${candidate.resolution}p` : "MovieBox",
      detail:
        [candidate.resolution ? `${candidate.resolution}p` : null, candidate.codec, mins, sizeMb]
          .filter(Boolean)
          .join(" · ") || "MovieBox source",
      kind: "mp4",
      url: candidate.url,
      language: selectedLanguage,
      subtitles,
      intro: null,
      outro: null,
      embedUrl: null,
      resolver: null,
      hash: null,
      rank: 8 + idx,
      // The MovieBox CDN answers 429 without the site Referer header.
      referer: `${H5_SITE}/`,
    };
  });

  return {
    id: String(id),
    malId: null,
    episode,
    audio: isSub ? "sub" : "dub",
    lang: selectedLanguage,
    languages,
    sources,
    fetchedAt: new Date().toISOString(),
  };
}

module.exports = {
  isMovieboxId,
  movieboxCard,
  listMovies,
  listMoviePage,
  searchMoviebox,
  getMovieboxDetail,
  resolveMovieboxStream,
  mapEpisode,
  episodePlan,
  isDecoyUrl,
  isVerifiedMovieStream,
  streamFromSignCookie,
  mediaUrlFromHtml,
  sourcePageCandidates,
  movieboxLanguages,
  pickDubEntry,
  h5PlayHeaders,
  h5ItemCard,
  _private: {
    canonicalString,
    signedHeaders,
    pickBestResource,
    resourceToStream,
    fetchGuestToken,
    getToken,
    mbRequest,
    getSubject,
    getSeasons,
    resourceList,
    h5PlayStreams,
    h5DetailPath,
  },
};