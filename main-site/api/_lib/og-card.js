// The link preview card for one con: a 1200 x 630 PNG in FURST's look (the
// dark hero band with the yellow accent), drawn with satori (layout to SVG)
// and resvg (SVG to PNG). It shows the FURST icon, the con's name and year,
// its dates, where it is (flag, or a globe when online or unknown) and its
// status.
//
// Letters Proxima Nova does not have (Chinese, Japanese, Korean, Thai and so
// on) are fetched from Google Fonts, just those letters, while drawing. If
// that fails the card is still drawn (those letters show as empty boxes), but
// it is sent with no-store so no cache keeps it and the next visit tries again.
//
// satori and resvg are loaded only when a card is drawn, so a library that
// cannot load (for example resvg's native part) ends in the icon redirect
// rather than a failed function.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARD_WIDTH, CARD_HEIGHT, isConId, loadShareRow, shareFacts } from './share.js';
import { siteUrl } from './env.js';
import { guard, query } from './http.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_FAMILY = 'Proxima Nova';
const CARD_CACHE = 'public, max-age=86400, s-maxage=604800, immutable';
const INCOMPLETE_CARD_CACHE = 'no-store';
const MOVED_CACHE = 'public, max-age=0, s-maxage=600';
const MISSING_CACHE = 'public, max-age=300, s-maxage=300';
const FONT_FETCH_MILLISECONDS = 4000;
const FONT_CACHE_LIMIT = 200;

// The hero band's colours (css/home.css, classic light theme).
const COLOURS = {
  band: '#23272e',
  text: '#ffffff',
  muted: '#c8ced6',
  accent: '#fedc00',
  chip: '#31363d',
  edge: '#464b52',
};

// The status pill's colours per status slug: the Google Sheet's status
// colours, with black or white text as on the site (the --status-* colours in
// style.css). Closed is black, so it gets a light edge on the dark card.
const STATUS_COLOURS = {
  'to-hold': { background: '#4285f4', text: '#000000' },
  deferred: { background: '#fbbc04', text: '#000000' },
  cancelled: { background: '#ea4335', text: '#000000' },
  completed: { background: '#16ae1a', text: '#000000' },
  ongoing: { background: '#674ea7', text: '#ffffff' },
  closed: { background: '#000000', text: '#ffffff', edge: '#8b94a1' },
  incoming: { background: '#46bdc6', text: '#000000' },
  other: { background: '#c8ced6', text: '#23272e' },
};

// The Google Fonts family for each script satori asks for. "unknown" is any
// other script Proxima Nova lacks, which Noto Sans covers in most cases.
const FALLBACK_FAMILIES = {
  'zh-CN': 'Noto Sans SC',
  'zh-TW': 'Noto Sans TC',
  'zh-HK': 'Noto Sans HK',
  'ja-JP': 'Noto Sans JP',
  'ko-KR': 'Noto Sans KR',
  'th-TH': 'Noto Sans Thai',
  'bn-IN': 'Noto Sans Bengali',
  'ar-AR': 'Noto Sans Arabic',
  'ta-IN': 'Noto Sans Tamil',
  'ml-IN': 'Noto Sans Malayalam',
  'he-IL': 'Noto Sans Hebrew',
  'te-IN': 'Noto Sans Telugu',
  devanagari: 'Noto Sans Devanagari',
  kannada: 'Noto Sans Kannada',
  unknown: 'Noto Sans',
};

// Which language Chinese characters in a con's name are, by its country, so
// Taiwan and Hong Kong names are drawn with their own letter forms.
const NAME_LANGUAGES = { cn: 'zh-CN', sg: 'zh-CN', tw: 'zh-TW', hk: 'zh-HK', mo: 'zh-HK', jp: 'ja-JP', kr: 'ko-KR', th: 'th-TH' };

// Feather-style outlines from js/icons.js, drawn in the muted colour.
const ICON_PATHS = {
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
};

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const fileCache = new Map();

// A file of the site (relative to main-site), read once and kept. On Vercel
// the working folder is main-site, where includeFiles puts it; the path next
// to this file covers a start from anywhere else.
async function readSiteFile(relativePath) {
  if (fileCache.has(relativePath)) {
    return fileCache.get(relativePath);
  }
  const candidates = [path.join(process.cwd(), relativePath), path.join(here, '..', '..', relativePath)];
  let lastError = null;
  for (const candidate of candidates) {
    try {
      const data = await readFile(candidate);
      fileCache.set(relativePath, data);
      return data;
    } catch (cause) {
      lastError = cause;
    }
  }
  throw lastError;
}

