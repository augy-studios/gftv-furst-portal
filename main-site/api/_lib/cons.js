// Reading furcons. The list itself is owned by OneLink (gftvonelink_furcons,
// synced daily from the GFTV FURST Google Sheet); this app only reads it, and
// keeps its own change log in gftvfurst_changes.
//
// Data minimisation: every query names the exact columns it needs (never a
// star), and what goes out to the browser carries only the fields the pages
// read.

import { database, TABLES } from './supabase.js';
import { optionalEnv } from './env.js';
import { shiftDays } from './dates.js';

// Same default sheet as OneLink, so "view the sheet" points at the source.
const DEFAULT_SHEET_ID = '1RsV9ZaO-l7Vymgsb8PoLD1iRgQtRLGifir-0Hl23-VI';
export const SYNC_SETTING = 'furcons_sync';

// The columns read from a con row. gone_at is not among them: rows that are
// gone are filtered out in the query itself.
export const CON_COLUMNS = 'id, year, name, region, country, status, start_date, end_date, date_text, online, coverage, info';
// The columns read from the change log.
export const CHANGE_COLUMNS = 'con_id, kind, name, year, country, before, after, detected_at';
const PAGE_SIZE = 1000;
const MAX_ROWS = 20_000;
// The only keys of a change's before/after that the site shows.
const CHANGE_DETAIL_KEYS = ['status', 'start', 'end', 'dateText'];

// The public link to the source sheet.
export function sheetUrl() {
  let sheetId = optionalEnv('FURST_SHEET_ID', DEFAULT_SHEET_ID);
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(sheetId)) {
    sheetId = DEFAULT_SHEET_ID;
  }
  return `https://docs.google.com/spreadsheets/d/${sheetId}/edit`;
}

// True when the text is one http(s) address and nothing else.
export function isUrl(text) {
  if (typeof text !== 'string') {
    return false;
  }
  return /^https?:\/\/[^\s]+$/i.test(text.trim());
}

// "To Hold" -> "to-hold". Unknown or empty statuses are "other".
const KNOWN_STATUSES = new Set(['to-hold', 'completed', 'cancelled', 'deferred', 'closed', 'incoming', 'ongoing']);
// Normalises a status label to a lower case slug for comparisons.
export function statusSlug(status) {
  let text = '';
  if (status) {
    text = String(status);
  }
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (KNOWN_STATUSES.has(slug)) {
    return slug;
  }
  return 'other';
}

// Every saved con that is still in the sheet, in pages (PostgREST answers at
// most 1000 rows at a time).
export async function loadCons() {
  const allRows = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const { data, error } = await database()
      .from(TABLES.furcons)
      .select(CON_COLUMNS)
      .is('gone_at', null)
      .order('id')
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) {
      throw error;
    }
    let rows = [];
    if (data) {
      rows = data;
    }
    allRows.push(...rows);
    if (rows.length < PAGE_SIZE) {
      break;
    }
  }
  return allRows;
}

// loadCons answers for the public routes can be a minute old. Without this,
// an attacker who varies the query string misses the CDN cache every time and
// makes a full table scan each time.
const CACHED_CONS_SECONDS = 60;
let cachedCons = null;
let cachedConsAt = 0;

// Like loadCons, but reuses the last answer for up to a minute. Only for
// public read routes; the cron and the bot need fresh rows and use loadCons.
export async function loadConsCached(nowMilliseconds = Date.now()) {
  const age = nowMilliseconds - cachedConsAt;
  if (cachedCons && age >= 0 && age < CACHED_CONS_SECONDS * 1000) {
    return cachedCons;
  }
  cachedCons = await loadCons();
  cachedConsAt = nowMilliseconds;
  return cachedCons;
}

// Forgets the remembered answer, so the next loadConsCached reads the database.
export function clearConsCache() {
  cachedCons = null;
}

// OneLink's last sync result, or null when there is none yet.
export async function readOneLinkSync() {
  const { data, error } = await database().from(TABLES.onelinkSettings).select('value').eq('key', SYNC_SETTING).maybeSingle();
  if (error) {
    throw error;
  }
  if (!data || !data.value || typeof data.value !== 'object') {
    return null;
  }
  return data.value;
}

// The value, or the fallback when the value is falsy (empty text, 0, false, null).
function textOr(value, fallback) {
  if (value) {
    return value;
  }
  return fallback;
}

