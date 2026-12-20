// POST /api/telegram/webhook, called by Telegram for every bot update.
//
// Telegram proves the call is genuine by echoing the secret_token given to
// setWebhook (scripts/telegram-setup.mjs) in the X-Telegram-Bot-Api-Secret-Token
// header. It is compared in constant time. Always answers 200 once the secret
// matched, so Telegram does not retry an update that was understood and refused.
//
// Commands (private chats only; /chatid also works in groups):
//   /start [token]   welcome, or link this chat to a device from the site
//   /help            the command list
//   /week            cons this week (ongoing or starting in the next 7 days)
//   /search <text>   find cons, with Follow / Unfollow buttons
//   /follow <text>   /unfollow <text>   /following
//   /digest /changes /reminders /new /bilingual  on|off
//   /regions <codes|all>   countries for the digest and for new cons
//   /settings  /language <code>  /unlink  /stop  /chatid
//
// A chat linked to a device uses that device's prefs, managed on the site;
// commands that change prefs there answer so and suggest /unlink.
//
// The logic lives in handleUpdate(update, deps) so tests can run it with a
// fake KV and fake Telegram; the route builds the real deps on demand.

import { route, readJson, send } from '../_lib/http.js';
import { optionalEnv } from '../_lib/env.js';
import { safeEqual } from '../_lib/crypto.js';
import { parsePrefs, parseLocale, isConId, LOCALES, MAX_FOLLOWS } from '../_lib/prefs.js';
import { todayInSingapore } from '../_lib/dates.js';
import { weekendCons, digestTelegram, formatDates, DEFAULT_PROMO_URL } from '../_lib/messages.js';

const SEARCH_LIMIT = 8;
const COMMANDS = ['start', 'help', 'week', 'search', 'follow', 'unfollow', 'following', 'digest', 'changes', 'reminders', 'new', 'bilingual', 'regions', 'settings', 'language', 'unlink', 'stop', 'chatid'];
const TOGGLES = { digest: 'digest', changes: 'changes', reminders: 'reminders', new: 'newCons', bilingual: 'digestBilingual' };
const LANGUAGE_MAP = { zh: 'zh', ms: 'ms', ta: 'ta', tl: 'tl', fil: 'tl', id: 'id', in: 'id', en: 'en' };

