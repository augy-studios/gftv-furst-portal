// Entry module for the home page: wires the shared shell (i18n, theme, dialogs,
// update bar, alerts, tour) and runs the page itself: the hero search, the
// "this week" cards, the browse toolbar with its list and calendar views, the
// recent updates and the footer.
//
// One filter state object drives everything under the toolbar. Anything that
// changes it calls render(), which draws from the loaded data. The data comes
// from data.js, so a reload while offline still has something to show.

import '../assets/i18n/boot.js';
import { t as translate, getLocale, onChange } from '../assets/i18n/i18n.js';
import { initTheme } from './theme.js';
import { initThemeModal } from './theme-modal.js';
import { icon, hydrateIcons } from './icons.js';
import { wireModals, createElement } from './ui.js';
import { initUpdateBar } from './update-bar.js';
import { initAlerts } from './alerts.js';
import { initTour, mountTourReplay } from './tour.js';
import { loadData, getData, onData } from './data.js';
import { getFollows, onFollowsChange, isFollowing } from './follows.js';
import {
  statusSlug, statusKey, localToday, addDays, lastDay, dayNumber, conSort, countryName, plainCountryName, fold, intlLocale,
  isCalledOff, formatRange,
} from './format.js';
import {
  renderList, conCard, createCountryPicker, syncFollowButtons, DEFAULT_PAGE_SIZE,
} from './list.js';
import { renderCalendar, setCalendarMonth } from './calendar.js';
import { openCon, closeCon, refreshCon } from './detail.js';
import { renderSpotlight } from './spotlight.js';
import { initPhotoStrip } from './photos.js';
import { initSearchSuggestions, acronymMatch } from './suggest.js';
import { startBlobImages } from './blob-image.js';
import { initSectionLinks, settleArrivalSection } from './section-links.js';
import { initLinkedText } from './linked-text.js';

const VIEW_KEY = 'gftv-furst.view';
const SEARCH_DELAY = 150;

// Space in pixels left between the sticky header and the result count line
// after a page change. It is a little less than the gap between toolbar rows,
// so no part of the row above the count shows under the header.
const PAGE_SCROLL_ROOM = 12;
const NO_BREAK_SPACE = '\u00a0';

// HelloSmile, the GFTV mascot, cheers up the empty states. The 256 pixel file
// is sharp at the 112 CSS pixels it is shown at, even on a 2x screen.
const MASCOT_SOURCE = '/images/hellosmile-256.webp';
const MASCOT_SIZE = 112;

const CON_PATH = /^\/con\/([^/]+)\/?$/;
const CON_ID = /^[0-9]{4}-[a-z0-9]{10}(-[a-z0-9]{1,8})?$/;
// Statuses shown as filter chips, in the order that is most useful to someone
// planning a trip: what is on, what is coming, then what is over.
const STATUS_ORDER = ['ongoing', 'incoming', 'to-hold', 'deferred', 'completed', 'cancelled', 'closed', 'other'];
const UPDATES_STEP = 8;

const state = {
  query: '',
  year: 'upcoming',
  country: 'all',
  statuses: new Set(),
  followingOnly: false,
  view: 'list',
  page: 1,
  updatesShown: UPDATES_STEP,
};

// Short lookup for the page's fixed elements by their id.
const elementById = (id) => document.getElementById(id);
let countryPicker = null;
let searchTimer = null;
let today = localToday();
let lastLoad = 0;
let loadFailed = false;

// ---------------------------------------------------------------------------
// Searching and filtering
// ---------------------------------------------------------------------------

const haystacks = new Map();

// Everything a search can match, folded once per language: the name, the region,
// the country in the current language and in English, and the country code.
function haystack(con) {
  const locale = getLocale();
  const cached = haystacks.get(con.id);
  if (cached && cached.locale === locale) {
    return cached.text;
  }
  const parts = [con.name, con.region];
  if (con.country) {
    // Plain names, so the asterisk on Taiwan's name is never part of a match.
    parts.push(plainCountryName(con.country, locale), plainCountryName(con.country, 'en'), con.country);
  }
  const text = fold(parts.filter(Boolean).join(' '));
  haystacks.set(con.id, { locale, text });
  return text;
}

// True when every typed word appears somewhere in the con's searchable text,
// or is (the start of) the con's acronym: "mff" finds Midwest FurFest.
function matchesQuery(con, tokens) {
  if (!tokens.length) {
    return true;
  }
  const text = haystack(con);
  return tokens.every((token) => {
    if (text.includes(token)) {
      return true;
    }
    return acronymMatch(con.name, token) !== null;
  });
}

// Upcoming: still on or ahead of today. A con with no date counts when its year
// is this year or a later one.
function isUpcoming(con) {
  if (con.start) {
    return lastDay(con) >= today;
  }
  return con.year >= Number(today.slice(0, 4));
}

// The year filter: everything, only what is still ahead, or one chosen year.
// The calendar shows every year (its own month buttons pick the time), so there
// the year menu only jumps to a year and filters nothing.
function matchesYear(con) {
  if (state.view === 'calendar') {
    return true;
  }
  if (state.year === 'all') {
    return true;
  }
  if (state.year === 'upcoming') {
    return isUpcoming(con);
  }
  return String(con.year) === state.year;
}

