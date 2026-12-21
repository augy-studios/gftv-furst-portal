// Tests for the search suggestion ranking in js/suggest.js: accent folding and
// the bold ranges, Chinese matching, prefix ordering, the group limits, the
// sources built from con data, and furcon ordering. No DOM is needed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normaliseQuery, isLongEnough, foldWithMap, findMatch, cleanRegion, buildSources, rankSuggestions,
  compareConTimes, MATCH_TIERS, SUGGESTION_LIMITS,
} from '../js/suggest.js';

// A con with the fields the suggestions use.
function con(id, name, country, region, year, start) {
  return { id, name, country, region, year, start };
}

const CONS = [
  con('2027-mal0000001', 'Malaysia Furry Fest', 'my', 'Malaysia', 2027, '2027-03-01'),
  con('2026-mal0000002', 'Malaysia Furry Fest', 'my', 'Malaysia', 2026, '2026-03-01'),
  con('2027-som0000003', 'Somali Paws', 'so', 'Somalia', 2027, '2027-05-01'),
  con('2027-cn00000004', 'Furstival 绒萌阵', 'cn', 'China', 2027, '2027-04-01'),
  con('2027-cz00000005', 'Czech Fur Days', 'cz', 'Czech Republic', 2027, '2027-06-01'),
  con('2027-onl0000006', 'Online Howl', null, 'Online', 2027, '2027-02-01'),
  con('2026-anth000007', 'Anthrocon', 'us', 'United States', 2026, '2026-07-02'),
  con('2027-anth000008', 'Anthrocon', 'us', 'United States', 2027, '2027-07-01'),
  con('2025-anth000009', 'Anthrocon', 'us', 'United States', 2025, '2025-07-03'),
  con('2027-anne000010', 'Anthro New England', 'us', 'United States', 2027, null),
  con('2027-mex0000011', 'Mexifur Malinche', 'mx', 'Mexico', 2027, '2027-01-20'),
];

// Upcoming means on or after 2026-12-21, the day the tests pretend it is.
function isUpcoming(item) {
  if (item.start) {
    return item.start >= '2026-12-21';
  }
  return item.year >= 2026;
}

// Sources for a locale, with every con in every pool.
function sourcesFor(locale, cons = CONS) {
  return buildSources({ locale, cons, countryPool: cons, regionPool: cons, isUpcoming });
}

// The kinds and labels of a result, for compact comparisons.
function summary(result) {
  return result.groups.map((group) => `${group.kind}: ${group.items.map((item) => item.label).join(', ')}`);
}

test('normaliseQuery folds accents and case and squeezes spaces', () => {
  assert.equal(normaliseQuery('  Pokémon   CON '), 'pokemon con');
  assert.equal(normaliseQuery('ÉTÉ'), 'ete');
});

test('Latin queries need two characters, Chinese, Japanese and Korean need one', () => {
  assert.equal(isLongEnough('m'), false);
  assert.equal(isLongEnough(' m '), false);
  assert.equal(isLongEnough('ma'), true);
  assert.equal(isLongEnough('马'), true);
  assert.equal(isLongEnough('カ'), true);
  assert.equal(isLongEnough('한'), true);
  assert.equal(isLongEnough(''), false);
});

test('foldWithMap keeps the original offsets of every folded character', () => {
  const map = foldWithMap('Café x');
  assert.equal(map.folded, 'cafe x');
  assert.deepEqual(map.starts, [0, 1, 2, 3, 4, 5]);
  const decomposed = foldWithMap('Cafe\u0301 x');
  assert.equal(decomposed.folded, 'cafe x');
  assert.equal(decomposed.starts[4], 5);
});

test('findMatch ranks start, word start, inside and all words, with bold ranges', () => {
  assert.deepEqual(findMatch('Malaysia', 'mal'), { tier: MATCH_TIERS.start, ranges: [{ start: 0, end: 3 }] });
  assert.deepEqual(findMatch('Mexifur Malinche', 'mal'), { tier: MATCH_TIERS.wordStart, ranges: [{ start: 8, end: 11 }] });
  assert.deepEqual(findMatch('Somalia', 'mal'), { tier: MATCH_TIERS.inside, ranges: [{ start: 2, end: 5 }] });
  assert.deepEqual(findMatch('Anthro New England', 'anthro england'), {
    tier: MATCH_TIERS.allWords,
    ranges: [{ start: 0, end: 6 }, { start: 11, end: 18 }],
  });
  assert.equal(findMatch('Anthrocon', 'anthro england'), null);
  assert.equal(findMatch('Malaysia', 'xyz'), null);
});

test('findMatch ignores accents both ways and keeps an accent with its letter', () => {
  assert.deepEqual(findMatch('Pokémon Fest', 'pokem'), { tier: MATCH_TIERS.start, ranges: [{ start: 0, end: 5 }] });
  assert.deepEqual(findMatch('Pokemon Fest', normaliseQuery('Poké')), { tier: MATCH_TIERS.start, ranges: [{ start: 0, end: 4 }] });
  // In a decomposed text the accent after the last matched letter is kept in bold.
  assert.deepEqual(findMatch('Cafe\u0301 Con', 'cafe'), { tier: MATCH_TIERS.start, ranges: [{ start: 0, end: 5 }] });
});

