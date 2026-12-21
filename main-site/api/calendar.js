// GET /api/calendar.ics?ids=a,b,c | ?countries=sg,my | (nothing: every upcoming con)
// An iCalendar feed of upcoming cons for "subscribe in my calendar app".
// All-day events: DTEND is exclusive, so it is the last day plus one.

import { query, route, guard, fail } from './_lib/http.js';
import { loadConsCached, toPublicCon, statusSlug } from './_lib/cons.js';
import { todayInSingapore, shiftDays } from './_lib/dates.js';
import { tServer } from './_lib/i18n-server.js';
import { isConId, parseLocale } from './_lib/prefs.js';
import { placeName, plainCountryName } from './_lib/countries.js';

const MAX_IDS = 200;
const MAX_COUNTRIES = 60;
const COUNTRY_CODE_PATTERN = /^[a-z]{2}$/;

// RFC 5545 TEXT escaping: backslash, semicolon, comma, and line breaks.
export function escapeText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

// Folds a content line to at most 75 octets per physical line, never inside a
// multi-byte character. Continuation lines start with one space (which counts).
export function foldLine(line) {
  const out = [];
  let current = '';
  let size = 0;
  let limit = 75;
  for (const char of line) {
    const bytes = Buffer.byteLength(char, 'utf8');
    if (size + bytes > limit) {
      out.push(current);
      current = ' ';
      size = 1;
      limit = 75;
    }
    current += char;
    size += bytes;
  }
  out.push(current);
  return out.join('\r\n');
}

function compact(isoDate) {
  return isoDate.replace(/-/g, '');
}

// The moment in iCalendar UTC form, for example 20261220T120000Z.
function icsTimestamp(now) {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// cons are public Cons (start/end). Cons without a start date are skipped.
// locale picks the language of the labels (English when it is not supported).
export function buildCalendar(cons, now = new Date(), locale = 'en') {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//GFTV//FURST//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:GFTV FURST',
    `X-WR-CALDESC:${escapeText(tServer(locale, 'calendar.description'))}`,
  ];
  for (const con of cons) {
    if (!con.start) {
      continue;
    }
    let end = con.start;
    if (con.end && con.end >= con.start) {
      end = con.end;
    }
    const description = [];
    if (con.status) {
      const statusLabel = tServer(locale, `status.${statusSlug(con.status)}`);
      description.push(tServer(locale, 'calendar.status', { status: statusLabel }));
    }
    if (con.link) {
      description.push(con.link);
    }
    if (con.note) {
      description.push(con.note);
    }
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${con.id}@furst.globalfurry.tv`);
    lines.push(`DTSTAMP:${icsTimestamp(now)}`);
    lines.push(`DTSTART;VALUE=DATE:${compact(con.start)}`);
    lines.push(`DTEND;VALUE=DATE:${compact(shiftDays(end, 1))}`);
    lines.push(`SUMMARY:${escapeText(con.name)}`);
    // The sheet's region, or the country's English name with Taiwan's asterisk.
    const location = placeName(con.region, con.country, plainCountryName(con.country, 'en'));
    if (location) {
      lines.push(`LOCATION:${escapeText(location)}`);
    }
    lines.push(`DESCRIPTION:${escapeText(description.join('\n'))}`);
    if (con.link) {
      lines.push(`URL:${con.link.replace(/[\r\n]/g, '')}`);
    }
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

// Turns "a, B,c" into ['a', 'b', 'c']: trimmed, lower case, no empty parts.
function splitList(text) {
  return text
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

// Sort order for calendar rows: earliest start date first (dates are
// YYYY-MM-DD text, so plain string comparison orders them correctly).
function compareByStartDate(first, second) {
  if (first.start_date < second.start_date) {
    return -1;
  }
  if (first.start_date > second.start_date) {
    return 1;
  }
  return 0;
}

// Handles GET/HEAD: validates the filters, picks the upcoming cons that match
// and answers with the iCalendar text.
export default route('calendar', async (request, response) => {
  if (guard(request, response, ['GET', 'HEAD'])) {
    return;
  }
  const ids = splitList(query(request, 'ids'));
  const countries = splitList(query(request, 'countries'));
  const locale = parseLocale(query(request, 'lang'));
  // A request is bad when a list is too long or an entry is not shaped like an id or a country code.
  const tooManyIds = ids.length > MAX_IDS;
  const tooManyCountries = countries.length > MAX_COUNTRIES;
  const hasBadId = ids.some((id) => !isConId(id));
  const hasBadCountry = countries.some((code) => !COUNTRY_CODE_PATTERN.test(code));
  if (tooManyIds || tooManyCountries || hasBadId || hasBadCountry) {
    fail(response, 400, 'bad_request');
    return;
  }

  const today = todayInSingapore();
  const rows = await loadConsCached();
  const wanted = rows.filter((row) => {
    if (!row.start_date) {
      return false;
    }
    let last = row.start_date;
    if (row.end_date) {
      last = row.end_date;
    }
    if (last < today) {
      return false;
    }
    const slug = statusSlug(row.status);
    if (slug === 'cancelled' || slug === 'closed') {
      return false;
    }
    if (ids.length > 0 && !ids.includes(row.id)) {
      return false;
    }
    if (countries.length > 0 && !countries.includes(row.country)) {
      return false;
    }
    return true;
  });
  wanted.sort(compareByStartDate);

  response.statusCode = 200;
  response.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  response.setHeader('Content-Disposition', 'inline; filename="gftv-furst.ics"');
  response.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(buildCalendar(wanted.map(toPublicCon), new Date(), locale));
});