// Filter the data. options.skipCountry leaves the country filter out, which is
// how each country's count is worked out. options.skipQuery leaves the search
// text out, which is how the search suggestions count what a choice would give.
function filtered(options = {}) {
  const data = getData();
  if (!data) {
    return [];
  }
  let tokens = [];
  if (!options.skipQuery) {
    tokens = fold(state.query).split(/\s+/).filter(Boolean);
  }
  return data.cons.filter((con) => {
    if (!matchesYear(con)) {
      return false;
    }
    if (!options.skipCountry && state.country !== 'all') {
      if (countryCodeOf(con) !== state.country) {
        return false;
      }
    }
    if (state.statuses.size && !state.statuses.has(statusSlug(con.status))) {
      return false;
    }
    if (state.followingOnly && !isFollowing(con.id)) {
      return false;
    }
    return matchesQuery(con, tokens);
  });
}

// True when anything other than the default view is being filtered.
function hasActiveFilters() {
  if (state.query) {
    return true;
  }
  if (state.country !== 'all') {
    return true;
  }
  if (state.view === 'list' && state.year !== 'upcoming') {
    return true;
  }
  if (state.followingOnly) {
    return true;
  }
  return state.statuses.size > 0;
}

// Newest first when looking back, soonest first when looking ahead.
function listOrder() {
  if (state.year === 'upcoming') {
    return 'asc';
  }
  if (state.year === 'all') {
    return 'desc';
  }
  if (Number(state.year) >= Number(today.slice(0, 4))) {
    return 'asc';
  }
  return 'desc';
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

// Fill the year dropdown with "upcoming", "all" and every year in the data
// (newest first). If the chosen year vanished from the data, fall back to upcoming.
function buildYearSelect(data) {
  const select = elementById('yearSelect');
  const years = [...new Set(data.cons.map((con) => con.year))].filter(Boolean).sort((first, second) => second - first);
  select.replaceChildren(
    createElement('option', { value: 'upcoming', text: translate('browse.year-upcoming') }),
    createElement('option', { value: 'all', text: translate('browse.year-all') }),
    ...years.map((year) => createElement('option', { value: String(year), text: String(year) })),
  );
  select.value = state.year;
  if (select.value !== state.year) {
    state.year = defaultYearFor(state.view);
    select.value = state.year;
  }
}

// The Year menu's starting choice for a view: "Upcoming" for the list, which
// it filters, and "All years" for the calendar, which shows every year.
function defaultYearFor(view) {
  if (view === 'calendar') {
    return 'all';
  }
  return 'upcoming';
}

// One filter chip per status that actually occurs in the data.
function buildStatusChips(data) {
  const present = new Set(data.cons.map((con) => statusSlug(con.status)));
  const box = elementById('statusFilter');
  box.replaceChildren(...STATUS_ORDER.filter((slug) => present.has(slug)).map((slug) => {
    const chip = createElement('button', {
      class: 'chip',
      type: 'button',
      'data-status': slug,
      'aria-pressed': String(state.statuses.has(slug)),
    });
    // A dot in the status's colour from the sheet, so the chips double as a key.
    const swatch = createElement('span', { class: `status-swatch status-${slug}`, 'aria-hidden': 'true' });
    chip.append(swatch, createElement('span', { text: translate(`status.${slug}`) }));
    return chip;
  }));
}

// The label of the "no country" option, or the country's name for a code.
function countryOptionLabel(code, locale) {
  if (code === 'none') {
    return translate('browse.country-none');
  }
  return countryName(code, locale);
}

// The country code a con is counted under; 'none' when the sheet has no country.
function countryCodeOf(con) {
  if (con.country) {
    return con.country;
  }
  return 'none';
}

// Rebuild the country picker. Counts come from the data filtered by everything
// except the country, so the numbers show what picking each country would give.
function buildCountryOptions() {
  const locale = getLocale();
  const counts = new Map();
  for (const con of filtered({ skipCountry: true })) {
    const code = countryCodeOf(con);
    let count = 0;
    if (counts.has(code)) {
      count = counts.get(code);
    }
    counts.set(code, count + 1);
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const options = [...counts.entries()]
    .filter(([code]) => code !== 'none')
    .map(([code, count]) => ({ value: code, country: code, label: countryName(code, locale), count }))
    .sort((first, second) => first.label.localeCompare(second.label, locale));
  if (counts.has('none')) {
    options.push({ value: 'none', country: null, label: translate('browse.country-none'), count: counts.get('none') });
  }
  // Keep the chosen country in the list even when other filters leave it empty.
  if (state.country !== 'all' && !options.some((option) => option.value === state.country)) {
    let flagCountry = state.country;
    if (state.country === 'none') {
      flagCountry = null;
    }
    options.push({
      value: state.country,
      country: flagCountry,
      label: countryOptionLabel(state.country, locale),
      count: 0,
    });
  }
  options.unshift({ value: 'all', country: null, label: translate('browse.country-all'), count: total });
  countryPicker.setOptions(options, state.country);
}

// Bring the toolbar controls in line with the filter state.
function syncToolbarState() {
  for (const chip of elementById('statusFilter').querySelectorAll('[data-status]')) {
    chip.setAttribute('aria-pressed', String(state.statuses.has(chip.dataset.status)));
  }
  elementById('followingOnly').setAttribute('aria-pressed', String(state.followingOnly));
  elementById('yearSelect').value = state.year;
  elementById('clearFilters').classList.toggle('hidden', !hasActiveFilters());
  elementById('searchClear').classList.toggle('hidden', !state.query);
}

// Switch between the list and the calendar. The choice is remembered on this
// device (unless persist is false, used for the first draw), and focus moves to
// the tab when the keyboard changed it.
function setView(view, { focus = false, persist = true } = {}) {
  const previousView = state.view;
  state.view = 'list';
  if (view === 'calendar') {
    state.view = 'calendar';
  }
  // A Year menu still on the old view's default moves to the new view's
  // default; a year the reader picked stays picked.
  if (state.year === defaultYearFor(previousView)) {
    state.year = defaultYearFor(state.view);
  }
  if (persist) {
    try { localStorage.setItem(VIEW_KEY, state.view); } catch { /* not remembered */ }
  }
  for (const tab of elementById('viewTabs').querySelectorAll('[role="tab"]')) {
    const isActive = tab.dataset.view === state.view;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
    // Roving tabindex: only the active tab is a tab stop.
    tab.tabIndex = -1;
    if (isActive) {
      tab.tabIndex = 0;
    }
    if (isActive && focus) {
      tab.focus();
    }
  }
  elementById('listView').classList.toggle('hidden', state.view !== 'list');
  elementById('calendarView').classList.toggle('hidden', state.view !== 'calendar');
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

// Opening a con from a card or the calendar goes through the detail dialog.
function openFromUi(id) {
  openCon(id);
}

// The three numbers in the hero: cons still to hold this year, cons on this
// week, and how many countries appear in the data.
function renderStats(data) {
  const locale = getLocale();
  const numberFormat = new Intl.NumberFormat(intlLocale(locale));
  const hold = data.cons.filter((con) => isStillToHoldThisYear(con)).length;
  const weekCons = weekLists(data.cons);
  const countries = new Set(data.cons.map((con) => con.country).filter(Boolean)).size;
  elementById('statHold').textContent = numberFormat.format(hold);
  elementById('statWeek').textContent = numberFormat.format(weekCons.ongoing.length + weekCons.upcoming.length);
  elementById('statCountries').textContent = numberFormat.format(countries);
}

// True for a con of this calendar year that has dates, has not ended yet and is
// not called off. The sheet's status is not used here: cons it still marks
// "To Hold" without ever getting dates would otherwise be counted for the
// whole year, and a con's dates are what say whether it is still to come.
function isStillToHoldThisYear(con) {
  const year = Number(today.slice(0, 4));
  if (con.year !== year) {
    return false;
  }
  if (!con.start || isCalledOff(con)) {
    return false;
  }
  return dayNumber(lastDay(con)) >= dayNumber(today);
}

// Ongoing now, and starting within the next 7 days, worked out from the dates
// on this device's calendar day. Called-off cons are left out.
function weekLists(cons) {
  const end = dayNumber(addDays(today, 7));
  const now = dayNumber(today);
  const ongoing = [];
  const upcoming = [];
  for (const con of cons) {
    if (!con.start || isCalledOff(con)) {
      continue;
    }
    const start = dayNumber(con.start);
    const finish = dayNumber(lastDay(con));
    if (start <= now && finish >= now) {
      ongoing.push(con);
    } else if (start > now && start <= end) {
      upcoming.push(con);
    }
  }
  ongoing.sort((first, second) => conSort(first, second));
  upcoming.sort((first, second) => conSort(first, second));
  return { ongoing, upcoming };
}

// The "this week" cards: ongoing now, and starting in the next 7 days. With
// none, HelloSmile says it is a quiet week. The next con spotlight above the
// week is drawn here too, so both always agree on "today".
function renderWeek(data) {
  const locale = getLocale();
  const { ongoing, upcoming } = weekLists(data.cons);
  const fillList = (list, cons) => {
    list.removeAttribute('aria-hidden');
    list.replaceChildren(...cons.map((con) => conCard(con, {
      today, locale, compact: true, withYear: true, onOpen: openFromUi,
    })));
  };
  fillList(elementById('weekOngoing'), ongoing);
  fillList(elementById('weekUpcoming'), upcoming);
  elementById('weekOngoingTitle').classList.toggle('hidden', ongoing.length === 0);
  elementById('weekUpcomingTitle').classList.toggle('hidden', upcoming.length === 0);
  elementById('weekEmpty').classList.toggle('hidden', ongoing.length + upcoming.length > 0);
  elementById('weekError').classList.add('hidden');
  // The next con to start sits just above the week, so it is drawn with it.
  renderSpotlight(elementById('spotlight'), data.cons, { today, locale, onOpen: openFromUi });
}

// The HelloSmile mascot for an empty state. It is decoration: the words next
// to it say everything, so it has an empty alt text. js/blob-image.js shows
// the data-src from a blob: URL once it is on the page.
function mascotImage() {
  return createElement('img', {
    class: 'mascot-empty-image',
    'data-src': MASCOT_SOURCE,
    alt: '',
    width: MASCOT_SIZE,
    height: MASCOT_SIZE,
    decoding: 'async',
    loading: 'lazy',
  });
}

// True when "Following only" is on and the reader follows no con at all, so
// the list is empty for that reason alone.
function followsNothing() {
  if (state.followingOnly && getFollows().length === 0) {
    return true;
  }
  return false;
}

// The words of the "nothing found" box, both already translated: a short
// friendly title and a line saying why the list is empty. Four cases:
// "Following only" is on and the reader follows nothing at all yet;
// "Following only" is on and none of the followed cons fit the other filters;
// the search matches nothing; or the filters match nothing.
function emptyMessage() {
  if (followsNothing()) {
    return { title: translate('browse.empty-none-followed-title'), text: translate('browse.empty-none-followed') };
  }
  const title = translate('browse.empty-title');
  if (state.followingOnly && !state.query) {
    return { title, text: translate('browse.empty-following') };
  }
  if (state.query) {
    return { title, text: translate('browse.empty-query', { query: state.query }) };
  }
  return { title, text: translate('browse.empty') };
}

// True while the browse list shows the "Nothing followed yet" box.
function isShowingNoneFollowed() {
  return Boolean(elementById('listView').querySelector('.mascot-empty[data-reason="none-followed"]'));
}

// After a button in the "nothing found" box redraws the list, that button is
// gone, so keyboard focus moves to the Browse furcons heading (it takes focus
// from script only) instead of falling back to the top of the page.
function focusResults() {
  elementById('browseTitle').focus();
}

// The buttons under the "nothing found" message. Someone who follows nothing
// gets one way out: show every furcon again. Otherwise the buttons widen the
// search to all years and clear the filters, when those would change anything.
function emptyActions() {
  const row = createElement('div', { class: 'empty-actions' });
  if (followsNothing()) {
    const showAllButton = createElement('button', { class: 'btn btn-small', type: 'button', text: translate('browse.show-all') });
    showAllButton.addEventListener('click', () => {
      state.followingOnly = false;
      state.page = 1;
      render();
      // The Following only chip is what this button switched off, so focus
      // lands on it, where the reader can switch it back on.
      elementById('followingOnly').focus();
    });
    row.append(showAllButton);
    return row;
  }
  if (state.year !== 'all') {
    const allYearsButton = createElement('button', { class: 'btn btn-small', type: 'button', text: translate('browse.search-all-years') });
    allYearsButton.addEventListener('click', () => {
      state.year = 'all';
      state.page = 1;
      render();
      focusResults();
    });
    row.append(allYearsButton);
  }
  if (hasActiveFilters()) {
    const clear = createElement('button', { class: 'btn btn-small btn-quiet', type: 'button', text: translate('browse.clear') });
    clear.addEventListener('click', () => {
      clearFilters();
      focusResults();
    });
    row.append(clear);
  }
  return row;
}

// The "nothing found" box: HelloSmile, a friendly title, why the list is
// empty, and buttons to widen the search or clear the filters.
function renderEmpty(container) {
  const message = emptyMessage();
  const text = createElement('div', { class: 'mascot-empty-text' }, [
    createElement('p', { class: 'mascot-empty-title', text: message.title }),
    createElement('p', { text: message.text }),
    emptyActions(),
  ]);
  const box = createElement('div', { class: 'mascot-empty glass-card' }, [mascotImage(), text]);
  if (followsNothing()) {
    box.setAttribute('data-reason', 'none-followed');
  }
  container.replaceChildren(box);
}

// Scroll so the last toolbar row (the "Following only" chip and the result
// count, "351 furcons, showing 21 to 40") sits just under the sticky header,
// with the list right after it. scrollIntoView is not used because the page's
// scroll-padding-top is taller than the header, which would leave the header
// cutting through the count line.
function scrollToResultCount() {
  const countRow = elementById('resultCount').parentElement;
  const header = document.querySelector('.site-header');
  let headerHeight = 0;
  if (header) {
    headerHeight = header.offsetHeight;
  }
  const distance = countRow.getBoundingClientRect().top - headerHeight - PAGE_SCROLL_ROOM;
  window.scrollBy(0, distance);
}

// Go to another page of the list. The view scrolls back to the result count
// at the top of the list and keyboard focus moves to the first card on the
// new page, so both sighted and screen reader users start reading the new
// page from its top.
function showPage(pageNumber) {
  state.page = pageNumber;
  renderBrowse();
  scrollToResultCount();
  const firstCard = elementById('listView').querySelector('.con-card .con-main');
  if (firstCard) {
    firstCard.focus({ preventScroll: true });
  }
}

// Draw the browse section: result count, country picker, and the list or the
// calendar depending on the chosen view.
function renderBrowse() {
  const data = getData();
  if (!data) {
    return;
  }
  elementById('browseError').classList.add('hidden');
  const cons = filtered();
  const resultCount = elementById('resultCount');
  resultCount.textContent = translate('browse.count', { count: cons.length });
  buildCountryOptions();
  syncToolbarState();

  if (state.view === 'list') {
    const container = elementById('listView');
    if (!cons.length) {
      renderEmpty(container);
    } else {
      const pageInfo = renderList(container, cons, {
        today,
        page: state.page,
        pageSize: DEFAULT_PAGE_SIZE,
        order: listOrder(),
        onOpen: openFromUi,
        onPage: showPage,
      });
      // renderList keeps the page inside the real range (the list can shrink
      // when data reloads or a con is unfollowed), so remember what it drew.
      state.page = pageInfo.page;
      if (pageInfo.pageCount > 1) {
        resultCount.textContent = translate('browse.count-range', {
          count: pageInfo.total,
          from: pageInfo.firstPosition,
          to: pageInfo.lastPosition,
        });
      }
    }
  } else {
    const range = monthRange(data.cons, today);
    renderCalendar(elementById('calendarView'), cons, {
      today,
      onOpen: openFromUi,
      firstMonth: range.firstMonth,
      lastMonth: range.lastMonth,
    });
  }
  syncFollowButtons();
}

// The calendar never goes back before this month: the sheet's history starts in
// January 2020, and a stray older date must not stretch the calendar back.
const EARLIEST_CALENDAR_MONTH = '2020-01';

// The months ('YYYY-MM') the calendar's buttons stop at: January 2020 at the
// start, and at the end the last month any con with dates reaches, or this
// month if that is later, so Today always works (null when no con has dates,
// which leaves the end open).
function monthRange(cons, todayIso) {
  let lastMonth = null;
  for (const con of cons) {
    if (!con.start) {
      continue;
    }
    let endMonth = con.start.slice(0, 7);
    if (con.end && con.end.slice(0, 7) > endMonth) {
      endMonth = con.end.slice(0, 7);
    }
    if (lastMonth === null || endMonth > lastMonth) {
      lastMonth = endMonth;
    }
  }
  const thisMonth = todayIso.slice(0, 7);
  if (lastMonth !== null && lastMonth < thisMonth) {
    lastMonth = thisMonth;
  }
  if (lastMonth !== null && lastMonth < EARLIEST_CALENDAR_MONTH) {
    lastMonth = EARLIEST_CALENDAR_MONTH;
  }
  return { firstMonth: EARLIEST_CALENDAR_MONTH, lastMonth };
}

const RELATIVE_UNITS = [['day', 86400], ['hour', 3600], ['minute', 60]];

// A time like "2 hours ago" for an ISO timestamp, in the page language (English
// if the browser cannot format that language). Empty text for a bad timestamp.
function relativeTime(iso) {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) {
    return '';
  }
  const seconds = Math.round((when.getTime() - Date.now()) / 1000);
  let formatter;
  try {
    formatter = new Intl.RelativeTimeFormat(intlLocale(getLocale()), { numeric: 'auto' });
  } catch {
    formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  }
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) {
      return formatter.format(Math.round(seconds / size), unit);
    }
  }
  return formatter.format(0, 'minute');
}