// "/search@FurstBot  sakura" -> { cmd: 'search', arg: 'sakura' }; null when not a command.
export function parseCommand(text) {
  const match = String(text || '').trim().match(/^\/([A-Za-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (!match) {
    return null;
  }
  return { cmd: match[1].toLowerCase(), arg: (match[2] || '').trim() };
}

// Telegram's language_code ("zh-hans", "fil") to one of our six locales.
export function localeFromTelegram(code) {
  const prefix = String(code || '').toLowerCase().split(/[-_]/)[0];
  return LANGUAGE_MAP[prefix] || 'en';
}

function norm(text) {
  return String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// Cons matching every word of `text` in name, region, country or year. Upcoming
// (and ongoing) first by date, then undated, then past, newest first.
export function searchCons(rows, text, today) {
  const words = norm(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  let names = null;
  try {
    names = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    names = null;
  }
  const hits = rows.filter((con) => {
    let country = '';
    if (con.country && names) {
      country = names.of(String(con.country).toUpperCase()) || '';
    }
    const hay = norm(`${con.name} ${con.region || ''} ${country} ${con.country || ''} ${con.year || ''}`);
    return words.every((w) => hay.includes(w));
  });
  const group = (con) => {
    const end = con.end_date || con.start_date;
    if (!con.start_date) {
      return 1;
    }
    return String(end) >= today ? 0 : 2;
  };
  const first = norm(text);
  return hits.sort((a, b) => {
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) {
      return ga - gb;
    }
    const sa = a.start_date || '';
    const sb = b.start_date || '';
    if (sa !== sb) {
      return ga === 2 ? (sa < sb ? 1 : -1) : sa < sb ? -1 : 1;
    }
    const pa = norm(a.name).startsWith(first) ? 0 : 1;
    const pb = norm(b.name).startsWith(first) ? 0 : 1;
    return pa - pb || String(a.name).localeCompare(String(b.name));
  });
}

function esc(text) {
  return String(text).replace(/([\\*_~`|[\]#>=<])/g, '\\$1');
}

// One line of a list: "Name (2026), 11 Dec 2026, Singapore".
function conLine(con, locale, t) {
  const dates = formatDates(con.start_date, con.end_date, con.date_text, locale, t);
  let place = con.region || '';
  if (con.country) {
    try {
      place = new Intl.DisplayNames([locale === 'tl' ? 'fil' : locale], { type: 'region' }).of(String(con.country).toUpperCase()) || place;
    } catch {
      // keep the region as the sheet wrote it
    }
  }
  return { name: `${con.name} (${con.year})`, detail: [dates, place].filter(Boolean).join(', ') };
}

function listRich(title, cons, locale, t) {
  const lines = cons.map((con) => conLine(con, locale, t));
  const markdown = `# ${esc(title)}\n\n${lines.map((l) => `**${esc(l.name)}**\n${esc(l.detail)}`).join('\n\n')}`;
  const fallback = `${title}\n\n${lines.map((l) => `${l.name}\n${l.detail}`).join('\n\n')}`;
  return { markdown, fallback };
}

function keyboard(cons, follows, t, locale) {
  const followed = new Set(follows);
  return {
    inline_keyboard: cons.map((con) => {
      const on = followed.has(con.id);
      const label = t(locale, on ? 'bot.button.unfollow' : 'bot.button.follow');
      return [{ text: `${label}: ${String(con.name).slice(0, 40)} ${con.year}`, callback_data: `${on ? 'u' : 'f'}:${con.id}` }];
    }),
  };
}

function helpRich(locale, t) {
  const rows = COMMANDS.filter((c) => c !== 'start' && c !== 'chatid').map((c) => [`/${c}`, t(locale, `bot.help.${c}`)]);
  const table = ['| Command | |', '| --- | --- |', ...rows.map(([c, d]) => `| ${esc(c)} | ${esc(d)} |`)].join('\n');
  const markdown = `# ${esc(t(locale, 'bot.help.title'))}\n\n${esc(t(locale, 'bot.help.intro'))}\n\n${table}`;
  const fallback = [t(locale, 'bot.help.title'), t(locale, 'bot.help.intro'), ...rows.map(([c, d]) => `${c}  ${d}`)].join('\n');
  return { markdown, fallback };
}

function onOff(value, t, locale) {
  return t(locale, value ? 'bot.state.on' : 'bot.state.off');
}

function parseSwitch(arg) {
  const v = arg.trim().toLowerCase();
  if (['on', 'yes', 'true', '1'].includes(v)) {
    return true;
  }
  if (['off', 'no', 'false', '0'].includes(v)) {
    return false;
  }
  return null;
}

// ---------------------------------------------------------------------------

export async function handleUpdate(update, deps) {
  if (update.callback_query) {
    return handleCallback(update.callback_query, deps);
  }
  const message = update.message;
  if (!message || !message.chat) {
    return;
  }
  const chat = message.chat;
  const text = typeof message.text === 'string' ? message.text.trim() : '';
  const parsed = parseCommand(text);
  const quiet = (promise) => Promise.resolve(promise).catch((error) => console.warn(`[furst] telegram reply: ${error.message}`));

  if (chat.type !== 'private') {
    if (parsed && parsed.cmd === 'chatid') {
      await quiet(deps.tg.sendTelegram(chat.id, deps.t('en', 'bot.chatid.group', { id: chat.id })));
    }
    return;
  }
  if (!text) {
    return;
  }

  const from = message.from || {};
  const key = String(chat.id);
  let rec = await deps.chats.get(key);
  if (!rec) {
    rec = { prefs: parsePrefs(undefined), locale: localeFromTelegram(from.language_code), device: null, kind: 'private', name: String(from.first_name || from.username || '').slice(0, 64), updatedAt: new Date().toISOString() };
  }
  const locale = rec.locale || 'en';
  const t = deps.t;

  let device = null;
  if (rec.device) {
    device = await deps.devices.get(rec.device);
    if (!device) {
      rec.device = null;
    }
  }
  const linked = Boolean(device);
  const prefs = linked ? device.prefs : rec.prefs;
  const say = (key2, params, extra) => quiet(deps.tg.sendTelegram(chat.id, t(locale, key2, params), extra));
  const rich = (r, extra) => quiet(deps.tg.sendRich(chat.id, r, extra));
  const save = async () => {
    rec.updatedAt = new Date().toISOString();
    await deps.chats.set(key, rec);
  };
  // Changes prefs on a standalone chat; a linked chat is told to use the site.
  const change = async (patch) => {
    if (linked) {
      await say('bot.managed');
      return false;
    }
    try {
      rec.prefs = parsePrefs({ ...rec.prefs, ...patch });
    } catch {
      await say('bot.error.limit', { max: MAX_FOLLOWS });
      return false;
    }
    await save();
    return true;
  };

  const cmd = parsed ? parsed.cmd : 'search';
  const arg = parsed ? parsed.arg : text;

  if (cmd === 'chatid') {
    return say('bot.chatid.private', { id: chat.id });
  }

  if (cmd === 'start') {
    if (arg) {
      const deviceId = await deps.linkTokens.take(arg);
      const target = deviceId ? await deps.devices.get(deviceId) : null;
      if (!target) {
        return say('bot.start.bad_token');
      }
      // One chat per device: release the previous one.
      if (target.telegram && String(target.telegram) !== key) {
        const old = await deps.chats.get(String(target.telegram));
        if (old && old.device === deviceId) {
          old.device = null;
          await deps.chats.set(String(target.telegram), old);
        }
      }
      rec.device = deviceId;
      rec.locale = target.locale || rec.locale;
      target.telegram = key;
      target.updatedAt = new Date().toISOString();
      await deps.devices.set(deviceId, target);
      await save();
      return say('bot.start.linked');
    }
    await save();
    await say('bot.start.welcome');
    return rich(helpRich(locale, t));
  }

  if (cmd === 'help' || !COMMANDS.includes(cmd)) {
    return rich(helpRich(locale, t));
  }

  if (cmd === 'language') {
    const code = arg.toLowerCase();
    if (!LOCALES.includes(code)) {
      return say('bot.language.usage', { list: LOCALES.join(', ') });
    }
    rec.locale = parseLocale(code);
    await save();
    return quiet(deps.tg.sendTelegram(chat.id, t(rec.locale, 'bot.language.set', { code: rec.locale })));
  }

  if (cmd === 'unlink') {
    if (!linked) {
      return say('bot.unlink.none');
    }
    const deviceId = rec.device;
    rec.prefs = parsePrefs(device.prefs);
    rec.device = null;
    device.telegram = null;
    device.updatedAt = new Date().toISOString();
    await deps.devices.set(deviceId, device);
    await save();
    return say('bot.unlink.done');
  }

  if (cmd === 'stop') {
    if (linked) {
      device.telegram = null;
      await deps.devices.set(rec.device, device);
    }
    await deps.chats.delete(key);
    return quiet(deps.tg.sendTelegram(chat.id, t(locale, 'bot.stop.done')));
  }

  const today = deps.today();

  if (cmd === 'settings') {
    return rich(settingsRich(prefs, rec.locale, linked, t));
  }

  if (TOGGLES[cmd]) {
    const field = TOGGLES[cmd];
    const wanted = parseSwitch(arg);
    if (wanted === null) {
      return say('bot.toggle.usage', { command: cmd, state: onOff(prefs[field], t, locale) });
    }
    if (await change({ [field]: wanted })) {
      return say(`bot.${cmd}.${wanted ? 'on' : 'off'}`);
    }
    return;
  }

  if (cmd === 'regions') {
    const all = t(locale, 'bot.regions.all');
    if (!arg) {
      return say('bot.regions.current', { digest: prefs.digestRegions.join(', ') || all, news: prefs.newRegions.join(', ') || all });
    }
    let list;
    if (/^(all|any|\*)$/i.test(arg)) {
      list = [];
    } else {
      list = [...new Set(arg.toLowerCase().split(/[\s,;]+/).filter(Boolean))];
      if (!list.every((code) => /^[a-z]{2}$/.test(code))) {
        return say('bot.regions.usage');
      }
    }
    if (await change({ digestRegions: list, newRegions: list })) {
      return say('bot.regions.set', { regions: list.join(', ') || all });
    }
    return;
  }

  // Everything below needs the list of cons.
  const rows = await deps.loadCons();

  if (cmd === 'week') {
    const list = weekendCons(rows, today);
    if (list.length === 0) {
      return say('bot.week.empty');
    }
    return rich(digestTelegram(list, { bilingual: prefs.digestBilingual, locale, t, promoUrl: deps.promoUrl }));
  }

  if (cmd === 'following') {
    const wanted = new Set(prefs.follows);
    const list = rows.filter((c) => wanted.has(c.id)).sort((a, b) => String(a.start_date || '9999').localeCompare(String(b.start_date || '9999')));
    if (list.length === 0) {
      return say('bot.following.empty');
    }
    const shown = list.slice(0, 20);
    return rich(listRich(t(locale, 'bot.following.title', { count: list.length }), shown, locale, t), { reply_markup: keyboard(shown, prefs.follows, t, locale) });
  }

  if (!arg) {
    return say('bot.search.usage');
  }

  // /search, plain text, /follow and /unfollow share the matching.
  const scope = cmd === 'unfollow' ? rows.filter((c) => prefs.follows.includes(c.id)) : rows;
  let hits = searchCons(scope, arg, today);
  if (isConId(arg)) {
    hits = scope.filter((c) => c.id === arg);
  }
  if (hits.length === 0) {
    return say(cmd === 'unfollow' ? 'bot.unfollow.none' : 'bot.search.none', { text: arg });
  }

  if (cmd === 'follow' || cmd === 'unfollow') {
    let pick = null;
    if (hits.length === 1) {
      pick = hits[0];
    } else {
      const exact = hits.filter((c) => norm(c.name) === norm(arg));
      if (exact.length === 1) {
        pick = exact[0];
      }
    }
    if (pick) {
      const next = cmd === 'follow' ? [...new Set([...prefs.follows, pick.id])] : prefs.follows.filter((id) => id !== pick.id);
      if (await change({ follows: next })) {
        return say(cmd === 'follow' ? 'bot.follow.done' : 'bot.unfollow.done', { name: pick.name, year: pick.year });
      }
      return;
    }
  }

  const shown = hits.slice(0, SEARCH_LIMIT);
  const title = t(locale, cmd === 'search' ? 'bot.search.title' : 'bot.search.choose', { count: hits.length });
  return rich(listRich(title, shown, locale, t), { reply_markup: keyboard(shown, prefs.follows, t, locale) });
}

function settingsRich(prefs, locale, linked, t) {
  const all = t(locale, 'bot.regions.all');
  const rows = [
    [t(locale, 'bot.label.digest'), onOff(prefs.digest, t, locale)],
    [t(locale, 'bot.label.bilingual'), onOff(prefs.digestBilingual, t, locale)],
    [t(locale, 'bot.label.regions'), prefs.digestRegions.join(', ') || all],
    [t(locale, 'bot.label.changes'), onOff(prefs.changes, t, locale)],
    [t(locale, 'bot.label.reminders'), onOff(prefs.reminders, t, locale)],
    [t(locale, 'bot.label.new'), onOff(prefs.newCons, t, locale)],
    [t(locale, 'bot.label.newRegions'), prefs.newRegions.join(', ') || all],
    [t(locale, 'bot.label.following'), String(prefs.follows.length)],
    [t(locale, 'bot.label.language'), locale],
  ];
  const note = linked ? t(locale, 'bot.managed') : t(locale, 'bot.settings.standalone');
  const table = ['| | |', '| --- | --- |', ...rows.map(([a, b]) => `| ${esc(a)} | ${esc(b)} |`)].join('\n');
  return {
    markdown: `# ${esc(t(locale, 'bot.settings.title'))}\n\n${table}\n\n${esc(note)}`,
    fallback: `${t(locale, 'bot.settings.title')}\n\n${rows.map(([a, b]) => `${a}: ${b}`).join('\n')}\n\n${note}`,
  };
}

async function handleCallback(query, deps) {
  const t = deps.t;
  const quiet = (promise) => Promise.resolve(promise).catch((error) => console.warn(`[furst] telegram callback: ${error.message}`));
  const answer = (text) => quiet(deps.tg.answerCallbackQuery(query.id, text));
  const message = query.message;
  const match = String(query.data || '').match(/^([fu]):(.+)$/);
  if (!message || !message.chat || message.chat.type !== 'private' || !match || !isConId(match[2])) {
    return answer('');
  }
  const key = String(message.chat.id);
  const rec = await deps.chats.get(key);
  const locale = (rec && rec.locale) || localeFromTelegram(query.from && query.from.language_code);
  if (!rec) {
    return answer(t(locale, 'bot.callback.start_first'));
  }
  let device = null;
  if (rec.device) {
    device = await deps.devices.get(rec.device);
  }
  if (device) {
    return answer(t(locale, 'bot.managed'));
  }
  const follow = match[1] === 'f';
  const id = match[2];
  const next = follow ? [...new Set([...rec.prefs.follows, id])] : rec.prefs.follows.filter((x) => x !== id);
  try {
    rec.prefs = parsePrefs({ ...rec.prefs, follows: next });
  } catch {
    return answer(t(locale, 'bot.error.limit', { max: MAX_FOLLOWS }));
  }
  rec.updatedAt = new Date().toISOString();
  await deps.chats.set(key, rec);

  let name = id;
  let year = '';
  try {
    const found = (await deps.loadCons()).find((c) => c.id === id);
    if (found) {
      name = found.name;
      year = found.year;
    }
  } catch {
    // the toast just shows the id
  }
  await answer(t(locale, follow ? 'bot.follow.done' : 'bot.unfollow.done', { name, year }));

  // Flip the tapped button so the keyboard shows the new state.
  if (message.reply_markup && message.reply_markup.inline_keyboard) {
    const rowsOut = message.reply_markup.inline_keyboard.map((row) => row.map((button) => {
      if (button.callback_data !== query.data) {
        return button;
      }
      const rest = String(button.text).replace(/^[^:]*:\s*/, '');
      const label = t(locale, follow ? 'bot.button.unfollow' : 'bot.button.follow');
      return { text: `${label}: ${rest}`, callback_data: `${follow ? 'u' : 'f'}:${id}` };
    }));
    await quiet(deps.tg.callBot('editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: rowsOut } }));
  }
}

// The real dependencies, imported on demand so tests need none of them.
async function realDeps() {
  const [kv, tg, cons, i18n] = await Promise.all([
    import('../_lib/kv.js'),
    import('../_lib/telegram.js'),
    import('../_lib/cons.js'),
    import('../_lib/i18n-server.js'),
  ]);
  return {
    devices: kv.devices,
    chats: kv.chats,
    linkTokens: kv.linkTokens,
    tg: { sendTelegram: tg.sendTelegram, sendRich: tg.sendRichTelegram, answerCallbackQuery: tg.answerCallbackQuery, callBot: tg.callBot },
    loadCons: cons.loadCons,
    t: i18n.tServer,
    today: () => todayInSingapore(),
    promoUrl: optionalEnv('FURST_PROMO_URL', DEFAULT_PROMO_URL) || DEFAULT_PROMO_URL,
  };
}

export default route('telegram/webhook', async (request, response) => {
  if (request.method !== 'POST') {
    return send(response, 405, { ok: false });
  }
  const secret = optionalEnv('TELEGRAM_WEBHOOK_SECRET');
  const given = String(request.headers['x-telegram-bot-api-secret-token'] || '');
  if (!secret) {
    console.warn('[furst] telegram webhook: TELEGRAM_WEBHOOK_SECRET is not set; refusing the update');
    return send(response, 401, { ok: false });
  }
  if (!safeEqual(given, secret)) {
    console.warn(`[furst] telegram webhook: secret token ${given ? 'does not match' : 'missing'}; check setWebhook's secret_token`);
    return send(response, 401, { ok: false });
  }
  const update = await readJson(request, response);
  if (!update) {
    return;
  }
  try {
    await handleUpdate(update, await realDeps());
  } catch (error) {
    // Logged, still a 200: a retry of the same update would fail the same way.
    console.error('[furst] telegram webhook:', error.message);
  }
  send(response, 200, { ok: true });
});
