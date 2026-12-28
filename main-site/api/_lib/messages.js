// Composes every notification FURST sends: web push payloads
// { title, body, url, tag } and Telegram messages { markdown, fallback }.
// Pure: no network, no key-value store, no locale files. Callers pass the
// translator as options.translate, which is tServer(locale, key, parameters)
// from ./i18n-server.js in production and a stub in tests.
//
// The Monday Telegram digest is the owner's house format, character for
// character (see CONTRACT.md). It is the one place with emoji and the double dash
// separator, on purpose.

import { cleanRegion, placeName, plainCountryName, shownCountryName } from './countries.js';

export const SITE = 'https://furst.globalfurry.tv';
export const DEFAULT_PROMO_URL = 'https://gftv.asia/furst';

const ENGLISH_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The same tags as INTL_LOCALES in js/format.js, so push and Telegram format
// dates and region names the way the site does (Chinese is Singapore Chinese).
const LANGUAGE_TAGS = { en: 'en-SG', zh: 'zh-SG', ms: 'ms-SG', ta: 'ta-SG', tl: 'fil-PH', id: 'id-ID' };
// Rich Markdown shows a single newline as a space, so lines need a real break.
export const MARKDOWN_LINE_BREAK = '<br>';
const SEPARATOR = '\u2014\u2014';
const KNOWN_STATUS_SLUGS = ['to-hold', 'completed', 'cancelled', 'deferred', 'closed', 'incoming', 'ongoing'];
const DIGEST_NAME_LIMIT = 10;
const CHANNEL_CHANGE_LIMIT = 20;
// Sorts cons without a start date after every real date.
const LATEST_POSSIBLE_DAY = '9999-99-99';

// ---------------------------------------------------------------------------
// Small pure helpers, shared with notify.js and the webhook.
// ---------------------------------------------------------------------------

// Returns the value when it is truthy (non-empty text, a number other than 0,
// an object), otherwise the fallback. Any falsy value (0, false, empty text)
// counts as missing. Used instead of "value || fallback".
export function textOr(value, fallback) {
  if (value) {
    return value;
  }
  return fallback;
}

// Returns the language tag for a locale code, English (Singapore) when unknown.
export function languageTagFor(locale) {
  return textOr(LANGUAGE_TAGS[locale], 'en-SG');
}

// Adds days to an ISO date ("2026-12-07") and returns the new ISO date.
export function plusDays(isoDate, dayCount) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayCount);
  return date.toISOString().slice(0, 10);
}

// The "YYYY-MM-DD" part of a stored date, or null when there is no date.
function dayOf(value) {
  if (!value) {
    return null;
  }
  return String(value).slice(0, 10);
}

// Cancelled and Closed cons are never announced.
export function isLive(con) {
  const status = String(textOr(con.status, '')).trim().toLowerCase();
  return status !== 'cancelled' && status !== 'closed';
}

// Turns a sheet status such as "To Hold" into the slug used by the i18n keys.
function statusSlugOf(status) {
  const slug = String(textOr(status, '')).trim().toLowerCase().replace(/\s+/g, '-');
  if (KNOWN_STATUS_SLUGS.includes(slug)) {
    return slug;
  }
  return 'other';
}

// Sort order for cons: earliest start first, then by name.
export function compareByStart(firstCon, secondCon) {
  const firstStart = textOr(dayOf(firstCon.start_date), LATEST_POSSIBLE_DAY);
  const secondStart = textOr(dayOf(secondCon.start_date), LATEST_POSSIBLE_DAY);
  if (firstStart < secondStart) {
    return -1;
  }
  if (firstStart > secondStart) {
    return 1;
  }
  return String(firstCon.name).localeCompare(String(secondCon.name));
}

// Cons ongoing today or starting today..today+6 (Monday..Sunday when called on
// a Monday), not Cancelled/Closed, by start date then name. `countries` limits
// by country code (empty = everywhere).
export function weekendCons(rows, today, countries = []) {
  const lastDay = plusDays(today, 6);
  const picked = [];
  for (const con of rows) {
    const start = dayOf(con.start_date);
    if (!start || !isLive(con)) {
      continue;
    }
    const end = textOr(dayOf(con.end_date), start);
    if (start > lastDay || end < today) {
      continue;
    }
    const countryCode = String(textOr(con.country, '')).toLowerCase();
    if (countries.length > 0 && !countries.includes(countryCode)) {
      continue;
    }
    picked.push(con);
  }
  return picked.sort(compareByStart);
}