// The status or the dates out of a change's before/after, whichever shape the
// server stored.
function changeStatus(value) {
  let rawStatus = value;
  if (value && typeof value === 'object') {
    rawStatus = value.status;
  }
  if (!rawStatus) {
    return '';
  }
  return translate(statusKey(rawStatus));
}

// The first of several field names that holds a value (the server has used both
// camelCase and snake_case names), or null.
function firstPresent(source, fieldNames) {
  for (const fieldName of fieldNames) {
    if (source[fieldName]) {
      return source[fieldName];
    }
  }
  return null;
}

// The dates text of a change's before or after, or '' when it holds no dates.
function changeDates(value) {
  if (!value || typeof value !== 'object') {
    return '';
  }
  const con = {
    start: firstPresent(value, ['start', 'start_date']),
    end: firstPresent(value, ['end', 'end_date']),
    dateText: firstPresent(value, ['dateText', 'date_text']),
  };
  if (!con.start && !con.dateText) {
    return '';
  }
  return formatRange(con, getLocale());
}

// One sentence describing a change from the recent updates feed.
function describeChange(change) {
  let name = '';
  if (change.name) {
    name = change.name;
  }
  switch (change.kind) {
    case 'new':
      return translate('updates.new', { name });
    case 'removed':
      return translate('updates.removed', { name });
    case 'status': {
      const from = changeStatus(change.before);
      const to = changeStatus(change.after);
      if (from && to) {
        return translate('updates.status', { name, from, to });
      }
      let onlyStatus = from;
      if (to) {
        onlyStatus = to;
      }
      return translate('updates.status-to', { name, to: onlyStatus });
    }
    case 'dates': {
      const from = changeDates(change.before);
      const to = changeDates(change.after);
      if (from && to) {
        return translate('updates.dates', { name, from, to });
      }
      if (to) {
        return translate('updates.dates-set', { name, to });
      }
      return translate('updates.dates-cleared', { name });
    }
    default:
      return name;
  }
}

