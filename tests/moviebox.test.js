const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isMovieboxId,
  movieboxCard,
  mapEpisode,
  episodePlan,
  isDecoyUrl,
  streamFromSignCookie,
  mediaUrlFromHtml,
  sourcePageCandidates,
  _private,
} = require("../src/providers/moviebox");

test("MovieBox ids are distinguished from MAL and AniList fallback ids", () => {
  assert.equal(isMovieboxId("977486567826752424"), true);
  assert.equal(isMovieboxId("1358939779294970704"), true);
  assert.equal(isMovieboxId("20"), false);
  assert.equal(isMovieboxId("900000020"), false);
});

test("MovieBox card maps movie and series subjects", () => {
  const movie = movieboxCard({
    subjectId: "977486567826752424",
    subjectType: 1,
    title: "Inception [Hindi]",
    releaseDate: "2010-09-01",
    cover: { url: "https://cdn.example/inception.jpg" },
    imdbRatingValue: "8.8",
  });
  assert.equal(movie.id, "977486567826752424");
  assert.equal(movie.title, "Inception");
  assert.equal(movie.type, "MOVIE");
  assert.equal(movie.year, 2010);
  assert.equal(movie.episodes, 1);
  assert.equal(movie.score, 8.8);

  const series = movieboxCard({
    subjectId: "1382465867459478920",
    subjectType: 2,
    title: "Breaking Bad",
    releaseDate: "2008",
    updateInfo: { maxEp: 7, maxSe: 5 },
  });
  assert.equal(series.type, "TV");
  assert.equal(series.episodes, 7);
});

test("MovieBox episode plan maps global episode numbers to season and episode", () => {
  const plan = episodePlan(
    { subjectType: 2 },
    [
      { season: 1, episodes: 7 },
      { season: 2, episodes: 13 },
    ]
  );
  assert.equal(plan.total, 20);
  assert.deepEqual(mapEpisode(plan, 1), { season: 1, episode: 1 });
  assert.deepEqual(mapEpisode(plan, 7), { season: 1, episode: 7 });
  assert.deepEqual(mapEpisode(plan, 8), { season: 2, episode: 1 });
  assert.deepEqual(mapEpisode(plan, 20), { season: 2, episode: 13 });
  assert.deepEqual(mapEpisode(plan, 99), { season: 2, episode: 13 });

  const movie = episodePlan({ subjectType: 1 }, []);
  assert.equal(movie.total, 1);
  assert.deepEqual(mapEpisode(movie, 1), { season: 0, episode: 0 });
});

test("MovieBox placeholder stream is filtered from real sources", () => {
  assert.equal(isDecoyUrl("https://macdn.aoneroom.com/other/2026/10/10/placeholder.mp4"), true);
  assert.equal(isDecoyUrl("https://bcdn.hakunaymatata.com/cms/movie.mp4?sign=a&t=1"), false);
  assert.equal(isDecoyUrl("not a url"), true);

  const decoded = streamFromSignCookie({
    format: "DASH",
    signCookie: `Edge-Cache-Cookie=urlprefix=${Buffer.from("https://sbcdn2.hakunaymatata.com/dash/example").toString("base64")}:sign=abc`,
  });
  assert.equal(decoded, "https://sbcdn2.hakunaymatata.com/dash/example/index.mpd");
});

test("MovieBox HTML extractor finds direct media URLs and ignores decoys", () => {
  const html = `
    <a href="https://cdn.example/movie-720p.mp4?sign=a">Download</a>
    <video data-src="https://cdn.example/movie.m3u8"></video>
    <source src="https://macdn.aoneroom.com/other/placeholder.mp4">
  `;
  const urls = mediaUrlFromHtml(html);
  assert.equal(urls.length, 2);
  assert.ok(urls.includes("https://cdn.example/movie-720p.mp4?sign=a"));
  assert.ok(urls.includes("https://cdn.example/movie.m3u8"));
});

test("MovieBox request signature uses the canonical mobile BFF format", () => {
  const canonical = _private.canonicalString(
    "GET",
    "https://api.inmoviebox.com/wefeed-mobile-bff/subject-api/get?subjectId=123&page=1",
    null,
    1798812395561
  );
  assert.equal(
    canonical,
    [
      "GET",
      "application/json",
      "application/json",
      "",
      "1798812395561",
      "",
      "/wefeed-mobile-bff/subject-api/get?page=1&subjectId=123",
    ].join("\n")
  );

  const headers = _private.signedHeaders("POST", "https://api.inmoviebox.com/test", '{"a":1}', "token123");
  assert.equal(headers.Authorization, "Bearer token123");
  assert.match(headers["X-Client-Token"], /^\d+,[a-f0-9]{32}$/);
  assert.match(headers["X-Tr-Signature"], /^\d+\|2\|[A-Za-z0-9+/]{16,}={0,2}$/);
});

test("MovieBox resource mapping keeps resolution, codec and duration", () => {
  const stream = _private.resourceToStream({
    url: "https://bcdn.hakunaymatata.com/cms/movie.mp4?sign=a&t=1",
    resolution: 720,
    codecName: "hevc",
    duration: 3486,
  });
  assert.equal(stream.kind, "mp4");
  assert.equal(stream.detail, "720p · hevc · 58 min");
  assert.equal(stream.url, "https://bcdn.hakunaymatata.com/cms/movie.mp4?sign=a&t=1");

  const hls = _private.resourceToStream({
    url: "https://bcdn.hakunaymatata.com/cms/movie.m3u8?sign=a&t=1",
    format: "HLS",
  });
  assert.equal(hls.kind, "hls");
});

test("sourcePageCandidates collects resource sourceUrl and detector links, skipping decoys", () => {
  const resources = [
    { sourceUrl: "https://example.com/a.html", resourceLink: "https://macdn.aoneroom.com/other/x.mp4" },
  ];
  const subject = {
    resourceDetectors: [
      {
        resourceLink: "https://example.com/b.html",
        resolutionList: [
          { sourceUrl: "https://example.com/c.html", resourceLink: "https://macdn.aoneroom.com/other/y.mp4" },
        ],
      },
    ],
  };
  const pages = sourcePageCandidates(subject, resources);
  assert.deepEqual([...pages].sort(), [
    "https://example.com/a.html",
    "https://example.com/b.html",
    "https://example.com/c.html",
  ]);
});

test("sourcePageCandidates returns empty when nothing usable is available", () => {
  assert.deepEqual(sourcePageCandidates(null, []), []);
  assert.deepEqual(
    sourcePageCandidates({ resourceDetectors: [{ resourceLink: "https://macdn.aoneroom.com/other/x.mp4" }] }, []),
    []
  );
});
