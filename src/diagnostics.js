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
 * Performs a raw signed guest-login request and reports the raw status,
 * selected response headers and a body snippet. Used to tell an IP/edge
 * block apart from a signature problem.
 */
async function probeRawLogin(base) {
  const mb = require("./providers/moviebox");
  const p = mb._private;
  const url = `${base}/wefeed-mobile-bff/user-api/visitor-login`;
  const body = JSON.stringify({});
  const headers = p.signedHeaders("POST", url, body, null);
  const started = Date.now();
  try {
    const res = await fetch(url, { method: "POST", headers, body, redirect: "manual" });
    const text = await res.text().catch(() => "");
    return {
      base,
      ok: res.ok,
      status: res.status,
      ms: Date.now() - started,
      server: res.headers.get("server") || null,
      cfRay: res.headers.get("cf-ray") || null,
      contentType: res.headers.get("content-type") || null,
      body: text.substring(0, 400),
    };
  } catch (err) {
    return { base, ok: false, ms: Date.now() - started, error: err && (err.message || err.name), cause: err && err.cause && err.cause.code };
  }
}


/**
 * Fetches a URL from the current runtime and returns a small snippet so
 * upstream page structure can be inspected from a different network.
 */
async function probeFetch(url, maxLen = 1500, wantLinks = false) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text().catch(() => "");
    const titleMatch = text.match(/<title[^>]*>([^<]*)<\/title>/i);
    const cleaned = text
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");
    let links = [];
    if (wantLinks) {
      const re = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      const seen = new Set();
      let m;
      while ((m = re.exec(text)) && links.length < 250) {
        const href = m[1];
        const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
        const key = href + "|" + label;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({ href, text: label });
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      ms: Date.now() - started,
      finalUrl: res.url,
      contentType: res.headers.get("content-type") || null,
      length: text.length,
      title: titleMatch ? titleMatch[1].trim().slice(0, 160) : null,
      links,
      snippet: cleaned.slice(0, Math.max(200, Math.min(120000, Number(maxLen) || 1500))),
    };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: err && (err.message || err.name) };
  }
}

/**
 * Tests whether a public relay/proxy service can reach the MovieBox API from
 * the current network. Used to work around region-blocked deployments.
 */
async function probeRelays() {
  const mb = require("./providers/moviebox");
  const p = mb._private;
  const target = "https://api.inmoviebox.com/wefeed-mobile-bff/user-api/visitor-login";
  const relays = [
    ["allorigins-raw", (t) => `https://api.allorigins.win/raw?url=${encodeURIComponent(t)}`],
    ["allorigins-get", (t) => `https://api.allorigins.win/get?url=${encodeURIComponent(t)}`],
    ["corsproxy-io", (t) => `https://corsproxy.io/?url=${encodeURIComponent(t)}`],
    ["codetabs", (t) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(t)}`],
    ["whateverorigin", (t) => `https://www.whateverorigin.org/get?url=${encodeURIComponent(t)}`],
    ["corsfix", (t) => `https://proxy.corsfix.com/?${encodeURIComponent(t)}`],
    ["corslol", (t) => `https://api.cors.lol/?url=${encodeURIComponent(t)}`],
    ["corseuorg", (t) => `https://cors.eu.org/${t}`],
    ["corsproxyorg", (t) => `https://corsproxy.org/?${encodeURIComponent(t)}`],
    ["crossoriginme", (t) => `https://crossorigin.me/${t}`],
    ["codetabsraw", (t) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(t)}`],
    ["worker1", (t) => `https://test.cors.workers.dev/?${t}`],
  ];
  const body = JSON.stringify({});
  const results = [];
  for (const [name, build] of relays) {
    const url = build(target);
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "*/*" },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text().catch(() => "");
      const hit = /"token"|visitor-login|"code"/i.test(text) && !/FORBIDDEN/i.test(text);
      results.push({
        name,
        url: url.substring(0, 120),
        ok: hit,
        status: res.status,
        ms: Date.now() - started,
        snippet: text.substring(0, 160).replace(/\s+/g, " "),
      });
    } catch (err) {
      results.push({
        name,
        url: url.substring(0, 120),
        ok: false,
        ms: Date.now() - started,
        error: err && (err.cause && err.cause.code ? err.cause.code : err.message || err.name),
      });
    }
  }
  return results;
}


/**
 * Fetches a URL from the current runtime and returns a small snippet so
 * upstream page structure can be inspected from a different network.
 */
async function probeFetch(url, maxLen = 1500, wantLinks = false) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text().catch(() => "");
    const titleMatch = text.match(/<title[^>]*>([^<]*)<\/title>/i);
    const cleaned = text
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");
    let links = [];
    if (wantLinks) {
      const re = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      const seen = new Set();
      let m;
      while ((m = re.exec(text)) && links.length < 250) {
        const href = m[1];
        const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
        const key = href + "|" + label;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({ href, text: label });
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      ms: Date.now() - started,
      finalUrl: res.url,
      contentType: res.headers.get("content-type") || null,
      length: text.length,
      title: titleMatch ? titleMatch[1].trim().slice(0, 160) : null,
      links,
      snippet: cleaned.slice(0, Math.max(200, Math.min(120000, Number(maxLen) || 1500))),
    };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: err && (err.message || err.name) };
  }
}