// Followed cons that start in exactly 7 days, or today. { week, today }.
export function reminderCons(rows, follows, today) {
  const wanted = new Set(follows);
  const inOneWeek = plusDays(today, 7);
  const result = { week: [], today: [] };
  for (const con of rows) {
    if (!wanted.has(con.id) || !isLive(con)) {
      continue;
    }
    const start = dayOf(con.start_date);
    if (start === inOneWeek) {
      result.week.push(con);
    } else if (start === today) {
      result.today.push(con);
    }
  }
  return result;
}

// Every composer that needs words takes options.translate; forgetting it is
// a bug, so the default translator fails loudly instead of printing keys.
function missingTranslator() {
  throw new Error('messages.js: pass { translate: tServer } from i18n-server.js');
}

// The country's name in a locale ("Brazil", "Taiwan*" with its asterisk), or
// '' when it cannot be named.
function countryName(code, locale) {
  if (!code) {
    return '';
  }
  return shownCountryName(code, languageTagFor(locale));
}

// Escape sheet text for Rich Markdown (the spec's set, plus "<").
function escapeMarkdown(text) {
  return String(text).replace(/([\\*_~`|[\]#>=<])/g, '\\$1');
}

// Leaves text unchanged. Used to build the plain fallback with the same layout
// code as the escaped markdown.
function keepText(text) {
  return text;
}

// "11 Dec 2026" or "11 to 13 Dec 2026" in the locale, or the sheet's own
// date text, or the translated "to be announced".
export function formatDates(start, end, dateText, locale, translate = missingTranslator) {
  const startDay = dayOf(start);
  if (!startDay) {
    return textOr(dateText, translate(locale, 'date.tba'));
  }
  const endDay = textOr(dayOf(end), startDay);
  const options = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
  const format = new Intl.DateTimeFormat(languageTagFor(locale), options);
  const startDate = new Date(`${startDay}T00:00:00Z`);
  const endDate = new Date(`${endDay}T00:00:00Z`);
  if (startDay === endDay) {
    return format.format(startDate);
  }
  return format.formatRange(startDate, endDate);
}

// ---------------------------------------------------------------------------
// The Monday Telegram digest.
// ---------------------------------------------------------------------------

// The promo link framed by the owner's chosen emoji, closing every digest.
function promoLine(promoUrl) {
  return `\u{1F6DC} ${promoUrl} \u{1F6DC}`;
}

// "11 Dec / 12 月 11 日"
function bilingualDateLine(con) {
  const [, month, dayOfMonth] = dayOf(con.start_date).split('-').map(Number);
  return `${dayOfMonth} ${ENGLISH_MONTHS[month - 1]} / ${month} 月 ${dayOfMonth} 日`;
}

// "Brazil / 巴西"; the region alone when there is no country code.
function bilingualRegionLine(con) {
  const chineseName = countryName(con.country, 'zh');
  if (!chineseName) {
    return cleanRegion(con.region);
  }
  const englishName = placeName(con.region, con.country, plainCountryName(con.country, languageTagFor('en')));
  return `${englishName} / ${chineseName}`;
}

// Joins heading, one block per con, the call to action and the promo link
// with the separator line. `escapeText` is applied to the con blocks only, so
// the markdown version escapes sheet text and the fallback leaves it alone.
// `lineBreak` goes between the lines of a block.
function assembleDigest(headingLines, blocks, callToActionLines, promoUrl, escapeText, lineBreak) {
  const bodyBlocks = blocks.map((lines) => lines.map(escapeText).join(lineBreak));
  const heading = headingLines.join('\n');
  const separator = `\n\n${SEPARATOR}\n\n`;
  const body = bodyBlocks.join(separator);
  const callToAction = callToActionLines.join(lineBreak);
  return `${heading}${separator}${body}${separator}${callToAction}\n\n${promoLine(promoUrl)}`;
}

// The plain fallback has no markdown, so the heading marks are removed.
function stripHeadings(markdown) {
  return markdown.replace(/^## /m, '').replace(/^# /m, '');
}

// Builds { markdown, fallback } from the same parts, escaping only the markdown.
function digestFromParts(headingLines, blocks, callToActionLines, promoUrl) {
  const markdown = assembleDigest(headingLines, blocks, callToActionLines, promoUrl, escapeMarkdown, MARKDOWN_LINE_BREAK);
  const plain = assembleDigest(headingLines, blocks, callToActionLines, promoUrl, keepText, '\n');
  return { markdown, fallback: stripHeadings(plain) };
}

// The house format, always bilingual EN / 华文. cons are DB rows with a start date.
export function digestHouse(cons, { promoUrl = DEFAULT_PROMO_URL } = {}) {
  const blocks = cons.map((con) => [bilingualDateLine(con), String(con.name), bilingualRegionLine(con)].filter(Boolean));
  const callToAction = ['Wanna see furcon statuses globally?', '想查询全球兽展资讯？'];
  const heading = ['# Furcons this weekend', '## 本周末的兽展'];
  return digestFromParts(heading, blocks, callToAction, promoUrl);
}

// The same layout in one locale only.
export function digestLocale(cons, { locale = 'en', promoUrl = DEFAULT_PROMO_URL, translate = missingTranslator } = {}) {
  const dateFormat = new Intl.DateTimeFormat(languageTagFor(locale), { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const blocks = cons.map((con) => {
    const date = dateFormat.format(new Date(`${dayOf(con.start_date)}T00:00:00Z`));
    const region = textOr(countryName(con.country, locale), cleanRegion(con.region));
    return [date, String(con.name), region].filter(Boolean);
  });
  const heading = [`# ${translate(locale, 'digest.tg.title')}`];
  const callToAction = [translate(locale, 'digest.tg.cta')];
  return digestFromParts(heading, blocks, callToAction, promoUrl);
}

// Picks the right one for a recipient's choice (prefs.digestBilingual).
export function digestTelegram(cons, { bilingual = true, locale = 'en', promoUrl = DEFAULT_PROMO_URL, translate = missingTranslator } = {}) {
  if (bilingual) {
    return digestHouse(cons, { promoUrl });
  }
  return digestLocale(cons, { locale, promoUrl, translate });
}

// ---------------------------------------------------------------------------
// Notices: one small structure that becomes a web push or a Telegram message.
// ---------------------------------------------------------------------------

// The common shape every notice starts as, before it becomes push or Telegram.
function makeNotice(title, lines, url, tag) {
  return { title, lines, url, tag };
}

// A notice as a web push payload (the lines are joined into one body).
export function toPush(notice) {
  return { title: notice.title, body: notice.lines.join(' '), url: notice.url, tag: notice.tag };
}

// A notice as a Telegram message: escaped markdown plus a plain fallback.
export function toTelegram(notice) {
  const markdown = `**${escapeMarkdown(notice.title)}**\n\n${notice.lines.map(escapeMarkdown).join('\n\n')}\n\n${notice.url}`;
  const fallback = `${notice.title}\n\n${notice.lines.join('\n\n')}\n\n${notice.url}`;
  return { markdown, fallback };
}

// "N cons this week" notice that opens the week view.
export function digestNotice(cons, { locale = 'en', translate = missingTranslator, site = SITE } = {}) {
  const body = translate(locale, 'push.digest.body', { count: cons.length });
  return makeNotice(translate(locale, 'push.digest.title'), [body], `${site}/#week`, 'digest');
}

// One line for a status change: "<name> <year> is now <status>".
function statusChangeLine(change, locale, translate) {
  let status = '';
  if (change.after) {
    status = change.after.status;
  }
  const statusText = translate(locale, `status.${statusSlugOf(status)}`);
  return translate(locale, 'push.change.status', { name: change.name, year: change.year, status: statusText });
}

// One line for a date change: "<name> <year> moved to <dates>".
function datesChangeLine(change, locale, translate) {
  const after = textOr(change.after, {});
  const dates = formatDates(after.start, after.end, after.dateText, locale, translate);
  return translate(locale, 'push.change.dates', { name: change.name, year: change.year, dates });
}

// changes: this con's status/dates changes, [{kind, conId, name, year, after}].
export function changeNotice(changes, { locale = 'en', translate = missingTranslator, site = SITE } = {}) {
  const first = changes[0];
  const lines = [];
  for (const change of changes) {
    if (change.kind === 'status') {
      lines.push(statusChangeLine(change, locale, translate));
    } else if (change.kind === 'dates') {
      lines.push(datesChangeLine(change, locale, translate));
    }
  }
  return makeNotice(translate(locale, 'push.change.title'), lines, `${site}/con/${first.conId}`, `change-${first.conId}`);
}

// when: 'week' (starts in 7 days) or 'today'.
export function reminderNotice(con, when, { locale = 'en', translate = missingTranslator, site = SITE } = {}) {
  const dates = formatDates(con.start_date, con.end_date, con.date_text, locale, translate);
  let key = 'push.reminder.week';
  if (when === 'today') {
    key = 'push.reminder.today';
  }
  const line = translate(locale, key, { name: con.name, year: con.year, dates });
  return makeNotice(translate(locale, 'push.reminder.title'), [line], `${site}/con/${con.id}`, `reminder-${con.id}-${when}`);
}

// changes: the kind "new" changes for this recipient. Shows 10 names at most,
// then "+N more".
export function newNotice(changes, { locale = 'en', translate = missingTranslator, site = SITE, today = '' } = {}) {
  const names = changes.slice(0, DIGEST_NAME_LIMIT).map((change) => change.name);
  let list = names.join(', ');
  if (changes.length > DIGEST_NAME_LIMIT) {
    list = `${list}, ${translate(locale, 'push.new.more', { count: changes.length - DIGEST_NAME_LIMIT })}`;
  }
  let url = `${site}/#updates`;
  if (changes.length === 1) {
    url = `${site}/con/${changes[0].conId}`;
  }
  const body = translate(locale, 'push.new.body', { count: changes.length, names: list });
  return makeNotice(translate(locale, 'push.new.title'), [body], url, `new-${today}`);
}

// The notice behind the "send me a test" button.
export function testNotice({ locale = 'en', translate = missingTranslator, site = SITE } = {}) {
  return makeNotice(translate(locale, 'push.test.title'), [translate(locale, 'push.test.body')], site, 'test');
}

// One line of the channel summary for a single change, in one locale.
function channelChangeLine(change, locale, translate) {
  const after = textOr(change.after, {});
  if (change.kind === 'status') {
    const status = translate(locale, `status.${statusSlugOf(after.status)}`);
    return translate(locale, 'digest.channel.status', { name: change.name, year: change.year, status });
  }
  const dates = formatDates(after.start, after.end, after.dateText, locale, translate);
  if (change.kind === 'new') {
    return translate(locale, 'digest.channel.new', { name: change.name, year: change.year, dates });
  }
  return translate(locale, 'digest.channel.dates', { name: change.name, year: change.year, dates });
}

// The channel summary's title and lines in one locale, cut off after `limit`
// changes with a "+N more" line.
function channelChangesPart(changes, locale, translate, limit) {
  const lines = changes.slice(0, limit).map((change) => channelChangeLine(change, locale, translate));
  if (changes.length > limit) {
    lines.push(translate(locale, 'push.new.more', { count: changes.length - limit }));
  }
  return { title: translate(locale, 'digest.channel.title'), lines };
}

// The channel's daily changes summary, always bilingual (EN then 华文).
// changes: status/dates/new changes of the day.
export function channelChangesTelegram(changes, { translate = missingTranslator, site = SITE, maximum = CHANNEL_CHANGE_LIMIT } = {}) {
  const english = channelChangesPart(changes, 'en', translate, maximum);
  const chinese = channelChangesPart(changes, 'zh', translate, maximum);
  const markdown = [
    `**${escapeMarkdown(english.title)}**`,
    english.lines.map(escapeMarkdown).join(MARKDOWN_LINE_BREAK),
    `**${escapeMarkdown(chinese.title)}**`,
    chinese.lines.map(escapeMarkdown).join(MARKDOWN_LINE_BREAK),
    site,
  ].join('\n\n');
  const fallback = [english.title, english.lines.join('\n'), chinese.title, chinese.lines.join('\n'), site].join('\n\n');
  return { markdown, fallback };
}