// A data: address for file contents of the given type.
function dataUrl(mimeType, data) {
  return `data:${mimeType};base64,${Buffer.from(data).toString('base64')}`;
}

// One of the outline icons as an SVG data: address in the given colour.
function iconUrl(name, colour) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</svg>`;
  return dataUrl('image/svg+xml', svg);
}

// The country's flag as a data: address, or '' when there is no flag file.
async function flagUrl(countryCode) {
  if (!/^[a-z]{2}$/.test(countryCode)) {
    return '';
  }
  try {
    return dataUrl('image/svg+xml', await readSiteFile(`assets/flags/${countryCode}.svg`));
  } catch {
    return '';
  }
}

// The pictures a card needs: the FURST icon and the con's flag (or '').
export async function cardAssets(facts) {
  const iconData = await readSiteFile('GFC-192.png');
  return { icon: dataUrl('image/png', iconData), flag: await flagUrl(facts.place.countryCode) };
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

// One satori element: a type, its style, its children and any other props.
function element(type, style, children, extraProps = {}) {
  return { type, props: { ...extraProps, style, children } };
}

// The name's font size: long names get smaller so they fit in three lines.
export function nameFontSize(name) {
  const length = Array.from(name).length;
  if (length <= 16) {
    return 104;
  }
  if (length <= 26) {
    return 88;
  }
  if (length <= 40) {
    return 76;
  }
  return 64;
}

// The language satori should draw the name in, from the con's country.
function nameLanguage(facts) {
  const language = NAME_LANGUAGES[facts.place.countryCode];
  if (language) {
    return language;
  }
  return 'en';
}

// A row of the card's footer: a picture, then the text.
function factRow(picture, text) {
  return element('div', { display: 'flex', alignItems: 'center', gap: 18 }, [
    picture,
    element('div', { display: 'flex', fontSize: 36, color: COLOURS.muted }, text),
  ]);
}

// A 40 x 40 picture for a footer row.
function rowPicture(url, extraStyle = {}) {
  return element('img', { width: 40, height: 40, ...extraStyle }, [], { src: url, width: 40, height: 40 });
}

// The picture for where the con is: its flag, a globe when it is online or
// has no flag, a pin for a region with no country.
function placePicture(facts, assets) {
  if (facts.place.kind === 'country' && assets.flag) {
    return element('img', { width: 48, height: 36, borderRadius: 6, objectFit: 'cover' }, [], { src: assets.flag, width: 48, height: 36 });
  }
  if (facts.place.kind === 'region') {
    return rowPicture(iconUrl('pin', COLOURS.muted));
  }
  return rowPicture(iconUrl('globe', COLOURS.muted));
}

// The status pill, or null when the con has no status.
function statusPill(facts) {
  if (!facts.statusLabel) {
    return null;
  }
  let colours = STATUS_COLOURS[facts.statusSlug];
  if (!colours) {
    colours = STATUS_COLOURS.other;
  }
  const pillStyle = { display: 'flex', padding: '8px 28px', borderRadius: 999, background: colours.background, color: colours.text, fontSize: 34 };
  if (colours.edge) {
    pillStyle.border = `2px solid ${colours.edge}`;
  }
  return element('div', pillStyle, facts.statusLabel);
}

// The card as satori elements. Pure, so the layout can be tested without
// drawing it. assets holds data: addresses for the icon and the flag.
export function cardTree(facts, assets) {
  let placeLabel = facts.place.label;
  if (!placeLabel) {
    placeLabel = 'Location not stated';
  }
  let host = '';
  try {
    host = new URL(siteUrl()).host;
  } catch {
    host = '';
  }

  const header = element('div', { display: 'flex', alignItems: 'center', width: '100%' }, [
    element('img', { width: 80, height: 80, borderRadius: 18 }, [], { src: assets.icon, width: 80, height: 80 }),
    element('div', { display: 'flex', marginLeft: 24, fontSize: 44, color: COLOURS.text }, 'GFTV FURST'),
    element('div', { display: 'flex', marginLeft: 'auto', fontSize: 28, color: COLOURS.muted }, host),
  ]);

  const kickerChildren = [element('div', { display: 'flex', fontSize: 40, color: COLOURS.accent }, String(facts.year))];
  const pill = statusPill(facts);
  if (pill) {
    kickerChildren.push(pill);
  }
  const kicker = element('div', { display: 'flex', alignItems: 'center', gap: 24 }, kickerChildren);

  const fontSize = nameFontSize(facts.name);
  const name = element(
    'div',
    {
      display: 'block',
      fontSize,
      lineHeight: 1.08,
      color: COLOURS.text,
      lineClamp: 3,
      textWrap: 'balance',
      maxHeight: Math.ceil(fontSize * 1.08 * 3) + 4,
      overflow: 'hidden',
      marginTop: 12,
    },
    facts.name,
    { lang: nameLanguage(facts) }
  );

  const middle = element('div', { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center' }, [kicker, name]);

  const footer = element('div', { display: 'flex', flexDirection: 'column', gap: 14 }, [
    factRow(rowPicture(iconUrl('calendar', COLOURS.muted)), facts.dates),
    factRow(placePicture(facts, assets), placeLabel),
  ]);

  return element(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      padding: '52px 72px 52px 72px',
      background: COLOURS.band,
      color: COLOURS.text,
      fontFamily: FONT_FAMILY,
      boxSizing: 'border-box',
      borderTop: `14px solid ${COLOURS.accent}`,
    },
    [header, middle, footer]
  );
}

// ---------------------------------------------------------------------------
// Fonts for letters Proxima Nova lacks
// ---------------------------------------------------------------------------

const fallbackFonts = new Map();

// Google Fonts answers that mean "this will not work next time either": a bad
// request (letters the family does not have) or an unknown family. Any other
// failure (timeouts, network errors, 429, 5xx) is worth trying again.
const LASTING_FONT_STATUSES = new Set([400, 404]);

// Thrown for a font fetch that failed this time but may work next time.
class PassingFontError extends Error {}

// Checks a Google Fonts answer: true when it is usable, false when it failed
// in a way that will not change, and throws PassingFontError otherwise.
function isUsableFontResponse(fontResponse) {
  if (fontResponse.ok) {
    return true;
  }
  if (LASTING_FONT_STATUSES.has(fontResponse.status)) {
    return false;
  }
  throw new PassingFontError(`status ${fontResponse.status}`);
}

// Fetches a Google Fonts file holding just these letters. Gives null when
// Google cannot serve these letters at all, and throws when the fetch failed
// in a way that may pass (so the caller does not keep that answer). The CSS
// answer names the file; with no browser user agent Google sends TrueType,
// which satori reads.
async function fetchFallbackFont(family, letters) {
  const cssUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}&text=${encodeURIComponent(letters)}`;
  const cssResponse = await fetch(cssUrl, { signal: AbortSignal.timeout(FONT_FETCH_MILLISECONDS) });
  if (!isUsableFontResponse(cssResponse)) {
    return null;
  }
  const css = await cssResponse.text();
  const match = /src:\s*url\(([^)]+)\)\s*format\('(opentype|truetype)'\)/.exec(css);
  if (!match) {
    return null;
  }
  const fontResponse = await fetch(match[1], { signal: AbortSignal.timeout(FONT_FETCH_MILLISECONDS) });
  if (!isUsableFontResponse(fontResponse)) {
    return null;
  }
  return Buffer.from(await fontResponse.arrayBuffer());
}

