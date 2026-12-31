const test = require("node:test");
const assert = require("node:assert/strict");
const cheerio = require("cheerio");
const {
  parseCards,
  parseHero,
  parseCatalog,
  parseBrowse,
  normalizeAnime,
} = require("../src/parsers");
const { buildLanguages, mapSubtitles, normLang, parseVdoHideServers } = require("../src/stream");

test("parseCards extracts ids, posters, meta, score and audio badges", () => {
  const html = `
  <div class="anime-card" data-hoshika-id="42">
    <a href="/anime?id=42">
      <div class="anime-card-poster">
        <img alt="Test Show" data-deferred-src="https://cdn.example/poster.webp" src="data:image/gif;base64,AAAA">
        <div class="anime-card-audio"><span class="anime-card-audio-seg">Sub</span><span class="anime-card-audio-seg">Dub</span></div>
      </div>
      <div class="anime-card-info">
        <div class="anime-card-meta">TV <span>·</span> 2024 <span>·</span> 12 eps</div>
        <div class="anime-card-rating"><span>8.4</span></div>
      </div>
    </a>
  </div>`;
  const cards = parseCards(cheerio.load(html));
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0], {
    id: "42",
    title: "Test Show",
    image: "https://cdn.example/poster.webp",
    type: "TV",
    year: 2024,
    episodes: 12,
    score: 8.4,
    audio: ["sub", "dub"],
  });
});

test("parseHero reads the homepage carousel", () => {
  const html = `
  <div class="hero-slide">
    <div class="hero-bg"><picture>
      <source media="(max-width: 768px)" data-srcset="https://cdn.example/mobile.webp">
      <img data-src="https://cdn.example/wide.webp" src="data:image/gif;base64,AAAA">
    </picture></div>
    <h1 class="hero-title">Sample Anime</h1>
    <p class="hero-desc">A great story.</p>
    <div class="hero-genres"><span class="hero-genre-tag">Action</span></div>
    <div class="hero-stat-strip"><span>8.8</span><span>24 eps</span><span>TV</span></div>
    <div class="hero-actions"><a href="/anime?id=777">View details</a></div>
  </div>`;
  const hero = parseHero(html);
  assert.equal(hero.length, 1);
  assert.equal(hero[0].id, "777");
  assert.equal(hero[0].banner, "https://cdn.example/mobile.webp");
  assert.equal(hero[0].desktopBanner, "https://cdn.example/wide.webp");
  assert.equal(hero[0].score, 8.8);
  assert.equal(hero[0].episodes, 24);
  assert.deepEqual(hero[0].genres, ["Action"]);
});

test("parseBrowse detects pagination", () => {
  const html = `
    <div class="anime-card"><a href="/anime?id=1"><img alt="A" src="https://x/a.jpg"></a></div>
    <div class="pagination"><span class="current">2</span><a href="/browse?page=1">1</a><a href="/browse?page=3">3</a><a href="/browse?page=3">›</a></div>`;
  const page = parseBrowse(html);
  assert.equal(page.items.length, 1);
  assert.equal(page.page, 2);
  assert.equal(page.hasNext, true);
});

test("parseCatalog handles home catalog html", () => {
  const catalog = {
    sectionsHtml: `<section class="content-section"><h2 class="section-title">Current season</h2>
      <div class="scroll-row" id="row-upcoming">
        <div class="anime-card"><a href="/anime?id=9"><img alt="Nine" data-deferred-src="https://x/9.webp"><div class="anime-card-meta">TV · 2026 · 13 eps</div></a></div>
      </div></section>`,
    sidebarHtml: `<a class="sidebar-item" href="/anime?id=9"><span class="sidebar-rank">#1</span><img data-deferred-src="https://x/9.webp"><div><div class="sidebar-title">Nine</div><div class="sidebar-meta">9.1 · TV</div></div></a>`,
  };
  const parsed = parseCatalog(catalog);
  assert.equal(parsed.sections.length, 1);
  assert.equal(parsed.sections[0].items[0].title, "Nine");
  assert.equal(parsed.sections[0].items[0].audio.length, 0);
  assert.equal(parsed.top10[0].rank, 1);
  assert.equal(parsed.top10[0].score, 9.1);
});