const CHANGE_ICONS = { new: 'star', status: 'info', dates: 'calendar', removed: 'trash' };

// The recent updates list. A change links to its con's dialog when that con is
// still in the data (a removed con has nothing to open).
function renderUpdates(data) {
  const list = elementById('updatesList');
  let changes = [];
  if (data.changes) {
    changes = data.changes;
  }
  const known = new Set(data.cons.map((con) => con.id));
  const shown = changes.slice(0, state.updatesShown);
  elementById('updatesEmpty').classList.toggle('hidden', changes.length > 0);
  list.classList.toggle('hidden', changes.length === 0);
  elementById('updatesMoreRow').classList.toggle('hidden', changes.length <= state.updatesShown);
  list.replaceChildren(...shown.map((change) => {
    const item = createElement('li', { class: `update-item kind-${change.kind}` });
    const mark = createElement('span', { class: 'icon update-mark', 'aria-hidden': 'true' });
    let changeIconName = 'info';
    if (CHANGE_ICONS[change.kind]) {
      changeIconName = CHANGE_ICONS[change.kind];
    }
    mark.innerHTML = icon(changeIconName);
    const text = describeChange(change);
    let timestamp = '';
    if (change.at) {
      timestamp = change.at;
    }
    const when = createElement('time', { class: 'update-when', datetime: timestamp, text: relativeTime(change.at) });
    const body = createElement('span', { class: 'update-text' });
    if (change.conId && known.has(change.conId) && change.kind !== 'removed') {
      const openLink = createElement('a', {
        class: 'update-open',
        href: `/con/${encodeURIComponent(change.conId)}`,
        text,
      });
      // A plain click opens the dialog; modified clicks keep the browser's behaviour.
      openLink.addEventListener('click', (event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          openCon(change.conId);
        }
      });
      body.append(openLink);
    } else {
      body.textContent = text;
    }
    item.append(mark, body, when);
    return item;
  }));
}