// satori's loadAdditionalAsset for one drawing: a font for a run of letters
// in a script Proxima Nova lacks. Fonts, and fonts Google cannot serve at all,
// are kept between cards. A fetch that failed in a way that may pass is not
// kept, and sets drawing.missingLetters so the card is not cached. Emoji give
// nothing, so the card is still drawn.
// When a script fits several languages (Chinese characters), satori asks with
// all of them joined by "|", the element's own language first.
export async function loadAdditionalAsset(languageCode, segment, drawing) {
  if (languageCode === 'emoji') {
    return [];
  }
  let chosenCode = 'unknown';
  for (const candidate of String(languageCode).split('|')) {
    if (FALLBACK_FAMILIES[candidate]) {
      chosenCode = candidate;
      break;
    }
  }
  const family = FALLBACK_FAMILIES[chosenCode];
  const letters = Array.from(new Set(Array.from(segment))).join('');
  const key = `${family}\u0000${letters}`;
  if (!fallbackFonts.has(key)) {
    let fetched = null;
    try {
      fetched = await fetchFallbackFont(family, letters);
    } catch (cause) {
      console.error('[furst] card: fallback font not fetched:', family, cause.name, cause.message);
      if (drawing) {
        drawing.missingLetters = true;
      }
      return [];
    }
    if (fallbackFonts.size >= FONT_CACHE_LIMIT) {
      fallbackFonts.clear();
    }
    fallbackFonts.set(key, fetched);
  }
  const data = fallbackFonts.get(key);
  if (!data) {
    return [];
  }
  const font = { name: `${family} fallback`, data, weight: 400, style: 'normal' };
  if (chosenCode !== 'unknown') {
    font.lang = chosenCode;
  }
  return [font];
}

