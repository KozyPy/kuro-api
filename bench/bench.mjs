/**
 * Benchmark harness for the Kuro API catalog + parser hot paths.
 *
 * It exercises the pure functions that run on every request (AniList response
 * normalisation, id handling, language maps, stream shape building) so a
 * profiler can attribute time to real code.
 *
 * Run: node bench/bench.mjs [iterations]
 */

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { performance } from "node:perf_hooks";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const parsers = require(path.join(root, "src/parsers.js"));
const stream = require(path.join(root, "src/stream.js"));

const iterations = Number(process.argv[2] || 400);

// A representative AniList media record with the fields the catalog asks for.
const mediaList = Array.from({ length: 24 }, (_, i) => ({
  id: 1000 + i,
  idMal: i % 3 === 0 ? null : 5000 + i,
  title: { romaji: `Anime Title ${i}`, english: `Anime Title ${i} EN`, native: `アニメ ${i}` },
  coverImage: { large: `https://img.example/${i}.jpg`, extraLarge: `https://img.example/${i}x.jpg` },
  averageScore: 60 + (i % 40),
  format: ["TV", "MOVIE", "OVA", "ONA"][i % 4],
  seasonYear: 2015 + (i % 10),
  episodes: 12 + i,
  genres: ["Action", "Comedy", "Drama"],
  description: "Lorem ipsum dolor sit amet. ".repeat(20),
  status: "FINISHED",
  popularity: 1000 - i,
  isAdult: false,
  studios: { edges: [{ node: { name: "Studio A" }, isMain: true }] },
  characters: { edges: [] },
  relations: { edges: [] },
  recommendations: { nodes: [] },
  nextAiringEpisode: null,
}));

const saltLangs = ["Hindi", "Tamil", "Telugu", "Malayalam", "Kannada", "Bengali", "English"];
const zokoLangs = [
  { key: "japanese" },
  { key: "english" },
  { key: "hindi" },
  { key: "spanish" },
];

let checksum = 0;

function oneIteration() {
  // 1. Normalise each media record into the catalog's card shape.
  for (const media of mediaList) {
    const card = parsers.normalizeAnime(media);
    if (card) checksum += card.id.length;
  }

  // 2. Home rows: hero banner + top-10 list.
  for (const media of mediaList) {
    const hero = parsers.heroFromMedia(media);
    if (hero) checksum += hero.id.length;
  }
  const top10 = parsers.top10FromMedia(mediaList);
  checksum += top10.length;

  // 3. Id handling: fallback ids are used whenever MAL has no id.
  for (const media of mediaList) {
    if (!media.idMal) {
      const fallback = parsers.FALLBACK_ID_OFFSET + media.id;
      checksum += parsers.anilistIdFromFallback(fallback);
    }
  }

  // 4. Language tab mapping (runs on every stream request).
  const langs = stream.buildLanguages({ saltLangs, zokoLangs });
  checksum += langs.length;

  // 5. Subtitle + timing mapping.
  const subs = parsers.mapSubtitles(
    [
      { lan: "English", lanName: "English", url: "https://cdn.example/en.vtt" },
      { lan: "Hindi", lanName: "Hindi", url: "https://cdn.example/hi.vtt" },
    ],
    "japanese"
  );
  checksum += subs.length;
}

const started = performance.now();
for (let i = 0; i < iterations; i += 1) {
  oneIteration();
}
const elapsed = performance.now() - started;

// Timing goes to stderr so stdout stays deterministic: profilers compare stdout
// between runs to prove the workload took the same code path.
console.log(JSON.stringify({ iterations, checksum }));
console.error(
  JSON.stringify({
    iterations,
    ms: Number(elapsed.toFixed(2)),
    msPerIteration: Number((elapsed / iterations).toFixed(4)),
    opsPerSecond: Math.round((iterations / elapsed) * 1000),
  })
);