// The footer: when the data was last fetched, and the offline or stale banner.
function renderFooter(data) {
  if (data.fetchedAt) {
    const when = new Date(data.fetchedAt);
    if (!Number.isNaN(when.getTime())) {
      let text;
      try {
        text = new Intl.DateTimeFormat(intlLocale(getLocale()), { dateStyle: 'medium', timeStyle: 'short' }).format(when);
      } catch {
        text = when.toLocaleString();
      }
      // No-break spaces keep the date and time together, so "pm" is never
      // left alone on the next line of the footer.
      const unbrokenText = text.replace(/ /g, NO_BREAK_SPACE);
      elementById('lastUpdated').textContent = translate('footer.updated', { time: unbrokenText });
    }
  }
  const banner = elementById('offlineBanner');
  if (data.offline || data.stale) {
    let bannerKey = 'footer.stale';
    if (data.offline) {
      bannerKey = 'offline.banner';
    }
    elementById('offlineText').textContent = translate(bannerKey);
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
  syncFeedLink();
}

// The calendar feed link carries the followed cons, so it only shows once there
// are some. (A feed of every con would be too big to be useful.)
function syncFeedLink() {
  const ids = getFollows();
  const link = elementById('calendarFeed');
  link.classList.toggle('hidden', ids.length === 0);
  if (ids.length) {
    link.href = `/api/calendar.ics?ids=${ids.map(encodeURIComponent).join(',')}`;
  }
}

// Redraw every part of the page from the loaded data (after loading, a language
// change or midnight passing).
function renderAll() {
  const data = getData();
  if (!data) {
    return;
  }
  today = localToday();
  buildYearSelect(data);
  buildStatusChips(data);
  renderStats(data);
  renderWeek(data);
  renderBrowse();
  renderUpdates(data);
  renderFooter(data);
  refreshCon();
}

// Redraw only the part that depends on the filters.
function render() {
  forgetStaleAddressSearch();
  if (getData()) {
    renderBrowse();
  }
}

// Put every filter back to its default.
function clearFilters() {
  state.query = '';
  elementById('searchInput').value = '';
  state.year = defaultYearFor(state.view);
  state.country = 'all';
  state.statuses.clear();
  state.followingOnly = false;
  state.page = 1;
  render();
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

// The hero search box: typing filters after a short pause (so each key press does
// not redraw the list), pressing Enter filters at once and scrolls to the results.
function wireSearch() {
  const input = elementById('searchInput');
  const applySearch = () => {
    state.query = input.value.trim();
    state.page = 1;
    render();
  };
  input.addEventListener('input', () => {
    elementById('searchClear').classList.toggle('hidden', !input.value);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applySearch, SEARCH_DELAY);
  });
  const scrollToBrowse = () => {
    let scrollBehavior = 'smooth';
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      scrollBehavior = 'auto';
    }
    elementById('browse').scrollIntoView({ behavior: scrollBehavior, block: 'start' });
  };
  const suggestions = wireSearchSuggestions(input, applySearch, scrollToBrowse);
  // A search closes the suggestion list too, even one sent by a key the list
  // itself did not see (some phone keyboards send Enter that way).
  elementById('searchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    suggestions.close();
    clearTimeout(searchTimer);
    applySearch();
    scrollToBrowse();
  });
  // The clear button closes the list itself: in some browsers the button
  // never takes focus, so the search box would not lose it either.
  elementById('searchClear').addEventListener('click', () => {
    input.value = '';
    suggestions.close();
    clearTimeout(searchTimer);
    applySearch();
    input.focus();
  });
}

