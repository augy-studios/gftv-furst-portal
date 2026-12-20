// Reading furcons. The list itself is owned by OneLink (gftvonelink_furcons,
// synced daily from the GFTV FURST Google Sheet); this app only reads it, and
// keeps its own change log in gftvfurst_changes.

import { database, TABLES } from './supabase.js';
import { optionalEnv } from './env.js';
import { shiftDays } from './dates.js';

// Same default sheet as OneLink, so "view the sheet" points at the source.
const DEFAULT_SHEET_ID = '1RsV9ZaO-l7Vymgsb8PoLD1iRgQtRLGifir-0Hl23-VI';
export const SYNC_SETTING = 'furcons_sync';

const COLUMNS = 'id, year, name, region, country, status, start_date, end_date, date_text, online, coverage, info, gone_at';
const PAGE = 1000;

export function sheetUrl() {
  let id = optionalEnv('FURST_SHEET_ID', DEFAULT_SHEET_ID);
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(id)) {
    id = DEFAULT_SHEET_ID;
  }
  return `https://docs.google.com/spreadsheets/d/${id}/edit`;
}

export function isUrl(text) {
  if (typeof text !== 'string') {
    return false;
  }
  return /^https?:\/\/[^\s]+$/i.test(text.trim());
}

// "To Hold" -> "to-hold". Unknown or empty statuses are "other".
const KNOWN_STATUSES = new Set(['to-hold', 'completed', 'cancelled', 'deferred', 'closed', 'incoming', 'ongoing']);
export function statusSlug(status) {
  const slug = String(status || '')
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
  const all = [];
  for (let offset = 0; offset < 20_000; offset += PAGE) {
    const { data, error } = await database()
      .from(TABLES.furcons)
      .select(COLUMNS)
      .is('gone_at', null)
      .order('id')
      .range(offset, offset + PAGE - 1);
    if (error) {
      throw error;
    }
    const rows = data || [];
    all.push(...rows);
    if (rows.length < PAGE) {
      break;
    }
  }
  return all;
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

// A database row as the browser sees it. `info` is a link when it is an
// http(s) address; otherwise it is free text and goes out as `note`.
export function toPublicCon(row) {
  const info = typeof row.info === 'string' ? row.info.trim() : '';
  const con = {
    id: row.id,
    year: row.year,
    name: row.name,
    region: row.region || '',
    country: row.country || null,
    status: row.status || '',
    start: row.start_date || null,
    end: row.end_date || row.start_date || null,
    dateText: row.date_text || null,
    online: row.online || null,
    coverage: row.coverage || null,
    link: isUrl(info) ? info : null,
  };
  if (info && !isUrl(info)) {
    con.note = info;
  }
  return con;
}

function byStartThenName(a, b) {
  const left = a.start_date || a.start || '';
  const right = b.start_date || b.start || '';
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return String(a.name).localeCompare(String(b.name));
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
    const end = row.end_date && row.end_date >= start ? row.end_date : start;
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
  const info = typeof entry.info === 'string' ? entry.info.trim() : '';
  const start = entry.start || entry.date || null;
  let year = null;
  if (start) {
    year = Number(String(start).slice(0, 4));
  }
  const con = {
    id: entry.id || null,
    year,
    name: entry.name || '',
    region: entry.region || '',
    country: entry.country || null,
    status: entry.status || '',
    start,
    end: entry.end || start,
    dateText: entry.when || null,
    online: entry.online || null,
    coverage: entry.coverage || null,
    link: isUrl(info) ? info : null,
  };
  if (info && !isUrl(info)) {
    con.note = info;
  }
  return con;
}

// The change log, newest first. The table comes from migration 001; before it
// has been run the site still works, with no "Recent updates".
export async function loadRecentChanges({ days = 45, limit = 150 } = {}) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data, error } = await database()
    .from(TABLES.changes)
    .select('id, con_id, kind, name, year, country, before, after, detected_at')
    .gte('detected_at', since)
    .order('detected_at', { ascending: false })
    .limit(limit);
  if (error) {
    console.error('[furst] could not read the change log (is migration 001 run?):', error.message || error);
    return [];
  }
  return (data || []).map((row) => ({
    id: row.id,
    conId: row.con_id,
    kind: row.kind,
    name: row.name,
    year: row.year,
    country: row.country,
    before: row.before,
    after: row.after,
    at: row.detected_at,
  }));
}
