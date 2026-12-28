// Taiwan's asterisk: wherever the site or the server names Taiwan it is
// "Taiwan*" ("台湾*" and so on), for the reason given on the About page
// (/about#taiwan). Only Taiwan gets it, it never goes into codes or search
// text, and the sheet's own "Taiwan**" marks are not shown.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  countryName, plainCountryName, hasCountryAsterisk, cleanRegion, placeParts, whereText, ASTERISK_NOTE_URL,
} from '../js/format.js';
import { buildSources, rankSuggestions } from '../js/suggest.js';
import {
  hasCountryAsterisk as serverHasAsterisk, withCountryAsterisk, placeName, plainCountryName as serverPlainName, shownCountryName,
} from '../api/_lib/countries.js';
import { conPlace, shareFacts } from '../api/_lib/share.js';
import { digestHouse, digestLocale } from '../api/_lib/messages.js';
import { buildCalendar } from '../api/calendar.js';
import { tServer } from '../api/_lib/i18n-server.js';

const translate = (locale, key, parameters = {}) => tServer(locale, key, parameters);
const TAIWAN_CON = { id: '2026-tw00000000', year: 2026, name: 'Infurnity', region: 'Taiwan**', country: 'tw', status: 'Incoming', start: '2026-12-11', end: '2026-12-13' };
const TAIWAN_ROW = { id: '2026-tw00000000', year: 2026, name: 'Infurnity', region: 'Taiwan**', country: 'tw', status: 'Incoming', start_date: '2026-12-11', end_date: '2026-12-13', date_text: null };

test('browser: only Taiwan\'s shown name has the asterisk, in every language', () => {
  for (const locale of ['en', 'zh', 'ms', 'ta', 'tl', 'id']) {
    const plain = plainCountryName('tw', locale);
    assert.ok(plain.length > 0);
    assert.equal(plain.endsWith('*'), false);
    assert.equal(countryName('tw', locale), `${plain}*`);
    assert.equal(countryName('TW', locale), `${plain}*`);
    assert.equal(countryName('sg', locale), plainCountryName('sg', locale));
    assert.equal(countryName('cn', locale).includes('*'), false);
  }
  assert.equal(countryName('tw', 'en'), 'Taiwan*');
  assert.equal(countryName('tw', 'zh'), '台湾*');
  assert.equal(countryName('', 'en'), '');
  assert.equal(hasCountryAsterisk('tw'), true);
  assert.equal(hasCountryAsterisk('hk'), false);
  assert.equal(hasCountryAsterisk(null), false);
  assert.equal(ASTERISK_NOTE_URL, '/about#taiwan');
});

test('browser: the where line drops the sheet\'s marks and ends in one asterisk', () => {
  assert.equal(cleanRegion('Taiwan**'), 'Taiwan');
  assert.deepEqual(placeParts(TAIWAN_CON, 'en'), { names: ['Taiwan'], asterisk: true });
  assert.equal(whereText(TAIWAN_CON, 'en'), 'Taiwan*');
  assert.equal(whereText(TAIWAN_CON, 'zh'), 'Taiwan \u00b7 台湾*');
  assert.equal(whereText({ ...TAIWAN_CON, region: 'Taipei' }, 'en'), 'Taipei \u00b7 Taiwan*');
  assert.equal(whereText({ ...TAIWAN_CON, region: '' }, 'en'), 'Taiwan*');
  assert.equal(whereText({ region: 'USA', country: 'us' }, 'en'), 'USA \u00b7 United States');
  assert.equal(whereText({ region: 'Malaysia', country: 'my' }, 'en'), 'Malaysia');
  assert.equal(whereText({ region: 'Online', country: null }, 'en'), 'Online');
  assert.deepEqual(placeParts({ region: 'Online', country: null }, 'en'), { names: ['Online'], asterisk: false });
});

test('browser: search suggestions still find Taiwan by "taiwan" and "台湾", shown with the asterisk', () => {
  const malaysiaCon = { ...TAIWAN_CON, id: '2026-my00000000', name: 'Furs Upon Malaysia', region: 'Malaysia', country: 'my' };
  const cons = [TAIWAN_CON, malaysiaCon];
  for (const [locale, query] of [['en', 'taiwan'], ['zh', '台湾'], ['zh', 'taiwan'], ['en', 'taiw']]) {
    const sources = buildSources({ locale, cons, countryPool: cons, regionPool: cons, isUpcoming: () => true });
    const taiwan = sources.countries.find((country) => country.code === 'tw');
    assert.equal(taiwan.label, countryName('tw', locale));
    // One name per spelling: the sheet's "Taiwan" is not a second copy of "Taiwan*".
    assert.equal(taiwan.names.filter((name) => cleanRegion(name.text) === 'Taiwan').length, 1);
    const result = rankSuggestions(query, sources);
    const countryItems = result.groups.flatMap((group) => group.items).filter((item) => item.kind === 'country');
    assert.ok(countryItems.length > 0, `no country for ${query} in ${locale}`);
    assert.equal(countryItems[0].code, 'tw');
    assert.ok(countryItems[0].label.endsWith('*'));
    // The extra name shown beside a Chinese label keeps the asterisk too.
    if (countryItems[0].extra) {
      assert.ok(countryItems[0].extra.endsWith('*'));
    }
  }
});

