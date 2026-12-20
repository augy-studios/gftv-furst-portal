// Composes every notification FURST sends: web push payloads
// { title, body, url, tag } and Telegram messages { markdown, fallback }.
// Pure: no network, no KV, no locale files. Callers pass the translator as
// opts.t, which is tServer(locale, key, params) from ./i18n-server.js in
// production and a stub in tests.
//
// The Monday Telegram digest is the owner's house format, character for
// character (see CONTRACT.md). It is the one place with emoji and the double dash
// separator, on purpose.

export const SITE = 'https://furst.globalfurry.tv';
export const DEFAULT_PROMO_URL = 'https://gftv.asia/furst';

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BCP47 = { en: 'en-GB', zh: 'zh-CN', ms: 'ms-MY', ta: 'ta-SG', tl: 'fil-PH', id: 'id-ID' };
const SEPARATOR = '\u2014\u2014';

// ---------------------------------------------------------------------------
// Small pure helpers, shared with notify.js and the webhook.
// ---------------------------------------------------------------------------

export function plusDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function day(value) {
  if (!value) {
    return null;
  }
  return String(value).slice(0, 10);
}

// Cancelled and Closed cons are never announced.
export function isLive(con) {
  const status = String(con.status || '').trim().toLowerCase();
  return status !== 'cancelled' && status !== 'closed';
}

function statusSlugOf(status) {
  const slug = String(status || '').trim().toLowerCase().replace(/\s+/g, '-');
  const known = ['to-hold', 'completed', 'cancelled', 'deferred', 'closed', 'incoming', 'ongoing'];
  return known.includes(slug) ? slug : 'other';
}

function sortByStart(a, b) {
  const sa = day(a.start_date) || '9999-99-99';
  const sb = day(b.start_date) || '9999-99-99';
  if (sa !== sb) {
    return sa < sb ? -1 : 1;
  }
  return String(a.name).localeCompare(String(b.name));
}

// Cons ongoing today or starting today..today+6 (Monday..Sunday when called on
// a Monday), not Cancelled/Closed, by start date then name. `regions` limits
// by country (empty = everywhere).
export function weekendCons(rows, today, regions = []) {
  const last = plusDays(today, 6);
  const picked = [];
  for (const con of rows) {
    const start = day(con.start_date);
    if (!start || !isLive(con)) {
      continue;
    }
    const end = day(con.end_date) || start;
    if (start > last || end < today) {
      continue;
    }
    if (regions.length > 0 && !regions.includes(String(con.country || '').toLowerCase())) {
      continue;
    }
    picked.push(con);
  }
  return picked.sort(sortByStart);
}

// Followed cons that start in exactly 7 days, or today. { week, today }.
export function reminderCons(rows, follows, today) {
  const wanted = new Set(follows);
  const inWeek = plusDays(today, 7);
  const result = { week: [], today: [] };
  for (const con of rows) {
    if (!wanted.has(con.id) || !isLive(con)) {
      continue;
    }
    const start = day(con.start_date);
    if (start === inWeek) {
      result.week.push(con);
    } else if (start === today) {
      result.today.push(con);
    }
  }
  return result;
}

// Every composer that needs words takes opts.t; forgetting it is a bug.
function defaultT() {
  throw new Error('messages.js: pass { t: tServer } from i18n-server.js');
}

function countryName(code, locale) {
  if (!code) {
    return '';
  }
  try {
    return new Intl.DisplayNames([BCP47[locale] || 'en'], { type: 'region' }).of(String(code).toUpperCase()) || '';
  } catch {
    return '';
  }
}

