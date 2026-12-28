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
//   /search <text>   find cons, with Follow / Unfollow buttons (typing a name
//                    with no command does the same)
//   /follow [text]   /unfollow [text]   /following
//   /digest /changes /reminders /new /bilingual   On and Off buttons
//   /regions         a button per country, for the digest and for new cons
//   /settings  /language  /unlink  /stop  /chatid
//   /resend          staff only (TELEGRAM_STAFF_CHAT_ID), also in the staff
//                    group: shows this week's digest, then sends it again to
//                    every subscriber once a button is tapped
//
// Every command that takes a value answers with buttons when it is sent alone
// (or with a value it does not understand). Typing the value still works as a
// shortcut: "/digest off", "/regions sg my", "/language zh", "/follow patas".
//
// Button taps come back as callback_data:
//   f:<con id>  u:<con id>     follow, unfollow
//   lang:<code>                language
//   set:<command>:on|off       one of the on/off commands above
//   reg:<country code>  reg:all   add or remove a country, or clear them all
//   resend:<chats|all|cancel>:<monday>   staff only, answers /resend
//
// A chat linked to a device uses that device's prefs, managed on the site;
// commands that change prefs there answer so and suggest /unlink.
//
// Privacy: a chat only ever reads or changes its own record, found by the chat
// id of the update Telegram sent (proved genuine by the secret header). The
// record holds { prefs, locale, device, kind, updatedAt }: no name, no
// username. `device` is the hashed device key, never the raw device id. Chat
// ids are never logged.
//
// The logic lives in handleUpdate(update, dependencies) so tests can run it
// with a fake KV and fake Telegram; the route builds the real ones on demand.

import { route, readJson, send } from '../_lib/http.js';
import { optionalEnv } from '../_lib/env.js';
import { safeEqual } from '../_lib/crypto.js';
import { parsePrefs, parseLocale, isConId, LOCALES, MAX_FOLLOWS, MAX_REGIONS } from '../_lib/prefs.js';
import { todayInSingapore, mondayOf } from '../_lib/dates.js';
import { weekendCons, digestTelegram, formatDates, languageTagFor, isLive, compareByStart, DEFAULT_PROMO_URL, MARKDOWN_LINE_BREAK } from '../_lib/messages.js';
import { escapeMarkdown } from '../_lib/telegram.js';
import { cleanRegion, shownCountryName } from '../_lib/countries.js';

const SEARCH_LIMIT = 8;
const FOLLOWING_LIMIT = 20;
const BUTTON_NAME_LENGTH = 40;
const COMMANDS = ['start', 'help', 'week', 'search', 'follow', 'unfollow', 'following', 'digest', 'changes', 'reminders', 'new', 'bilingual', 'regions', 'settings', 'language', 'unlink', 'stop', 'chatid'];
// /search still works when typed, but is not listed: typing a name without any
// command searches too, so people never need it.
const HIDDEN_FROM_HELP = ['search', 'chatid'];
// The on/off commands and the pref each one switches.
const TOGGLES = { digest: 'digest', changes: 'changes', reminders: 'reminders', new: 'newCons', bilingual: 'digestBilingual' };
// The tick put before the choice in use now, on any row of choice buttons.
const CURRENT_CHOICE_MARK = '\u2713 ';
// On and Off sit side by side.
const ON_OFF_BUTTONS_PER_ROW = 2;
// A country code as prefs store it: two lower case letters.
const COUNTRY_CODE_PATTERN = /^[a-z]{2}$/;
// What a chat is told when parsePrefs refuses a country list as too long.
const REGION_LIMIT_REFUSAL = { key: 'bot.regions.limit', parameters: { max: MAX_REGIONS } };
// Telegram shows at most 200 characters in the toast that answers a tap.
const TOAST_LENGTH_LIMIT = 200;
// Country buttons sit two to a row, so longer names still fit on a phone.
const REGION_BUTTONS_PER_ROW = 2;
// Telegram allows at most 100 buttons on one message; one is "All countries".
const REGION_BUTTON_LIMIT = 99;
// callback_data of the /resend buttons: what to do, and the digest's Monday.
const RESEND_CHOICE_PATTERN = /^(chats|all|cancel):(\d{4}-\d{2}-\d{2})$/;
const LANGUAGE_MAP = { zh: 'zh', ms: 'ms', ta: 'ta', tl: 'tl', fil: 'tl', id: 'id', in: 'id', en: 'en' };

// Text, or the fallback when the value is empty.
function textOr(value, fallback) {
  if (value) {
    return value;
  }
  return fallback;
}