// Everything apart from the data and the typed text that the suggestion
// sources depend on, as one string: when it is the same, so are the sources.
function suggestionContextKey() {
  let follows = [];
  if (state.followingOnly) {
    follows = getFollows();
  }
  const statuses = [...state.statuses].sort();
  // The view is part of the key because the calendar ignores the year filter,
  // so the same filters give different pools in the list and the calendar.
  return JSON.stringify([getLocale(), today, state.view, state.year, state.country, statuses, state.followingOnly, follows]);
}

// The suggestion list under the search box (js/suggest.js). A country sets
// the Country filter, as picking it in the toolbar does, and clears the typed
// text; a region is searched for; a furcon opens its details. Countries and
// regions scroll to the results, as a search does. The context is built again
// only when the data or a filter changes, so a key press only ranks. Returns
// { close } from initSearchSuggestions.
function wireSearchSuggestions(input, applySearch, scrollToBrowse) {
  let context = null;
  let contextData = null;
  let contextKey = '';
  return initSearchSuggestions({
    input,
    getContext: () => {
      const data = getData();
      if (!data) {
        return null;
      }
      const key = suggestionContextKey();
      if (data !== contextData || key !== contextKey) {
        context = {
          locale: getLocale(),
          cons: data.cons,
          countryPool: filtered({ skipCountry: true, skipQuery: true }),
          regionPool: filtered({ skipQuery: true }),
          isUpcoming,
        };
        contextData = data;
        contextKey = key;
      }
      return context;
    },
    onChooseCountry: (code) => {
      input.value = '';
      clearTimeout(searchTimer);
      state.query = '';
      state.country = code;
      state.page = 1;
      render();
      scrollToBrowse();
    },
    onChooseRegion: (region) => {
      input.value = region;
      clearTimeout(searchTimer);
      applySearch();
      scrollToBrowse();
    },
    onChooseCon: (id) => {
      clearTimeout(searchTimer);
      applySearch();
      openFromUi(id);
    },
  });
}