/**
 * Tests whether a public relay/proxy service can reach the MovieBox API from
 * the current network, using a GET endpoint. Any JSON reply from MovieBox
 * (including "miss token") proves the relay got through.
 */
async function probeRelaysGet() {
  const target = "https://api.inmoviebox.com/wefeed-mobile-bff/subject-api/get?subjectId=977486567826752424";
  const relays = [
    ["allorigins-raw", (t) => `https://api.allorigins.win/raw?url=${encodeURIComponent(t)}`],
    ["allorigins-get", (t) => `https://api.allorigins.win/get?url=${encodeURIComponent(t)}`],
    ["codetabs", (t) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(t)}`],
    ["whateverorigin", (t) => `https://www.whateverorigin.org/get?url=${encodeURIComponent(t)}`],
    ["corsproxy-io", (t) => `https://corsproxy.io/?url=${encodeURIComponent(t)}`],
    ["corsfix", (t) => `https://proxy.corsfix.com/?${t}`],
    ["corsproxyorg", (t) => `https://corsproxy.org/?${encodeURIComponent(t)}`],
    ["corseuorg", (t) => `https://cors.eu.org/${t}`],
    ["r.jina.ai", (t) => `https://r.jina.ai/${t}`],
    ["jina-reader", (t) => `https://r.jina.ai/${t}`],
    ["wayback-save", (t) => `https://web.archive.org/save/${t}`],
    ["textance", (t) => `https://api.scrapingant.com/v2/general?url=${encodeURIComponent(t)}`],
    ["proxy-scraper", (t) => `https://api.allorigins.win/raw?url=${encodeURIComponent(t)}`],
    ["cloudflare-cors", (t) => `https://test.cors.workers.dev/?${t}`],
    ["cors-anywhere-az", (t) => `https://cors-anywhere.azm.workers.dev/${t}`],
    ["thingproxy2", (t) => `https://cors.iamnd.eu.org/${t}`],
    ["corsproxyio2", (t) => `https://corsproxy.io/?${encodeURIComponent(t)}`],
    ["yacdn", (t) => `https://yacdn.org/proxy/${t}`],
    ["translate-proxy", (t) => `https://translate.googleapis.com/translate_a/t?client=te&format=html&v=1.0&q=${encodeURIComponent(t)}`],
  ];
  const results = [];
  for (const [name, build] of relays) {
    const url = build(target);
    const started = Date.now();
    try {
      const res = await fetch(url, {
        headers: { Accept: "*/*", "User-Agent": "Mozilla/5.0" },
        redirect: "follow",
        signal: AbortSignal.timeout(20000),
      });
      const text = await res.text().catch(() => "");
      const reached = /"code"\s*:\s*(0|4\d\d|200)/.test(text) || /subjectId|miss token|FORBIDDEN/i.test(text);
      results.push({
        name,
        ok: reached,
        status: res.status,
        ms: Date.now() - started,
        snippet: text.substring(0, 180).replace(/\s+/g, " "),
      });
    } catch (err) {
      results.push({
        name,
        ok: false,
        ms: Date.now() - started,
        error: err && (err.cause && err.cause.code ? err.cause.code : err.message || err.name),
      });
    }
  }
  return results;
}

/**
 * Runs the real signed MovieBox guest-login + list flow and reports what
 * happened, so the deployment's network path can be debugged remotely.
 */
async function probeMoviebox() {
  const steps = [];
  const mb = require("./providers/moviebox");
  const p = mb._private;
  const bases = (process.env.MB_API_BASES
    ? process.env.MB_API_BASES.split(",").map((h) => h.trim()).filter(Boolean)
    : ["https://api.inmoviebox.com", "https://api6.aoneroom.com", "https://apig.inmoviebox.com", "https://apii.inmoviebox.com"]);
  let token = null;
  for (const base of bases) {
    try {
      token = await p.fetchGuestToken(base);
      steps.push({ step: "guest-login", ok: true, host: base, tokenLength: String(token).length });
      break;
    } catch (err) {
      steps.push({ step: "guest-login", ok: false, host: base, error: err && err.message });
    }
  }
  if (!token) return { ok: false, steps };
  try {
    const json = await p.mbRequest("/wefeed-mobile-bff/subject-api/list", "POST", {
      page: 1,
      perPage: 5,
      subjectType: 1,
      sort: "RECOMMEND",
    });
    const data = (json && json.data) || {};
    const items = data.items || data.list || [];
    steps.push({
      step: "list",
      ok: true,
      code: json && json.code,
      items: items.length,
      first: items[0] ? { id: items[0].subjectId, title: items[0].title } : null,
    });
  } catch (err) {
    steps.push({ step: "list", ok: false, error: err && err.message, status: err && err.status });
  }
  try {
    const subject = await p.getSubject("977486567826752424");
    steps.push({ step: "get", ok: Boolean(subject), title: subject && subject.title });
  } catch (err) {
    steps.push({ step: "get", ok: false, error: err && err.message, status: err && err.status });
  }
  return { ok: steps.every((s) => s.ok), steps };
}

module.exports = {
  probeFetch, probeHosts, probeOne, probeMoviebox, probeRawLogin, probeRelays, probeRelaysGet, DEFAULT_HOSTS };
