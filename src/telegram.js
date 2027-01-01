/**
 * Tiny Telegram notifier for Kuro install/update messages.
 *
 * The bot token and destination chat stay in environment variables so no
 * secret is committed to the repository:
 *   TELEGRAM_BOT_TOKEN       bot token from @BotFather
 *   TELEGRAM_CHAT_ID         channel @name, numeric chat id, or install id
 *   TELEGRAM_INSTALL_CHAT_ID optional separate chat for install notifications
 */

const { httpJson, UpstreamError } = require("./upstream");

const DEFAULT_CHANNEL = "@KuroOfflical";

function telegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN);
}

function installChatId() {
  return (
    process.env.TELEGRAM_INSTALL_CHAT_ID ||
    process.env.TELEGRAM_CHAT_ID ||
    DEFAULT_CHANNEL
  );
}

async function sendTelegram(text, chatId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    const err = new UpstreamError("Telegram bot token is not configured", 503);
    err.soft = true;
    throw err;
  }
  const target = String(chatId || installChatId()).trim();
  if (!target) {
    const err = new UpstreamError("Telegram chat id is not configured", 503);
    err.soft = true;
    throw err;
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const body = new URLSearchParams({
    chat_id: target,
    text: String(text).slice(0, 3900),
    disable_web_page_preview: "true",
  }).toString();
  return httpJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    timeout: 12000,
    retries: 1,
  }).then((json) => {
    if (!json || json.ok !== true) {
      throw new UpstreamError(`Telegram send failed: ${(json && json.description) || "unknown"}`, 502);
    }
    return json;
  });
}

function installMessage(payload = {}) {
  const version = String(payload.version || payload.versionName || "unknown").replace(/^v/i, "") || "unknown";
  const build = payload.build || payload.buildCode || "?";
  const device = String(payload.device || payload.model || "Android device").slice(0, 80);
  const source = String(payload.source || "install").slice(0, 40);
  const installId = String(payload.installId || payload.anonymousId || "")
    .slice(0, 80)
    .replace(/[^A-Za-z0-9._:-]/g, "");
  return [
    "Kuro app installed / updated",
    `Version: v${version} (build ${build})`,
    `Device: ${device}`,
    `Event: ${source}`,
    installId ? `Install id: ${installId}` : null,
    `Time: ${new Date().toISOString()}`,
  ].filter(Boolean).join("\n");
}

module.exports = {
  telegramConfigured,
  installChatId,
  sendTelegram,
  installMessage,
  DEFAULT_CHANNEL,
};