// Connect the toolbar controls (country, year, status chips, following only,
// clear, view tabs) and the "more updates" and retry buttons.
function wireToolbar() {
  countryPicker = createCountryPicker(elementById('countryPicker'), {
    onChange: (value) => {
      state.country = value;
      state.page = 1;
      render();
    },
  });

  elementById('yearSelect').addEventListener('change', (event) => {
    state.year = event.target.value;
    state.page = 1;
    // A specific year opens the calendar on its first month with something in it.
    if (/^\d{4}$/.test(state.year)) {
      const year = Number(state.year);
      const thisYear = Number(today.slice(0, 4));
      let calendarMonth = `${year}-01`;
      if (year === thisYear) {
        calendarMonth = today.slice(0, 7);
      }
      setCalendarMonth(elementById('calendarView'), calendarMonth);
    } else {
      setCalendarMonth(elementById('calendarView'), today.slice(0, 7));
    }
    render();
  });

  elementById('statusFilter').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-status]');
    if (!chip) {
      return;
    }
    const slug = chip.dataset.status;
    if (state.statuses.has(slug)) {
      state.statuses.delete(slug);
    } else {
      state.statuses.add(slug);
    }
    state.page = 1;
    render();
  });

  elementById('followingOnly').addEventListener('click', () => {
    state.followingOnly = !state.followingOnly;
    state.page = 1;
    render();
  });
  elementById('clearFilters').addEventListener('click', () => {
    clearFilters();
    // The button hides itself once nothing is filtered, taking focus with it.
    focusResults();
  });

  // View tabs: click, plus arrow keys moving between the two.
  const tabs = elementById('viewTabs');
  tabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[role="tab"]');
    if (tab) {
      setView(tab.dataset.view);
    }
  });
  tabs.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      return;
    }
    event.preventDefault();
    // Arrows switch to the other tab; Home and End pick the first and last.
    let nextView = 'list';
    if (state.view === 'list') {
      nextView = 'calendar';
    }
    if (event.key === 'Home') {
      nextView = 'list';
    } else if (event.key === 'End') {
      nextView = 'calendar';
    }
    setView(nextView, { focus: true });
  });

  elementById('updatesMore').addEventListener('click', () => {
    state.updatesShown += UPDATES_STEP;
    const data = getData();
    if (data) {
      renderUpdates(data);
    }
  });

  elementById('retryBtn').addEventListener('click', () => load({ force: true }));
}

// ---------------------------------------------------------------------------
// Routing: /con/<id> opens the detail dialog
// ---------------------------------------------------------------------------

// Open or close the detail dialog to match the address. The id is checked
// against the id format first, so a made-up address shows "not found" rather
// than being passed on.
function routeFromLocation() {
  const match = CON_PATH.exec(location.pathname);
  if (!match) {
    closeCon({ navigate: false });
    return;
  }
  if (!getData()) {
    return;
  }
  let id = '';
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    id = '';
  }
  if (!CON_ID.test(id)) {
    id = '-';
  }
  openCon(id, { push: false });
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

// Loading is over: drop the busy flags and the screen reader "Loading" lines.
function finishLoading() {
  for (const [regionId, statusId] of [['weekBody', 'weekLoading'], ['listView', 'listLoading']]) {
    elementById(regionId).removeAttribute('aria-busy');
    const status = document.getElementById(statusId);
    if (status) {
      status.remove();
    }
  }
}

