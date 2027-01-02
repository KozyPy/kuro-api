const express = require("express");
const cors = require("cors");
const { getHome, getBrowse, getSearch, getSuggest, getAnime, getGenres } = require("./catalog");
const { HENTAI_GENRE } = require("./parsers");
const { getStream } = require("./stream");
const {
  telegramConfigured,
  installChatId,
  sendTelegram,
  installMessage,
} = require("./telegram");
const { getLatestUpdate } = require("./update");

const app = express();
app.disable("x-powered-by");
app.use(cors());
app.use(express.json());

// Tiny in-memory metrics (per instance) — handy for /api/health.
const startedAt = Date.now();
let requests = 0;
app.use((req, res, next) => {
  requests += 1;
  res.setHeader("X-Powered-By", "Kuro");
  next();
});

function sendError(res, err) {
  const status = err && Number.isInteger(err.status) ? err.status : 500;
  const message = status >= 500 ? "Upstream service unavailable. Please try again." : err.message || "Request failed";
  if (status >= 500) console.error("[kuro-api]", err && err.message ? err.message : err);
  res.status(status).json({ error: message });
}

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => sendError(res, err));

app.get("/", (req, res) => {
  res.json({
    name: "Kuro API",
    version: "1.0.0",
    description: "Catalog, metadata and multi-language HLS stream resolver for the Kuro Android app.",
    endpoints: [
      "GET /api/health",
      "GET /api/update",
      "GET /api/home",
      "GET /api/browse?sort=trending&genres=1,14&type=TV&year=2024&page=1&seed=kurov1",
      "GET /api/hentai?page=1",
      "GET /api/search?q=naruto",
      "GET /api/suggest?q=naruto",
      "GET /api/anime/:id",
      "GET /api/stream?id=20&ep=1&audio=sub&lang=japanese",
      "GET /api/stream?id=20&ep=1&audio=dub&lang=hindi",
      "GET /api/movies?page=1",
      "GET /api/movie/977486567826752424",
      "GET /api/stream?id=977486567826752424&ep=1",
      "POST /api/telemetry/install",
      "POST /api/telegram/broadcast",
      "GET /api/telegram/status",
      "GET /api/genres",
    ],
  });
});

app.get(
  "/api/update",
  wrap(async (req, res) => {
    const data = await getLatestUpdate();
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=120");
    res.json(data);
  })
);

app.get("/api/health", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: true,
    service: "kuro-api",
    version: "1.0.0",
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    requests,
    time: new Date().toISOString(),
  });
});

app.get(
  "/api/home",
  wrap(async (req, res) => {
    const data = await getHome();
    res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1800");
    res.json(data);
  })
);

app.get(
  "/api/browse",
  wrap(async (req, res) => {
    const data = await getBrowse(req.query || {});
    res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1800");
    res.json(data);
  })
);

app.get(
  "/api/hentai",
  wrap(async (req, res) => {
    const data = await getBrowse({ ...(req.query || {}), genres: HENTAI_GENRE });
    res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1800");
    res.json(data);
  })
);

app.get(
  "/api/movies",
  wrap(async (req, res) => {
    const data = await getBrowse({
      ...(req.query || {}),
      source: "moviebox",
      type: req.query.type || "MOVIE",
    });
    res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1800");
    res.json(data);
  })
);

function publicDetail(data) {
  if (!data || typeof data !== "object") return data;
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (!k.startsWith("_")) out[k] = v;
  }
  if (out.id) {
    out.shareUrl = `kuro://detail/${out.id}`;
    // Fallback web page for sharing when the app is not installed.
    out.shareFallback = "https://kuro-api-rho.vercel.app/app-download";
  }
  return out;
}

app.get(
  "/api/movie/:id",
  wrap(async (req, res) => {
    const data = await getAnime(req.params.id);
    if (!data) return res.status(404).json({ error: "Movie not found" });
    res.setHeader("Cache-Control", "public, s-maxage=900, stale-while-revalidate=3600");
    res.json(publicDetail(data));
  })
);

app.get(
  "/api/search",
  wrap(async (req, res) => {
    const q = req.query.q || req.query.s || "";
    const data = await getSearch(q);
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=900");
    res.json(data);
  })
);

