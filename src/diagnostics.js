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

module.exports = { probeHosts, probeOne, DEFAULT_HOSTS };