// The public shape of a con from its parts. `linkOrNote` is the sheet's free-text
// Info column: a link when it is an http(s) address; otherwise it is free text and goes out as `note`.
function buildCon(fields, linkOrNote) {
  const con = {
    id: fields.id,
    year: fields.year,
    name: fields.name,
    region: textOr(fields.region, ''),
    country: textOr(fields.country, null),
    status: textOr(fields.status, ''),
    start: fields.start,
    end: fields.end,
    dateText: textOr(fields.dateText, null),
    online: textOr(fields.online, null),
    coverage: textOr(fields.coverage, null),
    link: null,
  };
  if (isUrl(linkOrNote)) {
    con.link = linkOrNote;
  } else if (linkOrNote) {
    con.note = linkOrNote;
  }
  return con;
}

// The sheet's Info column as trimmed text, or '' when it is not text.
function cleanLinkOrNote(linkOrNote) {
  if (typeof linkOrNote === 'string') {
    return linkOrNote.trim();
  }
  return '';
}

// A database row as the browser sees it.
export function toPublicCon(row) {
  const start = textOr(row.start_date, null);
  return buildCon(
    {
      id: row.id,
      year: row.year,
      name: row.name,
      region: row.region,
      country: row.country,
      status: row.status,
      start,
      end: textOr(row.end_date, start),
      dateText: row.date_text,
      online: row.online,
      coverage: row.coverage,
    },
    cleanLinkOrNote(row.info)
  );
}

function byStartThenName(left, right) {
  const leftStart = textOr(left.start_date, '');
  const rightStart = textOr(right.start_date, '');
  if (leftStart !== rightStart) {
    if (leftStart < rightStart) {
      return -1;
    }
    return 1;
  }
  return String(left.name).localeCompare(String(right.name));
}

// The week, worked out from the dates alone (used when OneLink's own list is
// missing or stale). ongoing: it started on or before today and has not ended.
// upcoming: it starts in the next seven days, after today. Returns public Cons.
export function weekLists(rows, today) {
  const horizon = shiftDays(today, 7);
  const ongoing = [];
  const upcoming = [];
  for (const row of rows) {
    const start = row.start_date;
    if (!start) {
      continue;
    }
    let end = start;
    if (row.end_date && row.end_date >= start) {
      end = row.end_date;
    }
    if (start <= today && today <= end) {
      ongoing.push(row);
    } else if (start > today && start <= horizon) {
      upcoming.push(row);
    }
  }
  return {
    ongoing: ongoing.sort(byStartThenName).map(toPublicCon),
    upcoming: upcoming.sort(byStartThenName).map(toPublicCon),
  };
}

// A OneLink week entry ({ id, name, region, country, when, date, start, end,
// status, coverage, online, info }) as a Con-ish public object. `when` is the
// sheet's own words for the dates, kept as dateText.
export function syncEntryToCon(entry) {
  const start = textOr(entry.start, textOr(entry.date, null));
  let year = null;
  if (start) {
    year = Number(String(start).slice(0, 4));
  }
  return buildCon(
    {
      id: textOr(entry.id, null),
      year,
      name: textOr(entry.name, ''),
      region: entry.region,
      country: entry.country,
      status: entry.status,
      start,
      end: textOr(entry.end, start),
      dateText: entry.when,
      online: entry.online,
      coverage: entry.coverage,
    },
    cleanLinkOrNote(entry.info)
  );
}

// Keeps only what the site shows of a change's before/after (status, start,
// end, dateText). The log may hold more, such as the region, and none of that
// goes out. Null stays null (a new con has no "before").
export function limitChangeDetail(detail) {
  if (detail === null || detail === undefined || typeof detail !== 'object') {
    return null;
  }
  const limited = {};
  for (const key of CHANGE_DETAIL_KEYS) {
    if (key in detail) {
      limited[key] = detail[key];
    }
  }
  return limited;
}

// The change log, newest first. The table comes from migration 001; before it
// has been run the site still works, with no "Recent updates".
export async function loadRecentChanges({ days = 45, limit = 150 } = {}) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data, error } = await database()
    .from(TABLES.changes)
    .select(CHANGE_COLUMNS)
    .gte('detected_at', since)
    .order('detected_at', { ascending: false })
    .limit(limit);
  if (error) {
    console.error('[furst] could not read the change log (is migration 001 run?):', error.code);
    return [];
  }
  let rows = [];
  if (data) {
    rows = data;
  }
  return rows.map((row) => ({
    conId: row.con_id,
    kind: row.kind,
    name: row.name,
    year: row.year,
    country: row.country,
    before: limitChangeDetail(row.before),
    after: limitChangeDetail(row.after),
    at: row.detected_at,
  }));
}
