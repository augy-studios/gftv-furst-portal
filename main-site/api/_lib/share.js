// Share pages for one con (/con/<id>) and the facts their link previews show.
//
// A con's share link is the home page with the con's own title, description
// and card image in its <head>, so link previews (Telegram, Discord, X, ...)
// show that con. The page itself is unchanged: the browser opens the con's
// dialog from the address, as it always has.
//
// Only the columns a preview shows are read, and only for the one con.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import english from '../../assets/i18n/en.json' with { type: 'json' };
import { database, TABLES } from './supabase.js';
import { statusSlug } from './cons.js';
import { siteUrl } from './env.js';
import { guard, query } from './http.js';

// The columns a share page and its card need, and nothing else.
export const SHARE_COLUMNS = 'id, year, name, region, country, status, start_date, end_date, date_text';
// The same id format the browser checks (js/app.js), so a made-up address
// never reaches the database.
const CON_ID = /^[0-9]{4}-[a-z0-9]{10}(-[a-z0-9]{1,8})?$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const SITE_NAME = 'GFTV FURST';
// Bump when the card's look changes, so every preview fetches the new card.
const CARD_DESIGN = '1';
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const SHARE_CACHE = 'public, max-age=0, s-maxage=600, stale-while-revalidate=86400';
const MISSING_CACHE = 'public, max-age=0, s-maxage=60';

// True when the text has the shape of a con id.
export function isConId(id) {
  return typeof id === 'string' && CON_ID.test(id);
}

// The one con with this id that is still in the sheet, or null. Throws when
// the database cannot be read.
export async function loadShareRow(id) {
  if (!isConId(id)) {
    return null;
  }
  const { data, error } = await database()
    .from(TABLES.furcons)
    .select(SHARE_COLUMNS)
    .eq('id', id)
    .is('gone_at', null)
    .maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    return null;
  }
  return data;
}

// ---------------------------------------------------------------------------
// The facts a preview shows
// ---------------------------------------------------------------------------

// The text, trimmed, or '' when it is not text.
function cleanText(value) {
  if (typeof value === 'string') {
    return value.trim();
  }
  return '';
}

// A Date at midnight UTC for a YYYY-MM-DD text, or null.
function parseDay(value) {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
}

