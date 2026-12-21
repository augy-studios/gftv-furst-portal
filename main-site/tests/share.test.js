// Share pages (/con/<id>) and their preview cards (/api/og): the meta tags a
// known con gets, escaping, the plain home page for unknown cons and database
// failures, the English facts, and the card route's PNG and redirects. Every
// con comes from a stand-in for the database; nothing here needs the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  createShareHandler, withConMeta, shareFacts, englishDates, conPlace, cardVersion, escapeHtml, loadShareRow, SHARE_COLUMNS, SHARE_CACHE,
} from '../api/_lib/share.js';
import { createCardHandler, cardTree, nameFontSize } from '../api/_lib/og-card.js';
import { useTestClient } from '../api/_lib/supabase.js';

// Links are built on the production address unless SITE_URL says otherwise.
delete process.env.SITE_URL;

const homePage = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
const fixtureRows = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/furcons-rows.json', import.meta.url)), 'utf8'));
const ANTHRO_ID = '2026-9078eed44e';
const anthroRow = fixtureRows.find((row) => row.id === ANTHRO_ID);

// A con row with the given changes, based on Anthro Northwest.
function rowWith(changes) {
  return { ...anthroRow, ...changes };
}

// A minimal Node response: records the status, headers and body.
function fakeResponse() {
  const headers = {};
  return {
    statusCode: 0,
    headersSent: false,
    body: null,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    getHeader: (name) => headers[name.toLowerCase()],
    end(content) {
      this.body = null;
      if (content !== undefined) {
        this.body = content;
      }
      this.headersSent = true;
    },
    headers,
  };
}

// A GET request for a path, with the query Vercel's rewrite would add.
function fakeRequest(url, queryValues) {
  return { method: 'GET', url, headers: {}, query: queryValues };
}

// The share route reading from a fixed list of rows.
function shareRoute(rows) {
  return createShareHandler({
    findRow: async (id) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) {
        return null;
      }
      return row;
    },
    readPage: async () => homePage,
  });
}

// The content attribute of a meta tag in the page, or null.
function metaContent(html, keyAttribute, key) {
  const match = new RegExp(`<meta ${keyAttribute}="${key}" content="([^"]*)">`).exec(html);
  if (!match) {
    return null;
  }
  return match[1];
}

test('a known con gets its own title, description, address and card image', async () => {
  const response = fakeResponse();
  await shareRoute([anthroRow])(fakeRequest(`/api/share?id=${ANTHRO_ID}`, { id: ANTHRO_ID }), response);
  const html = response.body;
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(response.headers['cache-control'], SHARE_CACHE);
  assert.match(html, /<title>Anthro Northwest 2026 \| GFTV FURST<\/title>/);
  const description = '31 Dec 2026 to 4 Jan 2027 in United States. Status: Completed.';
  assert.equal(metaContent(html, 'name', 'description'), description);
  assert.equal(metaContent(html, 'property', 'og:title'), 'Anthro Northwest 2026');
  assert.equal(metaContent(html, 'property', 'og:description'), description);
  assert.equal(metaContent(html, 'property', 'og:url'), `https://furst.globalfurry.tv/con/${ANTHRO_ID}`);
  const image = `https://furst.globalfurry.tv/api/og?id=${ANTHRO_ID}&amp;v=${cardVersion(anthroRow)}`;
  assert.equal(metaContent(html, 'property', 'og:image'), image);
  assert.equal(metaContent(html, 'name', 'twitter:image'), image);
  assert.equal(metaContent(html, 'property', 'og:image:width'), '1200');
  assert.equal(metaContent(html, 'property', 'og:image:height'), '630');
  assert.equal(metaContent(html, 'name', 'twitter:card'), 'summary_large_image');
  assert.match(html, new RegExp(`<link rel="canonical" href="https://furst.globalfurry.tv/con/${ANTHRO_ID}">`));
  // Each tag once, and the rest of the page untouched.
  assert.equal(html.split('property="og:image"').length, 2);
  assert.ok(html.includes('<script type="module" src="/js/app.js"></script>'));
  assert.ok(!html.includes('GFC-main.png"'));
});

