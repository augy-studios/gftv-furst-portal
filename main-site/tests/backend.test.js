// Backend units: prefs validation, public con mapping, week lists, dates,
// the calendar feed, KV against a fake fetch, and the furcons route against a
// fake Supabase client.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parsePrefs, parseSubscription, parseLocale, isDeviceId, ValidationError, DEFAULT_PREFS } from '../api/_lib/prefs.js';
import { clearConsCache, toPublicCon, weekLists, statusSlug, isUrl, loadRecentChanges, syncEntryToCon, CON_COLUMNS, CHANGE_COLUMNS } from '../api/_lib/cons.js';
import { todayInSingapore, shiftDays, sgWeekday, overlaps } from '../api/_lib/dates.js';
import { buildCalendar, escapeText, foldLine } from '../api/calendar.js';
import { devices, chats, linkTokens, rateLimited, markSent, takeLock, keyValueStoreConfigured, deviceKey } from '../api/_lib/kv.js';
import { useTestClient } from '../api/_lib/supabase.js';
import { safeEqual, randomToken } from '../api/_lib/crypto.js';
import { readSyncWeek } from '../api/furcons.js';
import furconsRoute from '../api/furcons.js';
import configRoute from '../api/config.js';
import deviceRoute from '../api/devices/[id].js';
import telegramLinkRoute from '../api/telegram/link.js';
import { siteUrl } from '../api/_lib/env.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/furcons-rows.json', import.meta.url));

const ROW = (overrides = {}) => ({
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
  ...overrides,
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
  assert.throws(() => parsePrefs({ digestRegions: Array.from({ length: 61 }, (_, index) => `a${String.fromCharCode(97 + (index % 26))}`).concat(['zz']) }), ValidationError);
});