// English dates in Singapore style, as the site writes them: "11 Dec 2026",
// "8 to 10 Oct 2027", "30 Sep to 2 Oct 2027", "31 Dec 2026 to 4 Jan 2027".
// With no start date: the sheet's own date text, else "Dates to be announced".
export function englishDates(row) {
  const start = parseDay(row.start_date);
  if (!start) {
    const dateText = cleanText(row.date_text);
    if (dateText) {
      return dateText;
    }
    return english['date.tba'];
  }
  let end = parseDay(row.end_date);
  if (!end || end < start) {
    end = start;
  }
  const dayOnly = new Intl.DateTimeFormat('en-SG', { day: 'numeric', timeZone: 'UTC' });
  const dayAndMonth = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const fullDay = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (end.getTime() === start.getTime()) {
    return fullDay.format(start);
  }
  if (start.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${fullDay.format(start)} to ${fullDay.format(end)}`;
  }
  if (start.getUTCMonth() === end.getUTCMonth()) {
    return `${dayOnly.format(start)} to ${fullDay.format(end)}`;
  }
  return `${dayAndMonth.format(start)} to ${fullDay.format(end)}`;
}

// The English name of a two letter country code ("us" -> "United States"),
// or '' when it cannot be named.
export function englishCountry(code) {
  const cleanCode = cleanText(code);
  if (!/^[A-Za-z]{2}$/.test(cleanCode)) {
    return '';
  }
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(cleanCode.toUpperCase());
    if (name && name !== cleanCode.toUpperCase()) {
      return name;
    }
  } catch {
    // Not a code Intl knows.
  }
  return '';
}

// Where a con is: online, a named country, the sheet's region, or nothing.
// kind is "online", "country", "region" or "none"; label is the English text.
export function conPlace(row) {
  const region = cleanText(row.region);
  if (region.toLowerCase() === 'online') {
    return { kind: 'online', label: english['con.online'], countryCode: '' };
  }
  const country = englishCountry(row.country);
  if (country) {
    return { kind: 'country', label: country, countryCode: cleanText(row.country).toLowerCase() };
  }
  if (region) {
    return { kind: 'region', label: region, countryCode: '' };
  }
  return { kind: 'none', label: '', countryCode: '' };
}

// The status as the site labels it in English ("To hold"); a status the site
// does not know is shown as the sheet writes it. '' when there is none.
export function englishStatus(status) {
  const slug = statusSlug(status);
  if (slug === 'other') {
    return cleanText(status);
  }
  return english[`status.${slug}`];
}

// The name with its year, unless the name already says the year.
function nameWithYear(row) {
  const name = cleanText(row.name);
  const year = String(row.year);
  if (!/^\d{4}$/.test(year) || name.includes(year)) {
    return name;
  }
  return `${name} ${year}`;
}

// A short code that changes whenever anything the card shows changes, so a
// changed con gets a new image address and previews fetch it again.
export function cardVersion(row) {
  const parts = [CARD_DESIGN, row.name, row.year, row.start_date, row.end_date, row.date_text, row.country, row.region, row.status];
  const joined = parts.map((part) => String(part)).join('\u0000');
  return createHash('sha256').update(joined).digest('hex').slice(0, 10);
}

// Everything a preview of one con shows, in English, from its database row.
export function shareFacts(row) {
  const place = conPlace(row);
  const dates = englishDates(row);
  const status = englishStatus(row.status);
  let where = '';
  if (place.kind === 'online') {
    where = ', online';
  } else if (place.label) {
    where = ` in ${place.label}`;
  }
  let description = `${dates}${where}.`;
  if (status) {
    description = `${description} Status: ${status}.`;
  }
  return {
    id: row.id,
    name: cleanText(row.name),
    year: row.year,
    heading: nameWithYear(row),
    dates,
    place,
    statusSlug: statusSlug(row.status),
    statusLabel: status,
    description,
    version: cardVersion(row),
  };
}

// The share address of a con.
export function shareUrl(id) {
  return `${siteUrl()}/con/${encodeURIComponent(id)}`;
}

// The absolute address of a con's card image, with its version.
export function cardUrl(facts) {
  return `${siteUrl()}/api/og?id=${encodeURIComponent(facts.id)}&v=${facts.version}`;
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

// Escapes text for use inside an HTML attribute value or as element text.
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Puts a tag in place of the first match of the pattern. When the page has no
// such tag it goes on the line after the anchor tag (when given and present),
// else just before </head>. Replacements are functions so "$" in a con name is
// never read as a pattern.
function putTag(html, pattern, tag, anchorTag = '') {
  if (pattern.test(html)) {
    return html.replace(pattern, () => tag);
  }
  if (anchorTag && html.includes(anchorTag)) {
    return html.replace(anchorTag, () => `${anchorTag}\n    ${tag}`);
  }
  return html.replace('</head>', () => `    ${tag}\n</head>`);
}

// A <meta> tag with the given key attribute ("property" or "name").
function metaTag(keyAttribute, key, value) {
  return `<meta ${keyAttribute}="${key}" content="${escapeHtml(value)}">`;
}

// The pattern for an existing <meta> tag with that key attribute and key.
function metaPattern(keyAttribute, key) {
  return new RegExp(`<meta\\s+${keyAttribute}="${key.replace(/[.:]/g, '\\$&')}"[^>]*>`);
}

// The home page's HTML with one con's title, description, address and card
// image in its <head>. Everything else is left exactly as it was.
export function withConMeta(html, facts) {
  const title = `${facts.heading} | ${SITE_NAME}`;
  const url = shareUrl(facts.id);
  const image = cardUrl(facts);
  const imageAlt = `${facts.heading}: ${facts.description}`;
  const tags = [
    ['property', 'og:title', facts.heading],
    ['property', 'og:description', facts.description],
    ['property', 'og:url', url],
    ['property', 'og:image', image],
    ['property', 'og:image:width', String(CARD_WIDTH)],
    ['property', 'og:image:height', String(CARD_HEIGHT)],
    ['property', 'og:image:alt', imageAlt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', title],
    ['name', 'twitter:description', facts.description],
    ['name', 'twitter:image', image],
    ['name', 'twitter:image:alt', imageAlt],
  ];
  // The title and description lose their data-i18n hooks, so the browser
  // does not swap the con's own words for the site's generic ones.
  let page = putTag(html, /<title[^>]*>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`);
  page = putTag(page, metaPattern('name', 'description'), metaTag('name', 'description', facts.description));
  // A tag the page lacks goes right after the one before it in this list.
  let previousTag = '';
  for (const [keyAttribute, key, value] of tags) {
    const tag = metaTag(keyAttribute, key, value);
    page = putTag(page, metaPattern(keyAttribute, key), tag, previousTag);
    previousTag = tag;
  }
  if (/<link\s+rel="canonical"[^>]*>/.test(page)) {
    page = page.replace(/<link\s+rel="canonical"[^>]*>/, () => `<link rel="canonical" href="${escapeHtml(url)}">`);
  }
  return page;
}

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
let cachedPage = null;

// The home page's HTML, read once and kept. On Vercel the working folder is
// the project root (main-site), where vercel.json's includeFiles puts it; the
// path next to this file covers anything that starts elsewhere.
async function readHomePage() {
  if (cachedPage) {
    return cachedPage;
  }
  const candidates = [path.join(process.cwd(), 'index.html'), path.join(here, '..', '..', 'index.html')];
  let lastError = null;
  for (const candidate of candidates) {
    try {
      cachedPage = await readFile(candidate, 'utf8');
      return cachedPage;
    } catch (cause) {
      lastError = cause;
    }
  }
  throw lastError;
}

// Writes an HTML page with the given status and caching.
function sendPage(request, response, status, cacheControl, html) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Cache-Control', cacheControl);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  response.end(html);
}

// Builds the /con/<id> route. findRow(id) gives the con's row or null, and
// throws when the data cannot be read; readPage() gives the home page's HTML.
// A known con gets its own preview; an unknown one gets the plain home page
// with 404; a database failure gets the plain home page with 200, so the
// visitor still sees the site.
export function createShareHandler({ findRow = loadShareRow, readPage = readHomePage } = {}) {
  return async function shareHandler(request, response) {
    if (guard(request, response, ['GET', 'HEAD'])) {
      return;
    }
    let html;
    try {
      html = await readPage();
    } catch (cause) {
      console.error('[furst] share page: home page not readable:', cause.message);
      response.statusCode = 302;
      response.setHeader('Location', '/');
      response.setHeader('Cache-Control', 'no-store');
      response.end();
      return;
    }
    const id = query(request, 'id');
    let row = null;
    try {
      row = await findRow(id);
    } catch (cause) {
      console.error('[furst] share page: con not readable:', cause.code);
      sendPage(request, response, 200, 'no-store', html);
      return;
    }
    if (!row) {
      sendPage(request, response, 404, MISSING_CACHE, html);
      return;
    }
    sendPage(request, response, 200, SHARE_CACHE, withConMeta(html, shareFacts(row)));
  };
}
