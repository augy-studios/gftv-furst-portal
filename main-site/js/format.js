// Formatting helpers shared by the list, calendar, detail view and the page itself:
// status slugs, date ranges, countdowns, country names, search folding.
//
// Dates in this app are calendar days (YYYY-MM-DD), not moments. They are parsed
// and formatted in UTC on purpose: a convention on 11 Dec is on 11 Dec for
// everyone, whatever their device time zone is, so no helper here may let the
// local zone shift a day.

import { t as translate } from '../assets/i18n/i18n.js';

const MILLISECONDS_PER_DAY = 86400000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// ---------------------------------------------------------------------------
// Locales
// ---------------------------------------------------------------------------

// The one place that says which Intl locale each app language uses. English and
// Chinese are the Singapore variants (day-month order, Singapore Chinese wording);
// every date, month, weekday and country name in the app goes through intlLocale().
const INTL_LOCALES = {
  en: 'en-SG',
  zh: 'zh-SG',
  ms: 'ms-SG',
  ta: 'ta-SG',
  tl: 'fil-PH',
  id: 'id-ID',
};

// The Intl locale for an app locale code. A code that is not one of ours is passed
// on unchanged, so a full tag such as "fr-FR" still works.
export function intlLocale(appLocale) {
  if (Object.prototype.hasOwnProperty.call(INTL_LOCALES, appLocale)) {
    return INTL_LOCALES[appLocale];
  }
  return appLocale;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const STATUS_SLUGS = ['to-hold', 'completed', 'cancelled', 'deferred', 'closed', 'incoming', 'ongoing'];

// "To Hold" -> "to-hold". Anything unknown becomes "other".
export function statusSlug(status) {
  let statusText = '';
  if (status) {
    statusText = String(status);
  }
  const slug = statusText.trim().toLowerCase().replace(/\s+/g, '-');
  if (STATUS_SLUGS.includes(slug)) {
    return slug;
  }
  return 'other';
}

// The i18n key for a status label, for example "status.to-hold".
export function statusKey(status) {
  return `status.${statusSlug(status)}`;
}

// A con that is called off: it never gets a countdown or a place in "this week".
export function isCalledOff(con) {
  const slug = statusSlug(con.status);
  return slug === 'cancelled' || slug === 'closed';
}

// ---------------------------------------------------------------------------
// Calendar days
// ---------------------------------------------------------------------------

// True for a text of the form YYYY-MM-DD.
export function isIsoDay(value) {
  return typeof value === 'string' && ISO_DAY.test(value);
}

// A Date at midnight UTC for an ISO day, or null.
export function parseDay(iso) {
  if (typeof iso !== 'string') {
    return null;
  }
  const match = ISO_DAY.exec(iso);
  if (!match) {
    return null;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
}

// The ISO day (YYYY-MM-DD) of a UTC date.
export function toIsoDay(date) {
  return date.toISOString().slice(0, 10);
}

// Whole days since 1970-01-01 for an ISO day, or null. Subtracting two of these
// is the number of days between them.
export function dayNumber(iso) {
  const date = parseDay(iso);
  if (!date) {
    return null;
  }
  return Math.round(date.getTime() / MILLISECONDS_PER_DAY);
}

// The ISO day that many days after (or before, when negative) the given one.
export function addDays(iso, count) {
  const date = parseDay(iso);
  if (!date) {
    return iso;
  }
  return toIsoDay(new Date(date.getTime() + count * MILLISECONDS_PER_DAY));
}

// Today on this device's clock, as an ISO day.
export function localToday() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

// The last day a con is on: its end, else its start, else null.
export function lastDay(con) {
  if (con.end) {
    return con.end;
  }
  if (con.start) {
    return con.start;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ranges and countdowns
// ---------------------------------------------------------------------------

// A formatter for "11 Dec" or "11 Dec 2026" in the given app locale. If the browser
// does not know the locale it falls back to English rather than failing.
function dayFormat(locale, withYear) {
  const options = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (withYear) {
    options.year = 'numeric';
  }
  try {
    return new Intl.DateTimeFormat(intlLocale(locale), options);
  } catch {
    return new Intl.DateTimeFormat('en-SG', options);
  }
}

// English ranges follow Singapore usage: "8 to 10 Oct 2027" within a month,
// "30 Sep to 2 Oct 2027" across months, and both years in full across years.
// With the year switched off, the year is simply left out.
function englishRange(start, end, withYear) {
  const dayOnly = new Intl.DateTimeFormat('en-SG', { day: 'numeric', timeZone: 'UTC' });
  const dayAndMonth = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const fullDay = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  if (!sameYear) {
    return `${fullDay.format(start)} to ${fullDay.format(end)}`;
  }
  let tail = dayAndMonth.format(end);
  if (withYear) {
    tail = fullDay.format(end);
  }
  const sameMonth = start.getUTCMonth() === end.getUTCMonth();
  if (sameMonth) {
    return `${dayOnly.format(start)} to ${tail}`;
  }
  return `${dayAndMonth.format(start)} to ${tail}`;
}

// "11 to 13 Dec 2026", single day "11 Dec 2026", across months or years in full.
// No date: the sheet's own text when it has one, else "Dates to be announced".
// options.year false drops the year (the list already shows it in the month heading).
export function formatRange(con, locale, options = {}) {
  const withYear = options.year !== false;
  const start = parseDay(con.start);
  if (!start) {
    if (con.dateText) {
      return con.dateText;
    }
    return translate('date.tba');
  }
  let end = parseDay(con.end);
  if (!end) {
    end = start;
  }
  const format = dayFormat(locale, withYear);
  if (end.getTime() === start.getTime() || end < start) {
    return format.format(start);
  }
  if (locale === 'en') {
    return englishRange(start, end, withYear);
  }
  if (typeof format.formatRange === 'function') {
    try {
      return format.formatRange(start, end);
    } catch {
      // Fall through to the manual join.
    }
  }
  return `${format.format(start)} - ${format.format(end)}`;
}

// A single day, written out ("Friday, 11 December 2026"). Any style other than
// "long" gives the short form without the weekday ("11 Dec 2026").
export function formatDay(iso, locale, style = 'long') {
  const date = parseDay(iso);
  if (!date) {
    return '';
  }
  const options = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
  if (style === 'long') {
    options.weekday = 'long';
    options.month = 'long';
  }
  try {
    return new Intl.DateTimeFormat(intlLocale(locale), options).format(date);
  } catch {
    return iso;
  }
}

// "December 2026" for a YYYY-MM key.
export function formatMonth(key, locale) {
  const date = parseDay(`${key}-01`);
  if (!date) {
    return key;
  }
  try {
    return new Intl.DateTimeFormat(intlLocale(locale), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
  } catch {
    return key;
  }
}

// Where a con stands against today: ongoing (days 0), upcoming (days until it
// starts), ended (days since it ended), unknown (no start date).
export function relativeDays(con, todayIso) {
  const start = dayNumber(con.start);
  const today = dayNumber(todayIso);
  if (start === null || today === null) {
    return { kind: 'unknown', days: 0 };
  }
  const endDay = dayNumber(con.end);
  let end = endDay;
  if (endDay === null || endDay < start) {
    end = start;
  }
  if (today < start) {
    return { kind: 'upcoming', days: start - today };
  }
  if (today > end) {
    return { kind: 'ended', days: today - end };
  }
  return { kind: 'ongoing', days: 0 };
}

// "Ongoing", "Tomorrow", "in 12 days", "in 3 months", "Ended". Empty for a con with
// no date or one that is called off, where a countdown would mislead.
export function countdownText(con, todayIso) {
  if (isCalledOff(con)) {
    return '';
  }
  const relative = relativeDays(con, todayIso);
  if (relative.kind === 'ongoing') {
    return translate('list.ongoing');
  }
  if (relative.kind === 'ended') {
    return translate('list.ended');
  }
  if (relative.kind === 'upcoming') {
    if (relative.days === 1) {
      return translate('list.tomorrow');
    }
    if (relative.days >= 100) {
      return translate('list.in-months', { count: Math.round(relative.days / 30) });
    }
    return translate('list.in-days', { count: relative.days });
  }
  return '';
}

// ---------------------------------------------------------------------------
// Countries
// ---------------------------------------------------------------------------

const displayNames = new Map();
// The country codes whose name always carries an asterisk ("Taiwan*", "台湾*"),
// for the reason the About page gives at ASTERISK_NOTE_URL. Only Taiwan. The
// server does the same in api/_lib/countries.js.
const ASTERISK_COUNTRIES = new Set(['tw']);
export const COUNTRY_ASTERISK = '*';
export const ASTERISK_NOTE_URL = '/about#taiwan';
// Trailing marks the sheet adds to some region names, like the stars in "Taiwan**".
const REGION_DECORATION = /[^\p{L}\p{N})]+$/u;

// True when a country's name is shown with the asterisk.
export function hasCountryAsterisk(code) {
  if (!code) {
    return false;
  }
  return ASTERISK_COUNTRIES.has(String(code).trim().toLowerCase());
}

// A region name without the marks the sheet sometimes adds ("Taiwan**").
export function cleanRegion(region) {
  if (!region) {
    return '';
  }
  return String(region).trim().replace(REGION_DECORATION, '').trim();
}

// The country name as it is shown: plainCountryName, with the asterisk for
// Taiwan ("tw" -> "Taiwan*"). For text compared or sorted, use plainCountryName.
export function countryName(code, locale) {
  const name = plainCountryName(code, locale);
  if (name && hasCountryAsterisk(code)) {
    return `${name}${COUNTRY_ASTERISK}`;
  }
  return name;
}

// The country name for a two letter code, in the app locale ("my" -> "Malaysia"),
// with no asterisk. Falls back to the upper case code when the browser cannot
// name it. The formatter is kept per locale because building one is slow
// compared with using it.
export function plainCountryName(code, locale) {
  if (!code) {
    return '';
  }
  const upperCode = String(code).toUpperCase();
  let names = displayNames.get(locale);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([intlLocale(locale)], { type: 'region' });
    } catch {
      names = null;
    }
    displayNames.set(locale, names);
  }
  if (!names) {
    return upperCode;
  }
  try {
    const name = names.of(upperCode);
    if (name) {
      return name;
    }
    return upperCode;
  } catch {
    return upperCode;
  }
}

// A con's place as { names, asterisk }: the region without the marks the
// sheet adds ("Taiwan**" is "Taiwan"), plus the country's name when it says
// something the region does not, and whether the last name is Taiwan's, which
// carries an asterisk (see the About page). The names have no asterisk.
export function placeParts(con, locale) {
  const region = cleanRegion(con.region);
  let country = '';
  if (con.country) {
    country = plainCountryName(con.country, locale);
  }
  const names = [];
  if (region) {
    names.push(region);
  }
  if (country && fold(region) !== fold(country)) {
    names.push(country);
  }
  // The asterisk goes after the last name only when that name is Taiwan's.
  let asterisk = false;
  if (names.length > 0 && hasCountryAsterisk(con.country)) {
    asterisk = fold(names[names.length - 1]) === fold(country);
  }
  return { names, asterisk };
}

// The "where" line as text: region, plus the country when it adds something,
// with Taiwan's asterisk ("Taiwan*"; in Chinese "Taiwan \u00b7 台湾*").
export function whereText(con, locale) {
  const parts = placeParts(con, locale);
  let text = parts.names.join(' \u00b7 ');
  if (parts.asterisk) {
    text = `${text}${COUNTRY_ASTERISK}`;
  }
  return text;
}

// ---------------------------------------------------------------------------
// Sorting and searching
// ---------------------------------------------------------------------------

// A con's start day, or an empty text when it has none.
function startOrEmpty(con) {
  if (con.start) {
    return con.start;
  }
  return '';
}

// Earliest first, undated last; ties by name. direction -1 puts the latest first
// (still undated last).
export function conSort(first, second, direction = 1) {
  const firstStart = startOrEmpty(first);
  const secondStart = startOrEmpty(second);
  if (firstStart !== secondStart) {
    if (!firstStart) {
      return 1;
    }
    if (!secondStart) {
      return -1;
    }
    if (firstStart < secondStart) {
      return -direction;
    }
    return direction;
  }
  return String(first.name).localeCompare(String(second.name), undefined, { sensitivity: 'base' });
}

// Lower case with accents stripped, so "Malaysia" finds "Malaysia" and "Pokemon"
// finds "Pokémon".
export function fold(text) {
  let plainText = '';
  if (text) {
    plainText = String(text);
  }
  return plainText
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .trim();
}

// The name used to match a con's other years: folded, with years and the word
// "con" decorations that change between editions removed.
export function seriesKey(name) {
  return fold(name)
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

// Only http(s) links ever become an href. The server already filters, this is
// the second lock.
export function safeUrl(value) {
  if (typeof value !== 'string') {
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.href;
    }
    return null;
  } catch {
    return null;
  }
}

// A country code that is safe to put in a file path.
export function safeCountry(code) {
  if (typeof code === 'string' && /^[a-z]{2}$/.test(code)) {
    return code;
  }
  return null;
}
