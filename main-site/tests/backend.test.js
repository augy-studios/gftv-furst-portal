// Backend units: prefs validation, public con mapping, week lists, dates,
// the calendar feed, KV against a fake fetch, and the furcons route against a
// fake Supabase client.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

import { parsePrefs, parseSubscription, parseLocale, isDeviceId, ValidationError, DEFAULT_PREFS } from '../api/_lib/prefs.js';
import { toPublicCon, weekLists, statusSlug, isUrl, loadRecentChanges, syncEntryToCon } from '../api/_lib/cons.js';
import { todayInSingapore, shiftDays, sgWeekday, overlaps } from '../api/_lib/dates.js';
import { buildCalendar, escapeText, foldLine } from '../api/calendar.js';
import { devices, linkTokens, rateLimited, markSent, takeLock, kvConfigured } from '../api/_lib/kv.js';
import { useTestClient } from '../api/_lib/supabase.js';
import { safeEqual, randomToken } from '../api/_lib/crypto.js';
import { readSyncWeek } from '../api/furcons.js';
import furconsRoute from '../api/furcons.js';
import { siteUrl } from '../api/_lib/env.js';

const FIXTURE = '/tmp/claude-0/s/229757975027/scratchpad/fixture/furcons-rows.json';

const ROW = (over = {}) => ({
  id: '2026-abcdefghij',
  year: 2026,
  name: 'Test Con',
  region: 'Singapore',
  country: 'sg',
  status: 'To Hold',
  start_date: '2026-12-25',
  end_date: '2026-12-27',
  date_text: null,
  online: null,
  coverage: null,
  info: 'https://example.com/con',
  gone_at: null,
  ...over,
});

// ---------- prefs ----------

test('parsePrefs: undefined gives defaults', () => {
  assert.deepEqual(parsePrefs(undefined), DEFAULT_PREFS);
});

test('parsePrefs: normalises and dedupes', () => {
  const prefs = parsePrefs({ digestRegions: ['SG', 'sg', 'my'], follows: ['2026-abcdefghij'], newCons: true });
  assert.deepEqual(prefs.digestRegions, ['sg', 'my']);
  assert.equal(prefs.newCons, true);
  assert.equal(prefs.digest, true);
  assert.equal(prefs.digestBilingual, true);
});

test('parsePrefs: rejects bad input', () => {
  assert.throws(() => parsePrefs('x'), ValidationError);
  assert.throws(() => parsePrefs({ digest: 'yes' }), ValidationError);
  assert.throws(() => parsePrefs({ follows: ['nope'] }), ValidationError);
  assert.throws(() => parsePrefs({ digestRegions: ['sgp'] }), ValidationError);
  assert.throws(() => parsePrefs({ follows: [1] }), ValidationError);
  assert.throws(() => parsePrefs({ digestRegions: Array(61).fill('sg').map((c, i) => `a${String.fromCharCode(97 + (i % 26))}`).concat(['zz']) }), ValidationError);
});

test('parsePrefs: follow limit is 200', () => {
  const ids = Array.from({ length: 201 }, (_, i) => `2026-${String(i).padStart(10, 'a')}`.replace(/[^a-z0-9-]/g, 'a'));
  assert.throws(() => parsePrefs({ follows: ids }), ValidationError);
});

