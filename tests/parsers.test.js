const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GENRES,
  HENTAI_GENRE,
  normLang,
  canonicalId,
  mediaCard,
  heroFromMedia,
  top10FromMedia,
  normalizeAnime,
  cleanDescription,
  decodeZokoConfig,
  parseZokoLanguages,
  parseHlsAudioRenditions,
  parseAnimesaltSearch,
  parseAnimesaltSeries,
  parseAnimesaltSeasonEpisodes,
  parseAnimesaltEpisode,
  parseHentaimamaSearch,
  parseHentaimamaEpisodes,
  parseHentaimamaEpisode,
  parseHentaimamaEmbed,
  mapSubtitles,
} = require("../src/parsers");
const { buildLanguages } = require("../src/stream");
const { _private: animesaltPrivate } = require("../src/providers/animesalt");

test("genre list keeps numeric ids and includes the adult genre", () => {
  assert.equal(GENRES.length, 21);
  assert.equal(GENRES[0].id, "1");
  assert.equal(GENRES[0].name, "Action");
  assert.equal(HENTAI_GENRE, "21");
  assert.equal(GENRES.find((g) => g.id === HENTAI_GENRE).name, "Hentai");
});

test("canonicalId prefers MAL id and falls back to offset AniList id", () => {
  assert.equal(canonicalId({ id: 154587, idMal: 52991 }), "52991");
  assert.equal(canonicalId({ id: 154587, idMal: null }), "900154587");
  assert.equal(canonicalId(null), "");
});

test("mediaCard maps an AniList media entry to the Android card shape", () => {
  const card = mediaCard({
    id: 20,
    idMal: 20,
    title: { romaji: "NARUTO", english: "Naruto", native: "ナルト" },
    coverImage: { large: "https://cdn/l.jpg", extraLarge: "https://cdn/xl.jpg" },
    averageScore: 83,
    format: "TV",
    seasonYear: 2002,
    episodes: 220,
  });
  assert.deepEqual(card, {
    id: "20",
    title: "Naruto",
    image: "https://cdn/xl.jpg",
    type: "TV",
    year: 2002,
    episodes: 220,
    score: 8.3,
    audio: ["sub"],
  });
  assert.equal(mediaCard({ id: 1, title: {} }), null);
});

test("hero and top10 pick banners, descriptions and ranks", () => {
  const hero = heroFromMedia({
    id: 16498,
    idMal: 16498,
    title: { english: "Attack on Titan" },
    bannerImage: "https://cdn/banner.jpg",
    coverImage: { large: "https://cdn/cover.jpg" },
    description: "Humanity fights <i>titans</i>.<br><br>(Source: Test)",
    genres: ["Action", "Drama"],
    averageScore: 85,
    episodes: 25,
    format: "TV",
  });
  assert.equal(hero.id, "16498");
  assert.equal(hero.banner, "https://cdn/banner.jpg");
  assert.equal(hero.score, 8.5);
  assert.equal(hero.description, "Humanity fights titans.\n\n(Source: Test)");
  assert.deepEqual(hero.genres, ["Action", "Drama"]);

  const top = top10FromMedia([
    { id: 1, idMal: 10, title: { romaji: "A" }, averageScore: 90 },
    { id: 2, idMal: null, title: { romaji: "B" }, averageScore: 80 },
  ]);
  assert.equal(top.length, 2);
  assert.equal(top[0].rank, 1);
  assert.equal(top[1].id, "900000002");
  assert.equal(top[1].score, 8);
});