test('findMatch finds Chinese anywhere in a name', () => {
  assert.deepEqual(findMatch('Furstival 绒萌阵', '绒萌'), { tier: MATCH_TIERS.wordStart, ranges: [{ start: 10, end: 12 }] });
  assert.deepEqual(findMatch('马来西亚', '来西'), { tier: MATCH_TIERS.inside, ranges: [{ start: 1, end: 3 }] });
});

test('cleanRegion drops the marks the sheet adds', () => {
  assert.equal(cleanRegion('Taiwan**'), 'Taiwan');
  assert.equal(cleanRegion(' Online '), 'Online');
  assert.equal(cleanRegion(null), '');
});

test('buildSources lists countries with cons, their names, and regions without a country', () => {
  const sources = sourcesFor('en');
  const czechia = sources.countries.find((country) => country.code === 'cz');
  assert.equal(czechia.label, 'Czechia');
  assert.deepEqual(czechia.names.map((name) => name.text), ['Czechia', 'Czech Republic']);
  assert.equal(sources.countries.find((country) => country.code === 'my').count, 2);
  assert.deepEqual(sources.regions, [{ label: 'Online', count: 1 }]);
  // A country with no cons in its pool is not offered.
  const narrow = buildSources({ locale: 'en', cons: CONS, countryPool: CONS.slice(0, 1), regionPool: [], isUpcoming });
  assert.deepEqual(narrow.countries.map((country) => country.code), ['my']);
  assert.deepEqual(narrow.regions, []);
});

test('buildSources puts the furcons in time order, each with its series key', () => {
  const sources = sourcesFor('en');
  const inOrder = [...sources.cons].sort(compareConTimes);
  assert.deepEqual(sources.cons.map((item) => item.id), inOrder.map((item) => item.id));
  assert.equal(sources.cons[0].id, '2027-mex0000011', 'the soonest upcoming con comes first');
  assert.equal(sources.cons.find((item) => item.id === '2027-cn00000004').series, 'furstival 绒萌阵');
});

test('typing "mal" suggests Malaysia first, prefix matches before inside matches', () => {
  const result = rankSuggestions('mal', sourcesFor('en'));
  assert.deepEqual(summary(result), [
    'country: Malaysia, Somalia',
    'con: Malaysia Furry Fest, Mexifur Malinche, Somali Paws',
  ]);
  const malaysia = result.groups[0].items[0];
  assert.equal(malaysia.code, 'my');
  assert.equal(malaysia.count, 2);
  assert.deepEqual(malaysia.labelRanges, [{ start: 0, end: 3 }]);
  // Only the next year of Malaysia Furry Fest is offered.
  assert.equal(result.groups[1].items[0].id, '2027-mal0000001');
  assert.equal(result.groups[1].items[0].year, 2027);
});

test('Chinese names match Chinese typing, and English typing shows the English name beside', () => {
  const chinese = rankSuggestions('马来', sourcesFor('zh'));
  assert.equal(chinese.groups[0].kind, 'country');
  assert.equal(chinese.groups[0].items[0].label, '马来西亚');
  assert.equal(chinese.groups[0].items[0].extra, '');
  const english = rankSuggestions('malay', sourcesFor('zh'));
  const item = english.groups[0].items[0];
  assert.equal(item.label, '马来西亚');
  assert.equal(item.extra, 'Malaysia');
  assert.deepEqual(item.labelRanges, []);
  assert.deepEqual(item.extraRanges, [{ start: 0, end: 5 }]);
});

test('a region name from the sheet finds its country, and the full code does too', () => {
  const result = rankSuggestions('czech rep', sourcesFor('en'));
  assert.equal(result.groups[0].items[0].label, 'Czechia');
  assert.equal(result.groups[0].items[0].extra, 'Czech Republic');
  const code = rankSuggestions('us', sourcesFor('en'));
  assert.equal(code.groups[0].items[0].code, 'us');
});

test('regions without a country are offered in their own group', () => {
  const result = rankSuggestions('onl', sourcesFor('en'));
  assert.deepEqual(summary(result), ['region: Online', 'con: Online Howl']);
  assert.equal(result.groups[0].items[0].count, 1);
});

test('furcons: one year each, upcoming first, then the most recent', () => {
  const result = rankSuggestions('anthro', sourcesFor('en'));
  const conGroup = result.groups.find((group) => group.kind === 'con');
  assert.deepEqual(conGroup.items.map((item) => item.id), ['2027-anth000008', '2027-anne000010']);
  const pastOnly = sourcesFor('en', CONS.filter((item) => item.year < 2027));
  const pastResult = rankSuggestions('anthrocon', pastOnly);
  assert.equal(pastResult.groups[0].items[0].id, '2026-anth000007');
});

