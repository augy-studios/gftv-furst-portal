// A zero-dependency local server for the home page: node scripts/dev-server.mjs
//
// It serves main-site/ as Vercel would (clean URLs, the same
// Content-Security-Policy) and answers the API routes the page needs from a
// fixture, so the page can be tried with no database:
//   /api/furcons  from the fixture file (env FURST_FIXTURE), shaped like the real route
//   /api/config   push off, Telegram on
//   /con/<id>     the share page, through the real handler (api/share.js)
//   /api/og       the con's preview card, through the real handler (api/og.js)
// Any other /api path answers 503 JSON, like a route that is not configured.
// Any other address that is not a file answers 404 with 404.html, as Vercel does.
// Share pages point their card at SITE_URL, which defaults to this server here.
//
// PORT defaults to 4173.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

// Returns the value when it is set (not empty, null or undefined), otherwise
// the fallback. Keeps the "use a default" decisions below readable.
function valueOrDefault(value, fallbackValue) {
  if (value) {
    return value;
  }
  return fallbackValue;
}

const port = Number(valueOrDefault(process.env.PORT, 4173));
// Share pages build absolute links on SITE_URL; locally they should point here.
if (!process.env.SITE_URL) {
  process.env.SITE_URL = `http://localhost:${port}`;
}
// The committed sample of the furcon table, used when FURST_FIXTURE is not set.
const defaultFixturePath = fileURLToPath(new URL('../tests/fixtures/furcons-rows.json', import.meta.url));
const fixturePath = valueOrDefault(process.env.FURST_FIXTURE, defaultFixturePath);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

// ---------------------------------------------------------------------------
// The security headers, from vercel.json so the two never drift apart
// ---------------------------------------------------------------------------