test("normalizeAnime pads episodes and maps studios, characters, relations and recommendations", () => {
  const anime = normalizeAnime({
    id: 154587,
    idMal: 52991,
    title: { romaji: "Sousou no Frieren", english: "Frieren: Beyond Journey's End", native: "葬送のフリーレン" },
    description: "A journey.<br>(Source: Test)",
    coverImage: { large: "https://cdn/p.jpg", extraLarge: "https://cdn/pxl.jpg" },
    bannerImage: "https://cdn/b.jpg",
    genres: ["Adventure", "Drama", "Fantasy"],
    averageScore: 92,
    status: "FINISHED",
    format: "TV",
    seasonYear: 2023,
    season: "FALL",
    duration: 24,
    episodes: 28,
    studios: {
      edges: [
        { isMain: false, node: { name: "Studio B" } },
        { isMain: true, node: { name: "Madhouse" } },
      ],
    },
    trailer: { id: "abc123", site: "youtube" },
    startDate: { year: 2023, month: 9, day: 29 },
    endDate: { year: 2024, month: 3, day: 22 },
    nextAiringEpisode: null,
    relations: {
      edges: [
        {
          relationType: "SEQUEL",
          node: {
            id: 170068,
            idMal: 59978,
            type: "ANIME",
            title: { romaji: "Frieren Season 2", english: "Frieren Season 2" },
            coverImage: { large: "https://cdn/rec.jpg" },
            averageScore: 88,
            format: "TV",
            seasonYear: 2026,
            episodes: 10,
          },
        },
      ],
    },
    recommendations: {
      nodes: [
        {
          mediaRecommendation: {
            id: 1,
            idMal: 200,
            title: { romaji: "Rec" },
            coverImage: { large: "https://cdn/r.jpg" },
            averageScore: 84,
            format: "TV",
            seasonYear: 2020,
            episodes: 12,
          },
        },
      ],
    },
    characters: {
      edges: [
        {
          role: "MAIN",
          node: { name: { full: "Frieren" }, image: { large: "https://cdn/c.jpg" } },
          voiceActors: [{ name: { full: "Atsumi Tanezaki" } }],
        },
      ],
    },
  });

  assert.equal(anime.id, "52991");
  assert.equal(anime.title, "Frieren: Beyond Journey's End");
  assert.equal(anime.synopsis, "A journey.\n(Source: Test)");
  assert.equal(anime.totalEpisodes, 28);
  assert.equal(anime.episodes.length, 28);
  assert.equal(anime.episodes[0].title, null);
  assert.deepEqual(anime.studios, ["Madhouse", "Studio B"]);
  assert.equal(anime.score, 9.2);
  assert.equal(anime.duration, "24 min");
  assert.equal(anime.startedAiring, "2023-09-29");
  assert.equal(anime.finishedAiring, "2024-03-22");
  assert.equal(anime.trailer.url, "https://www.youtube.com/watch?v=abc123");
  assert.equal(anime.recommendations[0].id, "200");
  assert.equal(anime.recommendations[0].score, 8.4);
  assert.equal(anime.relations[0].id, "59978");
  assert.equal(anime.relations[0].relation, "SEQUEL");
  assert.equal(anime.characters[0].voice, "Atsumi Tanezaki");
});

test("normalizeAnime handles currently airing shows and movies", () => {
  const airing = normalizeAnime({
    id: 1,
    idMal: 1,
    title: { romaji: "Airing" },
    episodes: null,
    format: "TV",
    nextAiringEpisode: { episode: 5, airingAt: 1700000000 },
  });
  assert.equal(airing.totalEpisodes, 4);
  assert.equal(airing.episodes.length, 4);

  const movie = normalizeAnime({ id: 2, idMal: 2, title: { romaji: "Movie" }, episodes: null, format: "MOVIE" });
  assert.equal(movie.totalEpisodes, 1);
});

test("cleanDescription strips HTML and decodes entities", () => {
  assert.equal(cleanDescription("A &amp; B<br><br><i>Note</i> &#39;quoted&#39;"), "A & B\n\nNote 'quoted'");
  assert.equal(cleanDescription(null), "");
});

test("decodeZokoConfig decodes the XOR/base64 player payload", () => {
  const payload = {
    src: "https://hls.example/master.m3u8",
    default_audio: "jpn",
    languages: [
      { key: "sub", label: "Sub", href: "/stream/mal/20/1/sub" },
      { key: "dub-en", label: "English", href: "/stream/mal/20/1/dub" },
      { key: "dub-hi", label: "Hindi", href: "/stream/mal/20/1/dub/hi" },
    ],
    subtitles: [{ src: "https://sub.example/en.vtt", label: "English" }],
    skip: { intro: { start: 5, end: 15 }, outro: { start: 1300, end: 1350 } },
  };
  const key = Buffer.from("otaku-embed-v1");
  const json = Buffer.from(JSON.stringify(payload));
  const out = Buffer.alloc(json.length);
  for (let i = 0; i < json.length; i += 1) out[i] = json[i] ^ key[i % key.length];
  const html = `<script>window.__P = "${out.toString("base64")}";</script>`;

  const decoded = decodeZokoConfig(html);
  assert.equal(decoded.src, payload.src);
  assert.equal(decoded.skip.intro.end, 15);

  const langs = parseZokoLanguages(decoded.languages);
  assert.deepEqual(langs.map((l) => l.key), ["english", "hindi"]);
  assert.equal(langs[0].iso, "en");
  assert.equal(langs[1].label, "Hindi");
  assert.equal(decodeZokoConfig("<html></html>"), null);
});