test("normalizeAnime pads the episode list to the total", () => {
  const payload = {
    ok: true,
    data: {
      shortId: "100",
      titleEnglish: "Demo",
      synopsis: "Demo synopsis",
      poster: "https://cdn/p.jpg",
      cover: "https://cdn/b.jpg",
      episodes: 5,
      score: 7.5,
      status: "FINISHED",
      type: "TV",
      year: 2020,
      genres: ["Action"],
      raw: {
        studios: [{ name: "Studio B", isMain: false }, { name: "Studio A", isMain: true }],
        characters: [{ name: "Hero", role: "MAIN", avatar: "https://cdn/c.jpg", seiyuu: { name: "VA" } }],
        recommendations: [{ shortId: 200, title: "Rec", coverImage: "https://cdn/r.jpg", averageScore: 84 }],
        relations: [],
      },
    },
  };
  const episodes = { data: [{ number: 1, title: "Pilot", thumbnail: "https://cdn/1.jpg" }] };
  const anime = normalizeAnime(payload, episodes);
  assert.equal(anime.episodes.length, 5);
  assert.equal(anime.episodes[0].title, "Pilot");
  assert.equal(anime.episodes[4].title, null);
  assert.deepEqual(anime.studios, ["Studio A", "Studio B"]);
  assert.equal(anime.recommendations[0].id, "200");
  assert.equal(anime.recommendations[0].score, 8.4);
  assert.equal(anime.characters[0].voice, "VA");
});

test("stream helpers normalize languages and subtitles", () => {
  assert.equal(normLang("hi"), "hindi");
  assert.equal(normLang("English"), "english");
  const langs = buildLanguages([
    { name: "A English", lang: "english" },
    { name: "A Hindi", lang: "hindi" },
    { name: "B Hindi", lang: "hindi" },
    { name: "A Tamil", lang: "tamil" },
  ]);
  assert.deepEqual(langs.map((l) => l.key), ["english", "hindi", "tamil"]);
  assert.deepEqual(langs[1].servers, ["A Hindi", "B Hindi"]);

  const subs = mapSubtitles(
    [
      { lang: "English", url: "https://api/sub?vtt", default: true },
      { lang: "English", url: "https://api/sub?vtt", default: true },
      { label: "Arabic", url: "javascript:alert(1)" },
      { label: "German", url: "https://api/sub?de" },
    ],
    "english"
  );
  assert.equal(subs.length, 2);
  assert.equal(subs[0].label, "English");
  assert.equal(subs[0].default, true);
});

test("parseVdoHideServers extracts multi-language track keys", () => {
  const html = `
    <div id="servers-dub-hindi-body">
      <button class="server-btn vdohide-server-btn av-server"
        data-server="vdohide:25" data-vdohide-id="25"
        data-vdo-track-key="sony yay 2nd dub~[deadtoons]|hin|hindi|0">Hindi</button>
      <button class="server-btn vdohide-server-btn av-server"
        data-server="vdohide:25" data-vdohide-id="25"
        data-vdo-track-key="sony yay 2nd dub~[deadtoons] 2|tam|multi|0">Tamil</button>
      <button class="server-btn vdohide-server-btn av-server"
        data-server="vdohide:493" data-vdohide-id="493"
        data-vdo-track-key="japanese|jpn|sub|0">Japanese</button>
    </div>`;
  const servers = parseVdoHideServers(html);
  assert.equal(servers.length, 3);
  assert.deepEqual(servers.map((s) => s.lang), ["hindi", "tamil", "japanese"]);
  assert.equal(servers[0].id, "25");
  assert.equal(servers[1].name, "sony yay 2nd dub~[deadtoons] 2");
  const langs = buildLanguages(servers);
  assert.deepEqual(langs.map((l) => l.key), ["english", "hindi", "tamil"]);
});
