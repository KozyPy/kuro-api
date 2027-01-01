const express = require("express");
const cors = require("cors");
const { getHome, getBrowse, getSearch, getSuggest, getAnime, getGenres } = require("./catalog");
const { HENTAI_GENRE } = require("./parsers");
const { getStream } = require("./stream");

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
      "GET /api/home",
      "GET /api/browse?sort=trending&genres=1,14&type=TV&year=2024&page=1&seed=kurov1",
      "GET /api/hentai?page=1",
      "GET /api/search?q=naruto",
      "GET /api/suggest?q=naruto",
      "GET /api/anime/:id",
      "GET /api/stream?id=20&ep=1&audio=sub&lang=japanese",
      "GET /api/stream?id=20&ep=1&audio=dub&lang=hindi",
      "GET /api/genres",
    ],
  });
});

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
    res.json(data);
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

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  sendError(res, err);
});

module.exports = app;
