// GET /api/furcons: every con, the week lists and the recent change log, in
// one cacheable answer. The browser never talks to Supabase.

import { ok, route, guard } from './_lib/http.js';
import { loadCons, readOneLinkSync, toPublicCon, weekLists, syncEntryToCon, sheetUrl, loadRecentChanges } from './_lib/cons.js';
import { todayInSingapore } from './_lib/dates.js';

// OneLink syncs at 02:00 SGT, so anything older than a day and a half means a
// sync was missed.
const FRESH_MS = 36 * 3600 * 1000;

// Decides whether OneLink's own week lists can be used. They are relative to
// the day the sync ran, so they are only used when it ran today (SGT).
export function readSyncWeek(sync, today, nowMs = Date.now()) {
  const fetchedAt = sync && Date.parse(sync.fetchedAt);
  const fresh = Boolean(sync) && Number.isFinite(fetchedAt) && nowMs - fetchedAt <= FRESH_MS && !sync.lastError;
  const usable = fresh && sync.today === today && Array.isArray(sync.ongoing) && Array.isArray(sync.upcoming);
  return { fresh, usable };
}

export default route('furcons', async (request, response) => {
  if (guard(request, response, ['GET'])) {
    return;
  }
  const today = todayInSingapore();
  const [rows, sync, changes] = await Promise.all([
    loadCons(),
    readOneLinkSync().catch((cause) => {
      console.error('[furst] could not read the OneLink sync state:', cause.message || cause);
      return null;
    }),
    loadRecentChanges(),
  ]);

  const { fresh, usable } = readSyncWeek(sync, today);
  let week;
  if (usable) {
    week = { ongoing: sync.ongoing.map(syncEntryToCon), upcoming: sync.upcoming.map(syncEntryToCon) };
  } else {
    week = weekLists(rows, today);
  }

  response.setHeader('Cache-Control', 'public, max-age=0, s-maxage=900, stale-while-revalidate=86400');
  ok(response, {
    fetchedAt: sync && sync.fetchedAt ? sync.fetchedAt : null,
    today,
    sheetUrl: sheetUrl(),
    cons: rows.map(toPublicCon),
    week,
    changes,
    stale: !fresh,
  });
});