// Reads the header rule that applies to every path from vercel.json, minus the
// directives that only work over HTTPS. Falls back to a built-in policy if the
// file cannot be read, so the dev server always sends some policy.
function securityHeaders() {
  const fallback = {
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self'; img-src 'self' data: blob: https://*.googletagmanager.com https://*.google-analytics.com; connect-src 'self' https://*.google-analytics.com https://analytics.google.com https://*.googletagmanager.com; font-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  };
  try {
    const config = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
    const rule = valueOrDefault(config.headers, []).find((entry) => entry.source === '/(.*)');
    if (!rule) {
      return fallback;
    }
    const headers = {};
    for (const { key, value } of rule.headers) {
      // The dev server is plain http, so HTTPS-only directives would break it.
      if (key === 'Strict-Transport-Security') {
        continue;
      }
      if (key === 'Content-Security-Policy') {
        headers[key] = value.replace(/;?\s*upgrade-insecure-requests/, '');
      } else {
        headers[key] = value;
      }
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

// The fixture row for a con id, or null; stands in for the database read of
// the share page and the card.
async function findFixtureRow(id) {
  const row = rows.find((candidate) => candidate.id === id);
  if (!row) {
    return null;
  }
  return row;
}

// The real share page and card handlers, fed from the fixture. When they cannot
// be loaded (for example before npm install), /con/<id> is the plain home page.
let shareHandler = null;
let cardHandler = null;
try {
  const share = await import(pathToFileURL(path.join(root, 'api/_lib/share.js')).href);
  shareHandler = share.createShareHandler({ findRow: findFixtureRow });
  const card = await import(pathToFileURL(path.join(root, 'api/_lib/og-card.js')).href);
  cardHandler = card.createCardHandler({ findRow: findFixtureRow });
} catch (error) {
  console.warn(`share page or card not loaded, /con/<id> is the plain home page (${error.message})`);
}

// Today's date in Singapore (UTC+8) as YYYY-MM-DD, used only when the real
// date helper cannot be imported.
function fallbackToday() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// A rough copy of the real toPublicCon: turns a database row into the shape the
// page expects. Only used when api/_lib cannot be imported.
function fallbackPublicCon(row) {
  let info = '';
  if (typeof row.info === 'string') {
    info = row.info.trim();
  }
  const isLink = /^https?:\/\/\S+$/i.test(info);
  const con = {
    id: row.id,
    year: row.year,
    name: row.name,
    region: valueOrDefault(row.region, ''),
    country: valueOrDefault(row.country, null),
    status: valueOrDefault(row.status, ''),
    start: valueOrDefault(row.start_date, null),
    end: valueOrDefault(row.end_date, valueOrDefault(row.start_date, null)),
    dateText: valueOrDefault(row.date_text, null),
    online: valueOrDefault(row.online, null),
    coverage: valueOrDefault(row.coverage, null),
    link: null,
  };
  if (isLink) {
    con.link = info;
  }
  if (info && !isLink) {
    con.note = info;
  }
  return con;
}

// A rough copy of the real weekLists: cons happening today (ongoing) and cons
// starting within the next seven days (upcoming).
function fallbackWeek(allRows, today) {
  const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
  const ongoing = [];
  const upcoming = [];
  for (const row of allRows) {
    if (!row.start_date) {
      continue;
    }
    // A missing or backwards end date means a one day con.
    let endDate = row.start_date;
    if (row.end_date && row.end_date >= row.start_date) {
      endDate = row.end_date;
    }
    if (row.start_date <= today && today <= endDate) {
      ongoing.push(row);
    } else if (row.start_date > today && row.start_date <= horizon) {
      upcoming.push(row);
    }
  }
  return { ongoing: ongoing.map(fallbackPublicCon), upcoming: upcoming.map(fallbackPublicCon) };
}

// Builds the same JSON the real /api/furcons route answers with, from the
// fixture rows, plus a few made-up changes so the "Recent updates" section of
// the page has something to show.
function furconsBody() {
  let today = fallbackToday();
  if (todayInSingapore) {
    today = todayInSingapore();
  }
  let publicCon = fallbackPublicCon;
  if (toPublicCon) {
    publicCon = toPublicCon;
  }
  const cons = rows.map(publicCon);
  let week = fallbackWeek(rows, today);
  if (weekLists) {
    week = weekLists(rows, today);
  }

  // A few made-up changes, so the "Recent updates" section has something to show.
  const sample = cons.filter((con) => Boolean(con.start) && con.start >= today).slice(0, 4);
  const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const changes = [];
  if (sample[0]) {
    changes.push({ conId: sample[0].id, kind: 'new', name: sample[0].name, year: sample[0].year, country: sample[0].country, before: null, after: { status: sample[0].status }, at: hoursAgo(3) });
  }
  if (sample[1]) {
    changes.push({ conId: sample[1].id, kind: 'status', name: sample[1].name, year: sample[1].year, country: sample[1].country, before: { status: 'To Hold' }, after: { status: 'Deferred' }, at: hoursAgo(30) });
  }
  if (sample[2]) {
    changes.push({ conId: sample[2].id, kind: 'dates', name: sample[2].name, year: sample[2].year, country: sample[2].country, before: { start: sample[2].start, end: sample[2].end, dateText: null }, after: { start: sample[2].start, end: sample[2].end, dateText: null }, at: hoursAgo(80) });
  }
  changes.push({ conId: '2020-0000000000', kind: 'removed', name: 'Example Gone Con', year: 2020, country: 'sg', before: { status: 'To Hold' }, after: null, at: hoursAgo(200) });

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

// Answers with a JSON body, never cached, with the security headers.
function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...SECURITY,
  });
  response.end(text);
}

// The only two API routes the home page needs. Everything else answers 503,
// like a route whose settings are missing in production.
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

// Maps a request path to a file on disk the way Vercel would: /con/<id> is the
// plain home page (only reached when the share handler could not be loaded),
// a folder means its index.html, and a clean path may be a .html
// file. Returns null when nothing matches or the path escapes the site root.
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

// Runs one of the real route handlers with the security headers vercel.json
// adds to every response.
async function runHandler(handler, request, response) {
  for (const [key, value] of Object.entries(SECURITY)) {
    response.setHeader(key, value);
  }
  await handler(request, response);
}

// One handler for every request: API paths go to handleApi, anything else is a
// static file, and a failure on any path answers 500 instead of crashing.
const server = http.createServer(async (request, response) => {
  try {
    const hostName = valueOrDefault(request.headers.host, 'localhost');
    const url = new URL(request.url, `http://${hostName}`);
    const conMatch = /^\/con\/([^/]+)\/?$/.exec(url.pathname);
    if (conMatch && shareHandler) {
      // What vercel.json's rewrite does: /con/<id> -> /api/share?id=<id>.
      let id = '';
      try {
        id = decodeURIComponent(conMatch[1]);
      } catch {
        id = '';
      }
      request.query = { id };
      await runHandler(shareHandler, request, response);
      return;
    }
    if (url.pathname === '/api/og' && cardHandler) {
      await runHandler(cardHandler, request, response);
      return;
    }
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
      if (existsSync(notFound)) {
        response.end(await readFile(notFound));
      } else {
        response.end('Not found');
      }
      return;
    }
    const body = await readFile(file);
    response.writeHead(200, {
      'content-type': valueOrDefault(TYPES[path.extname(file)], 'application/octet-stream'),
      'cache-control': 'no-cache',
      ...SECURITY,
    });
    response.end(body);
  } catch (error) {
    response.writeHead(500, { 'content-type': 'text/plain' });
    response.end(String(error.message));
  }
});

server.listen(port, () => {
  console.log(`GFTV FURST dev server on http://localhost:${port} (${rows.length} cons from fixture)`);
});