test('a con name with quotes, < and $ is escaped everywhere it goes', () => {
  const facts = shareFacts(rowWith({ name: 'Euro "Fur" <Meet> $& Co\'s' }));
  const html = withConMeta(homePage, facts);
  assert.ok(!html.includes('<Meet>'));
  assert.ok(!html.includes('"Fur"'));
  assert.match(html, /<title>Euro &quot;Fur&quot; &lt;Meet&gt; \$&amp; Co&#39;s 2026 \| GFTV FURST<\/title>/);
  assert.equal(metaContent(html, 'property', 'og:title'), 'Euro &quot;Fur&quot; &lt;Meet&gt; $&amp; Co&#39;s 2026');
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

test('an unknown con gets the plain home page with 404', async () => {
  const response = fakeResponse();
  await shareRoute([anthroRow])(fakeRequest('/api/share?id=2026-0000000000', { id: '2026-0000000000' }), response);
  assert.equal(response.statusCode, 404);
  assert.equal(response.body, homePage);
  assert.equal(metaContent(response.body, 'property', 'og:image'), 'https://furst.globalfurry.tv/GFC-main.png');
  assert.equal(metaContent(response.body, 'name', 'twitter:card'), 'summary');
});

test('an id of the wrong shape never reaches the database', async () => {
  useTestClient({
    from() {
      throw new Error('the database was used');
    },
  });
  const response = fakeResponse();
  const route = createShareHandler({ readPage: async () => homePage });
  await route(fakeRequest('/api/share?id=..%2Fetc', { id: '../etc' }), response);
  assert.equal(response.statusCode, 404);
  assert.equal(response.body, homePage);
});

test('a database failure still serves the home page, with 200 and no caching', async () => {
  const response = fakeResponse();
  const route = createShareHandler({
    findRow: async () => {
      throw Object.assign(new Error('down'), { code: 'PGRST000' });
    },
    readPage: async () => homePage,
  });
  await route(fakeRequest(`/api/share?id=${ANTHRO_ID}`, { id: ANTHRO_ID }), response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, homePage);
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('loadShareRow reads one con by id, only the columns a preview needs', async () => {
  const calls = [];
  const builder = {
    select(columns) {
      calls.push(['select', columns]);
      return builder;
    },
    eq(column, value) {
      calls.push(['eq', column, value]);
      return builder;
    },
    is(column, value) {
      calls.push(['is', column, value]);
      return builder;
    },
    async maybeSingle() {
      return { data: anthroRow, error: null };
    },
  };
  useTestClient({ from: () => builder });
  const row = await loadShareRow(ANTHRO_ID);
  assert.equal(row.id, ANTHRO_ID);
  assert.deepEqual(calls, [['select', SHARE_COLUMNS], ['eq', 'id', ANTHRO_ID], ['is', 'gone_at', null]]);
  assert.ok(!SHARE_COLUMNS.includes('info'));
  assert.equal(await loadShareRow('not an id'), null);
});

test('dates are written the Singapore way, in English', () => {
  assert.equal(englishDates(rowWith({ start_date: '2026-12-11', end_date: '2026-12-11' })), '11 Dec 2026');
  assert.equal(englishDates(rowWith({ start_date: '2026-12-11', end_date: null })), '11 Dec 2026');
  assert.equal(englishDates(rowWith({ start_date: '2027-10-08', end_date: '2027-10-10' })), '8 to 10 Oct 2027');
  assert.match(englishDates(rowWith({ start_date: '2027-09-30', end_date: '2027-10-02' })), /^30 Sept? to 2 Oct 2027$/);
  assert.equal(englishDates(rowWith({ start_date: '2026-12-31', end_date: '2027-01-04' })), '31 Dec 2026 to 4 Jan 2027');
  assert.equal(englishDates(rowWith({ start_date: null, end_date: null, date_text: 'Late 2027' })), 'Late 2027');
  assert.equal(englishDates(rowWith({ start_date: null, end_date: null, date_text: null })), 'Dates to be announced');
});

test('online cons and cons with no country say so', () => {
  const online = shareFacts(rowWith({ region: 'Online', country: null, start_date: '2020-05-02', end_date: '2020-05-03' }));
  assert.equal(online.description, '2 to 3 May 2020, online. Status: Completed.');
  assert.equal(online.place.kind, 'online');
  assert.deepEqual(conPlace(rowWith({ region: 'Europe', country: null })), { kind: 'region', label: 'Europe', countryCode: '' });
  assert.equal(shareFacts(rowWith({ region: '', country: null, status: '' })).description, '31 Dec 2026 to 4 Jan 2027.');
  assert.equal(shareFacts(rowWith({ status: 'To Hold' })).statusLabel, 'To hold');
});

test('the card version changes with anything the card shows, and only then', () => {
  const version = cardVersion(anthroRow);
  assert.match(version, /^[0-9a-f]{10}$/);
  assert.equal(cardVersion({ ...anthroRow, info: 'https://example.com/' }), version);
  assert.notEqual(cardVersion(rowWith({ status: 'Cancelled' })), version);
  assert.notEqual(cardVersion(rowWith({ name: 'Anthro Northwest!' })), version);
  assert.notEqual(cardVersion(rowWith({ end_date: '2027-01-05' })), version);
});

test('the card layout shrinks long names and picks the flag or the globe', () => {
  assert.ok(nameFontSize('KRAZ') > nameFontSize('Unfurgettable Taiwan Furry Gathering (UTFG)'));
  const assets = { icon: 'data:image/png;base64,AA==', flag: 'data:image/svg+xml;base64,AA==' };
  const serialised = JSON.stringify(cardTree(shareFacts(anthroRow), assets));
  assert.ok(serialised.includes('"Anthro Northwest"'));
  assert.ok(serialised.includes('"31 Dec 2026 to 4 Jan 2027"'));
  assert.ok(serialised.includes('"United States"'));
  assert.ok(serialised.includes('"Completed"'));
  assert.ok(serialised.includes(assets.flag));
  const online = JSON.stringify(cardTree(shareFacts(rowWith({ region: 'Online', country: null })), { icon: assets.icon, flag: '' }));
  assert.ok(online.includes('"Online"'));
  assert.ok(!online.includes(assets.flag));
});

// The card route reading from the fixture rows.
function cardRoute(options = {}) {
  return createCardHandler({
    findRow: async (id) => {
      const row = fixtureRows.find((candidate) => candidate.id === id);
      if (!row) {
        return null;
      }
      return row;
    },
    ...options,
  });
}

test('the card route draws a 1200 x 630 PNG for a known con', async () => {
  const version = cardVersion(anthroRow);
  const response = fakeResponse();
  await cardRoute()(fakeRequest(`/api/og?id=${ANTHRO_ID}&v=${version}`, { id: ANTHRO_ID, v: version }), response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'image/png');
  assert.match(response.headers['cache-control'], /immutable/);
  const png = Buffer.from(response.body);
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test('the card route redirects unknown cons and failures to the site icon', async () => {
  const unknown = fakeResponse();
  await cardRoute()(fakeRequest('/api/og?id=2026-0000000000&v=1', { id: '2026-0000000000', v: '1' }), unknown);
  assert.equal(unknown.statusCode, 302);
  assert.equal(unknown.headers.location, 'https://furst.globalfurry.tv/GFC-main.png');

  const badId = fakeResponse();
  await cardRoute()(fakeRequest('/api/og?id=x', { id: 'x' }), badId);
  assert.equal(badId.headers.location, 'https://furst.globalfurry.tv/GFC-main.png');

  const version = cardVersion(anthroRow);
  const failed = fakeResponse();
  const failing = cardRoute({
    render: async () => {
      throw new Error('no font');
    },
  });
  await failing(fakeRequest(`/api/og?id=${ANTHRO_ID}&v=${version}`, { id: ANTHRO_ID, v: version }), failed);
  assert.equal(failed.statusCode, 302);
  assert.equal(failed.headers.location, 'https://furst.globalfurry.tv/GFC-main.png');
  assert.equal(failed.headers['cache-control'], 'no-store');
});

test('the card route sends an old or missing version to the current one', async () => {
  const version = cardVersion(anthroRow);
  for (const url of [`/api/og?id=${ANTHRO_ID}`, `/api/og?id=${ANTHRO_ID}&v=old`, `/api/og?id=${ANTHRO_ID}&v=${version}&extra=1`]) {
    const response = fakeResponse();
    await cardRoute()(fakeRequest(url, { id: ANTHRO_ID }), response);
    assert.equal(response.statusCode, 302, url);
    assert.equal(response.headers.location, `/api/og?id=${ANTHRO_ID}&v=${version}`);
  }
});

test('a card drawn while the font fetch fails is not cached, and the fetch is tried again', async () => {
  const chineseId = '2026-a9d884b6a2';
  const chineseRow = fixtureRows.find((row) => row.id === chineseId);
  assert.ok(/[\u4e00-\u9fff]/.test(chineseRow.name));
  const version = cardVersion(chineseRow);
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new TypeError('fetch failed');
  };
  try {
    const first = fakeResponse();
    await cardRoute()(fakeRequest(`/api/og?id=${chineseId}&v=${version}`, { id: chineseId, v: version }), first);
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['content-type'], 'image/png');
    assert.equal(first.headers['cache-control'], 'no-store');
    const callsAfterFirst = fetchCalls;
    assert.ok(callsAfterFirst > 0);

    const second = fakeResponse();
    await cardRoute()(fakeRequest(`/api/og?id=${chineseId}&v=${version}`, { id: chineseId, v: version }), second);
    assert.equal(second.headers['cache-control'], 'no-store');
    assert.ok(fetchCalls > callsAfterFirst, 'the failed font fetch was kept instead of tried again');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a card the renderer reports as incomplete is sent with no-store', async () => {
  const version = cardVersion(anthroRow);
  const response = fakeResponse();
  const route = cardRoute({ render: async () => ({ png: Buffer.from('png'), isComplete: false }) });
  await route(fakeRequest(`/api/og?id=${ANTHRO_ID}&v=${version}`, { id: ANTHRO_ID, v: version }), response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
});
