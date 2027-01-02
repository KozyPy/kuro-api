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
  isVerifiedMovieStream,
  h5PlayHeaders,
  h5ItemCard,
  pickDubEntry,
  movieboxLanguages,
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

test("MovieBox verification rejects dummy ad/trailer clips and accepts real movies", () => {
  const { isVerifiedMovieStream } = require("../src/providers/moviebox");
  // 23-second, ~0.8 MB placeholder served on macdn .../other/
  assert.equal(
    isVerifiedMovieStream(
      { url: "https://macdn.aoneroom.com/other/2026/10/10/x.mp4", duration: 23, size: 824720 },
      7680
    ),
    false
  );
  // Same short placeholder even if it were hosted elsewhere.
  assert.equal(
    isVerifiedMovieStream(
      { url: "https://bcdnxw.hakunaymatata.com/tran-audio/x.mp4", duration: 23, size: 824720 },
      7680
    ),
    false
  );
  // Trailer-length clip on an unknown title is still rejected.
  assert.equal(
    isVerifiedMovieStream(
      { url: "https://bcdnxw.hakunaymatata.com/tran-audio/trailer.mp4", duration: 121, size: 5001909 },
      0
    ),
    false
  );
  // Real feature-length stream matching metadata duration.
  assert.equal(
    isVerifiedMovieStream(
      {
        url: "https://bcdnxw.hakunaymatata.com/tran-audio/20250609/x.mp4",
        duration: 7675,
        size: 418170977,
      },
      7680
    ),
    true
  );
  // Duration mismatch (e.g. 10-minute preview for a 2-hour movie).
  assert.equal(
    isVerifiedMovieStream(
      { url: "https://bcdnxw.hakunaymatata.com/tran-audio/p.mp4", duration: 600, size: 120000000 },
      7200
    ),
    false
  );
});

test("MovieBox web play headers unlock the real streams", () => {
  const headers = h5PlayHeaders("deadpool-and-wolverine-hindi-O3V3YTRrJr");
  assert.equal(headers.Referer, "https://moviebox01.com/detail/deadpool-and-wolverine-hindi-O3V3YTRrJr");
  assert.equal(headers["X-Vip-Restrict"], "0");
  assert.equal(headers["x-fetc-url"], "h5sec\u00a0");
  assert.equal(headers["x-fetch-thief"], "everyday\u00a0");
  assert.equal(headers["x-fetch-thief1"], "everyday1\u00a0");
});

test("MovieBox picks dub language variants and lists languages", () => {
  const dubs = [
    { subjectId: "8319000940355404624", lanName: "Original Audio", lanCode: "en", original: true, type: 0, detailPath: "dp-en" },
    { subjectId: "6651645794753856824", lanName: "Arabic sub", lanCode: "ar", original: false, type: 1, detailPath: "dp-ar-sub" },
    { subjectId: "375424786782110040", lanName: "Hindi dub", lanCode: "hi", original: false, type: 0, detailPath: "dp-hi" },
    { subjectId: "6430926321069052240", lanName: "esla dub", lanCode: "esla", original: false, type: 0, detailPath: "dp-es" },
  ];
  const detail = { id: "375424786782110040", _dubs: dubs };
  assert.equal(pickDubEntry(dubs, "dub", "hindi").subjectId, "375424786782110040");
  assert.equal(pickDubEntry(dubs, "sub", "japanese").subjectId, "8319000940355404624");
  assert.equal(pickDubEntry(dubs, "dub", "spanish").subjectId, "6430926321069052240");
  assert.deepEqual(
    movieboxLanguages(detail).map((l) => l.key),
    ["english", "hindi", "spanish"]
  );
});

test("MovieBox H5 item cards keep language tags and skip music rows", () => {
  const card = h5ItemCard({
    subjectId: "5694835473294706112",
    subjectType: 1,
    title: "Jawan [Hindi]",
    releaseDate: "2023-09-07",
    imdbRatingValue: "7.0",
    cover: { url: "https://pbcdn.example/jawan.jpg" },
    detailPath: "jawan-hindi-aflid4epGM6",
  });
  assert.equal(card.title, "Jawan [Hindi]");
  assert.equal(card.type, "MOVIE");
  assert.equal(card.year, 2023);
  assert.equal(card.image, "https://pbcdn.example/jawan.jpg");
  // subjectType 6 is a music/playlist row and must not show up as a movie.
  assert.equal(h5ItemCard({ subjectId: "5289741957596595544", subjectType: 6, title: "DJ Mix" }), null);
});