// ---------------------------------------------------------------------------
// Drawing and the route
// ---------------------------------------------------------------------------

// satori and resvg, loaded on the first drawing. Loading them here rather than
// at the top of the file means a library that fails to load is a drawing
// failure, which the route turns into the icon redirect.
async function drawingLibraries() {
  const [satoriModule, resvgModule] = await Promise.all([import('satori'), import('@resvg/resvg-js')]);
  return { satori: satoriModule.default, Resvg: resvgModule.Resvg };
}

// Draws one con's card. Gives { png, isComplete }: png is the PNG bytes, and
// isComplete is false when some letters had no font because a font fetch
// failed, so the card should not be cached.
export async function renderCard(facts) {
  const [libraries, fontData, assets] = await Promise.all([
    drawingLibraries(),
    readSiteFile('assets/fonts/ProximaNova-Regular.otf'),
    cardAssets(facts),
  ]);
  const drawing = { missingLetters: false };
  const svg = await libraries.satori(cardTree(facts, assets), {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    fonts: [{ name: FONT_FAMILY, data: fontData, weight: 400, style: 'normal' }],
    loadAdditionalAsset: (languageCode, segment) => loadAdditionalAsset(languageCode, segment, drawing),
  });
  const image = new libraries.Resvg(svg, { fitTo: { mode: 'original' } }).render();
  return { png: image.asPng(), isComplete: !drawing.missingLetters };
}

// Sends the visitor to the site icon, so a preview always has a picture.
function redirectToIcon(response, cacheControl) {
  response.statusCode = 302;
  response.setHeader('Location', `${siteUrl()}/GFC-main.png`);
  response.setHeader('Cache-Control', cacheControl);
  response.end();
}

// The card's own address for a con, relative to the site.
function cardPath(facts) {
  return `/api/og?id=${encodeURIComponent(facts.id)}&v=${facts.version}`;
}

// True when the request asks for exactly the con's current card (id and v,
// nothing else), so the CDN keeps one copy per version and no more.
function isCurrentCardRequest(request, facts) {
  const parameters = new URL(request.url, 'http://localhost').searchParams;
  const names = Array.from(parameters.keys()).sort();
  return names.join(',') === 'id,v' && parameters.get('v') === facts.version;
}

// Builds the /api/og route. findRow(id) gives the con's row or null, and
// throws when the data cannot be read; render(facts) gives { png, isComplete }
// as renderCard does. An unknown con, a failed read or a failed drawing
// redirects to the site icon; an old or missing version redirects to the
// current one. A card drawn with letters missing is sent with no-store.
export function createCardHandler({ findRow = loadShareRow, render = renderCard } = {}) {
  return async function cardHandler(request, response) {
    if (guard(request, response, ['GET', 'HEAD'])) {
      return;
    }
    const id = query(request, 'id');
    if (!isConId(id)) {
      redirectToIcon(response, MISSING_CACHE);
      return;
    }
    let row = null;
    try {
      row = await findRow(id);
    } catch (cause) {
      console.error('[furst] card: con not readable:', cause.code);
      redirectToIcon(response, 'no-store');
      return;
    }
    if (!row) {
      redirectToIcon(response, MISSING_CACHE);
      return;
    }
    const facts = shareFacts(row);
    if (!isCurrentCardRequest(request, facts)) {
      response.statusCode = 302;
      response.setHeader('Location', cardPath(facts));
      response.setHeader('Cache-Control', MOVED_CACHE);
      response.end();
      return;
    }
    let drawn;
    try {
      drawn = await render(facts);
    } catch (cause) {
      console.error('[furst] card: not drawn:', cause.message);
      redirectToIcon(response, 'no-store');
      return;
    }
    const png = drawn.png;
    let cacheControl = CARD_CACHE;
    if (!drawn.isComplete) {
      cacheControl = INCOMPLETE_CARD_CACHE;
    }
    response.statusCode = 200;
    response.setHeader('Content-Type', 'image/png');
    response.setHeader('Cache-Control', cacheControl);
    response.setHeader('Content-Length', String(png.length));
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    response.end(png);
  };
}
