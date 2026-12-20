// GET /api/furcons: every con, the week lists and the recent change log, in
// one cacheable answer. The browser never talks to Supabase.

import { ok, route, guard, fail } from './_lib/http.js';
import { loadConsCached, readOneLinkSync, toPublicCon, weekLists, syncEntryToCon, sheetUrl, loadRecentChanges } from './_lib/cons.js';
import { todayInSingapore } from './_lib/dates.js';

// OneLink syncs at 02:00 SGT, so anything older than a day and a half means a
// sync was missed.
const FRESH_MILLISECONDS = 36 * 3600 * 1000;
const CACHE_CONTROL = 'public, max-age=0, s-maxage=900, stale-while-revalidate=86400';

// Decides whether OneLink's own week lists can be used. They are relative to
// the day the sync ran, so they are only used when it ran today (SGT).
export function readSyncWeek(sync, today, nowMilliseconds = Date.now()) {
  if (!sync) {
    return { fresh: false, usable: false };
  }
  const fetchedAt = Date.parse(sync.fetchedAt);
  const fresh = Number.isFinite(fetchedAt) && nowMilliseconds - fetchedAt <= FRESH_MILLISECONDS && !sync.lastError;
  const isToday = sync.today === today;
  const hasLists = Array.isArray(sync.ongoing) && Array.isArray(sync.upcoming);
  let usable = false;
  if (fresh && isToday && hasLists) {
    usable = true;
  }
  return { fresh, usable };
}

// Reads the sync state, treating any failure as "no sync state". The reason
// goes to the log; the visitor just sees the week worked out from the dates.
async function readSyncOrNull() {
  try {
    return await readOneLinkSync();
  } catch (cause) {
    console.error('[furst] could not read the OneLink sync state:', cause.code);
    return null;
  }
}

// Answers with the public cons, the week lists and the recent changes. Nothing
// here is per person, so the CDN may cache it.
export default route('furcons', async (request, response) => {
  if (guard(request, response, ['GET'])) {
    return;
  }
  // This answer has no options. A query string would only give the CDN a new
  // cache key and force a fresh database scan, so it is refused.
  if (new URL(request.url, 'http://x').search !== '') {
    fail(response, 400, 'bad_request');
    return;
  }
  const today = todayInSingapore();
  const [rows, sync, changes] = await Promise.all([loadConsCached(), readSyncOrNull(), loadRecentChanges()]);

  const { fresh, usable } = readSyncWeek(sync, today);
  let week;
  if (usable) {
    week = { ongoing: sync.ongoing.map(syncEntryToCon), upcoming: sync.upcoming.map(syncEntryToCon) };
  } else {
    week = weekLists(rows, today);
  }
  let fetchedAt = null;
  if (sync && sync.fetchedAt) {
    fetchedAt = sync.fetchedAt;
  }

  response.setHeader('Cache-Control', CACHE_CONTROL);
  ok(response, {
    fetchedAt,
    today,
    sheetUrl: sheetUrl(),
    cons: rows.map(toPublicCon),
    week,
    changes,
    stale: !fresh,
  });
});
