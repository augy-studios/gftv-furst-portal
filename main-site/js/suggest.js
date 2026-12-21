// Search suggestions for the hero search box on the home page: a list that
// drops down under the box as the person types, in three groups (countries,
// regions and furcons). It follows the WAI-ARIA 1.2 combobox pattern: the
// input keeps keyboard focus and points at the highlighted option with
// aria-activedescendant, and a polite status line says how many suggestions
// there are.
//
// The first half of this file is plain functions with no DOM (folding, matching
// and ranking), which the tests in tests/suggest.test.js run under Node. The
// second half, initSearchSuggestions, draws the list and handles the keys.
//
// All data is already on the page, so suggestions work offline. Con names come
// from a Google Sheet that people edit, so every option is built with DOM nodes
// and text, never with markup strings that hold sheet text.

import { t as translate, onChange } from '../assets/i18n/i18n.js';
import { countryName, conSort, seriesKey, safeCountry } from './format.js';
import { icon, flag } from './icons.js';
import { createElement } from './ui.js';

// How many suggestions show at most, and how many of them each of the first
// two groups may take before the furcons get the rest. Slots the furcons do not
// use go back to countries, then regions.
export const SUGGESTION_LIMITS = { total: 8, countries: 3, regions: 2 };

// Match strength, best first: the text starts with the query, a word in it
// starts with the query, the query is somewhere inside it, or (for a query of
// several words) every word is somewhere inside it.
// How strongly a text matches, strongest first. An acronym is the first
// letters of the name's words: "mff" is exactly the acronym of Midwest FurFest,
// so it ranks with the word starts, while "mf" only begins that acronym and is
// the weakest match of all.
export const MATCH_TIERS = { start: 0, wordStart: 1, acronym: 2, inside: 3, allWords: 4, acronymStart: 5 };

// Scripts where one character is already a meaningful word or syllable, so a
// single typed character is enough to start suggesting. Latin and the other
// scripts wait for two.
const SHORT_QUERY_SCRIPTS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const COMBINING_MARKS = /\p{M}+/gu;
const COMBINING_MARK = /^\p{M}$/u;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
// Trailing marks the sheet adds to some region names, like the stars in "Taiwan**".
const REGION_DECORATION = /[^\p{L}\p{N})]+$/u;

// ---------------------------------------------------------------------------
// Folding and matching (no DOM)
// ---------------------------------------------------------------------------

// The query as it is compared: folded like format.js fold() (accents removed,
// lower case) and with runs of spaces made single.
export function normaliseQuery(query) {
  return foldWithMap(String(query)).folded.replace(/\s+/g, ' ').trim();
}

// The fewest characters a query needs before suggestions show: one when it has
// a Chinese, Japanese or Korean character, two otherwise.
export function minimumQueryLength(query) {
  if (SHORT_QUERY_SCRIPTS.test(query)) {
    return 1;
  }
  return 2;
}

// True when the query is long enough to suggest anything for.
export function isLongEnough(query) {
  const normalised = normaliseQuery(query);
  return [...normalised].length >= minimumQueryLength(normalised);
}

const foldCache = new Map();
const FOLD_CACHE_LIMIT = 5000;

// Folds a text one character at a time (accents removed, lower case) and keeps,
// for every character of the folded text, where its source character starts
// and ends in the original. That map is what lets a match found in the folded
// text be shown in bold in the original text.
export function foldWithMap(text) {
  const original = String(text);
  if (foldCache.has(original)) {
    return foldCache.get(original);
  }
  let folded = '';
  const starts = [];
  const ends = [];
  let offset = 0;
  for (const character of original) {
    const foldedCharacter = character.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase();
    for (const piece of foldedCharacter) {
      folded += piece;
      for (let unit = 0; unit < piece.length; unit += 1) {
        starts.push(offset);
        ends.push(offset + character.length);
      }
    }
    offset += character.length;
  }
  const result = { folded, starts, ends };
  if (foldCache.size >= FOLD_CACHE_LIMIT) {
    foldCache.clear();
  }
  foldCache.set(original, result);
  return result;
}

// True when the folded text has a word starting at this position.
function isWordStart(folded, position) {
  if (position === 0) {
    return true;
  }
  return !WORD_CHARACTER.test(folded[position - 1]);
}

