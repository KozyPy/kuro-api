/**
 * Public app update feed for KURO.
 *
 * Reads the latest GitHub release once and serves a small cached JSON payload
 * so every app launch can check for a mandatory update without hitting
 * GitHub's unauthenticated rate limit. Set UPDATE_MANDATORY=0 to make an
 * update optional (default: mandatory).
 */

const { httpJson, cached } = require("./upstream");

const REPO = "KozyPy/kuro-android";
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const FALLBACK_RELEASE_URL = `https://github.com/${REPO}/releases/latest`;

function pickRelease(json) {
  const obj = json && typeof json === "object" ? json : null;
  if (!obj) return null;
  const tag = String(obj.tag_name || "").trim();
  if (!tag) return null;
  const version = tag.replace(/^v/i, "").split(/[-+]/)[0].trim();
  if (!/^\d+/.test(version)) return null;

  const assets = Array.isArray(obj.assets) ? obj.assets : [];
  const apks = assets
    .map((a) => ({
      name: String((a && a.name) || ""),
      url: String((a && a.browser_download_url) || ""),
      size: Number((a && a.size) || 0),
    }))
    .filter((a) => a.url && /\.apk$/i.test(a.name));
  const apk =
    apks.find((a) => /^kuro-release-/i.test(a.name)) ||
    apks.find((a) => a.name === "app-release.apk") ||
    apks.find((a) => /release/i.test(a.name)) ||
    apks.find((a) => !/debug/i.test(a.name));
  if (!apk) return null;

  return {
    version,
    tagName: tag,
    apkUrl: apk.url,
    sizeBytes: apk.size,
    releaseUrl: String(obj.html_url || "") || FALLBACK_RELEASE_URL,
    mandatory: process.env.UPDATE_MANDATORY !== "0",
  };
}

async function getLatestUpdate() {
  return cached(
    "update:latest",
    10 * 60 * 1000,
    async () => {
      const data = await httpJson(RELEASES_API, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "KuroAPI-Updater",
        },
        timeout: 9000,
        retries: 1,
      });
      const info = pickRelease(data);
      if (!info) {
        const err = new Error("No installable release found");
        err.status = 502;
        throw err;
      }
      return { ...info, checkedAt: new Date().toISOString() };
    }
  );
}

module.exports = { getLatestUpdate, pickRelease };
