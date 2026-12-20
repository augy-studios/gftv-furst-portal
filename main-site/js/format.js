// Formatting helpers shared by the list, calendar, detail view and the page itself:
// status slugs, date ranges, countdowns, country names, search folding.
//
// Dates in this app are calendar days (YYYY-MM-DD), not moments. They are parsed
// and formatted in UTC on purpose: a convention on 11 Dec is on 11 Dec for
// everyone, whatever their device time zone is, so no helper here may let the
// local zone shift a day.

import { t } from '../assets/i18n/i18n.js';

const DAY_MS = 86400000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const STATUS_SLUGS = ['to-hold', 'completed', 'cancelled', 'deferred', 'closed', 'incoming', 'ongoing'];

// "To Hold" -> "to-hold". Anything unknown becomes "other".
export function statusSlug(status) {
  const slug = String(status || '').trim().toLowerCase().replace(/\s+/g, '-');
  return STATUS_SLUGS.includes(slug) ? slug : 'other';
}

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

export function isIsoDay(value) {
  return typeof value === 'string' && ISO_DAY.test(value);
}

// A Date at midnight UTC for an ISO day, or null.
export function parseDay(iso) {
  const match = ISO_DAY.exec(iso || '');
  if (!match) {
    return null;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function toIsoDay(date) {
  return date.toISOString().slice(0, 10);
}

// Whole days since 1970-01-01 for an ISO day, or null. Subtracting two of these
// is the number of days between them.
export function dayNumber(iso) {
  const date = parseDay(iso);
  return date ? Math.round(date.getTime() / DAY_MS) : null;
}

export function addDays(iso, count) {
  const date = parseDay(iso);
  if (!date) {
    return iso;
  }
  return toIsoDay(new Date(date.getTime() + count * DAY_MS));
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
  return con.end || con.start || null;
}

// ---------------------------------------------------------------------------
// Ranges and countdowns
// ---------------------------------------------------------------------------

function dayFormat(locale, withYear) {
  const options = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (withYear) {
    options.year = 'numeric';
  }
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat('en', options);
  }
}

// "11 to 13 Dec 2026", single day "11 Dec 2026", across months or years in full.
// No date: the sheet's own text when it has one, else "Dates to be announced".
// options.year false drops the year (the list already shows it in the month heading).
export function formatRange(con, locale, options = {}) {
  const withYear = options.year !== false;
  const start = parseDay(con.start);
  if (!start) {
    return con.dateText || t('date.tba');
  }
  const end = parseDay(con.end) || start;
  const format = dayFormat(locale, withYear);
  if (end.getTime() === start.getTime() || end < start) {
    return format.format(start);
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

// A single day, written out ("Friday, 11 December 2026").
export function formatDay(iso, locale, style = 'long') {
  const date = parseDay(iso);
  if (!date) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      weekday: style === 'long' ? 'long' : undefined,
      day: 'numeric',
      month: style === 'long' ? 'long' : 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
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
    return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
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
  const end = endDay === null || endDay < start ? start : endDay;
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
    return t('list.ongoing');
  }
  if (relative.kind === 'ended') {
    return t('list.ended');
  }
  if (relative.kind === 'upcoming') {
    if (relative.days === 1) {
      return t('list.tomorrow');
    }
    if (relative.days >= 100) {
      return t('list.in-months', { count: Math.round(relative.days / 30) });
    }
    return t('list.in-days', { count: relative.days });
  }
  return '';
}

// ---------------------------------------------------------------------------
// Countries
// ---------------------------------------------------------------------------

const displayNames = new Map();

export function countryName(code, locale) {
  if (!code) {
    return '';
  }
  const upper = String(code).toUpperCase();
  let names = displayNames.get(locale);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      names = null;
    }
    displayNames.set(locale, names);
  }
  if (names) {
    try {
      return names.of(upper) || upper;
    } catch {
      return upper;
    }
  }
  return upper;
}

// ---------------------------------------------------------------------------
// Sorting and searching
// ---------------------------------------------------------------------------

// Earliest first, undated last; ties by name. direction -1 puts the latest first
// (still undated last).
export function conSort(a, b, direction = 1) {
  const left = a.start || '';
  const right = b.start || '';
  if (left !== right) {
    if (!left) {
      return 1;
    }
    if (!right) {
      return -1;
    }
    return left < right ? -direction : direction;
  }
  return String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
}

// Lower case with accents stripped, so "Malaysia" finds "Malaysia" and "Pokemon"
// finds "Pokémon".
export function fold(text) {
  return String(text || '')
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
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// A country code that is safe to put in a file path.
export function safeCountry(code) {
  return typeof code === 'string' && /^[a-z]{2}$/.test(code) ? code : null;
}
