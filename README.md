# Kuro API

Backend for the **Kuro** Android anime streaming app. It exposes a clean JSON API for
catalog browsing, anime metadata + episode lists, and aggregated **multi-language**
stream resolution (HLS with per-language audio tracks, subtitles and skip intro/outro
markers).

```
GET /api/health
GET /api/home
GET /api/browse?sort=trending|popular&genres=1,14&type=TV&year=2024&page=1&seed=kurov1
GET /api/hentai?page=1
GET /api/search?q=naruto
GET /api/suggest?q=one%20piece
GET /api/anime/:id
GET /api/stream?id=20&ep=1&audio=sub&lang=japanese
GET /api/stream?id=20&ep=1&audio=dub&lang=hindi
GET /api/genres
GET /api/movies?page=1
GET /api/movie/977486567826752424
GET /api/update
GET /api/telemetry/install
GET /api/telegram/status
GET /api/share/:id
```

## Own backend (no third-party aggregator)

- **Catalog + metadata:** public [AniList GraphQL](https://graphql.anilist.co) API, cached
  in memory for 5–15 minutes per serverless instance.
- **Streams:** direct resolvers against public streaming sites — no third-party
  aggregator is involved.
- **Canonical ids:** numeric MAL ids when AniList has one (`idMal`), otherwise
  `900000000 + AniList id`. All ids are numeric strings, matching the Android models.

### Hentai section

- The home response includes an **`Hentai (18+)`** row (`row-hentai`), and its `seeAll`
  filter opens browse with genre id `21`.
- `GET /api/browse?genres=21` and `GET /api/hentai` return adult titles from AniList
  (`isAdult: true`, genre `Hentai`).
- Every other home/browse/search query stays SFW (`isAdult: false`).
- Adult stream resolution combines ZokoAnime and Hentaimama (direct signed HLS +
  MP4 mirrors). Episodes without a source on the upstream sites simply return an
  empty `sources` list.

### Genres

`/api/genres` keeps the existing numeric ids (`1` = Action … `21` = Hentai) so the
Android app can keep sending `genres=1,14`; the backend maps them to AniList genre names.

### Movies (MovieBox)

- MovieBox subjects (15–20 digit numeric ids) are exposed as their own catalog ids:
  `GET /api/movies` lists movies, `GET /api/browse?source=moviebox` lists movies or
  series, `GET /api/search` merges AniList and MovieBox results, and
  `GET /api/movie/:id` returns MovieBox metadata (seasons/episodes, dubs).
- If MovieBox is unreachable (for example region-blocked from a host), `/api/movies`
  and `/api/browse?source=moviebox` fall back to the AniList movie/series catalog.
- Stream requests for MovieBox ids (`GET /api/stream?id=<movieboxId>&ep=1`) resolve
  sources for the original or a dub subject (Hindi, Tamil, Telugu … dubs are separate
  MovieBox subjects), so movies and series episodes play and download like anime.
- Source resolution skips the decoy "update your app" MP4s MovieBox serves to guests.
  Real sources come from the resource catalogue, the play-info streams, UGC download
  data, the `/subject-api/resource-position/v2` failover, or scraping of the external
  source pages (`sourceUrl` / detector links) for direct media URLs.

## Stream resolution

`/api/stream` resolves sources in parallel with per-provider timeouts:

| id | kind | provider | notes |
| --- | --- | --- | --- |
| `puls` | HLS | AnimeSalt → Ravok | One master playlist with `#EXT-X-MEDIA` audio renditions for every available language (Japanese, English, Hindi, Tamil, Telugu, Malayalam, Kannada, Bengali …). Plays directly without special headers. Because Ravok binds the signed URL to the requesting IP, the API returns `resolver: "ravok"` + `hash` and the Kuro app calls Ravok's `getVideo` itself to get a device-bound `url`. |
| `zoko-*` | HLS | ZokoAnime | Direct sub / English-dub HLS with subtitles and intro/outro markers. Multi-audio dub masters that require a `Referer` are skipped because the Android client cannot send custom headers. |
| `hm-hls`, `hm-mp4` | HLS / MP4 | Hentaimama | Adult titles only. Japanese audio with burned-in subs; direct signed HLS master plus 1080p MP4 fallback. Signed URLs last about an hour and are refreshed per resolution. |

AniList splits seasons into separate catalog entries while AnimeSalt groups them under
one series with season tabs. The resolver matches the series by title, maps the catalog
episode to the right AnimeSalt season using AniList prequel relations (plus
global-numbered range and episode-count fallbacks), then extracts the Ravok video hash
from the episode page.

Each source includes `url` (directly playable), `kind`, `subtitles`, `intro` / `outro`
(`{start,end}` seconds when available) and a `language` key. The response also carries
`languages` — the dub tabs available for that episode (English always, plus every
AnimeSalt dub language such as Hindi, Tamil, Telugu, Malayalam, Kannada, Bengali).

Stream URLs are cached for only 35 seconds because signed links expire. Catalog and
metadata endpoints are cached in-memory for 5–15 minutes per serverless instance.

## App updates

`GET /api/update` returns the latest Kuro Android release (version, tag, APK URL,
size, release page and `mandatory`). It caches GitHub's latest-release response briefly
so app launches do not hit GitHub's unauthenticated rate limit. Updates are
mandatory by default; set `UPDATE_MANDATORY=0` to make them optional.

## Local development

```bash
npm install
npm test
npm start          # http://localhost:3000
```

## Deploy

`vercel --prod` (the included `vercel.json` routes everything to `server.js` with a
60s function ceiling). No environment variables or database are required.
