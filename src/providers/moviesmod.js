/**
 * MoviesMod fallback provider.
 *
 * MovieBox's own lanes only answer real MP4 files for movies; series come back
 * as a 23-second placeholder clip. MoviesMod (moviesmod.sbs + mmdl.fun) hosts
 * the same Hindi/Bollywood titles with direct, range-supported MP4 links, so
 * it acts as the series/stream fallback lane for the Kuro backend.
 *
 * Chain: moviesmod.sbs search -> /movie/<slug> page -> mmdl.fun episode link
 * -> /go/<token> 302 chain -> direct CDN MP4 (dl1.moviesdl.site etc.).
 */

const { httpText, cached, UpstreamError } = require("../upstream");

const MOD_ORIGIN = "https://moviesmod.sbs";
const MMDL_ORIGIN = "https://mmdl.fun";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function stripTags(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Search MoviesMod for a title; returns [{ slug, title }]. */
async function searchMoviesMod(query) {
  const text = String(query || "").trim().slice(0, 90);
  if (!text) return [];
  return cached(`moviesmod:search:${text.toLowerCase()}`, 10 * 60 * 1000, async () => {
    const html = await httpText(`${MOD_ORIGIN}/?q=${encodeURIComponent(text)}`, {
      headers: { "User-Agent": UA, Accept: "text/html" },
      timeout: 15000,
      retries: 1,
    });
    const out = [];
    const seen = new Set();
    const re = /href=["'](\/movie\/[a-z0-9-]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) && out.length < 8) {
      const slug = m[1].replace("/movie/", "");
      if (seen.has(slug)) continue;
      seen.add(slug);
      const title = stripTags(m[2]) || slug.replace(/-/g, " ");
      out.push({ slug, title });
    }
    // Also catch bare /movie/<slug> hrefs without anchor text.
    if (!out.length) {
      const re2 = /["'](\/movie\/[a-z0-9-]+)["']/gi;
      while ((m = re2.exec(html)) && out.length < 8) {
        const slug = m[1].replace("/movie/", "");
        if (seen.has(slug)) continue;
        seen.add(slug);
        out.push({ slug, title: slug.replace(/-/g, " ") });
      }
    }
    return out;
  });
}

/** Fetch a MoviesMod movie page; returns { title, description, links }. */
async function moviesmodPage(slug) {
  return cached(`moviesmod:page:${slug}`, 10 * 60 * 1000, async () => {
    const html = await httpText(`${MOD_ORIGIN}/movie/${slug}`, {
      headers: { "User-Agent": UA, Accept: "text/html" },
      timeout: 15000,
      retries: 1,
    });
    const desc =
      (html.match(/name=["']description["'][^>]*content=["']([^"']+)["']/i) || [])[1] || "";
    const title =
      (html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i) || [])[1] ||
      (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] ||
      slug.replace(/-/g, " ");
    const links = [
      ...new Set(
        [...html.matchAll(/href=["'](https?:\/\/mmdl\.fun\/download\/[^"']+)["']/gi)].map((m) =>
          m[1].replace(/&amp;/g, "&")
        )
      ),
    ];
    const image =
      (html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || [])[1] || "";
    return { slug, title: stripTags(title), description: stripTags(desc), links, image };
  });
}

/** Follow a mmdl.fun link's /go/<token> redirect chain to the direct file. */
async function resolveMmdlLink(href) {
  const page = await httpText(href, {
    headers: { "User-Agent": UA, Accept: "text/html" },
    timeout: 15000,
    retries: 1,
  });
  const tokens = [
    ...new Set(
      [...page.matchAll(/["'](\/go\/[A-Za-z0-9._-]+)["']/g)].map((m) => m[1])
    ),
  ];
  if (!tokens.length) return null;
  let url = `${MMDL_ORIGIN}${tokens[0]}`;
  let final = url;
  for (let i = 0; i < 6; i += 1) {
    const res = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: "*/*" },
      signal: AbortSignal.timeout(12000),
    }).catch(() => null);
    if (!res) break;
    const loc = res.headers.get("location");
    final = res.url || url;
    if (!loc) break;
    url = new URL(loc, url).toString();
    final = url;
  }
  // Verify the final URL really serves video bytes (range probe).
  try {
    const probe = await fetch(final, {
      headers: { "User-Agent": UA, Range: "bytes=0-1023" },
      signal: AbortSignal.timeout(12000),
    });
    const type = probe.headers.get("content-type") || "";
    const range = probe.headers.get("content-range") || "";
    const total = Number((range.match(/\/(\d+)$/) || [])[1]) || 0;
    if (probe.status === 206 || probe.status === 200) {
      if (/video|octet-stream|mp4|matroska/i.test(type) || /\.mp4|\.mkv/i.test(final)) {
        return { url: final, size: total, contentType: type };
      }
    }
    probe.body && probe.body.cancel && probe.body.cancel();
  } catch (_) {
    // Range probe failed; still return the resolved URL as best effort.
  }
  return { url: final, size: 0, contentType: "" };
}

function qualityFromUrl(url) {
  const m = String(url).match(/(2160|1440|1080|720|480|360)p/i);
  return m ? Number(m[1]) : 0;
}

/**
 * Resolve playable sources for one title/episode from MoviesMod.
 * Returns [{ url, resolution, size, provider }] — best resolution first.
 */
async function moviesmodStreamsFor(title, season = 1, episode = 1, opts = {}) {
  const clean = String(title || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(20\d{2})\b/g, " ")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
  const words = clean.split(/\s+/).filter((w) => w.length > 2);
  const results = await searchMoviesMod(title);
  if (!results.length) return [];
  // Prefer a slug that contains most title words.
  let best = results[0];
  let bestScore = -1;
  for (const r of results) {
    const slug = r.slug.toLowerCase();
    const score = words.reduce((n, w) => n + (slug.includes(w) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  const page = await moviesmodPage(best.slug);
  if (!page.links.length) return [];

  // Pick the episode link: series links carry ?ep=SxxEyy, movies ?v=<quality>.
  let pick = page.links[0];
  const wantEp = `S${season}E${episode}`.toUpperCase();
  const epRe = /ep=(S\d+E\d+)/i;
  let matched = null;
  for (const link of page.links) {
    const em = link.match(epRe);
    if (em && em[1].toUpperCase() === wantEp) {
      matched = link;
      break;
    }
  }
  if (matched) pick = matched;
  else {
    // Fall back to the first link for this episode index.
    const eps = page.links.filter((l) => epRe.test(l));
    if (eps.length) pick = eps[Math.min(episode - 1, eps.length - 1)];
  }

  const resolved = await resolveMmdlLink(pick);
  if (!resolved || !resolved.url) return [];
  const resolution = qualityFromUrl(resolved.url);
  const sizeMb = resolved.size ? `${Math.round(resolved.size / 1048576)} MB` : null;
  return [
    {
      url: resolved.url,
      resolution: resolution || 0,
      size: resolved.size,
      detail: `${resolution ? `${resolution}p` : "HD"}${sizeMb ? ` · ${sizeMb}` : ""} · MoviesMod`,
      provider: "moviesmod",
    },
  ];
}

module.exports = {
  searchMoviesMod,
  moviesmodPage,
  resolveMmdlLink,
  moviesmodStreamsFor,
  qualityFromUrl,
};