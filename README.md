# Kuro API

Backend for the **Kuro** Android anime streaming app. It exposes a clean JSON API for
catalog browsing, anime metadata + episode lists, and aggregated **multi-language**
stream resolution (direct MP4 + HLS, with subtitles and skip-intro markers).

```
GET /api/health
GET /api/home
GET /api/browse?sort=trending|popular&genres=1,14&type=TV&year=2024&page=1&seed=kurov1
GET /api/search?q=naruto
GET /api/suggest?q=one%20piece
GET /api/anime/:id
GET /api/stream?id=30350&ep=410&audio=sub&lang=japanese[&mal=1735]
GET /api/stream?id=30350&ep=410&audio=dub&lang=hindi
GET /api/genres
```

## Stream resolution

`/api/stream` fans out to multiple public providers in parallel (with per-probe
timeouts and a hard 9.5s ceiling) and returns a ranked `sources` list:

| id | kind | source |
| --- | --- | --- |
| `hydrax` | MP4 | Hydrax direct CDN |
| `flux` | MP4 | Cloud MP4 (Aliyun OSS) |
| `void` | MP4 | AnimeHeaven (via proxy) |
| `zen` | HLS | MegaPlay master playlist (proxy) |
| `zenx` | HLS | ZokoAnime master playlist (proxy) |
| `nova` | HLS | ReAnime HD-2 |
| `kage` | HLS | ReAnime H-SUB (sub only) |
| `puls` | HLS/MP4 | AnimeSalt Japanese / English / Hindi / Tamil / Telugu / Malayalam / Kannada / Bengali … |

Each source includes `url` (directly playable), `kind` (`mp4` or `hls`), `subtitles`
(WebVTT proxy URLs), `intro` / `outro` (`{start,end}` seconds when available) and a
`language` key. The response also carries `languages` — the audio tabs available for
that episode (English always, plus every AnimeSalt dub language such as Hindi, Tamil,
Telugu, Malayalam, Kannada, Bengali).

Stream URLs are cached for only 35 seconds because signed links expire. Catalog and
metadata endpoints are cached in-memory for 5–15 minutes per serverless instance.

## Local development

```bash
npm install
npm test
npm start          # http://localhost:3000
```

## Deploy

`vercel --prod` (the included `vercel.json` routes everything to `server.js` with a
60s function ceiling). No environment variables or database are required.