test('server: the same asterisk, on names only', () => {
  assert.equal(serverHasAsterisk('TW'), true);
  assert.equal(serverHasAsterisk('sg'), false);
  assert.equal(withCountryAsterisk('Taiwan', 'tw'), 'Taiwan*');
  assert.equal(withCountryAsterisk('Taiwan*', 'tw'), 'Taiwan*');
  assert.equal(withCountryAsterisk('Singapore', 'sg'), 'Singapore');
  assert.equal(withCountryAsterisk('', 'tw'), '');
  assert.equal(serverPlainName('tw', 'en-SG'), 'Taiwan');
  assert.equal(shownCountryName('tw', 'zh-SG'), '台湾*');
  assert.equal(shownCountryName('xx-not', 'en-SG'), '');
  assert.equal(placeName('Taiwan**', 'tw', 'Taiwan'), 'Taiwan*');
  assert.equal(placeName('', 'tw', 'Taiwan'), 'Taiwan*');
  assert.equal(placeName('USA', 'us', 'United States'), 'USA');
  assert.equal(placeName('Online', null, ''), 'Online');
});

test('server: share page description and card place say "Taiwan*"', () => {
  const place = conPlace(TAIWAN_ROW);
  assert.deepEqual(place, { kind: 'country', label: 'Taiwan*', countryCode: 'tw' });
  const facts = shareFacts(TAIWAN_ROW);
  assert.match(facts.description, / in Taiwan\*\./);
  assert.equal(facts.heading.includes('*'), false);
  assert.equal(conPlace({ ...TAIWAN_ROW, region: 'Singapore', country: 'sg' }).label, 'Singapore');
});

test('server: Telegram digests and the calendar feed say "Taiwan*" once, escaped in markdown', () => {
  const house = digestHouse([TAIWAN_ROW]);
  assert.match(house.fallback, /\nTaiwan\* \/ 台湾\*\n/);
  assert.match(house.markdown, /<br>Taiwan\\\* \/ 台湾\\\*\n/);
  assert.equal(house.fallback.includes('Taiwan**'), false);
  const chinese = digestLocale([TAIWAN_ROW], { locale: 'zh', translate });
  assert.match(chinese.fallback, /\n台湾\*\n/);
  const calendar = buildCalendar([TAIWAN_CON], new Date('2026-12-01T00:00:00Z'));
  assert.ok(calendar.includes('LOCATION:Taiwan*\r\n'));
  const usa = buildCalendar([{ ...TAIWAN_CON, region: 'USA', country: 'us' }], new Date('2026-12-01T00:00:00Z'));
  assert.ok(usa.includes('LOCATION:USA\r\n'));
});

// The text of a file in the site folder.
function siteText(relativePath) {
  return readFileSync(fileURLToPath(new URL(`../${relativePath}`, import.meta.url)), 'utf8');
}

// The advisory itself keeps GFTV's own wording, which explains the asterisk
// rather than using it; the photo captions name Taiwan as a place, so they get it.
test('site text: photo captions give Taiwan its asterisk; the advisory keeps GFTV\'s wording', () => {
  const taiwanNames = { en: 'Taiwan', zh: '台湾', ms: 'Taiwan', ta: 'தைவான்', tl: 'Taiwan', id: 'Taiwan' };
  for (const [locale, taiwanName] of Object.entries(taiwanNames)) {
    const strings = JSON.parse(siteText(`assets/i18n/${locale}.json`));
    const captionKeys = Object.keys(strings).filter((key) => /^photos\..+\.caption$/.test(key));
    for (const key of captionKeys) {
      if (strings[key].includes(taiwanName)) {
        assert.ok(strings[key].endsWith(`${taiwanName}*`), `${locale} ${key}: ${strings[key]}`);
      }
    }
    assert.equal(strings['about.taiwan-heading'].includes('*'), false, `${locale} about.taiwan-heading`);
    assert.equal(strings['about.taiwan-1'].includes('{asterisk}'), false, `${locale} about.taiwan-1`);
  }
  const home = siteText('index.html');
  assert.equal(/data-i18n="photos\.[^"]+\.caption">[^<]*Taiwan</.test(home), false, 'index.html fallback captions');
  const about = siteText('about.html');
  assert.match(about, /data-i18n="about\.taiwan-heading">Advisory on labelling of Taiwan in FURST</);
  assert.match(about, /<p data-i18n="about\.taiwan-1">Taiwan's status is disputed\./);
});