// "/search@FurstBot  sakura" -> { command: 'search', argument: 'sakura' }; null when not a command.
export function parseCommand(text) {
  const match = String(textOr(text, '')).trim().match(/^\/([A-Za-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (!match) {
    return null;
  }
  return { command: match[1].toLowerCase(), argument: textOr(match[2], '').trim() };
}

// Telegram's language_code ("zh-hans", "fil") to one of our six locales.
export function localeFromTelegram(code) {
  const prefix = String(textOr(code, '')).toLowerCase().split(/[-_]/)[0];
  return textOr(LANGUAGE_MAP[prefix], 'en');
}

// Lower case without accents, so "Café" matches "cafe".
function normalise(text) {
  return String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// 0 for cons that are upcoming or ongoing, 1 for undated, 2 for past.
function searchGroup(con, today) {
  if (!con.start_date) {
    return 1;
  }
  const lastDay = textOr(con.end_date, con.start_date);
  if (String(lastDay) >= today) {
    return 0;
  }
  return 2;
}

// Orders two search hits: group, then date (past newest first), then names that
// start with the search, then alphabetically.
function compareHits(left, right, today, normalisedSearch) {
  const leftGroup = searchGroup(left, today);
  const rightGroup = searchGroup(right, today);
  if (leftGroup !== rightGroup) {
    return leftGroup - rightGroup;
  }
  const leftStart = textOr(left.start_date, '');
  const rightStart = textOr(right.start_date, '');
  if (leftStart !== rightStart) {
    const leftIsEarlier = leftStart < rightStart;
    if (leftGroup === 2) {
      if (leftIsEarlier) {
        return 1;
      }
      return -1;
    }
    if (leftIsEarlier) {
      return -1;
    }
    return 1;
  }
  let leftRank = 1;
  if (normalise(left.name).startsWith(normalisedSearch)) {
    leftRank = 0;
  }
  let rightRank = 1;
  if (normalise(right.name).startsWith(normalisedSearch)) {
    rightRank = 0;
  }
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  return String(left.name).localeCompare(String(right.name));
}

// Cons matching every word of `text` in name, region, country or year. Upcoming
// (and ongoing) first by date, then undated, then past, newest first.
export function searchCons(rows, text, today) {
  const words = normalise(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  let countryNames = null;
  try {
    countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    countryNames = null;
  }
  const hits = rows.filter((con) => {
    let country = '';
    if (con.country && countryNames) {
      country = textOr(countryNames.of(String(con.country).toUpperCase()), '');
    }
    const searchable = normalise(`${con.name} ${textOr(con.region, '')} ${country} ${textOr(con.country, '')} ${textOr(con.year, '')}`);
    return words.every((word) => searchable.includes(word));
  });
  const normalisedSearch = normalise(text);
  return hits.sort((left, right) => compareHits(left, right, today, normalisedSearch));
}

// One line of a list: "Name (2026)" and "11 Dec 2026, Singapore".
function conLine(con, locale, translate) {
  const dates = formatDates(con.start_date, con.end_date, con.date_text, locale, translate);
  let place = cleanRegion(con.region);
  if (con.country) {
    // The region as the sheet wrote it stays when the country has no name.
    place = textOr(shownCountryName(con.country, languageTagFor(locale)), place);
  }
  return { name: `${con.name} (${con.year})`, detail: [dates, place].filter(Boolean).join(', ') };
}

// A titled list of cons as a rich message with a plain fallback.
function listRich(title, cons, locale, translate) {
  const lines = cons.map((con) => conLine(con, locale, translate));
  const markdownBlocks = lines.map((line) => `**${escapeMarkdown(line.name)}**${MARKDOWN_LINE_BREAK}${escapeMarkdown(line.detail)}`);
  const fallbackBlocks = lines.map((line) => `${line.name}\n${line.detail}`);
  return {
    markdown: `# ${escapeMarkdown(title)}\n\n${markdownBlocks.join('\n\n')}`,
    fallback: `${title}\n\n${fallbackBlocks.join('\n\n')}`,
  };
}

// One Follow / Unfollow button per con. callback_data is "f:<id>" or "u:<id>".
function keyboard(cons, follows, translate, locale) {
  const followed = new Set(follows);
  return {
    inline_keyboard: cons.map((con) => {
      const isFollowed = followed.has(con.id);
      let labelKey = 'bot.button.follow';
      let action = 'f';
      if (isFollowed) {
        labelKey = 'bot.button.unfollow';
        action = 'u';
      }
      const label = translate(locale, labelKey);
      return [{ text: `${label}: ${String(con.name).slice(0, BUTTON_NAME_LENGTH)} ${con.year}`, callback_data: `${action}:${con.id}` }];
    }),
  };
}

// Rows of choice buttons, `buttonsPerRow` to a row, with the chosen ones
// ticked. Each choice is { label, callbackData, chosen }.
function choiceRows(choices, buttonsPerRow) {
  const buttons = choices.map((choice) => {
    let label = choice.label;
    if (choice.chosen) {
      label = CURRENT_CHOICE_MARK + label;
    }
    return { text: label, callback_data: choice.callbackData };
  });
  const rows = [];
  for (let start = 0; start < buttons.length; start += buttonsPerRow) {
    rows.push(buttons.slice(start, start + buttonsPerRow));
  }
  return rows;
}

// The /help message: the command list as a table.
function helpRich(locale, translate) {
  const commandNames = COMMANDS.filter((name) => !HIDDEN_FROM_HELP.includes(name));
  const rows = commandNames.map((name) => [`/${name}`, translate(locale, `bot.help.${name}`)]);
  const tableRows = rows.map(([name, description]) => `| ${escapeMarkdown(name)} | ${escapeMarkdown(description)} |`);
  const table = ['| Command | |', '| --- | --- |', ...tableRows].join('\n');
  const title = translate(locale, 'bot.help.title');
  const intro = translate(locale, 'bot.help.intro');
  return {
    markdown: `# ${escapeMarkdown(title)}\n\n${escapeMarkdown(intro)}\n\n${table}`,
    fallback: [title, intro, ...rows.map(([name, description]) => `${name}  ${description}`)].join('\n'),
  };
}

function onOff(value, translate, locale) {
  if (value) {
    return translate(locale, 'bot.state.on');
  }
  return translate(locale, 'bot.state.off');
}

// "on" / "off" and a few spellings of each; null when it is neither.
function parseSwitch(argument) {
  const word = argument.trim().toLowerCase();
  if (['on', 'yes', 'true', '1'].includes(word)) {
    return true;
  }
  if (['off', 'no', 'false', '0'].includes(word)) {
    return false;
  }
  return null;
}

// The chat record exactly as it may be stored: prefs, locale, linked device
// key, chat type and update time. Anything else on the object (for example a
// name an older version kept) is dropped on save.
function storedChat(record) {
  return {
    prefs: record.prefs,
    locale: record.locale,
    device: textOr(record.device, null),
    kind: 'private',
    updatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------

// Handles one Telegram update. `dependencies` holds the stores and senders
// (see realDependencies); tests pass fakes.
export async function handleUpdate(update, dependencies) {
  if (update.callback_query) {
    return handleCallback(update.callback_query, dependencies);
  }
  const message = update.message;
  if (!message || !message.chat) {
    return;
  }
  const chat = message.chat;
  let text = '';
  if (typeof message.text === 'string') {
    text = message.text.trim();
  }
  const parsed = parseCommand(text);

  // Anyone else who types /resend gets the same answer as an unknown command.
  if (parsed && parsed.command === 'resend' && (await isStaffAdmin(message, message.from, dependencies))) {
    return resendCommand(chat, dependencies);
  }
  if (chat.type !== 'private') {
    // Staff use /chatid in a group to learn its id for TELEGRAM_STAFF_CHAT_ID.
    if (parsed && parsed.command === 'chatid') {
      await quietly(dependencies.telegram.sendTelegram(chat.id, dependencies.translate('en', 'bot.chatid.group', { id: chat.id })));
    }
    return;
  }
  if (!text) {
    return;
  }

  const session = await openSession(chat, message.from, dependencies);
  let command = 'search';
  let argument = text;
  if (parsed) {
    command = parsed.command;
    argument = parsed.argument;
  }
  return runCommand(command, argument, session, dependencies);
}

// True when a message is in a staff chat (listed by number in
// TELEGRAM_STAFF_CHAT_ID; an @name can change hands, so it does not count) and
// `sender` may run staff commands: in a private chat always, in a group only
// as one of its admins.
async function isStaffAdmin(message, sender, dependencies) {
  const chat = message.chat;
  if (!dependencies.staffChats().includes(String(chat.id))) {
    return false;
  }
  if (chat.type === 'private') {
    return true;
  }
  if (!sender || (chat.type !== 'group' && chat.type !== 'supergroup')) {
    return false;
  }
  try {
    // Unlike getChatMember, this works when the bot is not an admin itself.
    const admins = await dependencies.telegram.callBot('getChatAdministrators', { chat_id: chat.id });
    return Array.isArray(admins) && admins.some((admin) => admin.user.id === sender.id);
  } catch (error) {
    console.warn(`[furst] could not check a staff group admin: ${error.message}`);
    return false;
  }
}

// "1 chat", "12 chats"
function chatCountText(count) {
  if (count === 1) {
    return '1 chat';
  }
  return `${count} chats`;
}

// /resend: shows this week's digest here, then asks before sending it to
// anyone. Staff messages are in English, like the staff alerts.
async function resendCommand(chat, dependencies) {
  const monday = mondayOf(dependencies.today());
  const preview = await dependencies.previewResend({ monday, cons: await dependencies.loadCons() });
  if (preview.messages.length === 0) {
    return quietly(dependencies.telegram.sendTelegram(chat.id, 'No furcons this week, so there is no digest to send.'));
  }
  for (const message of preview.messages) {
    await quietly(dependencies.telegram.sendRich(chat.id, message));
  }
  const buttons = [[{ text: `Send to ${chatCountText(preview.chatCount)}`, callback_data: `resend:chats:${monday}` }]];
  if (preview.hasChannel) {
    buttons.push([{ text: `Send to ${chatCountText(preview.chatCount)} and the channel`, callback_data: `resend:all:${monday}` }]);
  }
  buttons.push([{ text: 'Cancel', callback_data: `resend:cancel:${monday}` }]);
  const question = 'Send the digest above again? Each chat gets it in its own language and regions.';
  return quietly(dependencies.telegram.sendTelegram(chat.id, question, { reply_markup: { inline_keyboard: buttons } }));
}

// A tap on a /resend button. The tapped message is claimed first, so a double
// tap, or Telegram repeating the update, never sends twice.
async function handleResendCallback(callbackQuery, choice, dependencies) {
  const message = callbackQuery.message;
  const match = choice.match(RESEND_CHOICE_PATTERN);
  if (!match || !(await isStaffAdmin(message, callbackQuery.from, dependencies))) {
    return answerTap(callbackQuery, '', dependencies);
  }
  const [, action, monday] = match;
  const showResult = (text) => editTappedMessage(callbackQuery, { text }, dependencies);
  if (!(await dependencies.markSent(`resend:${message.chat.id}:${message.message_id}`))) {
    return answerTap(callbackQuery, 'Already done. Send /resend to start again.', dependencies);
  }
  await answerTap(callbackQuery, '', dependencies);
  if (action === 'cancel') {
    return showResult('Cancelled. Nothing was sent.');
  }
  if (monday !== mondayOf(dependencies.today())) {
    return showResult('That digest is from another week. Send /resend for the current one.');
  }
  await showResult('Sending the digest...');
  let counts;
  try {
    counts = await dependencies.resendDigest({ monday, cons: await dependencies.loadCons(), includeChannel: action === 'all' });
  } catch (error) {
    await showResult('The resend stopped with an error, so some chats may not have it. The logs have the reason.');
    throw error;
  }
  const lines = [`Digest sent to ${chatCountText(counts.sent)}.`];
  if (counts.failed > 0) {
    lines.push(`Failed for ${chatCountText(counts.failed)}.`);
  }
  if (counts.channel === true) {
    lines.push('Posted to the channel.');
  } else if (counts.channel === false) {
    lines.push('The channel post failed.');
  }
  return showResult(lines.join(' '));
}

// Logs a failed reply and carries on: one undeliverable message must not stop
// the update.
function quietly(promise) {
  return Promise.resolve(promise).catch((error) => console.warn(`[furst] telegram reply failed: ${error.message}`));
}

// Loads (or starts) the record of THIS chat, and the device it is linked to,
// and gives the command handlers helpers bound to this chat only.
async function openSession(chat, sender, dependencies) {
  const key = String(chat.id);
  let record = await dependencies.chats.get(key);
  if (!record) {
    let languageCode = '';
    if (sender) {
      languageCode = sender.language_code;
    }
    record = { prefs: parsePrefs(undefined), locale: localeFromTelegram(languageCode), device: null, kind: 'private', updatedAt: new Date().toISOString() };
  }
  const translate = dependencies.translate;

  let device = null;
  if (record.device) {
    device = await dependencies.devices.get(record.device);
    if (!device) {
      record.device = null;
    }
  }
  const linked = Boolean(device);
  let prefs = record.prefs;
  if (linked) {
    prefs = device.prefs;
  }

  // `locale` is fixed for the whole update: replies use the language the chat
  // had when the message arrived.
  const session = { chatId: chat.id, key, record, device, linked, prefs, translate, locale: record.locale };
  session.sendText = (text) => dependencies.telegram.sendTelegram(chat.id, text);
  // Sends a view: { text, replyMarkup }, text with its buttons.
  session.show = (view) => quietly(dependencies.telegram.sendTelegram(chat.id, view.text, { reply_markup: view.replyMarkup }));
  session.say = (messageKey, parameters, extra) => quietly(dependencies.telegram.sendTelegram(chat.id, translate(session.locale, messageKey, parameters), extra));
  session.rich = (richMessage, extra) => quietly(dependencies.telegram.sendRich(chat.id, richMessage, extra));
  session.save = async () => {
    session.record = { ...storedChat(session.record) };
    await dependencies.chats.set(key, session.record);
  };
  // Changes prefs on a standalone chat and saves them. Returns null when they
  // were saved, or { key, parameters } of the message that says why nothing
  // changed: a linked chat is managed on the site, and parsePrefs refuses
  // lists over their limits (`limitRefusal`, the follow limit unless given).
  session.tryChange = async (patch, limitRefusal) => {
    if (session.linked) {
      return { key: 'bot.managed', parameters: {} };
    }
    try {
      session.record.prefs = parsePrefs({ ...session.record.prefs, ...patch });
    } catch {
      if (limitRefusal) {
        return limitRefusal;
      }
      return { key: 'bot.error.limit', parameters: { max: MAX_FOLLOWS } };
    }
    await session.save();
    session.prefs = session.record.prefs;
    return null;
  };
  // Like tryChange, but answers with the reason when nothing changed. True
  // when the prefs were saved.
  session.change = async (patch, limitRefusal) => {
    const refusal = await session.tryChange(patch, limitRefusal);
    if (refusal) {
      await session.say(refusal.key, refusal.parameters);
      return false;
    }
    return true;
  };
  return session;
}

// Runs one command (plain text counts as /search).
async function runCommand(command, argument, session, dependencies) {
  const { translate } = session;

  if (command === 'chatid') {
    return session.say('bot.chatid.private', { id: session.chatId });
  }
  if (command === 'start') {
    return startCommand(argument, session, dependencies);
  }
  if (command === 'help' || !COMMANDS.includes(command)) {
    return session.rich(helpRich(session.locale, translate));
  }
  if (command === 'language') {
    return languageCommand(argument, session);
  }
  if (command === 'unlink') {
    return unlinkCommand(session, dependencies);
  }
  if (command === 'stop') {
    return stopCommand(session, dependencies);
  }
  if (command === 'settings') {
    return session.rich(settingsRich(session.prefs, session.locale, session.linked, translate));
  }
  if (Object.hasOwn(TOGGLES, command)) {
    return toggleCommand(command, argument, session);
  }
  // Everything below needs the list of cons.
  const rows = await dependencies.loadCons();
  const today = dependencies.today();
  if (command === 'regions') {
    return regionsCommand(argument, rows, today, session);
  }
  if (command === 'week') {
    return weekCommand(rows, today, session, dependencies);
  }
  if (command === 'following') {
    return followingCommand(rows, session, 'bot.following.title');
  }
  if (command === 'follow' && !argument) {
    return soonestConsCommand(rows, today, session);
  }
  if (command === 'unfollow' && !argument) {
    return followingCommand(rows, session, 'bot.unfollow.choose');
  }
  return searchCommand(command, argument, rows, today, session);
}

// /start: welcome, or link this chat to the device that made the token.
async function startCommand(argument, session, dependencies) {
  const { record, key } = session;
  if (!argument) {
    await session.save();
    await session.say('bot.start.welcome');
    return session.rich(helpRich(session.locale, session.translate));
  }
  // The token maps to the device's hashed key.
  const deviceKey = await dependencies.linkTokens.take(argument);
  let target = null;
  if (deviceKey) {
    target = await dependencies.devices.get(deviceKey);
  }
  if (!target) {
    return session.say('bot.start.bad-token');
  }
  // One chat per device, and one device per chat: release the chat's previous
  // device, so it no longer sends to this chat.
  if (record.device && record.device !== deviceKey) {
    const previousDevice = await dependencies.devices.get(record.device);
    if (previousDevice && String(previousDevice.telegram) === key) {
      previousDevice.telegram = null;
      previousDevice.updatedAt = new Date().toISOString();
      await dependencies.devices.set(record.device, previousDevice);
    }
  }
  // Release the target device's previous chat.
  if (target.telegram && String(target.telegram) !== key) {
    const previousChat = await dependencies.chats.get(String(target.telegram));
    if (previousChat && previousChat.device === deviceKey) {
      previousChat.device = null;
      await dependencies.chats.set(String(target.telegram), storedChat(previousChat));
    }
  }
  record.device = deviceKey;
  if (target.locale) {
    record.locale = target.locale;
  }
  target.telegram = key;
  target.updatedAt = new Date().toISOString();
  await dependencies.devices.set(deviceKey, target);
  await session.save();
  return session.say('bot.start.linked');
}

// /language <code>
// Each language's own name, as the site's language picker shows it
// (assets/i18n/locales.js), so people can find theirs whatever the bot is
// speaking now.
const LANGUAGE_NAMES = {
  en: 'English',
  zh: '华文',
  ms: 'Bahasa Melayu',
  ta: 'தமிழ்',
  tl: 'Tagalog',
  id: 'Bahasa Indonesia',
};

// How many language buttons sit side by side in one row.
const LANGUAGE_BUTTONS_PER_ROW = 2;

// The language buttons, two to a row, with the current language ticked.
// Tapping one sends "lang:<code>" back to the webhook.
function languageKeyboard(currentLocale) {
  const choices = LOCALES.map((code) => ({ label: LANGUAGE_NAMES[code], callbackData: `lang:${code}`, chosen: code === currentLocale }));
  return { inline_keyboard: choiceRows(choices, LANGUAGE_BUTTONS_PER_ROW) };
}

// /language: shows the language buttons. "/language zh" (a known code typed
// after it) still switches at once, without the buttons.
async function languageCommand(argument, session) {
  const code = argument.toLowerCase();
  if (!LOCALES.includes(code)) {
    return session.say(
      'bot.language.choose',
      { name: LANGUAGE_NAMES[session.locale] },
      { reply_markup: languageKeyboard(session.locale) }
    );
  }
  session.record.locale = parseLocale(code);
  await session.save();
  // Confirm in the language just chosen, not the one the chat had.
  const confirmation = session.translate(session.record.locale, 'bot.language.set', { name: LANGUAGE_NAMES[session.record.locale] });
  return quietly(session.sendText(confirmation));
}

// A tap on one of the language buttons ("lang:<code>"): switches the chat's
// language, shows a short confirmation, and turns the buttons message into
// that confirmation, all in the language just chosen. Works before /start
// too, like typing /language does.
async function handleLanguageCallback(callbackQuery, code, dependencies) {
  if (!LOCALES.includes(code)) {
    return answerTap(callbackQuery, '', dependencies);
  }
  const session = await openSession(callbackQuery.message.chat, callbackQuery.from, dependencies);
  session.record.locale = parseLocale(code);
  await session.save();
  const confirmation = dependencies.translate(session.record.locale, 'bot.language.set', { name: LANGUAGE_NAMES[session.record.locale] });
  await answerTap(callbackQuery, confirmation, dependencies);
  // No buttons on the new text: the choice is made.
  await editTappedMessage(callbackQuery, { text: confirmation }, dependencies);
}

// /unlink: keep the device's prefs on this chat and let go of the device.
async function unlinkCommand(session, dependencies) {
  if (!session.linked) {
    return session.say('bot.unlink.none');
  }
  const deviceKey = session.record.device;
  session.record.prefs = parsePrefs(session.device.prefs);
  session.record.device = null;
  session.device.telegram = null;
  session.device.updatedAt = new Date().toISOString();
  await dependencies.devices.set(deviceKey, session.device);
  await session.save();
  return session.say('bot.unlink.done');
}

// /stop: forget this chat completely.
async function stopCommand(session, dependencies) {
  if (session.linked) {
    session.device.telegram = null;
    await dependencies.devices.set(session.record.device, session.device);
  }
  await dependencies.chats.delete(session.key);
  return session.say('bot.stop.done');
}

// The key of the sentence that confirms an on/off command, such as
// "bot.digest.off".
function toggleDoneKey(command, isOn) {
  let state = 'off';
  if (isOn) {
    state = 'on';
  }
  return `bot.${command}.${state}`;
}

// The message of an on/off command: "Monday digest: on now." with an On and
// an Off button, the current one ticked. Tapping sends "set:<command>:on" or
// "set:<command>:off".
function toggleView(command, session) {
  const { translate, locale } = session;
  const isOn = session.prefs[TOGGLES[command]];
  const text = translate(locale, 'bot.toggle.choose', {
    label: translate(locale, `bot.label.${command}`),
    state: onOff(isOn, translate, locale),
  });
  const choices = [
    { label: translate(locale, 'bot.button.on'), callbackData: `set:${command}:on`, chosen: isOn },
    { label: translate(locale, 'bot.button.off'), callbackData: `set:${command}:off`, chosen: !isOn },
  ];
  return { text, replyMarkup: { inline_keyboard: choiceRows(choices, ON_OFF_BUTTONS_PER_ROW) } };
}

// /digest, /changes, /reminders, /new, /bilingual: the On and Off buttons.
// "/digest off" (on or off typed after it) still switches at once.
async function toggleCommand(command, argument, session) {
  const wanted = parseSwitch(argument);
  if (wanted === null) {
    if (session.linked) {
      return session.say('bot.managed');
    }
    return session.show(toggleView(command, session));
  }
  if (await session.change({ [TOGGLES[command]]: wanted })) {
    return session.say(toggleDoneKey(command, wanted));
  }
}

// A tap on On or Off ("set:<command>:on|off"): changes that pref by the same
// rules as typing the command, says so in a toast, and moves the tick. Works
// before /start too, like typing does.
async function handleToggleCallback(callbackQuery, value, dependencies) {
  const match = value.match(/^([a-z]+):(on|off)$/);
  if (!match || !Object.hasOwn(TOGGLES, match[1])) {
    return answerTap(callbackQuery, '', dependencies);
  }
  const command = match[1];
  const wanted = match[2] === 'on';
  const session = await openSession(callbackQuery.message.chat, callbackQuery.from, dependencies);
  const refusal = await session.tryChange({ [TOGGLES[command]]: wanted });
  if (refusal) {
    return answerTap(callbackQuery, session.translate(session.locale, refusal.key, refusal.parameters), dependencies);
  }
  await answerTap(callbackQuery, session.translate(session.locale, toggleDoneKey(command, wanted)), dependencies);
  await editTappedMessage(callbackQuery, toggleView(command, session), dependencies);
}

// The name of a country in the chat's language ("my" is "Malaysia" in
// English, "tw" is "Taiwan*" with its asterisk), or the code in capitals when
// there is no name for it.
function countryName(code, locale) {
  return textOr(shownCountryName(code, languageTagFor(locale)), String(code).toUpperCase());
}

// Country names for a list of codes, joined the way the chat's language joins
// a list ("Singapore and Malaysia", "新加坡和马来西亚"), or "everywhere" when the
// list is empty.
function countryList(codes, session) {
  const names = codes.map((code) => countryName(code, session.locale));
  const listFormat = new Intl.ListFormat(languageTagFor(session.locale), { style: 'long', type: 'conjunction' });
  return textOr(listFormat.format(names), session.translate(session.locale, 'bot.regions.all'));
}

// The countries the /regions buttons tick: every country in the digest list
// or the new con list. Most chats have the same countries in both, but the
// website can set them apart, and a chat keeps them after /unlink.
function chosenRegions(prefs) {
  return [...new Set([...prefs.digestRegions, ...prefs.newRegions])];
}

// A country list with `code` added, or the same list when it is already there.
function withRegion(regions, code) {
  if (regions.includes(code)) {
    return regions;
  }
  return [...regions, code];
}

// True for a con on now or still to come: its last day is today or later, or
// it has no dates yet but is for this year or a later one. Cancelled and
// closed cons do not count.
function isCurrentOrUpcoming(con, today) {
  if (!isLive(con)) {
    return false;
  }
  if (!con.start_date) {
    return Number(con.year) >= Number(String(today).slice(0, 4));
  }
  const lastDay = String(textOr(con.end_date, con.start_date)).slice(0, 10);
  return lastDay >= today;
}

// The /regions message: the countries chosen now, an "All countries" button
// ("reg:all", ticked when none is chosen) that clears the choice, and a
// button per country ("reg:<code>") with a con on now or to come, plus any
// country already chosen. Countries are sorted by their name in the chat's
// language, two to a row, the chosen ones (see chosenRegions) ticked.
function regionsView(rows, today, session) {
  const { translate, locale, prefs } = session;
  const chosen = chosenRegions(prefs);
  const codes = new Set(chosen);
  for (const con of rows) {
    if (con.country && isCurrentOrUpcoming(con, today)) {
      codes.add(String(con.country).trim().toLowerCase());
    }
  }
  const languageTag = languageTagFor(locale);
  let choices = [...codes]
    .filter((code) => COUNTRY_CODE_PATTERN.test(code))
    .map((code) => ({ label: countryName(code, locale), callbackData: `reg:${code}`, chosen: chosen.includes(code) }))
    .sort((left, right) => left.label.localeCompare(right.label, languageTag));
  if (choices.length > REGION_BUTTON_LIMIT) {
    // Far more countries than the data has ever had, but Telegram refuses a
    // message with over 100 buttons, so the names last in order are left off.
    console.warn(`[furst] telegram /regions: ${choices.length - REGION_BUTTON_LIMIT} countries left off the buttons`);
    choices = choices.slice(0, REGION_BUTTON_LIMIT);
  }
  const allChoice = { label: translate(locale, 'bot.button.all-countries'), callbackData: 'reg:all', chosen: chosen.length === 0 };
  const current = translate(locale, 'bot.regions.current', {
    digest: countryList(prefs.digestRegions, session),
    news: countryList(prefs.newRegions, session),
  });
  const text = `${current}\n\n${translate(locale, 'bot.regions.choose')}`;
  const keyboardRows = [...choiceRows([allChoice], 1), ...choiceRows(choices, REGION_BUTTONS_PER_ROW)];
  return { text, replyMarkup: { inline_keyboard: keyboardRows } };
}

// Typed country codes ("sg my", "SG, my") as a list, an empty list for "all"
// (everywhere), or null when there is nothing typed or it is not codes.
function parseRegions(argument) {
  if (/^(all|any|\*)$/i.test(argument)) {
    return [];
  }
  const regions = [...new Set(argument.toLowerCase().split(/[\s,;]+/).filter(Boolean))];
  if (regions.length === 0 || !regions.every((code) => COUNTRY_CODE_PATTERN.test(code))) {
    return null;
  }
  return regions;
}

// /regions: the country buttons. "/regions sg my" and "/regions all" (typed
// codes) still set the countries at once; anything else shows the buttons.
async function regionsCommand(argument, rows, today, session) {
  const regions = parseRegions(argument);
  if (regions === null) {
    if (session.linked) {
      return session.say('bot.managed');
    }
    return session.show(regionsView(rows, today, session));
  }
  if (await session.change({ digestRegions: regions, newRegions: regions }, REGION_LIMIT_REFUSAL)) {
    return session.say('bot.regions.set', { regions: countryList(regions, session) });
  }
}

// A tap on a country ("reg:<code>") adds it to the chosen countries, or takes
// it off when it was ticked; "reg:all" clears them, meaning everywhere. The
// country is added to or taken off both the digest list and the new con
// list, and any other country in either list stays where it is, so a chat
// whose two lists differ loses nothing it did not tap. Says what changed in
// a toast and redraws the message. Works before /start too, like typing does.
async function handleRegionCallback(callbackQuery, value, dependencies) {
  if (value !== 'all' && !COUNTRY_CODE_PATTERN.test(value)) {
    return answerTap(callbackQuery, '', dependencies);
  }
  const rows = await dependencies.loadCons();
  const today = dependencies.today();
  const session = await openSession(callbackQuery.message.chat, callbackQuery.from, dependencies);
  const { translate, locale } = session;
  const { digestRegions, newRegions } = session.prefs;
  let change = { digestRegions: [], newRegions: [] };
  let toast = translate(locale, 'bot.regions.set', { regions: translate(locale, 'bot.regions.all') });
  if (value !== 'all' && chosenRegions(session.prefs).includes(value)) {
    change = {
      digestRegions: digestRegions.filter((code) => code !== value),
      newRegions: newRegions.filter((code) => code !== value),
    };
    toast = translate(locale, 'bot.regions.removed', { country: countryName(value, locale) });
  } else if (value !== 'all') {
    change = { digestRegions: withRegion(digestRegions, value), newRegions: withRegion(newRegions, value) };
    toast = translate(locale, 'bot.regions.added', { country: countryName(value, locale) });
  }
  const refusal = await session.tryChange(change, REGION_LIMIT_REFUSAL);
  if (refusal) {
    return answerTap(callbackQuery, translate(locale, refusal.key, refusal.parameters), dependencies);
  }
  await answerTap(callbackQuery, toast, dependencies);
  await editTappedMessage(callbackQuery, regionsView(rows, today, session), dependencies);
}

// /week: this week's cons, in the house format when bilingual is on.
async function weekCommand(rows, today, session, dependencies) {
  const list = weekendCons(rows, today);
  if (list.length === 0) {
    return session.say('bot.week.empty');
  }
  const message = digestTelegram(list, { bilingual: session.prefs.digestBilingual, locale: session.locale, translate: session.translate, promoUrl: dependencies.promoUrl });
  return session.rich(message);
}

// /following, and /unfollow on its own: the cons this chat follows, soonest
// first, each with an Unfollow button, under the title `titleKey`.
async function followingCommand(rows, session, titleKey) {
  const { prefs, translate } = session;
  const locale = session.locale;
  const wanted = new Set(prefs.follows);
  const list = rows
    .filter((con) => wanted.has(con.id))
    .sort((left, right) => String(textOr(left.start_date, '9999')).localeCompare(String(textOr(right.start_date, '9999'))));
  if (list.length === 0) {
    return session.say('bot.following.empty');
  }
  const shown = list.slice(0, FOLLOWING_LIMIT);
  const title = translate(locale, titleKey, { count: list.length });
  return session.rich(listRich(title, shown, locale, translate), { reply_markup: keyboard(shown, prefs.follows, translate, locale) });
}

// True for a con that is not called off and starts today or later.
function isStillToStart(con, today) {
  if (!isLive(con) || !con.start_date) {
    return false;
  }
  return String(con.start_date).slice(0, 10) >= today;
}

// /follow on its own: the soonest cons still to start, by start date then
// name, each with a Follow (or Unfollow) button.
async function soonestConsCommand(rows, today, session) {
  const { prefs, translate } = session;
  const locale = session.locale;
  const soonest = rows
    .filter((con) => isStillToStart(con, today))
    .sort(compareByStart)
    .slice(0, SEARCH_LIMIT);
  if (soonest.length === 0) {
    return session.say('bot.search.usage');
  }
  const title = translate(locale, 'bot.follow.choose');
  return session.rich(listRich(title, soonest, locale, translate), { reply_markup: keyboard(soonest, prefs.follows, translate, locale) });
}

// /search, plain text, /follow and /unfollow share the matching.
async function searchCommand(command, argument, rows, today, session) {
  const { prefs, translate } = session;
  const locale = session.locale;
  if (!argument) {
    return session.say('bot.search.usage');
  }
  let scope = rows;
  if (command === 'unfollow') {
    scope = rows.filter((con) => prefs.follows.includes(con.id));
  }
  let hits = searchCons(scope, argument, today);
  if (isConId(argument)) {
    hits = scope.filter((con) => con.id === argument);
  }
  if (hits.length === 0) {
    let noneKey = 'bot.search.none';
    if (command === 'unfollow') {
      noneKey = 'bot.unfollow.none';
    }
    return session.say(noneKey, { text: argument });
  }

  if (command === 'follow' || command === 'unfollow') {
    const pick = pickOne(hits, argument);
    if (pick) {
      let follows;
      let doneKey;
      if (command === 'follow') {
        follows = [...new Set([...prefs.follows, pick.id])];
        doneKey = 'bot.follow.done';
      } else {
        follows = prefs.follows.filter((followedId) => followedId !== pick.id);
        doneKey = 'bot.unfollow.done';
      }
      if (await session.change({ follows })) {
        return session.say(doneKey, { name: pick.name, year: pick.year });
      }
      return;
    }
  }

  const shown = hits.slice(0, SEARCH_LIMIT);
  let titleKey = 'bot.search.choose';
  if (command === 'search') {
    titleKey = 'bot.search.title';
  }
  const title = translate(locale, titleKey, { count: hits.length });
  return session.rich(listRich(title, shown, locale, translate), { reply_markup: keyboard(shown, prefs.follows, translate, locale) });
}

// The one con meant: the only hit, or the only one named exactly like the
// search. Null when it is still unclear.
function pickOne(hits, argument) {
  if (hits.length === 1) {
    return hits[0];
  }
  const exact = hits.filter((con) => normalise(con.name) === normalise(argument));
  if (exact.length === 1) {
    return exact[0];
  }
  return null;
}

// The /settings message: every pref as a table.
function settingsRich(prefs, locale, linked, translate) {
  const everywhere = translate(locale, 'bot.regions.all');
  const rows = [
    [translate(locale, 'bot.label.digest'), onOff(prefs.digest, translate, locale)],
    [translate(locale, 'bot.label.bilingual'), onOff(prefs.digestBilingual, translate, locale)],
    [translate(locale, 'bot.label.regions'), textOr(prefs.digestRegions.join(', '), everywhere)],
    [translate(locale, 'bot.label.changes'), onOff(prefs.changes, translate, locale)],
    [translate(locale, 'bot.label.reminders'), onOff(prefs.reminders, translate, locale)],
    [translate(locale, 'bot.label.new'), onOff(prefs.newCons, translate, locale)],
    [translate(locale, 'bot.label.new-regions'), textOr(prefs.newRegions.join(', '), everywhere)],
    [translate(locale, 'bot.label.following'), String(prefs.follows.length)],
    [translate(locale, 'bot.label.language'), locale],
  ];
  let note = translate(locale, 'bot.settings.standalone');
  if (linked) {
    note = translate(locale, 'bot.managed');
  }
  const tableRows = rows.map(([label, value]) => `| ${escapeMarkdown(label)} | ${escapeMarkdown(value)} |`);
  const table = ['| | |', '| --- | --- |', ...tableRows].join('\n');
  const title = translate(locale, 'bot.settings.title');
  return {
    markdown: `# ${escapeMarkdown(title)}\n\n${table}\n\n${escapeMarkdown(note)}`,
    fallback: `${title}\n\n${rows.map(([label, value]) => `${label}: ${value}`).join('\n')}\n\n${note}`,
  };
}

// Answers a button tap with a short toast. Empty text shows no toast and only
// stops the button's spinner.
function answerTap(callbackQuery, text, dependencies) {
  return quietly(dependencies.telegram.answerCallbackQuery(callbackQuery.id, String(text).slice(0, TOAST_LENGTH_LIMIT)));
}

// The buttons of a keyboard as [text, callback_data] pairs, row after row,
// so a keyboard Telegram sends back can be compared with one built here. An
// empty list when there is no keyboard.
function buttonPairs(replyMarkup) {
  if (!replyMarkup || !Array.isArray(replyMarkup.inline_keyboard)) {
    return [];
  }
  return replyMarkup.inline_keyboard.map((row) => row.map((button) => [button.text, button.callback_data]));
}

// True when the tapped message already shows `view` ({ text, replyMarkup }):
// the same text and the same buttons. Telegram sends the message with the
// tap, so an older message that is out of date is told apart from one that
// is not.
function messageShows(message, view) {
  if (message.text !== view.text) {
    return false;
  }
  return JSON.stringify(buttonPairs(message.reply_markup)) === JSON.stringify(buttonPairs(view.replyMarkup));
}

// Puts a new view ({ text, replyMarkup }) in place of the message whose
// button was tapped. Telegram refuses an edit that changes nothing, so when
// the tapped message already shows that view, nothing is sent.
function editTappedMessage(callbackQuery, view, dependencies) {
  const message = callbackQuery.message;
  if (messageShows(message, view)) {
    return Promise.resolve();
  }
  const payload = { chat_id: message.chat.id, message_id: message.message_id, text: view.text };
  if (view.replyMarkup) {
    payload.reply_markup = view.replyMarkup;
  }
  return quietly(dependencies.telegram.callBot('editMessageText', payload));
}

// What each kind of button does, by the part of callback_data before the
// first colon. Each handler gets the tap, the rest of callback_data, and the
// dependencies.
const CALLBACK_HANDLERS = {
  lang: handleLanguageCallback,
  set: handleToggleCallback,
  reg: handleRegionCallback,
  f: (callbackQuery, conId, dependencies) => handleFollowCallback(callbackQuery, conId, true, dependencies),
  u: (callbackQuery, conId, dependencies) => handleFollowCallback(callbackQuery, conId, false, dependencies),
};

// A tap on any inline button. Only taps in a private chat count, and each one
// changes only the record of the chat the button was pressed in.
async function handleCallback(callbackQuery, dependencies) {
  const match = String(textOr(callbackQuery.data, '')).match(/^([a-z]+):(.+)$/);
  const message = callbackQuery.message;
  // The one button that also works in a group; it checks for staff itself.
  if (match && match[1] === 'resend' && message && message.chat) {
    return handleResendCallback(callbackQuery, match[2], dependencies);
  }
  if (!match || !Object.hasOwn(CALLBACK_HANDLERS, match[1]) || !message || !message.chat || message.chat.type !== 'private') {
    return answerTap(callbackQuery, '', dependencies);
  }
  return CALLBACK_HANDLERS[match[1]](callbackQuery, match[2], dependencies);
}

// A tap on a Follow ("f:<con id>") or Unfollow ("u:<con id>") button. Needs
// /start first, so a stray old button never makes a record on its own.
async function handleFollowCallback(callbackQuery, conId, follow, dependencies) {
  const translate = dependencies.translate;
  const message = callbackQuery.message;
  if (!isConId(conId)) {
    return answerTap(callbackQuery, '', dependencies);
  }
  const key = String(message.chat.id);
  const record = await dependencies.chats.get(key);
  let languageCode = '';
  if (callbackQuery.from) {
    languageCode = callbackQuery.from.language_code;
  }
  let locale = localeFromTelegram(languageCode);
  if (record && record.locale) {
    locale = record.locale;
  }
  if (!record) {
    return answerTap(callbackQuery, translate(locale, 'bot.callback.start-first'), dependencies);
  }
  if (record.device && (await dependencies.devices.get(record.device))) {
    return answerTap(callbackQuery, translate(locale, 'bot.managed'), dependencies);
  }
  let follows;
  if (follow) {
    follows = [...new Set([...record.prefs.follows, conId])];
  } else {
    follows = record.prefs.follows.filter((followedId) => followedId !== conId);
  }
  try {
    record.prefs = parsePrefs({ ...record.prefs, follows });
  } catch {
    return answerTap(callbackQuery, translate(locale, 'bot.error.limit', { max: MAX_FOLLOWS }), dependencies);
  }
  await dependencies.chats.set(key, storedChat(record));

  let name = conId;
  let year = '';
  try {
    const found = (await dependencies.loadCons()).find((con) => con.id === conId);
    if (found) {
      name = found.name;
      year = found.year;
    }
  } catch {
    // the toast just shows the id
  }
  let doneKey = 'bot.unfollow.done';
  if (follow) {
    doneKey = 'bot.follow.done';
  }
  await answerTap(callbackQuery, translate(locale, doneKey, { name, year }), dependencies);
  await flipButton(callbackQuery, message, follow, conId, locale, dependencies);
}

// A button whose text starts with a label and a colon, such as "Follow: Name",
// gets a new label and a new callback, keeping the text after the colon.
function relabelButton(button, label, callbackData) {
  const textAfterLabel = String(button.text).replace(/^[^:]*:\s*/, '');
  return { text: `${label}: ${textAfterLabel}`, callback_data: callbackData };
}

// Flips the tapped button so the keyboard shows the new state.
async function flipButton(callbackQuery, message, follow, conId, locale, dependencies) {
  if (!message.reply_markup || !message.reply_markup.inline_keyboard) {
    return;
  }
  let labelKey = 'bot.button.follow';
  let nextAction = 'f';
  if (follow) {
    labelKey = 'bot.button.unfollow';
    nextAction = 'u';
  }
  const label = dependencies.translate(locale, labelKey);
  const updatedKeyboardRows = message.reply_markup.inline_keyboard.map((row) => row.map((button) => {
    if (button.callback_data !== callbackQuery.data) {
      return button;
    }
    return relabelButton(button, label, `${nextAction}:${conId}`);
  }));
  await quietly(dependencies.telegram.callBot('editMessageReplyMarkup', { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: updatedKeyboardRows } }));
}

// The real dependencies, imported on demand so tests need none of them.
async function realDependencies() {
  const [keyValueStore, telegram, cons, serverTranslations] = await Promise.all([
    import('../_lib/kv.js'),
    import('../_lib/telegram.js'),
    import('../_lib/cons.js'),
    import('../_lib/i18n-server.js'),
  ]);
  return {
    devices: keyValueStore.devices,
    chats: keyValueStore.chats,
    linkTokens: keyValueStore.linkTokens,
    markSent: keyValueStore.markSent,
    staffChats: telegram.staffChatTargets,
    // Loaded only for /resend, so other updates stay quick.
    previewResend: async (options) => (await import('../_lib/notify.js')).previewResend(options),
    resendDigest: async (options) => (await import('../_lib/notify.js')).resendDigest(options),
    telegram: {
      sendTelegram: telegram.sendTelegram,
      sendRich: telegram.sendRichTelegram,
      answerCallbackQuery: telegram.answerCallbackQuery,
      callBot: telegram.callBot,
    },
    loadCons: cons.loadCons,
    translate: serverTranslations.tServer,
    today: () => todayInSingapore(),
    promoUrl: optionalEnv('FURST_PROMO_URL', DEFAULT_PROMO_URL),
  };
}

// The webhook route: checks Telegram's secret header, then handles the update.
export default route('telegram/webhook', async (request, response) => {
  if (request.method !== 'POST') {
    send(response, 405, { ok: false });
    return;
  }
  const secret = optionalEnv('TELEGRAM_WEBHOOK_SECRET');
  let given = '';
  if (request.headers['x-telegram-bot-api-secret-token']) {
    given = String(request.headers['x-telegram-bot-api-secret-token']);
  }
  if (!secret) {
    console.warn('[furst] telegram webhook: TELEGRAM_WEBHOOK_SECRET is not set; refusing the update');
    send(response, 401, { ok: false });
    return;
  }
  if (!safeEqual(given, secret)) {
    let reason = 'missing';
    if (given) {
      reason = 'does not match';
    }
    console.warn(`[furst] telegram webhook: secret token ${reason}; check setWebhook's secret_token`);
    send(response, 401, { ok: false });
    return;
  }
  const update = await readJson(request, response);
  if (!update) {
    return;
  }
  try {
    await handleUpdate(update, await realDependencies());
  } catch (error) {
    // Logged, still a 200: a retry of the same update would fail the same way.
    console.error('[furst] telegram webhook failed:', error.message);
  }
  send(response, 200, { ok: true });
});