test('compareConTimes puts upcoming before past and orders each side', () => {
  const soon = { name: 'A', upcoming: true, start: '2027-01-01', year: 2027 };
  const later = { name: 'B', upcoming: true, start: '2027-05-01', year: 2027 };
  const undated = { name: 'C', upcoming: true, start: null, year: 2027 };
  const recent = { name: 'D', upcoming: false, start: '2026-06-01', year: 2026 };
  const older = { name: 'E', upcoming: false, start: '2025-06-01', year: 2025 };
  const sorted = [older, undated, recent, later, soon].sort(compareConTimes);
  assert.deepEqual(sorted.map((item) => item.name), ['A', 'B', 'C', 'D', 'E']);
});

test('limits: at most eight, countries and regions capped, spare room goes back', () => {
  const many = [];
  for (let number = 0; number < 12; number += 1) {
    many.push(con(`2027-many${String(number).padStart(6, '0')}`, `Malibu Meet ${String.fromCharCode(65 + number)}x`, 'us', 'United States', 2027, '2027-03-01'));
  }
  const sources = sourcesFor('en', [...CONS, ...many]);
  const result = rankSuggestions('ma', sources);
  assert.equal(result.total, SUGGESTION_LIMITS.total);
  const countries = result.groups.find((group) => group.kind === 'country');
  assert.ok(countries.items.length <= SUGGESTION_LIMITS.countries);
  // With few furcons matching, countries take the spare places.
  const tenCountries = ['Mali', 'Malta', 'Malawi', 'Madagascar', 'Maldives', 'Mauritius', 'Mayotte', 'Macau', 'Martinique', 'Morocco']
    .map((name, index) => ({ code: `m${index}`, label: name, names: [{ text: name, shown: true }], count: 1 }));
  const spare = rankSuggestions('ma', { locale: 'en', countries: tenCountries, regions: [], cons: [] });
  assert.equal(spare.total, SUGGESTION_LIMITS.total);
  assert.equal(spare.groups[0].items.length, SUGGESTION_LIMITS.total);
  assert.equal(spare.groups[0].items[0].label, 'Macau');
  assert.equal(rankSuggestions('m', { locale: 'en', countries: tenCountries, regions: [], cons: [] }).total, 0, 'one Latin letter is too short');
});

test('a query that matches nothing gives no groups', () => {
  assert.deepEqual(rankSuggestions('zzzz', sourcesFor('en')), { groups: [], total: 0 });
});

test('acronyms: the first letters of the words find a furcon', async () => {
  const { findMatch, nameAcronyms, acronymQuery, MATCH_TIERS } = await import('../js/suggest.js');
  // The whole acronym, with words written together split at their capitals.
  assert.deepEqual(findMatch('Midwest FurFest', 'mff'), {
    tier: MATCH_TIERS.acronym,
    ranges: [{ start: 0, end: 1 }, { start: 8, end: 9 }, { start: 11, end: 12 }],
  });
  assert.equal(findMatch('NordicFuzzCon', 'nfc').tier, MATCH_TIERS.acronym);
  assert.equal(findMatch('Furry Weekend Atlanta', 'fwa').tier, MATCH_TIERS.acronym);
  // The start of an acronym is the weakest match.
  assert.equal(findMatch('Midwest FurFest', 'mf').tier, MATCH_TIERS.acronymStart);
  // Small words may be left out, and dots or spaces in the query do not matter.
  assert.equal(findMatch('Once Upon A Fur Con', 'oufc').tier, MATCH_TIERS.acronym);
  assert.equal(findMatch('Once Upon A Fur Con', 'ouafc').tier, MATCH_TIERS.acronym);
  assert.equal(findMatch('Furs Upon Malaysia', 'f.u.m.').tier, MATCH_TIERS.acronym);
  // Text that is in the name itself still wins over an acronym.
  assert.equal(findMatch('Malaysia', 'mal').tier, MATCH_TIERS.start);
  // Years and other numbers are not part of an acronym, and neither are
  // names in other scripts.
  assert.deepEqual(nameAcronyms('Furry Fiesta 2027').map((variant) => variant.letters), ['ff']);
  assert.deepEqual(nameAcronyms('栖兽亭'), []);
  // One letter, or a query with other characters, is never an acronym search.
  assert.equal(acronymQuery('m'), '');
  assert.equal(acronymQuery('mf!'), '');
  assert.equal(findMatch('Midwest FurFest', 'xyz'), null);
});

test('acronyms: an exact acronym ranks above a match inside another name', async () => {
  const { rankSuggestions } = await import('../js/suggest.js');
  const sources = {
    locale: 'en',
    countries: [],
    regions: [],
    cons: [
      { id: '2027-aaaaaaaaaa', name: 'Comfyfest', series: 'comfyfest', year: 2027, country: 'us' },
      { id: '2027-bbbbbbbbbb', name: 'Midwest FurFest', series: 'midwest furfest', year: 2027, country: 'us' },
    ],
  };
  const result = rankSuggestions('mff', sources);
  assert.equal(result.groups[0].items[0].label, 'Midwest FurFest');
});
