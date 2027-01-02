/**
 * Network diagnostics helper.
 *
 * Probes a small list of upstream hosts to report whether the current runtime
 * (local machine, Vercel function, CI runner) can reach them. Only the
 * reachability and status code are returned — never headers or credentials.
 */

const https = require("https");
const http = require("http");
const { URL } = require("url");

const DEFAULT_HOSTS = [
  "api.inmoviebox.com",
  "api6.aoneroom.com",
  "apig.inmoviebox.com",
  "apii.inmoviebox.com",
  "tv.aoneroom.com",
  "macdn.aoneroom.com",
  "pbcdn.aoneroom.com",
  "graphql.anilist.co",
  "www.vegamovies.pet",
  "www.fzmovies.cms",
  "www.5movierulz.mom",
  "ailok.pe",
  "www.ugc-video.com",
];

function probeOne(host, timeout = 8000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve({ host, ...result });
    };
    const timer = setTimeout(() => done({ reachable: false, note: "timeout" }), timeout);
    const client = host.startsWith("http://") ? http : https;
    let target;
    try {
      target = new URL(host.includes("://") ? host : `https://${host}/`);
    } catch (_) {
      clearTimeout(timer);
      return done({ reachable: false, note: "invalid host" });
    }
    const req = client.get(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        path: target.pathname + target.search,
        headers: { "User-Agent": "Kuro/diagnostics" },
        rejectUnauthorized: false,
      },
      (res) => {
        clearTimeout(timer);
        res.destroy();
        done({ reachable: true, status: res.statusCode, note: `HTTP ${res.statusCode}` });
      }
    );
    req.on("error", (err) => {
      clearTimeout(timer);
      done({ reachable: false, note: err.code || err.message });
    });
  });
}

async function probeHosts(hosts) {
  const list = hosts && hosts.length ? hosts : DEFAULT_HOSTS;
  return Promise.all(list.map((host) => probeOne(host)));
}

/**
 * Fetches a URL from the current runtime and returns a small snippet. Used to
 * verify upstream shapes from the deployed host (Vercel) without SSH access.
 */
async function probeFetch(url, maxLen = 1200) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        Accept: "application/json,text/html;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text().catch(() => "");
    return {
      ok: res.ok,
      status: res.status,
      ms: Date.now() - started,
      finalUrl: res.url,
      contentType: res.headers.get("content-type") || null,
      length: text.length,
      snippet: text.slice(0, Math.max(200, Math.min(20000, Number(maxLen) || 1200))),
    };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: err && (err.message || err.name) };
  }
}

/**
 * Signed mobile BFF health check: performs a guest login and one signed
 * subject fetch so deployments can confirm the mobile lane is reachable.
 */
async function probeMovieboxMobile() {
  const { _private } = require("./providers/moviebox");
  const token = await _private.getToken().catch(() => null);
  const url =
    "https://api6.aoneroom.com/wefeed-mobile-bff/subject-api/get?subjectId=2188973988783817112&host=moviebox.ph";
  const headers = _private.signedHeaders("GET", url, null, token);
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, snippet: text.slice(0, 240) };
  } catch (err) {
    return { ok: false, error: err && (err.message || err.name) };
  }
}

module.exports = { probeHosts, probeOne, probeFetch, probeMovieboxMobile, DEFAULT_HOSTS };