// Where a folded piece of the query sits in the original text, as a range of
// the original's offsets. Combining marks right after the range (in a text
// that was already decomposed) are taken in, so a letter is never cut off
// from its accent.
function originalRange(map, original, foldedStart, foldedLength) {
  const start = map.starts[foldedStart];
  let end = map.ends[foldedStart + foldedLength - 1];
  while (end < original.length && COMBINING_MARK.test(original[end])) {
    end += 1;
  }
  return { start, end };
}

// The best place for the folded query in the folded text: the very start,
// else the start of a word, else anywhere. Returns the position and its tier,
// or null when the query is not in the text.
function bestPosition(folded, foldedQuery) {
  let position = folded.indexOf(foldedQuery);
  if (position === -1) {
    return null;
  }
  if (position === 0) {
    return { position, tier: MATCH_TIERS.start };
  }
  const firstPosition = position;
  while (position !== -1) {
    if (isWordStart(folded, position)) {
      return { position, tier: MATCH_TIERS.wordStart };
    }
    position = folded.indexOf(foldedQuery, position + 1);
  }
  return { position: firstPosition, tier: MATCH_TIERS.inside };
}

// Puts ranges in order and joins the ones that touch or overlap.
function mergeRanges(ranges) {
  const sorted = [...ranges].sort((first, second) => first.start - second.start);
  const merged = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

// How well a text matches an already normalised query. Returns { tier, ranges }
// where ranges are the parts of the original text to show in bold, or null when
// it does not match. Strongest first: the query at the start of the text or of
// a word; the query being the text's whole acronym ("mff" for Midwest FurFest);
// the query anywhere inside; every word of a query of several words somewhere
// in the text; and last, the query being the start of the text's acronym.
export function findMatch(text, normalisedQuery) {
  if (!text || !normalisedQuery) {
    return null;
  }
  const original = String(text);
  const map = foldWithMap(original);
  const whole = bestPosition(map.folded, normalisedQuery);
  if (whole && whole.tier !== MATCH_TIERS.inside) {
    return {
      tier: whole.tier,
      ranges: [originalRange(map, original, whole.position, normalisedQuery.length)],
    };
  }
  const acronym = acronymMatch(original, normalisedQuery);
  if (acronym && acronym.exact) {
    return { tier: MATCH_TIERS.acronym, ranges: acronym.ranges };
  }
  if (whole) {
    return {
      tier: whole.tier,
      ranges: [originalRange(map, original, whole.position, normalisedQuery.length)],
    };
  }
  const allWords = allWordsMatch(original, map, normalisedQuery);
  if (allWords) {
    return allWords;
  }
  if (acronym) {
    return { tier: MATCH_TIERS.acronymStart, ranges: acronym.ranges };
  }
  return null;
}

// The weak match for a query of several words: every word is somewhere in the
// text, in any order. Returns { tier, ranges } or null.
function allWordsMatch(original, map, normalisedQuery) {
  const words = normalisedQuery.split(' ').filter(Boolean);
  if (words.length < 2) {
    return null;
  }
  const ranges = [];
  for (const word of words) {
    const found = bestPosition(map.folded, word);
    if (!found) {
      return null;
    }
    ranges.push(originalRange(map, original, found.position, word.length));
  }
  return { tier: MATCH_TIERS.allWords, ranges: mergeRanges(ranges) };
}

// ---------------------------------------------------------------------------
// Acronyms (no DOM)
// ---------------------------------------------------------------------------

// Small words that acronyms often leave out: "Once Upon A Fur Con" is OUFC.
const ACRONYM_SKIPPED_WORDS = new Set(['a', 'an', 'and', 'the', 'of', 'in', 'on', 'at', 'de', 'del', 'la', 'el', 'y']);

// A word of Latin letters (with accents) or digits, for acronyms. Names in
// Chinese and other scripts have no acronym of this kind.
const ACRONYM_WORD = /[\p{Script=Latin}\p{N}]+/gu;

// Where a word written together splits into two: a capital that follows a
// small letter, as in FurFest or NordicFuzzCon.
const CAMEL_CASE_BREAK = /(?<=\p{Ll})(?=\p{Lu})/u;

// The fewest letters an acronym search needs, so one letter never matches
// every name that starts with it.
const SHORTEST_ACRONYM_QUERY = 2;

const acronymCache = new Map();
const ACRONYM_CACHE_LIMIT = 5000;

// The acronyms of a name, each as its letters (folded: lower case, no accents)
// with the place in the name each letter comes from. "Midwest FurFest" gives
// "mff"; "Once Upon A Fur Con" gives both "ouafc" and, without its small
// words, "oufc". Words that are only digits (a year, a number) are left out.
export function nameAcronyms(name) {
  const original = String(name);
  if (acronymCache.has(original)) {
    return acronymCache.get(original);
  }
  const words = [];
  for (const found of original.matchAll(ACRONYM_WORD)) {
    if (/^\p{N}+$/u.test(found[0])) {
      continue;
    }
    let offset = found.index;
    for (const piece of found[0].split(CAMEL_CASE_BREAK)) {
      words.push({ text: piece, start: offset });
      offset += piece.length;
    }
  }
  const variants = [];
  const allWords = acronymOf(words);
  if (allWords.letters.length >= SHORTEST_ACRONYM_QUERY) {
    variants.push(allWords);
  }
  const mainWords = words.filter((word) => !ACRONYM_SKIPPED_WORDS.has(word.text.toLowerCase()));
  if (mainWords.length !== words.length) {
    const shorter = acronymOf(mainWords);
    if (shorter.letters.length >= SHORTEST_ACRONYM_QUERY) {
      variants.push(shorter);
    }
  }
  if (acronymCache.size >= ACRONYM_CACHE_LIMIT) {
    acronymCache.clear();
  }
  acronymCache.set(original, variants);
  return variants;
}

// The first letters of a list of words, folded, with where each one is.
function acronymOf(words) {
  let letters = '';
  const positions = [];
  for (const word of words) {
    const firstLetter = Array.from(word.text)[0];
    letters += firstLetter.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase();
    positions.push({ start: word.start, end: word.start + firstLetter.length });
  }
  return { letters, positions };
}

// The query as an acronym: its letters with spaces and dots taken out
// ("M.F.F." and "m f f" both become "mff"), or '' when it has anything else,
// or is too short.
export function acronymQuery(normalisedQuery) {
  const letters = String(normalisedQuery).replace(/[\s.]+/g, '');
  if (letters.length < SHORTEST_ACRONYM_QUERY) {
    return '';
  }
  if (!/^[\p{Script=Latin}\p{N}]+$/u.test(letters)) {
    return '';
  }
  return letters;
}

// How a query matches a name's acronym: { exact, ranges } when the query is the
// whole acronym (exact true) or its start (exact false), with the matched first
// letters to show in bold; or null.
export function acronymMatch(name, normalisedQuery) {
  const letters = acronymQuery(normalisedQuery);
  if (letters === '') {
    return null;
  }
  let startMatch = null;
  for (const variant of nameAcronyms(name)) {
    if (!variant.letters.startsWith(letters)) {
      continue;
    }
    const ranges = variant.positions.slice(0, letters.length);
    if (variant.letters === letters) {
      return { exact: true, ranges };
    }
    if (startMatch === null) {
      startMatch = { exact: false, ranges };
    }
  }
  return startMatch;
}

// ---------------------------------------------------------------------------
// Sources and ranking (no DOM)
// ---------------------------------------------------------------------------

// A region name without the marks the sheet sometimes adds ("Taiwan**").
export function cleanRegion(region) {
  if (!region) {
    return '';
  }
  return String(region).trim().replace(REGION_DECORATION, '').trim();
}

// Counts cons per key, for the keys keyOf gives (an empty key is skipped).
function countBy(cons, keyOf) {
  const counts = new Map();
  for (const con of cons) {
    const key = keyOf(con);
    if (!key) {
      continue;
    }
    let count = 0;
    if (counts.has(key)) {
      count = counts.get(key);
    }
    counts.set(key, count + 1);
  }
  return counts;
}

// Adds a name to a country's list of names unless the same name (folded) is
// already there.
function addName(names, text, shown) {
  if (!text) {
    return;
  }
  const folded = foldWithMap(text).folded;
  if (names.some((name) => foldWithMap(name.text).folded === folded)) {
    return;
  }
  names.push({ text, shown });
}

// Builds what the suggestions are picked from, out of what the page knows.
// context holds:
//   locale        the page language (an app locale code, such as "zh")
//   cons          every con in the data (furcon suggestions search them all)
//   countryPool   the cons the country filter would choose from: the current
//                 filters apart from the country and the search text
//   regionPool    the cons a region search would show: the current filters
//                 apart from the search text
//   isUpcoming    a function that says whether a con is still ahead
// A country is offered only when it has cons in its pool, under its name in the
// page language and in English, plus the sheet's own region names for it (such
// as "Czech Republic" for Czechia). Regions are offered only for cons with no
// country (such as "Online"): every other region is a country's name. The cons
// come back in the order of compareConTimes, each with its seriesKey.
export function buildSources(context) {
  const countryCounts = countBy(context.countryPool, (con) => con.country);
  const countryNames = new Map();
  const regionsWithoutCountry = new Set();
  for (const con of context.cons) {
    const region = cleanRegion(con.region);
    if (!con.country) {
      if (region) {
        regionsWithoutCountry.add(region);
      }
      continue;
    }
    if (!countryCounts.has(con.country)) {
      continue;
    }
    if (!countryNames.has(con.country)) {
      const names = [];
      addName(names, countryName(con.country, context.locale), true);
      addName(names, countryName(con.country, 'en'), false);
      countryNames.set(con.country, names);
    }
    addName(countryNames.get(con.country), region, false);
  }
  const countries = [...countryNames.entries()].map(([code, names]) => ({
    code,
    label: names[0].text,
    names,
    count: countryCounts.get(code),
  }));
  const regionCounts = countBy(context.regionPool, (con) => {
    if (con.country) {
      return '';
    }
    return cleanRegion(con.region);
  });
  const regions = [...regionsWithoutCountry]
    .filter((region) => regionCounts.has(region))
    .map((region) => ({ label: region, count: regionCounts.get(region) }));
  // The furcons are put in time order here, once, so ranking them for each key
  // press only has to sort by match strength.
  const cons = context.cons.map((con) => ({
    id: con.id,
    name: con.name,
    series: seriesKey(con.name),
    year: con.year,
    country: con.country,
    start: con.start,
    upcoming: Boolean(context.isUpcoming(con)),
  }));
  cons.sort(compareConTimes);
  return { locale: context.locale, countries, regions, cons };
}

// How a country matches: the best of its names. The name in the page language
// wins a tie, and a match on another name is shown beside it (so "Malaysia"
// typed in Chinese shows 马来西亚 with "Malaysia" after it). The two letter
// code counts as well, but only typed in full ("us").
function matchCountry(country, query) {
  let best = null;
  for (const name of country.names) {
    const match = findMatch(name.text, query);
    if (match && (!best || match.tier < best.match.tier)) {
      best = { name, match };
    }
  }
  if (!best && query === country.code) {
    return { tier: MATCH_TIERS.start, labelRanges: [], extra: '', extraRanges: [] };
  }
  if (!best) {
    return null;
  }
  const labelMatch = findMatch(country.label, query);
  if (labelMatch) {
    return { tier: best.match.tier, labelRanges: labelMatch.ranges, extra: '', extraRanges: [] };
  }
  return { tier: best.match.tier, labelRanges: [], extra: best.name.text, extraRanges: best.match.ranges };
}

// The order of furcon suggestions with the same match strength: upcoming cons
// first, soonest first, then past cons, most recent first.
export function compareConTimes(first, second) {
  if (first.upcoming !== second.upcoming) {
    if (first.upcoming) {
      return -1;
    }
    return 1;
  }
  if (first.upcoming) {
    if (!first.start && !second.start && first.year !== second.year) {
      return first.year - second.year;
    }
    return conSort(first, second);
  }
  if (!first.start && !second.start && first.year !== second.year) {
    return second.year - first.year;
  }
  return conSort(first, second, -1);
}

// Stronger matches first; the same strength in name order for the page language.
function compareByTierThenName(first, second, collator) {
  if (first.tier !== second.tier) {
    return first.tier - second.tier;
  }
  return collator.compare(first.label, second.label);
}

// The suggestions for a query, in groups: { groups: [{ kind, items }], total }.
// kind is "country", "region" or "con". Items are ranked by match strength;
// countries then by name, furcons by time (see compareConTimes). Only one year
// of each furcon is offered (the next one, or the latest), so the list shows
// different furcons rather than many years of one. A query that is too short
// gives no groups. sources is what buildSources returns (its furcons must be in
// time order already).
export function rankSuggestions(query, sources, limits = SUGGESTION_LIMITS) {
  const normalised = normaliseQuery(query);
  if (!isLongEnough(normalised)) {
    return { groups: [], total: 0 };
  }
  let collator = null;
  try {
    collator = new Intl.Collator(sources.locale);
  } catch {
    collator = new Intl.Collator('en');
  }

  const countryMatches = [];
  for (const country of sources.countries) {
    const match = matchCountry(country, normalised);
    if (match) {
      countryMatches.push({ kind: 'country', code: country.code, label: country.label, count: country.count, ...match });
    }
  }
  countryMatches.sort((first, second) => compareByTierThenName(first, second, collator));

  const regionMatches = [];
  for (const region of sources.regions) {
    const match = findMatch(region.label, normalised);
    if (match) {
      regionMatches.push({ kind: 'region', label: region.label, count: region.count, tier: match.tier, labelRanges: match.ranges });
    }
  }
  regionMatches.sort((first, second) => compareByTierThenName(first, second, collator));

  const conMatches = [];
  for (const con of sources.cons) {
    const match = findMatch(con.name, normalised);
    if (match) {
      conMatches.push({ con, tier: match.tier, labelRanges: match.ranges });
    }
  }
  // sources.cons is already in time order (buildSources), and sort keeps that
  // order within each match strength.
  conMatches.sort((first, second) => first.tier - second.tier);
  const seenSeries = new Set();
  const conItems = [];
  for (const entry of conMatches) {
    if (conItems.length >= limits.total) {
      break;
    }
    const series = entry.con.series;
    if (seenSeries.has(series)) {
      continue;
    }
    seenSeries.add(series);
    conItems.push({
      kind: 'con',
      id: entry.con.id,
      label: entry.con.name,
      year: entry.con.year,
      country: entry.con.country,
      tier: entry.tier,
      labelRanges: entry.labelRanges,
    });
  }

  let countryCount = Math.min(countryMatches.length, limits.countries);
  let regionCount = Math.min(regionMatches.length, limits.regions);
  const conCount = Math.min(conItems.length, limits.total - countryCount - regionCount);
  let room = limits.total - countryCount - regionCount - conCount;
  const extraCountries = Math.min(room, countryMatches.length - countryCount);
  countryCount += extraCountries;
  room -= extraCountries;
  regionCount += Math.min(room, regionMatches.length - regionCount);

  const groups = [
    { kind: 'country', items: countryMatches.slice(0, countryCount) },
    { kind: 'region', items: regionMatches.slice(0, regionCount) },
    { kind: 'con', items: conItems.slice(0, conCount) },
  ].filter((group) => group.items.length > 0);
  return { groups, total: countryCount + regionCount + conCount };
}

// ---------------------------------------------------------------------------
// The list on the page
// ---------------------------------------------------------------------------

const SUGGEST_DELAY = 90;
const PANEL_GAP = 6;
const PANEL_EDGE_ROOM = 12;
const SMALLEST_PANEL_HEIGHT = 200;
const LARGEST_PANEL_HEIGHT = 448;
const LISTBOX_ID = 'searchSuggestions';
const GROUP_HEADING_KEYS = { country: 'suggest.countries', region: 'suggest.regions', con: 'suggest.furcons' };

// The text with the given ranges in bold, as DOM nodes.
function highlightedNodes(text, ranges) {
  const nodes = [];
  let offset = 0;
  for (const range of ranges) {
    if (range.start > offset) {
      nodes.push(document.createTextNode(text.slice(offset, range.start)));
    }
    nodes.push(createElement('b', { class: 'suggest-match', text: text.slice(range.start, range.end) }));
    offset = range.end;
  }
  if (offset < text.length) {
    nodes.push(document.createTextNode(text.slice(offset)));
  }
  return nodes;
}

// The flag (or the globe for a region or a con with no country). Decorative:
// the name is written beside it.
function optionMark(item) {
  const mark = createElement('span', { class: 'con-flag suggest-mark', 'aria-hidden': 'true' });
  if (item.kind === 'region') {
    mark.innerHTML = `<span class="icon">${icon('globe')}</span>`;
  } else if (item.kind === 'country') {
    mark.innerHTML = flag(safeCountry(item.code));
  } else {
    mark.innerHTML = flag(safeCountry(item.country));
  }
  return mark;
}

// The small text at the end of an option: the number of furcons for a country
// or a region, the year for a furcon.
function optionMeta(item) {
  if (item.kind === 'con') {
    return String(item.year);
  }
  return translate('browse.count', { count: item.count });
}

// One option row: flag, name with the matching part in bold, the other name
// it matched under (if any), and the count or year.
function optionNode(item, index) {
  const text = createElement('span', { class: 'suggest-text' }, highlightedNodes(item.label, item.labelRanges));
  if (item.extra) {
    // The space keeps the two names apart when a screen reader reads them
    // out as one (the gap on screen comes from the style sheet).
    text.append(' ', createElement('span', { class: 'suggest-extra' }, highlightedNodes(item.extra, item.extraRanges)));
  }
  return createElement('div', {
    class: 'suggest-option',
    role: 'option',
    id: `${LISTBOX_ID}-${index}`,
    'aria-selected': 'false',
    'data-index': String(index),
  }, [optionMark(item), text, createElement('span', { class: 'suggest-meta', text: optionMeta(item) })]);
}

// Wires the suggestion list to the search box. options:
//   input             the search input (gets the combobox role)
//   getContext()      what buildSources needs, or null before the data is in;
//                     the same object again means nothing but the text changed
//   onChooseCountry   called with a country code when a country is chosen
//   onChooseRegion    called with the region text when a region is chosen
//   onChooseCon       called with a con id when a furcon is chosen
// Returns { close } so the page can close the list itself.
export function initSearchSuggestions(options) {
  const input = options.input;
  let anchor = input.closest('.search-field');
  if (!anchor) {
    anchor = input;
  }
  const listbox = createElement('div', {
    role: 'listbox',
    id: LISTBOX_ID,
    'aria-label': translate('suggest.label'),
  });
  const panel = createElement('div', { class: 'suggest-panel glass-card hidden' }, [listbox]);
  document.body.append(panel);
  const status = createElement('span', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
  anchor.after(status);

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', LISTBOX_ID);

  let items = [];
  let activeIndex = -1;
  let timer = null;
  // The sources built for the last context, kept while getContext hands back
  // the same context object, so a key press only ranks and does not rebuild.
  let sourcesContext = null;
  let sources = null;

  function isOpen() {
    return !panel.classList.contains('hidden');
  }

  // Says something in the status line, once (the same words twice in a row
  // would not be read again anyway).
  function announce(message) {
    if (status.textContent !== message) {
      status.textContent = message;
    }
  }

  // Puts the panel right under the search field, as wide as it, and no taller
  // than the room left on the screen (with a floor, so it can still scroll on
  // a phone with the keyboard up). The panel lives in body because the hero
  // band clips everything inside it to the band's height.
  function place() {
    const box = anchor.getBoundingClientRect();
    let viewportHeight = window.innerHeight;
    if (window.visualViewport) {
      viewportHeight = window.visualViewport.height;
    }
    const room = viewportHeight - box.bottom - PANEL_GAP - PANEL_EDGE_ROOM;
    const height = Math.max(SMALLEST_PANEL_HEIGHT, Math.min(LARGEST_PANEL_HEIGHT, room));
    panel.style.top = `${Math.round(box.bottom + window.scrollY + PANEL_GAP)}px`;
    panel.style.left = `${Math.round(box.left + window.scrollX)}px`;
    panel.style.width = `${Math.round(box.width)}px`;
    panel.style.maxHeight = `${Math.round(height)}px`;
  }

  // Hides the list and forgets the highlight.
  function close() {
    clearTimeout(timer);
    timer = null;
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
    if (!isOpen()) {
      return;
    }
    panel.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
  }

  // Marks one option as the highlighted one and keeps it in view inside the
  // panel (without moving the page).
  function setActive(index) {
    activeIndex = index;
    const optionElements = listbox.querySelectorAll('[role="option"]');
    optionElements.forEach((option, optionIndex) => {
      const isActive = optionIndex === index;
      option.classList.toggle('is-active', isActive);
      option.setAttribute('aria-selected', String(isActive));
    });
    const option = optionElements[index];
    if (!option) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    input.setAttribute('aria-activedescendant', option.id);
    const optionTop = option.offsetTop;
    const optionBottom = optionTop + option.offsetHeight;
    if (optionTop < panel.scrollTop) {
      panel.scrollTop = optionTop;
      // The first option of a group brings its heading into view with it.
      const before = option.previousElementSibling;
      if (before && !before.matches('[role="option"]')) {
        panel.scrollTop = option.parentElement.offsetTop;
      }
    } else if (optionBottom > panel.scrollTop + panel.clientHeight) {
      panel.scrollTop = optionBottom - panel.clientHeight;
    }
  }

  // Moves the highlight one step, wrapping round at either end. With nothing
  // highlighted, down goes to the first option and up to the last.
  function move(step) {
    const count = items.length;
    if (!count || !isOpen()) {
      return;
    }
    if (activeIndex === -1) {
      if (step > 0) {
        setActive(0);
      } else {
        setActive(count - 1);
      }
      return;
    }
    setActive((activeIndex + step + count) % count);
  }

  // Works out the suggestions for what is typed now and shows them, or closes
  // the list when there are none.
  function update() {
    clearTimeout(timer);
    timer = null;
    const query = input.value;
    let context = null;
    if (isLongEnough(query)) {
      context = options.getContext();
    }
    if (!context) {
      close();
      announce('');
      return;
    }
    if (context !== sourcesContext) {
      sources = buildSources(context);
      sourcesContext = context;
    }
    const result = rankSuggestions(query, sources);
    items = [];
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
    if (result.total === 0) {
      close();
      announce(translate('suggest.none'));
      return;
    }
    const groupNodes = result.groups.map((group, groupIndex) => {
      const headingId = `${LISTBOX_ID}-heading-${groupIndex}`;
      // The heading names its group through aria-labelledby, so it is hidden
      // from screen readers itself: a group in a listbox holds only options.
      const heading = createElement('div', {
        class: 'suggest-heading',
        'aria-hidden': 'true',
        id: headingId,
        text: translate(GROUP_HEADING_KEYS[group.kind]),
      });
      const optionNodes = group.items.map((item) => {
        items.push(item);
        return optionNode(item, items.length - 1);
      });
      return createElement('div', { class: 'suggest-group', role: 'group', 'aria-labelledby': headingId }, [heading, ...optionNodes]);
    });
    listbox.setAttribute('aria-label', translate('suggest.label'));
    listbox.replaceChildren(...groupNodes);
    panel.scrollTop = 0;
    place();
    panel.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    announce(translate('suggest.count', { count: result.total }));
  }

  // Acts on the chosen option: the list closes first, then the page does what
  // that kind of suggestion means.
  function choose(index) {
    const item = items[index];
    if (!item) {
      return;
    }
    close();
    announce('');
    if (item.kind === 'country') {
      options.onChooseCountry(item.code);
    } else if (item.kind === 'region') {
      options.onChooseRegion(item.label);
    } else {
      options.onChooseCon(item.id);
    }
  }

  // Typing changes what the list is for, so the highlight goes at once (Enter
  // must not pick an option from the old list) and the list follows shortly.
  input.addEventListener('input', () => {
    setActive(-1);
    clearTimeout(timer);
    timer = setTimeout(update, SUGGEST_DELAY);
  });

  // Keys while the search box has focus. Keys pressed while an input method
  // (such as pinyin) is still composing belong to it and are left alone.
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        // A list still waiting for the last key press is brought up to date
        // first, so the arrow moves through what matches the text now.
        event.preventDefault();
        if (timer !== null || !isOpen()) {
          update();
        }
        move(1);
        break;
      case 'ArrowUp':
        if (timer !== null) {
          update();
        }
        if (isOpen()) {
          event.preventDefault();
          move(-1);
        }
        break;
      case 'Enter':
        if (isOpen() && activeIndex >= 0) {
          event.preventDefault();
          choose(activeIndex);
        } else {
          // The form submits as before; the list must not come back after it.
          close();
        }
        break;
      case 'Escape':
        if (isOpen()) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        break;
      case 'Tab':
        close();
        break;
      default:
        break;
    }
  });

  // Keyboard focus leaving for something other than the list closes it. A
  // click elsewhere is handled by the pointerdown listener below.
  input.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !panel.contains(event.relatedTarget)) {
      close();
    }
  });

  // Pressing on the list must not take focus away from the search box.
  panel.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  panel.addEventListener('click', (event) => {
    const option = event.target.closest('[role="option"]');
    if (option) {
      choose(Number(option.dataset.index));
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (isOpen() && !panel.contains(event.target) && !anchor.contains(event.target)) {
      close();
    }
  });
  // The panel follows the field when the window or the page above it changes
  // size (an update bar opening, for example).
  const placeIfOpen = () => {
    if (isOpen()) {
      place();
    }
  };
  window.addEventListener('resize', placeIfOpen);
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(placeIfOpen).observe(document.body);
  }
  // A new language redraws the open list in it (names, headings, counts).
  onChange(() => {
    if (isOpen()) {
      update();
    }
  });

  return { close };
}
