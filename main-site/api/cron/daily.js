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
import { diffCons, judgeDiff } from '../_lib/diff.js';
import { runNotifications } from '../_lib/notify.js';
import { notifyStaff } from '../_lib/telegram.js';

const LOCK_NAME = 'daily';
const LOCK_SECONDS = 900;
const WRITE_CHUNK_SIZE = 500;
const SNAPSHOT_PAGE_SIZE = 1000;
const MAX_SNAPSHOT_ROWS = 20_000;
const STALE_HOURS = 36;
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);
const STATE_COLUMNS = 'id, year, name, region, country, status, start_date, end_date, date_text';

// Splits a list into pieces of at most `size`.
function chunks(list, size) {
  const pieces = [];
  for (let start = 0; start < list.length; start += size) {
    pieces.push(list.slice(start, start + size));
  }
  return pieces;
}

// Every row of the snapshot, in pages.
async function loadSnapshot() {
  const allRows = [];
  for (let offset = 0; offset < MAX_SNAPSHOT_ROWS; offset += SNAPSHOT_PAGE_SIZE) {
    const { data, error } = await database()
      .from(TABLES.conState)
      .select(STATE_COLUMNS)
      .order('id')
      .range(offset, offset + SNAPSHOT_PAGE_SIZE - 1);
    if (error) {
      throw error;
    }
    let rows = [];
    if (data) {
      rows = data;
    }
    allRows.push(...rows);
    if (rows.length < SNAPSHOT_PAGE_SIZE) {
      break;
    }
  }
  return allRows;
}

// One staff alert per problem per day, so a broken sync does not nag hourly.
async function alertOnce(key, text) {
  console.warn(`[furst] ${text}`);
  const isNew = await markSent(`alert:${key}`, 86400).catch(() => true);
  if (isNew) {
    await notifyStaff(`FURST: ${text}`);
  }
}

// Warns staff when OneLink's own sync is missing, failing or stale.
async function checkSync(today) {
  const sync = await readOneLinkSync();
  if (!sync) {
    await alertOnce(`nosync:${today}`, 'OneLink has no furcon sync state yet, so the con list may be empty.');
    return;
  }
  if (sync.lastError) {
    await alertOnce(`syncerror:${today}`, `OneLink furcon sync reports an error: ${String(sync.lastError).slice(0, 200)}`);
  }
  let fetchedMilliseconds = 0;
  if (sync.fetchedAt) {
    fetchedMilliseconds = new Date(sync.fetchedAt).getTime();
  }
  if (!fetchedMilliseconds || Date.now() - fetchedMilliseconds > STALE_HOURS * 3600 * 1000) {
    let lastFetched = 'never';
    if (sync.fetchedAt) {
      lastFetched = sync.fetchedAt;
    }
    await alertOnce(`syncstale:${today}`, `OneLink furcon sync is stale (last fetched ${lastFetched}).`);
  }
}

// Writes the change log rows and the new snapshot, and drops removed cons from
// the snapshot. Only the columns the tables need are sent.
async function saveChanges(changes, upserts, timestamp) {
  const client = database();
  const logRows = changes.map((change) => ({
    con_id: change.conId,
    kind: change.kind,
    name: change.name,
    year: change.year,
    country: change.country,
    before: change.before,
    after: change.after,
  }));
  for (const piece of chunks(logRows, WRITE_CHUNK_SIZE)) {
    const { error } = await client.from(TABLES.changes).insert(piece);
    if (error) {
      throw error;
    }
  }
  for (const piece of chunks(upserts, WRITE_CHUNK_SIZE)) {
    const stateRows = piece.map((row) => ({ ...row, updated_at: timestamp }));
    const { error } = await client.from(TABLES.conState).upsert(stateRows, { onConflict: 'id' });
    if (error) {
      throw error;
    }
  }
  const removedIds = changes.filter((change) => change.kind === 'removed').map((change) => change.conId);
  for (const piece of chunks(removedIds, WRITE_CHUNK_SIZE)) {
    const { error } = await client.from(TABLES.conState).delete().in('id', piece);
    if (error) {
      throw error;
    }
  }
  return removedIds.length;
}

// The daily run itself, once the lock is held.
async function runDaily(response) {
  const today = todayInSingapore();
  const weekday = sgWeekday();
  await checkSync(today).catch((error) => console.warn(`[furst] sync check failed: ${error.message}`));

  const cons = await loadCons();
  let snapshot;
  try {
    snapshot = await loadSnapshot();
  } catch (error) {
    if (MISSING_TABLE_CODES.has(error.code)) {
      await alertOnce(`migration:${today}`, 'gftvfurst_con_state is missing: run migrations/001_gftvfurst_schema.sql. No changes or notifications were sent.');
      send(response, 200, { ok: false, error: 'migration_missing' });
      return;
    }
    throw error;
  }

  const diff = diffCons(snapshot, cons);
  const { upserts, firstRun } = diff;
  let changes = diff.changes;
  const verdict = judgeDiff(snapshot.length, cons.length, changes);
  if (verdict.abort) {
    await alertOnce(`baddiff:${today}`, `daily run stopped, nothing saved or sent: ${verdict.abort}`);
    send(response, 200, { ok: false, error: 'suspicious_diff' });
    return;
  }
  if (verdict.bulkNew) {
    // A bulk import (such as a new year tab) is saved without logging or notices.
    await alertOnce(`bulknew:${today}`, `${changes.length} cons are new at once, so they were saved without notices.`);
    changes = [];
  }
  const timestamp = new Date().toISOString();
  const removedCount = await saveChanges(changes, upserts, timestamp);

  let counts = null;
  try {
    counts = await runNotifications({ today, weekday, cons, changes });
  } catch (error) {
    await notifyStaff(`FURST: notifications failed: ${error.message}`);
    console.error('[furst] notifications failed:', error.message);
  }

  const summary = { at: timestamp, today, weekday, cons: cons.length, firstRun, changes: changes.length, upserts: upserts.length, removed: removedCount, notified: counts };
  const { error: summaryError } = await database().from(TABLES.settings).upsert({ key: 'daily_run', value: summary, updated_at: timestamp }, { onConflict: 'key' });
  if (summaryError) {
    console.warn('[furst] daily_run summary not saved:', summaryError.code);
  }
  console.log('[furst] daily:', JSON.stringify(summary));
  send(response, 200, { ok: true, ...summary });
}

// Only Vercel Cron, holding CRON_SECRET, may start the run.
export default route('cron/daily', async (request, response) => {
  const secret = optionalEnv('CRON_SECRET');
  let given = '';
  if (request.headers.authorization) {
    given = String(request.headers.authorization);
  }
  if (!secret || !safeEqual(given, `Bearer ${secret}`)) {
    send(response, 401, { ok: false });
    return;
  }
  if (!(await takeLock(LOCK_NAME, LOCK_SECONDS))) {
    send(response, 200, { ok: true, skipped: 'locked' });
    return;
  }
  try {
    await runDaily(response);
  } catch (error) {
    await notifyStaff(`FURST daily cron failed: ${error.message}`);
    throw error;
  } finally {
    await releaseLock(LOCK_NAME).catch(() => {});
  }
});