// Escape sheet text for Rich Markdown (the spec's set, plus "<").
function esc(text) {
  return String(text).replace(/([\\*_~`|[\]#>=<])/g, '\\$1');
}

// "11 Dec 2026" or "11 to 13 Dec 2026" in the locale, or the sheet's own
// date text, or the translated "to be announced".
export function formatDates(start, end, dateText, locale, t = defaultT) {
  const s = day(start);
  if (!s) {
    return dateText || t(locale, 'date.tba');
  }
  const e = day(end) || s;
  const options = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
  const format = new Intl.DateTimeFormat(BCP47[locale] || 'en-GB', options);
  const a = new Date(`${s}T00:00:00Z`);
  const b = new Date(`${e}T00:00:00Z`);
  if (s === e) {
    return format.format(a);
  }
  return format.formatRange(a, b);
}

// ---------------------------------------------------------------------------
// The Monday Telegram digest.
// ---------------------------------------------------------------------------

function promoLine(promoUrl) {
  return `\u{1F6DC} ${promoUrl} \u{1F6DC}`;
}

// "11 Dec / 12 月 11 日"
function biDateLine(con) {
  const [, m, d] = day(con.start_date).split('-').map(Number);
  return `${d} ${EN_MONTHS[m - 1]} / ${m} 月 ${d} 日`;
}

// "Brazil / 巴西"; the region alone when there is no country code.
function biRegionLine(con) {
  const region = String(con.region || '').trim();
  const zh = countryName(con.country, 'zh');
  if (!zh) {
    return region;
  }
  const en = region || countryName(con.country, 'en');
  return `${en} / ${zh}`;
}

function assemble(headingLines, blocks, ctaLines, promoUrl, escape) {
  const body = blocks.map((lines) => lines.map(escape).join('\n'));
  const head = headingLines.join('\n');
  return `${head}\n\n${SEPARATOR}\n\n${body.join(`\n\n${SEPARATOR}\n\n`)}\n\n${SEPARATOR}\n\n${ctaLines.join('\n')}\n\n${promoLine(promoUrl)}`;
}

function stripHeadings(markdown) {
  return markdown.replace(/^## /m, '').replace(/^# /m, '');
}

// The house format, always bilingual EN / 华文. cons are DB rows with a start date.
export function digestHouse(cons, { promoUrl = DEFAULT_PROMO_URL } = {}) {
  const blocks = cons.map((con) => [biDateLine(con), String(con.name), biRegionLine(con)].filter(Boolean));
  const cta = ['Wanna see furcon statuses globally?', '想查询全球兽展资讯？'];
  const heading = ['# Furcons this weekend', '## 本周末的兽展'];
  // The markdown escapes sheet text; the plain fallback must not.
  const markdown = assemble(heading, blocks, cta, promoUrl, esc);
  const plain = assemble(heading, blocks, cta, promoUrl, (s) => s);
  return { markdown, fallback: stripHeadings(plain) };
}

// The same layout in one locale only.
export function digestLocale(cons, { locale = 'en', promoUrl = DEFAULT_PROMO_URL, t = defaultT } = {}) {
  const format = new Intl.DateTimeFormat(BCP47[locale] || 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const blocks = cons.map((con) => {
    const date = format.format(new Date(`${day(con.start_date)}T00:00:00Z`));
    const name = countryName(con.country, locale);
    const region = name || String(con.region || '').trim();
    return [date, String(con.name), region].filter(Boolean);
  });
  const heading = [`# ${t(locale, 'digest.tg.title')}`];
  const cta = [t(locale, 'digest.tg.cta')];
  const markdown = assemble(heading, blocks, cta, promoUrl, esc);
  const plain = assemble(heading, blocks, cta, promoUrl, (s) => s);
  return { markdown, fallback: stripHeadings(plain) };
}

// Picks the right one for a recipient's choice (prefs.digestBilingual).
export function digestTelegram(cons, { bilingual = true, locale = 'en', promoUrl = DEFAULT_PROMO_URL, t = defaultT } = {}) {
  if (bilingual) {
    return digestHouse(cons, { promoUrl });
  }
  return digestLocale(cons, { locale, promoUrl, t });
}

// ---------------------------------------------------------------------------
// Notices: one small structure that becomes a web push or a Telegram message.
// ---------------------------------------------------------------------------

function notice(title, lines, url, tag) {
  return { title, lines, url, tag };
}

export function toPush(n) {
  return { title: n.title, body: n.lines.join(' '), url: n.url, tag: n.tag };
}

export function toTelegram(n) {
  const markdown = `**${esc(n.title)}**\n\n${n.lines.map(esc).join('\n\n')}\n\n${n.url}`;
  const fallback = `${n.title}\n\n${n.lines.join('\n\n')}\n\n${n.url}`;
  return { markdown, fallback };
}

export function digestNotice(cons, { locale = 'en', t = defaultT, site = SITE } = {}) {
  const key = cons.length === 1 ? 'push.digest.body_one' : 'push.digest.body_other';
  return notice(t(locale, 'push.digest.title'), [t(locale, key, { count: cons.length })], `${site}/#week`, 'digest');
}

// changes: this con's status/dates changes, [{kind, conId, name, year, after}].
export function changeNotice(changes, { locale = 'en', t = defaultT, site = SITE } = {}) {
  const first = changes[0];
  const lines = [];
  for (const change of changes) {
    if (change.kind === 'status') {
      const status = t(locale, `status.${statusSlugOf(change.after && change.after.status)}`);
      lines.push(t(locale, 'push.change.status', { name: change.name, year: change.year, status }));
    } else if (change.kind === 'dates') {
      const a = change.after || {};
      lines.push(t(locale, 'push.change.dates', { name: change.name, year: change.year, dates: formatDates(a.start, a.end, a.dateText, locale, t) }));
    }
  }
  return notice(t(locale, 'push.change.title'), lines, `${site}/con/${first.conId}`, `change-${first.conId}`);
}

// when: 'week' (starts in 7 days) or 'today'.
export function reminderNotice(con, when, { locale = 'en', t = defaultT, site = SITE } = {}) {
  const dates = formatDates(con.start_date, con.end_date, con.date_text, locale, t);
  const key = when === 'today' ? 'push.reminder.today' : 'push.reminder.week';
  return notice(t(locale, 'push.reminder.title'), [t(locale, key, { name: con.name, year: con.year, dates })], `${site}/con/${con.id}`, `reminder-${con.id}-${when}`);
}

// changes: the kind "new" changes for this recipient. Max 10 names, then "+N more".
export function newNotice(changes, { locale = 'en', t = defaultT, site = SITE, today = '' } = {}) {
  const names = changes.slice(0, 10).map((change) => change.name);
  let list = names.join(', ');
  if (changes.length > 10) {
    list = `${list}, ${t(locale, 'push.new.more', { count: changes.length - 10 })}`;
  }
  const key = changes.length === 1 ? 'push.new.body_one' : 'push.new.body_other';
  const url = changes.length === 1 ? `${site}/con/${changes[0].conId}` : `${site}/#updates`;
  return notice(t(locale, 'push.new.title'), [t(locale, key, { count: changes.length, names: list })], url, `new-${today}`);
}

export function testNotice({ locale = 'en', t = defaultT, site = SITE } = {}) {
  return notice(t(locale, 'push.test.title'), [t(locale, 'push.test.body')], site, 'test');
}

// The channel's daily changes summary, always bilingual (EN then 华文).
// changes: status/dates/new changes of the day.
export function channelChangesTelegram(changes, { t = defaultT, site = SITE, max = 20 } = {}) {
  const part = (locale) => {
    const lines = changes.slice(0, max).map((change) => {
      const a = change.after || {};
      if (change.kind === 'new') {
        return t(locale, 'digest.channel.new', { name: change.name, year: change.year, dates: formatDates(a.start, a.end, a.dateText, locale, t) });
      }
      if (change.kind === 'status') {
        return t(locale, 'digest.channel.status', { name: change.name, year: change.year, status: t(locale, `status.${statusSlugOf(a.status)}`) });
      }
      return t(locale, 'digest.channel.dates', { name: change.name, year: change.year, dates: formatDates(a.start, a.end, a.dateText, locale, t) });
    });
    if (changes.length > max) {
      lines.push(t(locale, 'push.new.more', { count: changes.length - max }));
    }
    return { title: t(locale, 'digest.channel.title'), lines };
  };
  const en = part('en');
  const zh = part('zh');
  const markdown = `**${esc(en.title)}**\n\n${en.lines.map(esc).join('\n')}\n\n**${esc(zh.title)}**\n\n${zh.lines.map(esc).join('\n')}\n\n${site}`;
  const fallback = `${en.title}\n\n${en.lines.join('\n')}\n\n${zh.title}\n\n${zh.lines.join('\n')}\n\n${site}`;
  return { markdown, fallback };
}