test('parsePrefs: follow limit is 200', () => {
  const ids = Array.from({ length: 201 }, (_, index) => `2026-${String(index).padStart(10, 'a')}`.replace(/[^a-z0-9-]/g, 'a'));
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
  assert.deepEqual(week.ongoing.map((con) => con.id), ['a', 'b']);
  assert.deepEqual(week.upcoming.map((con) => con.id), ['c', 'd']);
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
  const rows = JSON.parse(readFileSync(FIXTURE, 'utf8')).filter((row) => !row.gone_at);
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
  const unfolded = folded.split('\r\n').map((line, index) => {
    if (index === 0) {
      return line;
    }
    return line.slice(1);
  });
  assert.equal(unfolded.join(''), long);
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

// An in-memory stand-in for Upstash's REST endpoint. `calls` records every
// command, so tests can check what was (and was not) sent.
function fakeRedis() {
  const store = new Map();
  const hashes = new Map();
  const calls = [];

  function hashFor(key) {
    if (!hashes.has(key)) {
      hashes.set(key, new Map());
    }
    return hashes.get(key);
  }

  function run(name, key, rest) {
    switch (name.toUpperCase()) {
      case 'HSET':
        hashFor(key).set(rest[0], rest[1]);
        return 1;
      case 'HGET':
        if (hashFor(key).has(rest[0])) {
          return hashFor(key).get(rest[0]);
        }
        return null;
      case 'HEXISTS':
        if (hashFor(key).has(rest[0])) {
          return 1;
        }
        return 0;
      case 'HDEL':
        hashFor(key).delete(rest[0]);
        return 1;
      case 'HLEN':
        return hashFor(key).size;
      case 'HGETALL':
        return [...hashFor(key)].flat();
      case 'SET':
        if (rest.includes('NX') && store.has(key)) {
          return null;
        }
        store.set(key, rest[0]);
        return 'OK';
      case 'GETDEL': {
        let value = null;
        if (store.has(key)) {
          value = store.get(key);
        }
        store.delete(key);
        return value;
      }
      case 'INCR': {
        let current = 0;
        if (store.has(key)) {
          current = Number(store.get(key));
        }
        store.set(key, String(current + 1));
        return current + 1;
      }
      case 'DEL':
        store.delete(key);
        return 1;
      case 'EXPIRE':
        return 1;
      default:
        throw new Error('unknown command');
    }
  }

  const handler = async (url, init) => {
    const command = JSON.parse(init.body);
    calls.push(command);
    const [name, key, ...rest] = command;
    try {
      return new Response(JSON.stringify({ result: run(name, key, rest) }), { status: 200 });
    } catch (error) {
      return new Response(JSON.stringify({ error: error.message }), { status: 400 });
    }
  };
  return { handler, calls, hashes, store };
}

test('kv: devices, link tokens, rate limit, sent markers, lock', async () => {
  const realFetch = globalThis.fetch;
  const fake = fakeRedis();
  globalThis.fetch = fake.handler;
  process.env.KV_REST_API_URL = 'https://kv.example.com';
  process.env.KV_REST_API_TOKEN = 't';
  try {
    assert.ok(keyValueStoreConfigured());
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
    const setCall = fake.calls.find((command) => command[0] === 'SET' && command[1].startsWith('gftvfurst:tg:link:'));
    assert.deepEqual(setCall.slice(3), ['EX', '600']);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      assert.equal(await rateLimited('1.2.3.4', 3), false);
    }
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
// Every select() call is recorded in `selects` as { table, columns }.
function fakeDatabase(tables, selects = []) {
  return {
    from(tableName) {
      const state = { rows: tables[tableName], filters: [], limit: null, range: null, single: false };
      if (state.rows instanceof Error) {
        const error = state.rows;
        const failing = {
          select: () => failing,
          is: () => failing,
          gte: () => failing,
          eq: () => failing,
          order: () => failing,
          range: () => failing,
          limit: () => failing,
          maybeSingle: () => failing,
          then: (resolve) => resolve({ data: null, error }),
        };
        return failing;
      }
      const addFilter = (test) => {
        state.filters.push(test);
        return builder;
      };
      const builder = {
        select(columns) {
          selects.push({ table: tableName, columns });
          return builder;
        },
        is: (column, value) => addFilter((row) => {
          let current = null;
          if (row[column] !== undefined) {
            current = row[column];
          }
          return current === value;
        }),
        gte: (column, value) => addFilter((row) => row[column] >= value),
        eq: (column, value) => addFilter((row) => row[column] === value),
        order: () => builder,
        range(from, to) {
          state.range = [from, to];
          return builder;
        },
        limit(count) {
          state.limit = count;
          return builder;
        },
        maybeSingle() {
          state.single = true;
          return builder;
        },
        then(resolve) {
          let sourceRows = [];
          if (state.rows) {
            sourceRows = state.rows;
          }
          let rows = sourceRows.filter((row) => state.filters.every((matches) => matches(row)));
          if (state.range) {
            rows = rows.slice(state.range[0], state.range[1] + 1);
          }
          if (state.limit) {
            rows = rows.slice(0, state.limit);
          }
          if (state.single) {
            let first = null;
            if (rows[0]) {
              first = rows[0];
            }
            resolve({ data: first, error: null });
            return;
          }
          resolve({ data: rows, error: null });
        },
      };
      return builder;
    },
  };
}

// A minimal Node response: records the status, headers and body.
function fakeResponse() {
  const headers = {};
  return {
    statusCode: 0,
    headersSent: false,
    body: '',
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    getHeader: (name) => headers[name.toLowerCase()],
    end(text) {
      this.body = '';
      if (text) {
        this.body = text;
      }
      this.headersSent = true;
    },
    headers,
  };
}

test('GET /api/furcons: maps cons, falls back to computed week, tolerates missing change table', async () => {
  const today = todayInSingapore();
  useTestClient(
    fakeDatabase({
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
  assert.deepEqual(body.week.ongoing.map((con) => con.id), ['2026-aaaaaaaaaa']);
  assert.deepEqual(body.week.upcoming.map((con) => con.id), ['2026-bbbbbbbbbb']);
  assert.deepEqual(body.changes, []);
  assert.match(response.headers['cache-control'], /s-maxage=900/);
});

test('GET /api/furcons: uses a fresh OneLink sync for the week', async () => {
  const today = todayInSingapore();
  useTestClient(
    fakeDatabase({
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
  useTestClient(fakeDatabase({ gftvfurst_changes: new Error('missing') }));
  const realError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await loadRecentChanges(), []);
  } finally {
    console.error = realError;
  }
});

// ---------- data minimisation and user isolation ----------

const RAW_DEVICE_ID = '11111111-2222-3333-4444-555555555555';
const SITE_ORIGIN = 'https://furst.globalfurry.tv';
const SUBSCRIPTION = { endpoint: 'https://fcm.googleapis.com/fcm/send/secret-endpoint', keys: { p256dh: 'abc_-', auth: 'def_-' } };

// Runs a test body against a fake Redis and a configured bot, then restores
// everything. The body receives the fake so it can inspect what was stored.
async function withFakeKeyValueStore(testBody) {
  const realFetch = globalThis.fetch;
  const environmentNames = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME'];
  const fake = fakeRedis();
  globalThis.fetch = fake.handler;
  process.env.KV_REST_API_URL = 'https://kv.example.com';
  process.env.KV_REST_API_TOKEN = 'secret-token';
  process.env.TELEGRAM_BOT_USERNAME = 'FurstTestBot';
  process.env.TELEGRAM_BOT_TOKEN = '';
  try {
    await testBody(fake);
  } finally {
    globalThis.fetch = realFetch;
    for (const name of environmentNames) {
      delete process.env[name];
    }
  }
}

function deviceRequest(method, { body, queryString = {} } = {}) {
  return {
    method,
    headers: { origin: SITE_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
    query: { id: RAW_DEVICE_ID, ...queryString },
    url: `/api/devices/${RAW_DEVICE_ID}`,
    body,
  };
}

test('deviceKey is the sha256 hex of the id', () => {
  assert.match(deviceKey(RAW_DEVICE_ID), /^[0-9a-f]{64}$/);
  assert.equal(deviceKey(RAW_DEVICE_ID), deviceKey(RAW_DEVICE_ID));
  assert.notEqual(deviceKey(RAW_DEVICE_ID), deviceKey(`${RAW_DEVICE_ID}0`));
  assert.ok(!deviceKey(RAW_DEVICE_ID).includes(RAW_DEVICE_ID));
});

test('PUT /api/devices/:id answers exactly { ok, prefs, telegramLinked } and KV never holds the raw id', async () => {
  await withFakeKeyValueStore(async (fake) => {
    const key = deviceKey(RAW_DEVICE_ID);
    // A device already linked to a Telegram chat, as the webhook leaves it.
    await devices.set(key, { subscription: null, prefs: DEFAULT_PREFS, locale: 'en', telegram: '987654321', updatedAt: 'then' });

    const response = fakeResponse();
    await deviceRoute(deviceRequest('PUT', { body: { subscription: SUBSCRIPTION, prefs: { digest: false }, locale: 'zh' } }), response);

    assert.equal(response.statusCode, 200);
    const answer = JSON.parse(response.body);
    assert.deepEqual(Object.keys(answer).sort(), ['ok', 'prefs', 'telegramLinked']);
    assert.equal(answer.telegramLinked, true);
    assert.equal(answer.prefs.digest, false);
    for (const secret of ['secret-endpoint', '987654321', 'updatedAt', RAW_DEVICE_ID]) {
      assert.equal(response.body.includes(secret), false, `the answer must not contain ${secret}`);
    }

    // Stored under the hash, and the raw id appears in no Redis command at all.
    const stored = await devices.get(key);
    assert.equal(stored.subscription.endpoint, SUBSCRIPTION.endpoint);
    assert.equal(stored.telegram, '987654321', 'the Telegram link is kept');
    assert.equal(JSON.stringify(fake.calls).includes(RAW_DEVICE_ID), false);
    assert.equal(JSON.stringify([...fake.hashes.get('gftvfurst:devices').keys()]).includes(RAW_DEVICE_ID), false);
    assert.equal(await devices.get(RAW_DEVICE_ID), null, 'nothing is filed under the raw id');
  });
});

test('POST test and DELETE /api/devices/:id answer only what the page needs', async () => {
  await withFakeKeyValueStore(async (fake) => {
    const key = deviceKey(RAW_DEVICE_ID);
    await devices.set(key, { subscription: SUBSCRIPTION, prefs: DEFAULT_PREFS, locale: 'en', telegram: '987654321', updatedAt: 'then' });
    await chats.set('987654321', { prefs: DEFAULT_PREFS, locale: 'en', device: key, kind: 'private', updatedAt: 'then' });

    const realError = console.error;
    console.error = () => {};
    const testResponse = fakeResponse();
    try {
      await deviceRoute(deviceRequest('POST', { body: {}, queryString: { action: 'test' } }), testResponse);
    } finally {
      console.error = realError;
    }
    const testAnswer = JSON.parse(testResponse.body);
    assert.deepEqual(Object.keys(testAnswer).sort(), ['ok', 'sent']);
    assert.deepEqual(Object.keys(testAnswer.sent).sort(), ['push', 'telegram']);
    assert.equal(testResponse.body.includes('987654321'), false);

    const deleteResponse = fakeResponse();
    await deviceRoute(deviceRequest('DELETE'), deleteResponse);
    assert.equal(deleteResponse.statusCode, 204);
    assert.equal(deleteResponse.body, '');
    assert.equal(await devices.get(key), null);
    assert.equal((await chats.get('987654321')).device, null, 'the chat keeps working on its own');
    assert.equal(JSON.stringify(fake.calls).includes(RAW_DEVICE_ID), false);
  });
});

test('PUT /api/devices/:id: a bad body gets a generic code, not the reason', async () => {
  await withFakeKeyValueStore(async () => {
    const response = fakeResponse();
    const realWarn = console.warn;
    console.warn = () => {};
    try {
      await deviceRoute(deviceRequest('PUT', { body: { prefs: { follows: ['nope'] } } }), response);
    } finally {
      console.warn = realWarn;
    }
    assert.equal(response.statusCode, 400);
    assert.deepEqual(JSON.parse(response.body), { ok: false, error: 'invalid' });
  });
});

test('PUT /api/devices/:id: a subscription the server cannot accept gets bad_subscription, and nothing is stored', async () => {
  await withFakeKeyValueStore(async () => {
    const unknownHost = { endpoint: 'https://push.example.com/send/abc', keys: { p256dh: 'abc_-', auth: 'def_-' } };
    const realWarn = console.warn;
    console.warn = () => {};
    const unknownHostResponse = fakeResponse();
    const badPrefsResponse = fakeResponse();
    try {
      await deviceRoute(deviceRequest('PUT', { body: { subscription: unknownHost, prefs: {} } }), unknownHostResponse);
      // A good subscription with a bad prefs field is still the generic code.
      await deviceRoute(deviceRequest('PUT', { body: { subscription: SUBSCRIPTION, prefs: { follows: ['nope'] } } }), badPrefsResponse);
    } finally {
      console.warn = realWarn;
    }
    assert.equal(unknownHostResponse.statusCode, 400);
    assert.deepEqual(JSON.parse(unknownHostResponse.body), { ok: false, error: 'bad_subscription' });
    assert.equal(badPrefsResponse.statusCode, 400);
    assert.deepEqual(JSON.parse(badPrefsResponse.body), { ok: false, error: 'invalid' });
    assert.equal(await devices.get(deviceKey(RAW_DEVICE_ID)), null);
  });
});

test('POST /api/telegram/link answers { ok, url } and the token holds the hashed key', async () => {
  await withFakeKeyValueStore(async (fake) => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-token';
    const key = deviceKey(RAW_DEVICE_ID);
    await devices.set(key, { subscription: null, prefs: DEFAULT_PREFS, locale: 'en', telegram: null, updatedAt: 'then' });

    const request = {
      method: 'POST',
      headers: { origin: SITE_ORIGIN, 'content-type': 'application/json' },
      query: { device: RAW_DEVICE_ID },
      url: '/api/telegram/link',
      body: {},
    };
    const response = fakeResponse();
    await telegramLinkRoute(request, response);
    const answer = JSON.parse(response.body);
    assert.deepEqual(Object.keys(answer).sort(), ['ok', 'url']);
    assert.match(answer.url, /^https:\/\/t\.me\/FurstTestBot\?start=[A-Za-z0-9_-]{16,}$/);

    const token = answer.url.split('start=')[1];
    assert.equal(await linkTokens.take(token), key, 'the token maps to the hashed key');
    assert.equal(JSON.stringify(fake.calls).includes(RAW_DEVICE_ID), false);

    const unlinkResponse = fakeResponse();
    await telegramLinkRoute({ ...request, method: 'DELETE' }, unlinkResponse);
    assert.deepEqual(JSON.parse(unlinkResponse.body), { ok: true });
  });
});

test('GET /api/config answers only flags and public keys', async () => {
  await withFakeKeyValueStore(async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-token';
    const response = fakeResponse();
    await configRoute({ method: 'GET', headers: {}, url: '/api/config' }, response);
    const answer = JSON.parse(response.body);
    assert.deepEqual(Object.keys(answer).sort(), ['channel', 'ok', 'push', 'telegram']);
    assert.deepEqual(Object.keys(answer.push).sort(), ['enabled', 'publicKey']);
    assert.deepEqual(answer.telegram, { enabled: true, username: 'FurstTestBot' });
    assert.equal(response.body.includes('bot-token'), false);
  });
});

test('Supabase reads name their columns (no star) and /api/furcons sends only the page fields', async () => {
  clearConsCache();
  const selects = [];
  const today = todayInSingapore();
  useTestClient(
    fakeDatabase(
      {
        gftvonelink_furcons: [ROW({ id: '2026-aaaaaaaaaa', start_date: today, end_date: today })],
        gftvonelink_settings: [],
        gftvfurst_changes: [
          {
            id: 9,
            con_id: '2026-aaaaaaaaaa',
            kind: 'removed',
            name: 'Test Con',
            year: 2026,
            country: 'sg',
            before: { status: 'To Hold', region: 'Singapore', start: '2026-12-25', end: null, dateText: null, internal: 'x' },
            after: null,
            detected_at: new Date().toISOString(),
          },
        ],
      },
      selects
    )
  );
  const response = fakeResponse();
  await furconsRoute({ method: 'GET', headers: {}, url: '/api/furcons' }, response);
  const body = JSON.parse(response.body);

  assert.ok(selects.length >= 3);
  for (const select of selects) {
    const namesColumns = typeof select.columns === 'string' && select.columns !== '*' && !select.columns.includes('*');
    assert.ok(namesColumns, `${select.table} must name its columns`);
  }
  assert.equal(selects.find((select) => select.table === 'gftvonelink_furcons').columns, CON_COLUMNS);
  assert.equal(selects.find((select) => select.table === 'gftvfurst_changes').columns, CHANGE_COLUMNS);
  assert.equal(CON_COLUMNS.includes('gone_at'), false);

  const conFields = ['coverage', 'country', 'dateText', 'end', 'id', 'link', 'name', 'online', 'region', 'start', 'status', 'year'].sort();
  assert.deepEqual(Object.keys(body.cons[0]).sort(), conFields);
  assert.deepEqual(Object.keys(body.changes[0]).sort(), ['after', 'at', 'before', 'conId', 'country', 'kind', 'name', 'year']);
  assert.deepEqual(Object.keys(body.changes[0].before).sort(), ['dateText', 'end', 'start', 'status']);
  // The Google Sheet is GFTV's private working copy: the answer never points at it.
  assert.deepEqual(Object.keys(body).sort(), ['changes', 'cons', 'fetchedAt', 'ok', 'stale', 'today', 'week']);
  assert.equal(response.body.includes('docs.google'), false);
});

test('every registry locale code has an entry in locales', async () => {
  const { locales, registry } = await import('../assets/i18n/locales.js');
  for (const entry of registry) {
    assert.ok(locales[entry.code], `missing locale table for ${entry.code}`);
  }
});

test('origin guard: both the main and the staging address may change things, others may not', async () => {
  const { guard } = await import('../api/_lib/http.js');
  // A stand-in for Vercel's response object that records the status sent.
  function fakeResponse() {
    const recorded = { statusCode: 0, headers: {} };
    recorded.setHeader = (name, value) => {
      recorded.headers[name] = value;
    };
    recorded.getHeader = (name) => recorded.headers[name];
    recorded.status = (code) => {
      recorded.statusCode = code;
      return recorded;
    };
    recorded.json = () => recorded;
    recorded.end = () => recorded;
    recorded.send = () => recorded;
    return recorded;
  }
  function deleteFrom(origin) {
    const response = fakeResponse();
    const stopped = guard({ method: 'DELETE', headers: { origin } }, response, ['DELETE']);
    return { stopped, statusCode: response.statusCode };
  }
  assert.equal(deleteFrom('https://furst.globalfurry.tv').stopped, false);
  assert.equal(deleteFrom('https://staging.furst.globalfurry.tv').stopped, false);
  const refused = deleteFrom('https://example.com');
  assert.equal(refused.stopped, true);
  assert.equal(refused.statusCode, 403);
});

test('origin guard: a POST with no body needs no content type, one with a body does', async () => {
  const { guard } = await import('../api/_lib/http.js');
  // A stand-in for Vercel's response object that records the status sent.
  function fakeResponse() {
    const recorded = { statusCode: 0, headers: {} };
    recorded.setHeader = (name, value) => {
      recorded.headers[name] = value;
    };
    recorded.getHeader = (name) => recorded.headers[name];
    recorded.status = (code) => {
      recorded.statusCode = code;
      return recorded;
    };
    recorded.json = () => recorded;
    recorded.end = () => recorded;
    recorded.send = () => recorded;
    return recorded;
  }
  function postWith(headers) {
    const response = fakeResponse();
    const allHeaders = { origin: 'https://furst.globalfurry.tv', ...headers };
    const stopped = guard({ method: 'POST', headers: allHeaders }, response, ['POST']);
    return { stopped, statusCode: response.statusCode };
  }
  // What Firefox sent for the Telegram link button: Content-Length 0 and no content type.
  assert.equal(postWith({ 'content-length': '0' }).stopped, false);
  assert.equal(postWith({}).stopped, false);
  const withBody = postWith({ 'content-length': '12', 'content-type': 'text/plain' });
  assert.equal(withBody.stopped, true);
  assert.equal(withBody.statusCode, 415);
  const chunked = postWith({ 'transfer-encoding': 'chunked' });
  assert.equal(chunked.stopped, true);
  assert.equal(chunked.statusCode, 415);
  assert.equal(postWith({ 'content-length': '2', 'content-type': 'application/json' }).stopped, false);
  // Another site still may not post, body or not.
  const foreign = fakeResponse();
  guard({ method: 'POST', headers: { origin: 'https://example.com', 'content-length': '0' } }, foreign, ['POST']);
  assert.equal(foreign.statusCode, 403);
});
