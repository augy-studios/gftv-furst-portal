// Telegram Bot API over plain HTTPS, for the FURST bot: replies from the
// webhook, notifications from the daily cron, the channel post and staff alerts.
//
// Structured messages go out as real Rich Messages (Bot API 10.1,
// sendRichMessage) per telethon-richmessage-retrofit.md, adapted to the HTTP
// Bot API: every structured message is { markdown, fallback }, and when the
// rich send is refused the plain fallback goes out with sendMessage instead.

import { optionalEnv } from './env.js';

// The bot can be used only once both its token and its @username are set:
// the username builds the t.me deep link the site shows.
export function telegramConfigured() {
  return optionalEnv('TELEGRAM_BOT_TOKEN') !== '' && optionalEnv('TELEGRAM_BOT_USERNAME') !== '';
}

// The bot's @username without the "@", or null.
export function botUsername() {
  const name = optionalEnv('TELEGRAM_BOT_USERNAME').replace(/^@/, '').trim();
  return name === '' ? null : name;
}

// Where the channel posts go (-100... id or @name), or null when unset.
export function channelId() {
  const id = optionalEnv('TELEGRAM_CHANNEL_ID').trim();
  return id === '' ? null : id;
}

function describe(error) {
  if (error !== null && error !== undefined && error.message) {
    return error.message;
  }
  return String(error);
}

// One Bot API call. Returns Telegram's `result`. Throws when the token is
// missing or Telegram refuses, with the start of its answer in the message.
export async function callBot(method, payload) {
  const token = optionalEnv('TELEGRAM_BOT_TOKEN');
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not set');
  }
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`telegram ${method} ${response.status}: ${body.slice(0, 200)}`);
  }
  const json = await response.json().catch(() => ({}));
  return json.result;
}

// Plain text, no parse_mode. `extra` carries reply_markup and the like.
export function sendTelegram(chatId, text, extra = {}) {
  return callBot('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
}

// A rich message with its plain fallback. A rich failure never surfaces as an
// error: it is logged and the fallback is sent. Only a failing fallback throws.
export async function sendRichTelegram(chatId, rich, extra = {}) {
  if (!rich || !rich.fallback) {
    throw new Error('a rich message needs a plain fallback');
  }
  try {
    return await callBot('sendRichMessage', { chat_id: chatId, rich_message: { markdown: rich.markdown }, ...extra });
  } catch (error) {
    console.warn(`[furst] rich send failed, falling back: ${describe(error)}`);
    return sendTelegram(chatId, rich.fallback, extra);
  }
}

// Stops the button spinner, optionally with a short toast.
export function answerCallbackQuery(id, text = '', extra = {}) {
  const payload = { callback_query_id: id, ...extra };
  if (text) {
    payload.text = text;
  }
  return callBot('answerCallbackQuery', payload);
}

// Escape data for Rich Markdown, plus "<" so a stray one cannot open a tag.
// Literal markup written by the builders is not escaped.
const MARKDOWN_SPECIAL = /([\\*_~`|[\]#>=<])/g;
export function escapeMd(text) {
  return String(text).replace(MARKDOWN_SPECIAL, '\\$1');
}

// TELEGRAM_STAFF_CHAT_ID: a list, separated by commas, spaces or new lines, of
// numeric chat ids (groups are negative) or @names of public channels.
const NUMERIC_CHAT = /^-?\d{1,16}$/;
const NAMED_CHAT = /^@[A-Za-z0-9_]{5,32}$/;

export function staffChatTargets(raw = optionalEnv('TELEGRAM_STAFF_CHAT_ID')) {
  const targets = [];
  for (const entry of String(raw || '').split(/[\s,;]+/).filter(Boolean)) {
    if (!NUMERIC_CHAT.test(entry) && !NAMED_CHAT.test(entry)) {
      console.warn(`[furst] TELEGRAM_STAFF_CHAT_ID: skipping "${entry.slice(0, 40)}", not a chat id or @name`);
      continue;
    }
    if (!targets.includes(entry)) {
      targets.push(entry);
    }
  }
  return targets;
}

// Sends a staff alert (a string, or a { markdown, fallback } rich message) to
// every staff target. Returns how many it reached; 0 when alerts are off. A
// failure is logged, never thrown, so an alert cannot break the job it is about.
export async function notifyStaff(message) {
  const targets = staffChatTargets();
  if (targets.length === 0 || !optionalEnv('TELEGRAM_BOT_TOKEN')) {
    return 0;
  }
  const results = await Promise.all(targets.map(async (chatId) => {
    try {
      if (typeof message === 'string') {
        await sendTelegram(chatId, message);
      } else {
        await sendRichTelegram(chatId, message);
      }
      return true;
    } catch (error) {
      console.warn(`[furst] staff alert to ${chatId}: ${describe(error)}`);
      return false;
    }
  }));
  return results.filter(Boolean).length;
}
