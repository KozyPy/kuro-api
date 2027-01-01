/**
 * Upstream access layer for the public AniVault endpoints + tiny in-memory
 * cache with in-flight de-duplication (each serverless instance keeps its own).
 */

const AV = "https://www.anivault.co";
// Cloudflare rate limits can apply per hostname; retry the apex host as a fallback.
const AV_HOSTS = ["https://www.anivault.co", "https://anivault.co"];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "UpstreamError";
    this.status = status || 502;
  }
}

function cleanHeaders(base, extra = {}) {
  const headers = {
    "User-Agent": UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: base + "/",
    Origin: base,
  };
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== "") headers[k] = v;
  }
  return headers;
}

function isAniVaultHost(hostname) {
  return hostname === "www.anivault.co" || hostname === "anivault.co";
}

/** Rewrite absolute AniVault URLs onto another host, keeping path + query. */
function pathOnHost(base, pathOrUrl) {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    try {
      const u = new URL(pathOrUrl);
      if (isAniVaultHost(u.hostname)) return base + u.pathname + u.search;
    } catch (_) {
      // fall through and use the URL as-is
    }
    return pathOrUrl;
  }
  return base + pathOrUrl;
}

function mappedReferer(base, referer) {
  if (!referer) return base + "/";
  if (/^https?:\/\//i.test(referer)) {
    try {
      const u = new URL(referer);
      if (isAniVaultHost(u.hostname)) return base + u.pathname + u.search;
    } catch (_) {
      // ignore malformed referer
    }
  }
  return referer;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: "follow" });
  } catch (err) {
    if (err && (err.name === "AbortError" || err.name === "TimeoutError")) {
      throw new UpstreamError(`Upstream timeout after ${timeoutMs}ms`, 504);
    }
    throw new UpstreamError(`Upstream request failed: ${err.message}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

function isRetryableStatus(status) {
  return status === 403 || status === 408 || status === 425 || status === 429 || status >= 500;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetch an AniVault URL. `path` may be absolute (http...) or site-relative.
 * On rate limits / transient failures retries once on the alternate host.
 */
async function avFetch(path, { referer, timeout = 10000, headers = {} } = {}) {
  const absolute = /^https?:\/\//i.test(path);
  let hosts = AV_HOSTS;
  if (absolute) {
    let hostIsAniVault = false;
    try {
      hostIsAniVault = isAniVaultHost(new URL(path).hostname);
    } catch (_) {
      hostIsAniVault = false;
    }
    hosts = hostIsAniVault ? AV_HOSTS : [null];
  }
  let lastError = null;
  let lastResponse = null;

  for (let attempt = 0; attempt < hosts.length; attempt += 1) {
    const base = hosts[attempt] || new URL(path).origin;
    const url = hosts[attempt] ? pathOnHost(base, path) : path;
    try {
      const res = await fetchWithTimeout(
        url,
        {
          headers: cleanHeaders(base, {
            Referer: mappedReferer(base, referer),
            ...headers,
          }),
        },
        timeout
      );
      if (res.ok) return res;
      lastResponse = res;
      if (!isRetryableStatus(res.status)) return res;
      try {
        await res.body?.cancel();
      } catch (_) {
        // ignore body cancel errors
      }
      lastError = new UpstreamError(
        `AniVault ${res.status} for ${path}`,
        res.status === 429 ? 503 : 502
      );
    } catch (err) {
      lastError = err;
    }
    if (attempt < hosts.length - 1) await sleep(350 + attempt * 350);
  }

  if (lastResponse && !isRetryableStatus(lastResponse.status)) return lastResponse;
  throw lastError || new UpstreamError(`AniVault request failed for ${path}`, 502);
}

async function avText(path, opts = {}) {
  const res = await avFetch(path, opts);
  const text = await res.text();
  if (!res.ok) {
    const status = res.status === 404 ? 404 : res.status === 429 ? 503 : 502;
    throw new UpstreamError(`AniVault ${res.status} for ${path}`, status);
  }
  return text;
}

async function avJson(path, opts = {}) {
  const text = await avText(path, opts);
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new UpstreamError(`AniVault returned invalid JSON for ${path}`, 502);
  }
}

// ------------------------------------------------------------------ cache

const store = new Map();
const inflight = new Map();
const MAX_ENTRIES = 500;
const STALE_TTL_MS = 6 * 60 * 60 * 1000;

function prune() {
  const now = Date.now();
  for (const [k, v] of store) {
    if ((v.staleUntil || v.expires) <= now) store.delete(k);
  }
  if (store.size <= MAX_ENTRIES) return;
  // Still too big? Drop oldest insertions (Map keeps insertion order).
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
}

/**
 * Memoize an async function result for `ttlMs`.
 * Rejections are not cached. Concurrent calls share one in-flight promise.
 * Expired values are kept for a while and served as a stale fallback if the
 * upstream refresh fails (e.g. upstream rate limits).
 * A cached `undefined`/`null` result is only reused when `cacheNull` is true.
 */
function cached(key, ttlMs, fn, { cacheNull = false } = {}) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expires > now) return Promise.resolve(hit.value);
  if (inflight.has(key)) return inflight.get(key);

  const promise = (async () => {
    try {
      const value = await fn();
      if (value !== undefined && value !== null && ttlMs > 0) {
        store.set(key, {
          value,
          expires: Date.now() + ttlMs,
          staleUntil: Date.now() + Math.max(STALE_TTL_MS, ttlMs),
        });
        prune();
      } else if (cacheNull && ttlMs > 0) {
        const expires = Date.now() + Math.min(ttlMs, 20000);
        store.set(key, { value: null, expires, staleUntil: expires });
        prune();
      }
      return value;
    } catch (err) {
      if (hit && (hit.staleUntil || hit.expires) > Date.now() && hit.value !== undefined && hit.value !== null) {
        // Back off briefly before trying the failing upstream again.
        hit.expires = Date.now() + Math.min(ttlMs > 0 ? ttlMs : 30000, 30000);
        prune();
        return hit.value;
      }
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, promise);
  return promise;
}

/** Run `promise` with a soft deadline; resolves to `fallback` when exceeded. */
function withDeadline(promise, ms, fallback = null) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

module.exports = {
  AV,
  UA,
  UpstreamError,
  avFetch,
  avText,
  avJson,
  cached,
  withDeadline,
};
