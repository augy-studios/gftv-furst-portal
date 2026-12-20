// Telegram Bot API over plain HTTPS, for the FURST bot: replies from the
// webhook, notifications from the daily cron, the channel post and staff alerts.
//
// Structured messages go out as real Rich Messages (Bot API 10.1,
// sendRichMessage) per telethon-richmessage-retrofit.md, adapted to the HTTP
// Bot API: every structured message is { markdown, fallback }, and when the
// rich send is refused the plain fallback goes out with sendMessage instead.

import { optionalEnv } from './env.js';

const REQUEST_TIMEOUT_MILLISECONDS = 10_000;
const MAX_RETRY_WAIT_SECONDS = 10;

// The bot can be used only once both its token and its @username are set:
// the username builds the t.me deep link the site shows.
export function telegramConfigured() {
  return optionalEnv('TELEGRAM_BOT_TOKEN') !== '' && optionalEnv('TELEGRAM_BOT_USERNAME') !== '';
}

// The bot's @username without the "@", or null.
export function botUsername() {
  const name = optionalEnv('TELEGRAM_BOT_USERNAME').replace(/^@/, '').trim();
  if (name === '') {
    return null;
  }
  return name;
}

// Where the channel posts go (-100... id or @name), or null when unset.
export function channelId() {
  const channel = optionalEnv('TELEGRAM_CHANNEL_ID').trim();
  if (channel === '') {
    return null;
  }
  return channel;
}

// The error's message, for logs. Never includes request payloads.
function describe(error) {
  if (error !== null && error !== undefined && error.message) {
    return error.message;
  }
  return String(error);
}

// Sends one request to the Bot API, giving up after the timeout so a hung
// connection cannot stall a whole batch.
function postToBot(token, method, payload) {
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
  });
}

// How long Telegram asked us to wait after a 429 answer, from 1 to 10 seconds.
// The body is read from a copy, so the caller can still read the original.
async function retryAfterSeconds(response) {
  const answer = await response.clone().json().catch(() => ({}));
  let asked = 0;
  if (answer.parameters) {
    asked = Number(answer.parameters.retry_after);
  }
  if (!Number.isFinite(asked) || asked < 1) {
    return 1;
  }
  return Math.min(asked, MAX_RETRY_WAIT_SECONDS);
}

// One Bot API call. Returns Telegram's `result`. Throws when the token is
// missing or Telegram refuses, with the start of its answer in the message.
export async function callBot(method, payload) {
  const token = optionalEnv('TELEGRAM_BOT_TOKEN');
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not set');
  }
  let response = await postToBot(token, method, payload);
  if (response.status === 429) {
    // Telegram says how long to wait; wait once, then try again.
    const waitSeconds = await retryAfterSeconds(response);
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
    response = await postToBot(token, method, payload);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`telegram ${method} ${response.status}: ${body.slice(0, 200)}`);
  }
  const answer = await response.json().catch(() => ({}));
  return answer.result;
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
export function answerCallbackQuery(callbackQueryId, text = '', extra = {}) {
  const payload = { callback_query_id: callbackQueryId, ...extra };
  if (text) {
    payload.text = text;
  }
  return callBot('answerCallbackQuery', payload);
}

// characters that Rich Markdown treats as markup, plus "<"
const MARKDOWN_SPECIAL = /([\\*_~`|[\]#>=<])/g;

// Escape data for Rich Markdown, plus "<" so a stray one cannot open a tag.
// Literal markup written by the builders is not escaped.
export function escapeMarkdown(text) {
  return String(text).replace(MARKDOWN_SPECIAL, '\\$1');
}

// a numeric chat id; groups are negative
const NUMERIC_CHAT = /^-?\d{1,16}$/;
// the @name of a public channel
const NAMED_CHAT = /^@[A-Za-z0-9_]{5,32}$/;

// The chat ids and @names in TELEGRAM_STAFF_CHAT_ID (or in `rawList`), a list
// separated by commas, spaces or new lines. Bad entries are skipped with a
// warning; duplicates are dropped.
export function staffChatTargets(rawList = optionalEnv('TELEGRAM_STAFF_CHAT_ID')) {
  const targets = [];
  let listText = '';
  if (rawList) {
    listText = String(rawList);
  }
  for (const entry of listText.split(/[\s,;]+/).filter(Boolean)) {
    if (!NUMERIC_CHAT.test(entry) && !NAMED_CHAT.test(entry)) {
      console.warn('[furst] TELEGRAM_STAFF_CHAT_ID: skipping an entry that is not a chat id or @name');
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
  const results = await Promise.all(targets.map(async (chatId, targetIndex) => {
    try {
      if (typeof message === 'string') {
        await sendTelegram(chatId, message);
      } else {
        await sendRichTelegram(chatId, message);
      }
      return true;
    } catch (error) {
      console.warn(`[furst] staff alert ${targetIndex + 1} failed: ${describe(error)}`);
      return false;
    }
  }));
  return results.filter(Boolean).length;
}
