/**
 * Small HTTP + cache helpers shared by the catalog and stream providers.
 * No third-party backend is involved: every URL here is a public site/API
 * called directly from this service.
 */

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
  }
}

// --------------------------------------------------------------- cache

const store = new Map();
const MAX_ENTRIES = 600;

function prune() {
  if (store.size <= MAX_ENTRIES) return;
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expires <= now) store.delete(key);
  }
  // Still too large? Drop the oldest entries (Map keeps insertion order).
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/**
 * In-memory TTL cache. Concurrent callers for the same key share one loader
 * promise. By default resolved `null`/`undefined` values are not cached.
 */
function cached(key, ttlMs, loader, opts = {}) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit) {
    if (hit.expires > now) return hit.value;
    store.delete(key);
  }
  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      const cacheable = value != null || opts.cacheNull === true;
      if (cacheable && ttlMs > 0) {
        store.set(key, { value, expires: Date.now() + ttlMs });
        prune();
      } else {
        store.delete(key);
      }
      return value;
    })
    .catch((err) => {
      store.delete(key);
      throw err;
    });
  store.set(key, { value: promise, expires: now + ttlMs });
  return promise;
}

function cacheDel(prefix) {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (String(key).startsWith(prefix)) store.delete(key);
  }
}

function cacheSet(key, value, ttlMs) {
  if (!key || value == null) return;
  store.set(key, { value: Promise.resolve(value), expires: Date.now() + Math.max(0, ttlMs || 0) });
  prune();
}

// --------------------------------------------------------------- fetch

function timeoutSignal(ms, external) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, ms));
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return { controller, timer };
}

async function request(url, opts = {}) {
  const {
    method = "GET",
    headers = {},
    body,
    timeout = 10000,
    redirect = "follow",
    retries = 0,
    retryDelay = 600,
  } = opts;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const { controller, timer } = timeoutSignal(timeout);
    try {
      const res = await fetch(url, {
        method,
        body,
        redirect,
        signal: controller.signal,
        headers: {
          "User-Agent": DEFAULT_UA,
          Accept: "*/*",
          ...headers,
        },
      });
      if (!res.ok) {
        // 429/5xx are worth one short retry; other statuses fail immediately.
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < retries) {
          await new Promise((r) => setTimeout(r, retryDelay));
          continue;
        }
        const text = await res.text().catch(() => "");
        throw new UpstreamError(
          `Upstream ${res.status} for ${new URL(url).host}`,
          res.status === 404 ? 404 : res.status === 429 ? 503 : 502
        );
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (err instanceof UpstreamError && err.status !== 503) throw err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelay));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastErr instanceof UpstreamError) throw lastErr;
  const reason = lastErr && lastErr.name === "AbortError" ? "timeout" : lastErr && lastErr.message;
  throw new UpstreamError(`Upstream request failed for ${new URL(url).host}: ${reason}`, 503);
}

async function httpText(url, opts = {}) {
  const res = await request(url, opts);
  return res.text();
}

async function httpJson(url, opts = {}) {
  const text = await httpText(url, {
    ...opts,
    headers: { Accept: "application/json, text/plain, */*", ...(opts.headers || {}) },
  });
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new UpstreamError(`Invalid JSON from ${new URL(url).host}`, 502);
  }
}

async function httpBytes(url, opts = {}) {
  const res = await request(url, opts);
  return {
    status: res.status,
    headers: res.headers,
    body: Buffer.from(await res.arrayBuffer()),
  };
}

function withDeadline(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

module.exports = {
  DEFAULT_UA,
  UpstreamError,
  cached,
  cacheDel,
  cacheSet,
  request,
  httpText,
  httpJson,
  httpBytes,
  withDeadline,
};
