/**
 * Upstream access layer for the public AniVault endpoints + tiny in-memory
 * cache with in-flight de-duplication (each serverless instance keeps its own).
 */

const AV = "https://www.anivault.co";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "UpstreamError";
    this.status = status || 502;
  }
}

function cleanHeaders(extra = {}) {
  const headers = {
    "User-Agent": UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: AV + "/",
    Origin: AV,
  };
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== "") headers[k] = v;
  }
  return headers;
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

/**
 * Fetch an AniVault URL. `path` may be absolute (http...) or site-relative.
 */
async function avFetch(path, { referer, timeout = 10000, headers = {} } = {}) {
  const url = path.startsWith("http") ? path : AV + path;
  const res = await fetchWithTimeout(
    url,
    { headers: cleanHeaders({ Referer: referer || AV + "/", ...headers }) },
    timeout
  );
  return res;
}

async function avText(path, opts = {}) {
  const res = await avFetch(path, opts);
  const text = await res.text();
  if (!res.ok) throw new UpstreamError(`AniVault ${res.status} for ${path}`, res.status === 404 ? 404 : 502);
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

function prune() {
  if (store.size <= MAX_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of store) {
    if (v.expires <= now) store.delete(k);
  }
  // Still too big? Drop oldest insertions (Map keeps insertion order).
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
}

/**
 * Memoize an async function result for `ttlMs`.
 * Rejections are not cached. Concurrent calls share one in-flight promise.
 * A cached `undefined`/`null` result is only reused when `cacheNull` is true.
 */
function cached(key, ttlMs, fn, { cacheNull = false } = {}) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expires > now) return Promise.resolve(hit.value);
  if (hit) store.delete(key);
  if (inflight.has(key)) return inflight.get(key);

  const promise = (async () => {
    try {
      const value = await fn();
      if (value !== undefined && value !== null && ttlMs > 0) {
        store.set(key, { value, expires: Date.now() + ttlMs });
        prune();
      } else if (cacheNull && ttlMs > 0) {
        store.set(key, { value: null, expires: Date.now() + Math.min(ttlMs, 20000) });
        prune();
      }
      return value;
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