// Fetch the data. On failure show the error box. With no data at all, the
// week and the spotlight are emptied and say the list could not be loaded,
// never that it is a quiet week. A failed reload while earlier data is still on
// screen leaves the week and the spotlight as they are, so they keep agreeing.
async function load({ force = false } = {}) {
  elementById('browseError').classList.add('hidden');
  try {
    await loadData({ force });
    loadFailed = false;
    lastLoad = Date.now();
    finishLoading();
  } catch {
    loadFailed = true;
    finishLoading();
    const skeleton = elementById('listSkeleton');
    if (skeleton) {
      skeleton.classList.add('hidden');
    }
    elementById('browseError').classList.remove('hidden');
    if (getData()) {
      return;
    }
    for (const id of ['weekOngoing', 'weekUpcoming']) {
      elementById(id).replaceChildren();
    }
    for (const id of ['weekOngoingTitle', 'weekUpcomingTitle', 'weekEmpty']) {
      elementById(id).classList.add('hidden');
    }
    elementById('weekError').classList.remove('hidden');
    renderSpotlight(elementById('spotlight'), null);
  }
}

// Coming back to a tab that has been away a while: new data, and a new "today"
// if midnight passed.
function wireFreshness() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      return;
    }
    if (localToday() !== today && getData()) {
      renderAll();
    }
    if (Date.now() - lastLoad > 15 * 60 * 1000) {
      load({ force: true });
    }
  });
  window.addEventListener('online', () => load({ force: true }));
  window.addEventListener('offline', () => {
    const data = getData();
    if (data) {
      renderFooter({ ...data, offline: true });
    }
  });
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

// A search handed over in the address, /?q=<text> (the "page not found" page's
// search box sends one): fills the hero search box and filters the list by it
// from the first draw. Does nothing when there is no ?q= or it is blank.
function applyInitialSearch() {
  const wanted = new URL(location.href).searchParams.get('q');
  if (wanted === null) {
    return;
  }
  const searchText = wanted.trim();
  if (searchText === '') {
    return;
  }
  elementById('searchInput').value = searchText;
  elementById('searchClear').classList.remove('hidden');
  state.query = searchText;
}

// Takes ?q= off the address once the search no longer matches it (the visitor
// changed or cleared it, picked a country, or pressed Clear), so a reload, a
// bookmark or a shared link does not bring the old search back. The rest of
// the address (other parameters, any #section) is kept, and nothing is added
// to the back button's history.
function forgetStaleAddressSearch() {
  const address = new URL(location.href);
  const addressSearch = address.searchParams.get('q');
  if (addressSearch === null) {
    return;
  }
  if (addressSearch.trim() === state.query && state.query !== '') {
    return;
  }
  address.searchParams.delete('q');
  history.replaceState(history.state, '', address.pathname + address.search + address.hash);
}

// The view to start in: the ?view= address parameter wins, then the choice
// remembered on this device, then the list.
function readInitialView() {
  const wanted = new URL(location.href).searchParams.get('view');
  if (wanted === 'calendar' || wanted === 'list') {
    return wanted;
  }
  try {
    if (localStorage.getItem(VIEW_KEY) === 'calendar') {
      return 'calendar';
    }
    return 'list';
  } catch {
    return 'list';
  }
}

// Start the page: shared shell, wiring, first view, then the data load.
function start() {
  startBlobImages();
  initTheme();
  hydrateIcons();
  initPhotoStrip();
  initLinkedText();
  initSectionLinks();
  wireModals();
  initThemeModal();
  initUpdateBar();
  initAlerts();
  mountTourReplay(elementById('tourReplay'));
  elementById('currentYear').textContent = String(new Date().getFullYear());

  wireSearch();
  applyInitialSearch();
  wireToolbar();
  wireFreshness();

  // state.view starts as 'list' and state.year as the list's default, so a
  // calendar remembered from last time switches the Year menu to its default.
  setView(readInitialView(), { persist: false });

  onData(() => {
    haystacks.clear();
    renderAll();
    settleArrivalSection();
    if (CON_PATH.test(location.pathname)) {
      routeFromLocation();
    }
  });
  onChange(() => {
    // Language changed: static text is retranslated by i18n itself; the parts
    // drawn in code are drawn again.
    haystacks.clear();
    renderAll();
  });
  onFollowsChange(() => {
    syncFollowButtons();
    syncFeedLink();
  });
  // With Following only on, a follow or unfollow made elsewhere (the dialog,
  // Telegram, another tab) redraws the list. A star pressed on a card does not,
  // so the card the reader just unfollowed does not vanish under their finger.
  // The one exception is the "Nothing followed yet" box: it has no cards to
  // lose, and once something is followed its words are no longer true.
  document.addEventListener('furst:follows', (event) => {
    if (!state.followingOnly || !event.detail) {
      return;
    }
    if (event.detail.source !== 'toggle' || isShowingNoneFollowed()) {
      render();
    }
  });
  window.addEventListener('popstate', routeFromLocation);

  load().then(() => {
    if (loadFailed) {
      return;
    }
    initTour({ page: 'home' });
  });
}

start();