test('parseSubscription', () => {
  assert.equal(parseSubscription(null), null);
  const good = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'abc_-', auth: 'def_-' } };
  assert.deepEqual(parseSubscription(good), good);
  assert.throws(() => parseSubscription({ ...good, endpoint: 'https://evil.example.com/x' }), ValidationError);
  assert.throws(() => parseSubscription({ ...good, endpoint: 'http://fcm.googleapis.com/x' }), ValidationError);
  assert.throws(() => parseSubscription({ ...good, keys: {} }), ValidationError);
  assert.ok(parseSubscription({ ...good, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x' }));
});

test('ids and locales', () => {
  assert.ok(isDeviceId('12345678-abcd'));
  assert.ok(!isDeviceId('short'));
  assert.ok(!isDeviceId('has space 12345'));
  assert.equal(parseLocale('zh'), 'zh');
  assert.equal(parseLocale('fr'), 'en');
});

// ---------- cons ----------

test('toPublicCon: url info becomes link, text becomes note', () => {
  const linked = toPublicCon(ROW());
  assert.equal(linked.link, 'https://example.com/con');
  assert.equal(linked.start, '2026-12-25');
  assert.equal('note' in linked, false);
  const noted = toPublicCon(ROW({ info: 'Check their Telegram', end_date: null, date_text: 'TBA' }));
  assert.equal(noted.link, null);
  assert.equal(noted.note, 'Check their Telegram');
  assert.equal(noted.end, '2026-12-25');
  assert.equal(noted.dateText, 'TBA');
});

test('statusSlug and isUrl', () => {
  assert.equal(statusSlug('To Hold'), 'to-hold');
  assert.equal(statusSlug('Completed'), 'completed');
  assert.equal(statusSlug('Something else'), 'other');
  assert.equal(statusSlug(null), 'other');
  assert.ok(isUrl('https://x.org/a'));
  assert.ok(!isUrl('x.org'));
  assert.ok(!isUrl('see https://x.org here'));
});

test('weekLists: ongoing and upcoming windows', () => {
  const today = '2026-12-20';
  const rows = [
    ROW({ id: 'a', name: 'Ongoing', start_date: '2026-12-18', end_date: '2026-12-21' }),
    ROW({ id: 'b', name: 'Today only', start_date: '2026-12-20', end_date: null }),
    ROW({ id: 'c', name: 'Tomorrow', start_date: '2026-12-21', end_date: '2026-12-22' }),
    ROW({ id: 'd', name: 'In seven', start_date: '2026-12-27', end_date: '2026-12-28' }),
    ROW({ id: 'e', name: 'In eight', start_date: '2026-12-28', end_date: '2026-12-29' }),
    ROW({ id: 'f', name: 'Past', start_date: '2026-12-01', end_date: '2026-12-02' }),
    ROW({ id: 'g', name: 'No date', start_date: null, end_date: null }),
  ];
  const week = weekLists(rows, today);
  assert.deepEqual(week.ongoing.map((c) => c.id), ['a', 'b']);
  assert.deepEqual(week.upcoming.map((c) => c.id), ['c', 'd']);
});

test('syncEntryToCon', () => {
  const con = syncEntryToCon({ id: null, name: 'X', region: 'Japan', country: 'jp', when: '3 - 5 Jan', start: '2027-01-03', end: '2027-01-05', status: 'To Hold', info: 'Notes' });
  assert.equal(con.year, 2027);
  assert.equal(con.dateText, '3 - 5 Jan');
  assert.equal(con.note, 'Notes');
  assert.equal(con.link, null);
});

test('readSyncWeek: freshness rules', () => {
  const now = Date.parse('2026-12-20T03:00:00Z');
  const sync = { fetchedAt: '2026-12-19T18:00:00Z', today: '2026-12-20', ongoing: [], upcoming: [] };
  assert.deepEqual(readSyncWeek(sync, '2026-12-20', now), { fresh: true, usable: true });
  assert.deepEqual(readSyncWeek(sync, '2026-12-21', now), { fresh: true, usable: false });
  assert.equal(readSyncWeek({ ...sync, lastError: 'x' }, '2026-12-20', now).fresh, false);
  assert.equal(readSyncWeek({ ...sync, fetchedAt: '2026-12-10T00:00:00Z' }, '2026-12-20', now).fresh, false);
  assert.equal(readSyncWeek(null, '2026-12-20', now).fresh, false);
});

test('weekLists on the real fixture does not throw', { skip: !existsSync(FIXTURE) }, () => {
  const rows = JSON.parse(readFileSync(FIXTURE, 'utf8')).filter((r) => !r.gone_at);
  const week = weekLists(rows, '2026-06-15');
  assert.ok(Array.isArray(week.ongoing) && Array.isArray(week.upcoming));
});

// ---------- dates ----------

test('dates: Singapore day and weekday', () => {
  // 17:00 UTC Sunday is 01:00 Monday in Singapore.
  const now = new Date('2026-12-20T17:00:00Z');
  assert.equal(todayInSingapore(now), '2026-12-21');
  assert.equal(sgWeekday(now), 1);
  assert.equal(todayInSingapore(new Date('2026-12-20T15:59:00Z')), '2026-12-20');
});

test('dates: shiftDays crosses month and year, leap years', () => {
  assert.equal(shiftDays('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDays('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftDays('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftDays('2026-03-01', -1), '2026-02-28');
});

test('dates: overlaps accepts both shapes', () => {
  assert.ok(overlaps({ start: '2026-12-25', end: '2026-12-27' }, '2026-12-27', '2026-12-30'));
  assert.ok(!overlaps({ start_date: '2026-12-25', end_date: '2026-12-26' }, '2026-12-27', '2026-12-30'));
  assert.ok(overlaps({ start: '2026-12-28' }, '2026-12-27', '2026-12-30'));
  assert.ok(!overlaps({ start: null }, '2026-12-27', '2026-12-30'));
});

// ---------- calendar ----------

test('calendar: escaping and folding', () => {
  assert.equal(escapeText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  const long = `SUMMARY:${'é'.repeat(100)}`;
  const folded = foldLine(long);
  for (const line of folded.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line too long: ${Buffer.byteLength(line)}`);
  }
  assert.equal(folded.split('\r\n').map((l, i) => (i === 0 ? l : l.slice(1))).join(''), long);
});

test('calendar: all-day events with exclusive DTEND', () => {
  const ics = buildCalendar([toPublicCon(ROW({ name: 'Fur, Con; "One"' }))], new Date('2026-12-20T00:00:00Z'));
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'only CRLF line breaks');
  assert.ok(ics.includes('X-WR-CALNAME:GFTV FURST\r\n'));
  assert.ok(ics.includes('UID:2026-abcdefghij@furst.globalfurry.tv\r\n'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261225\r\n'));
  assert.ok(ics.includes('DTEND;VALUE=DATE:20261228\r\n'));
  assert.ok(ics.includes('SUMMARY:Fur\\, Con\\; "One"\r\n'));
  assert.ok(ics.includes('DTSTAMP:20261220T000000Z\r\n'));
  for (const line of ics.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
  }
});

test('calendar: one day con and missing start', () => {
  const ics = buildCalendar([toPublicCon(ROW({ end_date: null })), toPublicCon(ROW({ id: '2026-zzzzzzzzzz', start_date: null, end_date: null }))]);
  assert.ok(ics.includes('DTEND;VALUE=DATE:20261226\r\n'));
  assert.equal(ics.split('BEGIN:VEVENT').length - 1, 1);
});

// ---------- kv with a fake fetch ----------

function fakeRedis() {
  const store = new Map();
  const hashes = new Map();
  const calls = [];
  const handler = async (url, init) => {
    const command = JSON.parse(init.body);
    calls.push(command);
    const [name, key, ...rest] = command;
    let result = null;
    switch (name.toUpperCase()) {
      case 'HSET':
        if (!hashes.has(key)) hashes.set(key, new Map());
        hashes.get(key).set(rest[0], rest[1]);
        result = 1;
        break;
      case 'HGET':
        result = hashes.has(key) && hashes.get(key).has(rest[0]) ? hashes.get(key).get(rest[0]) : null;
        break;
      case 'HEXISTS':
        result = hashes.has(key) && hashes.get(key).has(rest[0]) ? 1 : 0;
        break;
      case 'HDEL':
        if (hashes.has(key)) hashes.get(key).delete(rest[0]);
        result = 1;
        break;
      case 'HLEN':
        result = hashes.has(key) ? hashes.get(key).size : 0;
        break;
      case 'HGETALL':
        result = hashes.has(key) ? [...hashes.get(key)].flat() : [];
        break;
      case 'SET': {
        const nx = rest.includes('NX');
        if (nx && store.has(key)) {
          result = null;
        } else {
          store.set(key, rest[0]);
          result = 'OK';
        }
        break;
      }
      case 'GETDEL':
        result = store.has(key) ? store.get(key) : null;
        store.delete(key);
        break;
      case 'INCR':
        store.set(key, String(Number(store.get(key) || 0) + 1));
        result = Number(store.get(key));
        break;
      case 'EXPIRE':
      case 'DEL':
        store.delete(name.toUpperCase() === 'DEL' ? key : '\0');
        result = 1;
        break;
      default:
        return new Response(JSON.stringify({ error: 'unknown command' }), { status: 400 });
    }
    return new Response(JSON.stringify({ result }), { status: 200 });
  };
  return { handler, calls };
}

test('kv: devices, link tokens, rate limit, sent markers, lock', async () => {
  const realFetch = globalThis.fetch;
  const fake = fakeRedis();
  globalThis.fetch = fake.handler;
  process.env.KV_REST_API_URL = 'https://kv.example.com';
  process.env.KV_REST_API_TOKEN = 't';
  try {
    assert.ok(kvConfigured());
    assert.equal(await devices.get('12345678'), null);
    await devices.set('12345678', { prefs: DEFAULT_PREFS, telegram: null });
    assert.equal((await devices.get('12345678')).telegram, null);
    assert.equal(await devices.has('12345678'), true);
    assert.equal(await devices.size(), 1);
    assert.deepEqual((await devices.all()).map(([id]) => id), ['12345678']);
    await devices.delete('12345678');
    assert.equal(await devices.has('12345678'), false);

    const token = await linkTokens.create('12345678');
    assert.match(token, /^[A-Za-z0-9_-]{16,64}$/);
    assert.equal(await linkTokens.take(token), '12345678');
    assert.equal(await linkTokens.take(token), null, 'single use');
    assert.equal(await linkTokens.take('bad token!'), null);
    const setCall = fake.calls.find((c) => c[0] === 'SET' && c[1].startsWith('gftvfurst:tg:link:'));
    assert.deepEqual(setCall.slice(3), ['EX', '600']);

    for (let i = 0; i < 3; i += 1) assert.equal(await rateLimited('1.2.3.4', 3), false);
    assert.equal(await rateLimited('1.2.3.4', 3), true);

    assert.equal(await markSent('x:y'), true);
    assert.equal(await markSent('x:y'), false);
    assert.equal(await takeLock('daily', 60), true);
    assert.equal(await takeLock('daily', 60), false);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
});

test('kv: errors from Upstash throw', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'WRONGPASS' }), { status: 401 });
  process.env.KV_REST_API_URL = 'https://kv.example.com';
  process.env.KV_REST_API_TOKEN = 't';
  try {
    await assert.rejects(() => devices.get('x'), /redis HGET failed: WRONGPASS/);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
});

// ---------- crypto, env ----------

test('crypto and env', () => {
  assert.ok(safeEqual('abc', 'abc'));
  assert.ok(!safeEqual('abc', 'abd'));
  assert.ok(!safeEqual('abc', 'abcd'));
  assert.notEqual(randomToken(), randomToken());
  assert.equal(siteUrl(), 'https://furst.globalfurry.tv');
});

// ---------- routes against a fake supabase ----------

// Just enough of the query builder: select/is/gte/eq/order/range/limit/maybeSingle.
function fakeDb(tables) {
  return {
    from(name) {
      const state = { rows: tables[name], filters: [], limit: null, range: null, single: false };
      if (state.rows instanceof Error) {
        const error = state.rows;
        const failing = { select: () => failing, is: () => failing, gte: () => failing, eq: () => failing, order: () => failing, range: () => failing, limit: () => failing, maybeSingle: () => failing, then: (resolve) => resolve({ data: null, error }) };
        return failing;
      }
      const builder = {
        select: () => builder,
        is: (column, value) => (state.filters.push((r) => (r[column] ?? null) === value), builder),
        gte: (column, value) => (state.filters.push((r) => r[column] >= value), builder),
        eq: (column, value) => (state.filters.push((r) => r[column] === value), builder),
        order: () => builder,
        range: (from, to) => ((state.range = [from, to]), builder),
        limit: (n) => ((state.limit = n), builder),
        maybeSingle: () => ((state.single = true), builder),
        then(resolve) {
          let rows = (state.rows || []).filter((r) => state.filters.every((f) => f(r)));
          if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
          if (state.limit) rows = rows.slice(0, state.limit);
          resolve({ data: state.single ? rows[0] || null : rows, error: null });
        },
      };
      return builder;
    },
  };
}

function fakeResponse() {
  const headers = {};
  return {
    statusCode: 0,
    headersSent: false,
    body: '',
    setHeader: (k, v) => (headers[k.toLowerCase()] = v),
    getHeader: (k) => headers[k.toLowerCase()],
    end(text) {
      this.body = text || '';
      this.headersSent = true;
    },
    headers,
  };
}

test('GET /api/furcons: maps cons, falls back to computed week, tolerates missing change table', async () => {
  const today = todayInSingapore();
  useTestClient(
    fakeDb({
      gftvonelink_furcons: [
        ROW({ id: '2026-aaaaaaaaaa', start_date: today, end_date: today }),
        ROW({ id: '2026-bbbbbbbbbb', start_date: shiftDays(today, 3), end_date: shiftDays(today, 4) }),
        ROW({ id: '2026-cccccccccc', gone_at: '2026-01-01T00:00:00Z' }),
      ],
      gftvonelink_settings: [],
      gftvfurst_changes: new Error('relation does not exist'),
    })
  );
  const response = fakeResponse();
  const realError = console.error;
  console.error = () => {};
  try {
    await furconsRoute({ method: 'GET', headers: {}, url: '/api/furcons' }, response);
  } finally {
    console.error = realError;
  }
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.equal(body.cons.length, 2, 'gone rows are excluded');
  assert.equal(body.stale, true, 'no sync state means stale');
  assert.deepEqual(body.week.ongoing.map((c) => c.id), ['2026-aaaaaaaaaa']);
  assert.deepEqual(body.week.upcoming.map((c) => c.id), ['2026-bbbbbbbbbb']);
  assert.deepEqual(body.changes, []);
  assert.match(response.headers['cache-control'], /s-maxage=900/);
});

test('GET /api/furcons: uses a fresh OneLink sync for the week', async () => {
  const today = todayInSingapore();
  useTestClient(
    fakeDb({
      gftvonelink_furcons: [ROW()],
      gftvonelink_settings: [
        {
          key: 'furcons_sync',
          value: { fetchedAt: new Date().toISOString(), today, ongoing: [], upcoming: [{ id: '2026-abcdefghij', name: 'From Sheet', region: 'Japan', country: 'jp', when: 'soon', start: shiftDays(today, 2), end: shiftDays(today, 3), status: 'To Hold', info: 'https://x.org' }] },
        },
      ],
      gftvfurst_changes: [{ id: 1, con_id: '2026-abcdefghij', kind: 'status', name: 'Test Con', year: 2026, country: 'sg', before: { status: 'To Hold' }, after: { status: 'Cancelled' }, detected_at: new Date().toISOString() }],
    })
  );
  const response = fakeResponse();
  await furconsRoute({ method: 'GET', headers: {}, url: '/api/furcons' }, response);
  const body = JSON.parse(response.body);
  assert.equal(body.stale, false);
  assert.equal(body.week.upcoming[0].name, 'From Sheet');
  assert.equal(body.week.upcoming[0].link, 'https://x.org');
  assert.equal(body.changes[0].conId, '2026-abcdefghij');
  assert.equal(body.changes[0].kind, 'status');
});

test('loadRecentChanges returns [] when the table errors', async () => {
  useTestClient(fakeDb({ gftvfurst_changes: new Error('missing') }));
  const realError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await loadRecentChanges(), []);
  } finally {
    console.error = realError;
  }
});