test("parseHlsAudioRenditions extracts Ravok multi-language audio tracks", () => {
  const m3u8 = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="jpn",NAME="Japanese",DEFAULT=YES,URI="audio/jpn.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="eng",NAME="English",URI="audio/eng.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="hin",NAME="Hindi",URI="audio/hin.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tam",NAME="Tamil",URI="audio/tam.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tel",NAME="Telugu",URI="audio/tel.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="mal",NAME="Malayalam",URI="audio/mal.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="ben",NAME="Bengali",URI="audio/ben.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="hin",NAME="Hindi Duplicate",URI="audio/hin2.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="aud"
video.m3u8`;
  const tracks = parseHlsAudioRenditions(m3u8);
  assert.deepEqual(tracks.map((t) => t.lang), ["japanese", "english", "hindi", "tamil", "telugu", "malayalam", "bengali"]);
  assert.equal(tracks[0].uri, "audio/jpn.m3u8");
  assert.equal(tracks[2].name, "Hindi");
});

test("parseAnimesaltSearch extracts series links and titles", () => {
  const html = `
    <li id="post-63" class="post-63 series">
      <article class="post dfx fcl movies">
        <header class="entry-header"><h2 class="entry-title">Demon Slayer</h2></header>
        <div class="post-thumbnail"><figure class="objf"><img data-src="//image.tmdb.org/t/p/w500/ds.jpg" src="data:image/svg+xml;base64,AA"></figure></div>
        <div class="post-ql"><span class="watch btn sm">View Serie</span></div>
        <a href="https://animesalt.pw/series/demon-slayer/" class="lnk-blk"></a>
      </article>
    </li>`;
  const results = parseAnimesaltSearch(html);
  assert.equal(results.length, 1);
  assert.equal(results[0].slug, "demon-slayer");
  assert.equal(results[0].title, "Demon Slayer");
  assert.equal(results[0].url, "https://animesalt.pw/series/demon-slayer/");
  assert.equal(results[0].image, "https://image.tmdb.org/t/p/w500/ds.jpg");
});

test("parseAnimesaltSeries reads season buttons and post id", () => {
  const html = `
    <div class="season-list">
      <button class="season-btn" data-post="63" data-season="1">Season 1 • 1-26 (26)</button>
      <button class="season-btn" data-post="63" data-season="2">Season 2 • 1-18 (18)</button>
      <button class="season-btn" data-post="63" data-season="3">Season 3 • 1-11 (11) [Sub]</button>
    </div>`;
  const info = parseAnimesaltSeries(html);
  assert.equal(info.postId, "63");
  assert.deepEqual(
    info.seasons.map((s) => [s.season, s.start, s.end, s.count]),
    [
      [1, 1, 26, 26],
      [2, 1, 18, 18],
      [3, 1, 11, 11],
    ]
  );

  // Global-range tabs (e.g. Naruto season 2 starts at 58).
  const globalHtml = `
    <button class="season-btn" data-post="332" data-season="1">Season 1 • 1-57 (57)</button>
    <button class="season-btn" data-post="332" data-season="2">Season 2 • 58-100 (43)</button>`;
  const globalInfo = parseAnimesaltSeries(globalHtml);
  assert.deepEqual(globalInfo.seasons.map((s) => [s.season, s.start, s.end]), [[1, 1, 57], [2, 58, 100]]);
});

test("parseAnimesaltSeasonEpisodes reads episode numbers from labels and slugs", () => {
  const html = `
    <li><article class="post">
      <span class="num-epi">8</span>
      <h2 class="entry-title">Gathering</h2>
      <a href="https://animesalt.pw/episode/demon-slayer-2x8/" class="lnk-blk"></a>
      <img data-src="https://cdn/ep8.jpg">
    </article></li>
    <li><article class="post">
      <span class="num-epi">9</span>
      <h2 class="entry-title">Defeating an Upper Rank Demon</h2>
      <a href="https://animesalt.pw/episode/demon-slayer-2x9/" class="lnk-blk"></a>
      <img src="https://cdn/ep9.jpg">
    </article></li>`;
  const eps = parseAnimesaltSeasonEpisodes(html);
  assert.equal(eps.length, 2);
  assert.equal(eps[0].number, 8);
  assert.equal(eps[0].seasonInUrl, 2);
  assert.equal(eps[0].title, "Gathering");
  assert.equal(eps[0].thumbnail, "https://cdn/ep8.jpg");
  assert.equal(eps[1].number, 9);
});

test("parseAnimesaltEpisode finds the Ravok hash and Abyss payload", () => {
  const html = `
    <iframe src="https://ravok.buzz/video/b51a15f382ac914391a58850ab343b00" allowfullscreen></iframe>
    <iframe src="https://animesalt.pw/wp-content/themes/torofilm/public/plyr/player.php?data=abc"></iframe>`;
  const parsed = parseAnimesaltEpisode(html);
  assert.equal(parsed.ravokHash, "b51a15f382ac914391a58850ab343b00");
  assert.equal(parsed.iframes.length, 2);

  const lazy = parseAnimesaltEpisode(`<iframe data-src="//ravok.buzz/embed/deadbeef1234"></iframe>`);
  assert.equal(lazy.ravokHash, "deadbeef1234");
});

test("Hentaimama parsers extract search, episodes, player id and direct sources", () => {
  const searchHtml = `<article class="series-card"><div class="sc-left"><a class="sc-poster" href="https://hentaimama.io/tvshows/overflow/"><img alt="Overflow"></a></div><div class="sc-body"><h3 class="sc-title"><a href="https://hentaimama.io/tvshows/overflow/">Overflow</a></h3></div></article>`;
  const search = parseHentaimamaSearch(searchHtml);
  assert.equal(search.length, 1);
  assert.equal(search[0].slug, "overflow");
  assert.equal(search[0].title, "Overflow");

  const showHtml = `<a href="https://hentaimama.io/episodes/overflow-episode-1/">Ep 1</a><a href="https://hentaimama.io/episodes/overflow-episode-2/">Ep 2</a>`;
  const eps = parseHentaimamaEpisodes(showHtml);
  assert.deepEqual(eps.map((e) => e.number), [1, 2]);
  assert.equal(eps[0].url, "https://hentaimama.io/episodes/overflow-episode-1/");

  const epHtml = `<body class="postid-7360"><div class="playex"><div id="option-1"></div><div id="option-3"></div><div id="option-5"></div></div><div id="dt-dl-modal" data-post="7360"></div></body>`;
  const ep = parseHentaimamaEpisode(epHtml);
  assert.equal(ep.postId, "7360");
  assert.deepEqual(ep.optionIds, [1, 3, 5]);

  const embedHtml = `jwplayer("x").setup({sources: [{"file":"https:\\/\\/hentaidoge.org\\/s\\/1\\/x\\/output\\/hls\\/master.m3u8","type":"hls"}]});`;
  const embed = parseHentaimamaEmbed(embedHtml);
  assert.equal(embed.sources.length, 1);
  assert.equal(embed.sources[0].url, "https://hentaidoge.org/s/1/x/output/hls/master.m3u8");
  assert.equal(embed.sources[0].type, "hls");
});

test("stream helpers normalize languages, build tabs and map subtitles", () => {
  assert.equal(normLang("hi"), "hindi");
  assert.equal(normLang("English"), "english");
  assert.equal(normLang("jpn"), "japanese");
  assert.equal(normLang("pt-BR"), "portuguese");

  const langs = buildLanguages({
    saltLangs: ["japanese", "english", "hindi", "tamil", "telugu", "malayalam"],
    zokoLangs: [{ key: "english" }, { key: "hindi" }, { key: "kannada" }],
  });
  assert.deepEqual(langs.map((l) => l.key), ["english", "hindi", "tamil", "telugu", "malayalam", "kannada"]);
  assert.deepEqual(langs.find((l) => l.key === "hindi").servers, ["Puls", "ZokoAnime"]);

  // English is always exposed even when no provider reports it.
  const fallback = buildLanguages({});
  assert.deepEqual(fallback.map((l) => l.key), ["english"]);

  const subs = mapSubtitles(
    [
      { lang: "English", url: "https://sub/en.vtt", default: true },
      { lang: "English", url: "https://sub/en.vtt", default: true },
      { label: "Arabic", url: "javascript:alert(1)" },
      { label: "German", url: "https://sub/de.vtt" },
    ],
    "japanese"
  );
  assert.equal(subs.length, 2);
  assert.equal(subs[0].label, "English");
  assert.equal(subs[0].lang, "english");
  assert.equal(subs[0].default, true);
});

test("AnimeSalt matcher scores exact and fuzzy titles", () => {
  const meta = {
    id: "20",
    titles: { english: "Naruto", romaji: "NARUTO", native: "ナルト" },
    synonyms: ["NARUTO -ナルト-"],
  };
  const variants = animesaltPrivate.searchVariants(meta);
  assert.equal(variants[0], "Naruto");
  // Case-insensitive duplicates are removed ("NARUTO" == "Naruto").
  assert.equal(variants.filter((v) => v.toLowerCase() === "naruto").length, 1);
  assert.equal(
    animesaltPrivate.scoreCandidate({ title: "Naruto", slug: "naruto" }, meta),
    1
  );
  assert.ok(
    animesaltPrivate.scoreCandidate({ title: "Naruto Shippuden", slug: "naruto-shippuden" }, meta) < 1
  );

  const aotSeason2 = {
    id: "25777",
    titles: { english: "Attack on Titan Season 2", romaji: "Shingeki no Kyojin Season 2" },
    synonyms: [],
  };
  assert.ok(animesaltPrivate.scoreCandidate({ title: "Attack on Titan", slug: "attack-on-titan" }, aotSeason2) >= 0.9);
});

test("AnimeSalt maps catalog episodes onto AnimeSalt season tabs", () => {
  const narutoSeasons = [
    { season: 1, start: 1, end: 57, count: 57 },
    { season: 2, start: 58, end: 100, count: 43 },
    { season: 3, start: 101, end: 141, count: 41 },
    { season: 4, start: 142, end: 183, count: 42 },
    { season: 5, start: 184, end: 220, count: 37 },
  ];
  const narutoMeta = { id: "20", titles: { english: "Naruto" }, episodes: 220, relations: [] };
  assert.deepEqual(animesaltPrivate.mapEpisodeToSeason(narutoSeasons, narutoMeta, 58, 0), {
    season: 2,
    localEp: 58,
    combined: true,
  });
  assert.equal(animesaltPrivate.mapEpisodeToSeason(narutoSeasons, narutoMeta, 220, 0).season, 5);

  // Attack on Titan season 2 uses per-season numbering on AnimeSalt and the
  // AniList prequel relation tells us season 1 had 25 episodes.
  const aotSeasons = [
    { season: 1, start: 1, end: 25, count: 25 },
    { season: 2, start: 1, end: 12, count: 12 },
    { season: 3, start: 1, end: 22, count: 22 },
    { season: 4, start: 1, end: 30, count: 30 },
  ];
  const aotMeta = { id: "25777", titles: { english: "Attack on Titan Season 2" }, episodes: 12, relations: [] };
  assert.deepEqual(animesaltPrivate.mapEpisodeToSeason(aotSeasons, aotMeta, 5, 25), {
    season: 2,
    localEp: 5,
    offset: true,
  });

  // Demon Slayer's Entertainment District Arc starts at episode 8 of the
  // combined season 2 tab (Mugen Train Arc 7 eps + 11 eps = 18).
  const dsSeasons = [
    { season: 1, start: 1, end: 26, count: 26 },
    { season: 2, start: 1, end: 18, count: 18 },
    { season: 3, start: 1, end: 11, count: 11 },
    { season: 4, start: 1, end: 8, count: 8 },
  ];
  const dsMeta = { id: "47778", titles: { english: "Demon Slayer: Entertainment District Arc" }, episodes: 11, relations: [] };
  const mapped = animesaltPrivate.mapEpisodeToSeason(dsSeasons, dsMeta, 1, 33);
  assert.equal(mapped.season, 2);
  assert.equal(mapped.localEp, 8);
});
