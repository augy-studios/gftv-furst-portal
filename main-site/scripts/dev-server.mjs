// A zero-dependency local server for the home page: node scripts/dev-server.mjs
//
// It serves main-site/ as Vercel would (clean URLs, /con/<id> falls back to the
// home page, the same Content-Security-Policy) and answers the two API routes
// the page needs from a fixture, so the page can be tried with no database:
//   /api/furcons  from the fixture file (env FURST_FIXTURE), shaped like the real route
//   /api/config   push off, Telegram on
// Any other /api path answers 503 JSON, like a route that is not configured.
//
// PORT defaults to 4173.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const port = Number(process.env.PORT || 4173);
const fixturePath = process.env.FURST_FIXTURE
  || '/tmp/claude-0/s/229757975027/scratchpad/fixture/furcons-rows.json';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

// ---------------------------------------------------------------------------
// The security headers, from vercel.json so the two never drift apart
// ---------------------------------------------------------------------------

function securityHeaders() {
  const fallback = {
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self'; img-src 'self' data: https://*.googletagmanager.com https://*.google-analytics.com; connect-src 'self' https://*.google-analytics.com https://analytics.google.com https://*.googletagmanager.com; font-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  };
  try {
    const config = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
    const rule = (config.headers || []).find((entry) => entry.source === '/(.*)');
    if (!rule) {
      return fallback;
    }
    const headers = {};
    for (const { key, value } of rule.headers) {
      // The dev server is plain http, so HTTPS-only directives would break it.
      if (key === 'Strict-Transport-Security') {
        continue;
      }
      headers[key] = key === 'Content-Security-Policy'
        ? value.replace(/;?\s*upgrade-insecure-requests/, '')
        : value;
    }
    return headers;
  } catch {
    return fallback;
  }
}

const SECURITY = securityHeaders();

// ---------------------------------------------------------------------------
// API from the fixture
// ---------------------------------------------------------------------------

let rows = [];
try {
  rows = JSON.parse(readFileSync(fixturePath, 'utf8')).filter((row) => !row.gone_at);
} catch (error) {
  console.warn(`fixture not read (${fixturePath}): ${error.message}`);
}

// Use the real server helpers when they load, else small equivalents.
let toPublicCon = null;
let weekLists = null;
let todayInSingapore = null;
try {
  const cons = await import(pathToFileURL(path.join(root, 'api/_lib/cons.js')).href);
  const dates = await import(pathToFileURL(path.join(root, 'api/_lib/dates.js')).href);
  toPublicCon = cons.toPublicCon;
  weekLists = cons.weekLists;
  todayInSingapore = dates.todayInSingapore;
} catch (error) {
  console.warn(`api/_lib not importable, using built-in equivalents (${error.message})`);
}

function fallbackToday() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function fallbackPublicCon(row) {
  const info = typeof row.info === 'string' ? row.info.trim() : '';
  const isLink = /^https?:\/\/\S+$/i.test(info);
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
    link: isLink ? info : null,
  };
  if (info && !isLink) {
    con.note = info;
  }
  return con;
}

function fallbackWeek(all, today) {
  const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
  const ongoing = [];
  const upcoming = [];
  for (const row of all) {
    if (!row.start_date) continue;
    const end = row.end_date && row.end_date >= row.start_date ? row.end_date : row.start_date;
    if (row.start_date <= today && today <= end) ongoing.push(row);
    else if (row.start_date > today && row.start_date <= horizon) upcoming.push(row);
  }
  return { ongoing: ongoing.map(fallbackPublicCon), upcoming: upcoming.map(fallbackPublicCon) };
}

function furconsBody() {
  const today = (todayInSingapore || fallbackToday)();
  const publicCon = toPublicCon || fallbackPublicCon;
  const cons = rows.map(publicCon);
  const week = weekLists ? weekLists(rows, today) : fallbackWeek(rows, today);

  // A few made-up changes, so the "Recent updates" section has something to show.
  const sample = cons.filter((con) => con.start && con.start >= today).slice(0, 4);
  const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const changes = [];
  if (sample[0]) {
    changes.push({ id: 4, conId: sample[0].id, kind: 'new', name: sample[0].name, year: sample[0].year, country: sample[0].country, before: null, after: { status: sample[0].status }, at: hoursAgo(3) });
  }
  if (sample[1]) {
    changes.push({ id: 3, conId: sample[1].id, kind: 'status', name: sample[1].name, year: sample[1].year, country: sample[1].country, before: { status: 'To Hold' }, after: { status: 'Deferred' }, at: hoursAgo(30) });
  }
  if (sample[2]) {
    changes.push({ id: 2, conId: sample[2].id, kind: 'dates', name: sample[2].name, year: sample[2].year, country: sample[2].country, before: { start: sample[2].start, end: sample[2].end, dateText: null }, after: { start: sample[2].start, end: sample[2].end, dateText: null }, at: hoursAgo(80) });
  }
  changes.push({ id: 1, conId: '2020-0000000000', kind: 'removed', name: 'Example Gone Con', year: 2020, country: 'sg', before: { status: 'To Hold' }, after: null, at: hoursAgo(200) });

  return {
    ok: true,
    fetchedAt: new Date().toISOString(),
    today,
    sheetUrl: 'https://docs.google.com/spreadsheets/d/1RsV9ZaO-l7Vymgsb8PoLD1iRgQtRLGifir-0Hl23-VI/edit',
    cons,
    week,
    changes,
    stale: false,
  };
}

function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...SECURITY,
  });
  response.end(text);
}

function handleApi(url, response) {
  if (url.pathname === '/api/furcons') {
    sendJson(response, 200, furconsBody());
    return;
  }
  if (url.pathname === '/api/config') {
    sendJson(response, 200, {
      ok: true,
      push: { enabled: false, publicKey: null },
      telegram: { enabled: true, username: 'gftvfurstbot' },
      channel: null,
    });
    return;
  }
  sendJson(response, 503, { ok: false, error: 'not_configured' });
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

async function resolveFile(pathname) {
  let clean = decodeURIComponent(pathname);
  if (clean.startsWith('/con/')) {
    return path.join(root, 'index.html');
  }
  if (clean.endsWith('/')) {
    clean += 'index.html';
  }
  const candidate = path.normalize(path.join(root, clean));
  // Nothing outside the site root, ever.
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return null;
  }
  const options = [candidate];
  if (!path.extname(candidate)) {
    options.push(`${candidate}.html`);
  }
  for (const option of options) {
    try {
      const info = await stat(option);
      if (info.isFile()) {
        return option;
      }
    } catch {
      // Try the next one.
    }
  }
  return null;
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      handleApi(url, response);
      return;
    }
    let file = null;
    try {
      file = await resolveFile(url.pathname);
    } catch {
      file = null;
    }
    if (!file) {
      const notFound = path.join(root, '404.html');
      response.writeHead(404, { 'content-type': TYPES['.html'], ...SECURITY });
      response.end(existsSync(notFound) ? await readFile(notFound) : 'Not found');
      return;
    }
    const body = await readFile(file);
    response.writeHead(200, {
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      ...SECURITY,
    });
    response.end(body);
  } catch (error) {
    response.writeHead(500, { 'content-type': 'text/plain' });
    response.end(String(error && error.message));
  }
});

server.listen(port, () => {
  console.log(`GFTV FURST dev server on http://localhost:${port} (${rows.length} cons from fixture)`);
});
