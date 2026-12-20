// GET /api/cron/daily, run by Vercel Cron at 01:00 UTC (09:00 SGT).
// Vercel sends Authorization: Bearer $CRON_SECRET; anything else is refused.
//
// What it does, in order:
//   1. Checks OneLink's own furcon sync is fresh (it runs at 02:00 SGT).
//   2. Compares today's cons with the last snapshot (gftvfurst_con_state).
//   3. Logs the changes (gftvfurst_changes, shown on the site) and saves the
//      new snapshot.
//   4. Sends notifications: reminders, followed-con changes, new cons, and on
//      Mondays (SGT) the weekend digest; plus the channel posts.
//   5. Writes a summary to gftvfurst_settings ('daily_run').
// A lock keeps two overlapping runs from sending twice. Anything thrown goes to
// the staff Telegram alert as well as the logs.

import { route, send } from '../_lib/http.js';
import { optionalEnv } from '../_lib/env.js';
import { safeEqual } from '../_lib/crypto.js';
import { database, TABLES } from '../_lib/supabase.js';
import { todayInSingapore, sgWeekday } from '../_lib/dates.js';
import { loadCons, readOneLinkSync } from '../_lib/cons.js';
import { takeLock, releaseLock, markSent } from '../_lib/kv.js';
import { diffCons } from '../_lib/diff.js';
import { runNotifications } from '../_lib/notify.js';
import { notifyStaff } from '../_lib/telegram.js';

const LOCK = 'daily';
const LOCK_SECONDS = 900;
const CHUNK = 500;
const STALE_HOURS = 36;
const MISSING_TABLE = new Set(['42P01', 'PGRST205']);
const STATE_COLUMNS = 'id, year, name, region, country, status, start_date, end_date, date_text';

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) {
    out.push(list.slice(i, i + size));
  }
  return out;
}

// Every row of the snapshot, in pages of 1000.
async function loadSnapshot() {
  const all = [];
  for (let offset = 0; offset < 20_000; offset += 1000) {
    const { data, error } = await database().from(TABLES.conState).select(STATE_COLUMNS).order('id').range(offset, offset + 999);
    if (error) {
      throw error;
    }
    const rows = data || [];
    all.push(...rows);
    if (rows.length < 1000) {
      break;
    }
  }
  return all;
}

// One staff alert per problem per day, so a broken sync does not nag hourly.
async function alertOnce(key, text) {
  console.warn(`[furst] ${text}`);
  if (await markSent(`alert:${key}`, 86400).catch(() => true)) {
    await notifyStaff(`FURST: ${text}`);
  }
}

async function checkSync(today) {
  const sync = await readOneLinkSync();
  if (!sync) {
    await alertOnce(`nosync:${today}`, 'OneLink has no furcon sync state yet, so the con list may be empty.');
    return;
  }
  if (sync.lastError) {
    await alertOnce(`syncerror:${today}`, `OneLink furcon sync reports an error: ${String(sync.lastError).slice(0, 200)}`);
  }
  const fetched = sync.fetchedAt ? new Date(sync.fetchedAt).getTime() : 0;
  if (!fetched || Date.now() - fetched > STALE_HOURS * 3600 * 1000) {
    await alertOnce(`syncstale:${today}`, `OneLink furcon sync is stale (last fetched ${sync.fetchedAt || 'never'}).`);
  }
}

export default route('cron/daily', async (request, response) => {
  const secret = optionalEnv('CRON_SECRET');
  const given = String(request.headers.authorization || '');
  if (!secret || !safeEqual(given, `Bearer ${secret}`)) {
    return send(response, 401, { ok: false });
  }
  if (!(await takeLock(LOCK, LOCK_SECONDS))) {
    return send(response, 200, { ok: true, skipped: 'locked' });
  }
  try {
    const today = todayInSingapore();
    const weekday = sgWeekday();
    await checkSync(today).catch((error) => console.warn(`[furst] sync check: ${error.message}`));

    const cons = await loadCons();
    let snapshot;
    try {
      snapshot = await loadSnapshot();
    } catch (error) {
      if (MISSING_TABLE.has(error.code)) {
        await alertOnce(`migration:${today}`, 'gftvfurst_con_state is missing: run migrations/001_gftvfurst_schema.sql. No changes or notifications were sent.');
        return send(response, 200, { ok: false, error: 'migration_missing' });
      }
      throw error;
    }

    const { changes, upserts, firstRun } = diffCons(snapshot, cons);
    const db = database();

    if (changes.length > 0) {
      const rows = changes.map((c) => ({ con_id: c.conId, kind: c.kind, name: c.name, year: c.year, country: c.country, before: c.before, after: c.after }));
      for (const part of chunks(rows, CHUNK)) {
        const { error } = await db.from(TABLES.changes).insert(part);
        if (error) {
          throw error;
        }
      }
    }
    const stamp = new Date().toISOString();
    for (const part of chunks(upserts, CHUNK)) {
      const { error } = await db.from(TABLES.conState).upsert(part.map((row) => ({ ...row, updated_at: stamp })), { onConflict: 'id' });
      if (error) {
        throw error;
      }
    }
    const removed = changes.filter((c) => c.kind === 'removed').map((c) => c.conId);
    for (const part of chunks(removed, CHUNK)) {
      const { error } = await db.from(TABLES.conState).delete().in('id', part);
      if (error) {
        throw error;
      }
    }

    let counts = null;
    try {
      counts = await runNotifications({ today, weekday, cons, changes });
    } catch (error) {
      await notifyStaff(`FURST: notifications failed: ${error.message}`);
      console.error('[furst] notifications:', error.message);
    }

    const summary = { at: stamp, today, weekday, cons: cons.length, firstRun, changes: changes.length, upserts: upserts.length, removed: removed.length, notified: counts };
    const { error: summaryError } = await db.from(TABLES.settings).upsert({ key: 'daily_run', value: summary, updated_at: stamp }, { onConflict: 'key' });
    if (summaryError) {
      console.warn('[furst] daily_run summary:', summaryError.message);
    }
    console.log('[furst] daily:', JSON.stringify(summary));
    return send(response, 200, { ok: true, ...summary });
  } catch (error) {
    await notifyStaff(`FURST daily cron failed: ${error.message}`);
    throw error;
  } finally {
    await releaseLock(LOCK).catch(() => {});
  }
});