app.get(
  "/api/suggest",
  wrap(async (req, res) => {
    const q = req.query.q || req.query.s || "";
    const data = await getSuggest(q);
    res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=1800");
    res.json(data);
  })
);

app.get(
  "/api/anime/:id",
  wrap(async (req, res) => {
    const data = await getAnime(req.params.id);
    if (!data) return res.status(404).json({ error: "Anime not found" });
    res.setHeader("Cache-Control", "public, s-maxage=900, stale-while-revalidate=3600");
    res.json(publicDetail(data));
  })
);

app.get(
  "/api/stream",
  wrap(async (req, res) => {
    const id = req.query.id || req.query.anime;
    const ep = req.query.ep || req.query.episode;
    if (!id || !ep) {
      return res.status(400).json({ error: "Missing required query params: id and ep" });
    }
    const data = await getStream({
      id: String(id),
      ep,
      audio: req.query.audio,
      lang: req.query.lang,
      mal: req.query.mal,
      only: req.query.server,
    });
    res.setHeader("Cache-Control", "no-store");
    res.json(data);
  })
);

app.get("/api/genres", (req, res) => {
  res.setHeader("Cache-Control", "public, s-maxage=86400");
  res.json({ genres: getGenres() });
});

// Anonymous install/update ping used by the Android app. It never returns the
// bot token and does not fail the app when Telegram is temporarily unavailable.
app.post(
  "/api/telemetry/install",
  wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const message = installMessage(body);
    if (!telegramConfigured()) {
      return res.json({ ok: true, queued: false, telegramConfigured: false });
    }
    try {
      await sendTelegram(message, body.chatId || installChatId());
      return res.json({ ok: true, queued: true, telegramConfigured: true });
    } catch (err) {
      console.warn("[kuro-api] Telegram install ping failed:", err && err.message);
      return res.json({ ok: true, queued: false, telegramConfigured: true });
    }
  })
);

// Manual release/update message for the official Telegram channel. Set
// TELEGRAM_BROADCAST_KEY and send it as X-Telegram-Key.
app.post(
  "/api/telegram/broadcast",
  wrap(async (req, res) => {
    const expected = process.env.TELEGRAM_BROADCAST_KEY;
    const provided = req.get("X-Telegram-Key") || "";
    if (!expected || provided !== expected) {
      return res.status(401).json({ error: "Invalid or missing broadcast key" });
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const message = String(body.message || body.text || "").trim().slice(0, 3900);
    if (!message) return res.status(400).json({ error: "Message is required" });
    if (!telegramConfigured()) {
      return res.status(503).json({ error: "Telegram bot token is not configured" });
    }
    await sendTelegram(message, body.chatId || process.env.TELEGRAM_CHANNEL_ID || installChatId());
    res.json({ ok: true, sent: true });
  })
);

// Network diagnostics: probe the upstream hosts the providers depend on so the
// deployment's egress can be verified from anywhere. It only reports
// reachability, never credentials.
app.get(
  "/api/diagnostics",
  wrap(async (req, res) => {
    const { probeHosts } = require("./diagnostics");
    const targets = String(req.query.hosts || "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean)
      .slice(0, 12);
    res.setHeader("Cache-Control", "no-store");
    if (req.query.mobile === "1") {
      const { probeMovieboxMobile } = require("./diagnostics");
      res.json({ ok: true, mobile: await probeMovieboxMobile() });
      return;
    }
    if (req.query.fetch) {
      const { probeFetch } = require("./diagnostics");
      res.json({ ok: true, fetch: await probeFetch(String(req.query.fetch), req.query.len) });
      return;
    }
    res.json({ ok: true, probes: await probeHosts(targets) });
  })
);

app.get("/api/telegram/status", (req, res) => {
  res.json({
    ok: true,
    telegramConfigured: telegramConfigured(),
    defaultChannel: installChatId(),
  });
});

app.get("/api/share/:id", wrap(async (req, res) => {
  const id = req.params.id;
  const data = await getAnime(id);
  if (!data) return res.status(404).json({ error: "Not found" });
  res.json({
    shareUrl: `kuro://detail/${id}`,
    fallback: "https://kuro-api-rho.vercel.app/app-download",
    title: data.title || data.titleEnglish || "",
  });
}));

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  sendError(res, err);
});

module.exports = app;
