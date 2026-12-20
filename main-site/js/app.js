// Entry module for the home page: wires the shared shell (i18n, theme, dialogs,
// update bar, alerts, tour) and runs the page itself: the hero search, the
// "this week" cards, the browse toolbar with its list and calendar views, the
// recent updates and the footer.
//
// One filter state object drives everything under the toolbar. Anything that
// changes it calls render(), which draws from the loaded data. The data comes
// from data.js, so a reload while offline still has something to show.

import '../assets/i18n/boot.js';
import { t, getLocale, onChange } from '../assets/i18n/i18n.js';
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
  statusSlug, statusKey, localToday, addDays, lastDay, dayNumber, conSort, countryName, fold,
  isCalledOff, safeUrl, formatRange,
} from './format.js';
import {
  renderList, conCard, createCountryPicker, syncFollowButtons,
} from './list.js';
import { renderCalendar, setCalendarMonth } from './calendar.js';
import { openCon, closeCon, refreshCon } from './detail.js';

const VIEW_KEY = 'gftv-furst.view';
const PAGE_SIZE = 60;
const SEARCH_DELAY = 150;
const CON_PATH = /^\/con\/([^/]+)\/?$/;
const CON_ID = /^[0-9]{4}-[a-z0-9]{10}(-[a-z0-9]{1,8})?$/;
// Statuses shown as filter chips, in the order that is most useful to someone
// planning a trip: what is on, what is coming, then what is over.
const STATUS_ORDER = ['ongoing', 'incoming', 'to-hold', 'deferred', 'completed', 'cancelled', 'closed', 'other'];
const HOLD_SLUGS = ['to-hold', 'incoming', 'ongoing'];
const UPDATES_STEP = 8;

const state = {
  query: '',
  year: 'upcoming',
  country: 'all',
  statuses: new Set(),
  followingOnly: false,
  view: 'list',
  shown: PAGE_SIZE,
  updatesShown: UPDATES_STEP,
};

const el = (id) => document.getElementById(id);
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
    parts.push(countryName(con.country, locale), countryName(con.country, 'en'), con.country);
  }
  const text = fold(parts.filter(Boolean).join(' '));
  haystacks.set(con.id, { locale, text });
  return text;
}

function matchesQuery(con, tokens) {
  if (!tokens.length) {
    return true;
  }
  const text = haystack(con);
  return tokens.every((token) => text.includes(token));
}

// Upcoming: still on or ahead of today. A con with no date counts when its year
// is this year or a later one.
function isUpcoming(con) {
  if (con.start) {
    return lastDay(con) >= today;
  }
  return con.year >= Number(today.slice(0, 4));
}

function matchesYear(con) {
  if (state.year === 'all') {
    return true;
  }
  if (state.year === 'upcoming') {
    return isUpcoming(con);
  }
  return String(con.year) === state.year;
}

// Filter the data. options.skipCountry leaves the country filter out, which is
// how each country's count is worked out.
function filtered(options = {}) {
  const data = getData();
  if (!data) {
    return [];
  }
  const tokens = fold(state.query).split(/\s+/).filter(Boolean);
  return data.cons.filter((con) => {
    if (!matchesYear(con)) {
      return false;
    }
    if (!options.skipCountry && state.country !== 'all') {
      const code = con.country || 'none';
      if (code !== state.country) {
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

function hasActiveFilters() {
  return Boolean(state.query) || state.year !== 'upcoming' || state.country !== 'all'
    || state.statuses.size > 0 || state.followingOnly;
}

// Newest first when looking back, soonest first when looking ahead.
function listOrder() {
  if (state.year === 'upcoming') {
    return 'asc';
  }
  if (state.year === 'all') {
    return 'desc';
  }
  return Number(state.year) >= Number(today.slice(0, 4)) ? 'asc' : 'desc';
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

function buildYearSelect(data) {
  const select = el('yearSelect');
  const years = [...new Set(data.cons.map((con) => con.year))].filter(Boolean).sort((a, b) => b - a);
  select.replaceChildren(
    createElement('option', { value: 'upcoming', text: t('browse.year-upcoming') }),
    createElement('option', { value: 'all', text: t('browse.year-all') }),
    ...years.map((year) => createElement('option', { value: String(year), text: String(year) })),
  );
  select.value = state.year;
  if (select.value !== state.year) {
    state.year = 'upcoming';
    select.value = 'upcoming';
  }
}

function buildStatusChips(data) {
  const present = new Set(data.cons.map((con) => statusSlug(con.status)));
  const box = el('statusFilter');
  box.replaceChildren(...STATUS_ORDER.filter((slug) => present.has(slug)).map((slug) => {
    const chip = createElement('button', {
      class: 'chip',
      type: 'button',
      'data-status': slug,
      'aria-pressed': String(state.statuses.has(slug)),
      text: t(`status.${slug}`),
    });
    return chip;
  }));
}

function buildCountryOptions() {
  const locale = getLocale();
  const counts = new Map();
  for (const con of filtered({ skipCountry: true })) {
    const code = con.country || 'none';
    counts.set(code, (counts.get(code) || 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const options = [...counts.entries()]
    .filter(([code]) => code !== 'none')
    .map(([code, count]) => ({ value: code, country: code, label: countryName(code, locale), count }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));
  if (counts.has('none')) {
    options.push({ value: 'none', country: null, label: t('browse.country-none'), count: counts.get('none') });
  }
  // Keep the chosen country in the list even when other filters leave it empty.
  if (state.country !== 'all' && !options.some((option) => option.value === state.country)) {
    options.push({
      value: state.country,
      country: state.country === 'none' ? null : state.country,
      label: state.country === 'none' ? t('browse.country-none') : countryName(state.country, locale),
      count: 0,
    });
  }
  options.unshift({ value: 'all', country: null, label: t('browse.country-all'), count: total });
  countryPicker.setOptions(options, state.country);
}

function syncToolbarState() {
  for (const chip of el('statusFilter').querySelectorAll('[data-status]')) {
    chip.setAttribute('aria-pressed', String(state.statuses.has(chip.dataset.status)));
  }
  el('followingOnly').setAttribute('aria-pressed', String(state.followingOnly));
  el('yearSelect').value = state.year;
  el('clearFilters').classList.toggle('hidden', !hasActiveFilters());
  el('searchClear').classList.toggle('hidden', !state.query);
}

function setView(view, { focus = false, persist = true } = {}) {
  state.view = view === 'calendar' ? 'calendar' : 'list';
  if (persist) {
    try { localStorage.setItem(VIEW_KEY, state.view); } catch { /* not remembered */ }
  }
  for (const tab of el('viewTabs').querySelectorAll('[role="tab"]')) {
    const on = tab.dataset.view === state.view;
    tab.classList.toggle('active', on);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) {
      tab.focus();
    }
  }
  el('listView').classList.toggle('hidden', state.view !== 'list');
  el('calendarView').classList.toggle('hidden', state.view !== 'calendar');
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function openFromUi(id) {
  openCon(id);
}

function renderStats(data) {
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale);
  const year = Number(today.slice(0, 4));
  const hold = data.cons.filter((con) => con.year === year && HOLD_SLUGS.includes(statusSlug(con.status))).length;
  const week = weekLists(data.cons);
  const countries = new Set(data.cons.map((con) => con.country).filter(Boolean)).size;
  el('statHold').textContent = number.format(hold);
  el('statWeek').textContent = number.format(week.ongoing.length + week.upcoming.length);
  el('statCountries').textContent = number.format(countries);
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
  ongoing.sort((a, b) => conSort(a, b));
  upcoming.sort((a, b) => conSort(a, b));
  return { ongoing, upcoming };
}

function renderWeek(data) {
  const locale = getLocale();
  const { ongoing, upcoming } = weekLists(data.cons);
  const fill = (list, cons) => {
    list.removeAttribute('aria-hidden');
    list.replaceChildren(...cons.map((con) => conCard(con, {
      today, locale, compact: true, withYear: true, onOpen: openFromUi,
    })));
  };
  fill(el('weekOngoing'), ongoing);
  fill(el('weekUpcoming'), upcoming);
  el('weekOngoingTitle').classList.toggle('hidden', ongoing.length === 0);
  el('weekUpcomingTitle').classList.toggle('hidden', upcoming.length === 0);
  el('weekEmpty').classList.toggle('hidden', ongoing.length + upcoming.length > 0);
}

function renderEmpty(container, count) {
  const box = createElement('div', { class: 'empty-state glass-card' });
  box.append(createElement('p', { text: t(state.followingOnly && count === 0 && !state.query ? 'browse.empty-following' : 'browse.empty') }));
  const row = createElement('div', { class: 'empty-actions' });
  if (state.year !== 'all') {
    const all = createElement('button', { class: 'btn btn-small', type: 'button', text: t('browse.search-all-years') });
    all.addEventListener('click', () => { state.year = 'all'; state.shown = PAGE_SIZE; render(); });
    row.append(all);
  }
  if (hasActiveFilters()) {
    const clear = createElement('button', { class: 'btn btn-small btn-quiet', type: 'button', text: t('browse.clear') });
    clear.addEventListener('click', clearFilters);
    row.append(clear);
  }
  box.append(row);
  container.replaceChildren(box);
}

function renderBrowse() {
  const data = getData();
  if (!data) {
    return;
  }
  el('browseError').classList.add('hidden');
  const cons = filtered();
  el('resultCount').textContent = t('browse.count', { count: cons.length });
  buildCountryOptions();
  syncToolbarState();

  if (state.view === 'list') {
    const container = el('listView');
    if (!cons.length) {
      renderEmpty(container, cons.length);
    } else {
      renderList(container, cons, {
        today,
        limit: state.shown,
        order: listOrder(),
        onOpen: openFromUi,
        onMore: () => {
          const before = state.shown;
          state.shown += PAGE_SIZE;
          renderBrowse();
          const cards = el('listView').querySelectorAll('.con-card .con-main');
          const target = cards[before];
          if (target) {
            target.focus();
          }
        },
      });
    }
  } else {
    renderCalendar(el('calendarView'), cons, { today, onOpen: openFromUi });
  }
  syncFollowButtons();
}

const RELATIVE_UNITS = [['day', 86400], ['hour', 3600], ['minute', 60]];

function relativeTime(iso) {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) {
    return '';
  }
  const seconds = Math.round((when.getTime() - Date.now()) / 1000);
  let format;
  try {
    format = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  } catch {
    format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  }
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) {
      return format.format(Math.round(seconds / size), unit);
    }
  }
  return format.format(0, 'minute');
}

// The status or the dates out of a change's before/after, whichever shape the
// server stored.
function changeStatus(value) {
  const raw = value && typeof value === 'object' ? value.status : value;
  return raw ? t(statusKey(raw)) : '';
}

function changeDates(value) {
  if (!value || typeof value !== 'object') {
    return '';
  }
  const con = {
    start: value.start || value.start_date || null,
    end: value.end || value.end_date || null,
    dateText: value.dateText || value.date_text || null,
  };
  if (!con.start && !con.dateText) {
    return '';
  }
  return formatRange(con, getLocale());
}

function describeChange(change) {
  const name = change.name || '';
  switch (change.kind) {
    case 'new':
      return t('updates.new', { name });
    case 'removed':
      return t('updates.removed', { name });
    case 'status': {
      const from = changeStatus(change.before);
      const to = changeStatus(change.after);
      return from && to
        ? t('updates.status', { name, from, to })
        : t('updates.status-to', { name, to: to || from });
    }
    case 'dates': {
      const from = changeDates(change.before);
      const to = changeDates(change.after);
      if (from && to) {
        return t('updates.dates', { name, from, to });
      }
      return to ? t('updates.dates-set', { name, to }) : t('updates.dates-cleared', { name });
    }
    default:
      return name;
  }
}

const CHANGE_ICONS = { new: 'star', status: 'info', dates: 'calendar', removed: 'trash' };

function renderUpdates(data) {
  const list = el('updatesList');
  const changes = data.changes || [];
  const known = new Set(data.cons.map((con) => con.id));
  const shown = changes.slice(0, state.updatesShown);
  el('updatesEmpty').classList.toggle('hidden', changes.length > 0);
  list.classList.toggle('hidden', changes.length === 0);
  el('updatesMoreRow').classList.toggle('hidden', changes.length <= state.updatesShown);
  list.replaceChildren(...shown.map((change) => {
    const item = createElement('li', { class: `update-item kind-${change.kind}` });
    const mark = createElement('span', { class: 'icon update-mark', 'aria-hidden': 'true' });
    mark.innerHTML = icon(CHANGE_ICONS[change.kind] || 'info');
    const text = describeChange(change);
    const when = createElement('time', { class: 'update-when', datetime: change.at || '', text: relativeTime(change.at) });
    const body = createElement('span', { class: 'update-text' });
    if (change.conId && known.has(change.conId) && change.kind !== 'removed') {
      const open = createElement('a', {
        class: 'update-open',
        href: `/con/${encodeURIComponent(change.conId)}`,
        text,
      });
      open.addEventListener('click', (event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          openCon(change.conId);
        }
      });
      body.append(open);
    } else {
      body.textContent = text;
    }
    item.append(mark, body, when);
    return item;
  }));
}

function renderFooter(data) {
  const source = safeUrl(data.sheetUrl);
  if (source) {
    el('dataSource').href = source;
  }
  if (data.fetchedAt) {
    const when = new Date(data.fetchedAt);
    if (!Number.isNaN(when.getTime())) {
      let text;
      try {
        text = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(when);
      } catch {
        text = when.toLocaleString();
      }
      el('lastUpdated').textContent = t('footer.updated', { time: text });
    }
  }
  const banner = el('offlineBanner');
  if (data.offline || data.stale) {
    el('offlineText').textContent = t(data.offline ? 'offline.banner' : 'footer.stale');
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
  const link = el('calendarFeed');
  link.classList.toggle('hidden', ids.length === 0);
  if (ids.length) {
    link.href = `/api/calendar.ics?ids=${ids.map(encodeURIComponent).join(',')}`;
  }
}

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

function render() {
  if (getData()) {
    renderBrowse();
  }
}

function clearFilters() {
  state.query = '';
  el('searchInput').value = '';
  state.year = 'upcoming';
  state.country = 'all';
  state.statuses.clear();
  state.followingOnly = false;
  state.shown = PAGE_SIZE;
  render();
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function wireSearch() {
  const input = el('searchInput');
  const apply = () => {
    state.query = input.value.trim();
    state.shown = PAGE_SIZE;
    render();
  };
  input.addEventListener('input', () => {
    el('searchClear').classList.toggle('hidden', !input.value);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(apply, SEARCH_DELAY);
  });
  el('searchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(searchTimer);
    apply();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el('browse').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  });
  el('searchClear').addEventListener('click', () => {
    input.value = '';
    clearTimeout(searchTimer);
    apply();
    input.focus();
  });
}

function wireToolbar() {
  countryPicker = createCountryPicker(el('countryPicker'), {
    onChange: (value) => { state.country = value; state.shown = PAGE_SIZE; render(); },
  });

  el('yearSelect').addEventListener('change', (event) => {
    state.year = event.target.value;
    state.shown = PAGE_SIZE;
    // A specific year opens the calendar on its first month with something in it.
    if (/^\d{4}$/.test(state.year)) {
      const year = Number(state.year);
      const thisYear = Number(today.slice(0, 4));
      setCalendarMonth(el('calendarView'), year === thisYear ? today.slice(0, 7) : `${year}-01`);
    } else {
      setCalendarMonth(el('calendarView'), today.slice(0, 7));
    }
    render();
  });

  el('statusFilter').addEventListener('click', (event) => {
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
    state.shown = PAGE_SIZE;
    render();
  });

  el('followingOnly').addEventListener('click', () => {
    state.followingOnly = !state.followingOnly;
    state.shown = PAGE_SIZE;
    render();
  });
  el('clearFilters').addEventListener('click', clearFilters);

  // View tabs: click, plus arrow keys moving between the two.
  const tabs = el('viewTabs');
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
    const next = state.view === 'list' ? 'calendar' : 'list';
    setView(event.key === 'Home' ? 'list' : event.key === 'End' ? 'calendar' : next, { focus: true });
  });

  el('updatesMore').addEventListener('click', () => {
    state.updatesShown += UPDATES_STEP;
    const data = getData();
    if (data) {
      renderUpdates(data);
    }
  });

  el('retryBtn').addEventListener('click', () => load({ force: true }));
}

// ---------------------------------------------------------------------------
// Routing: /con/<id> opens the detail dialog
// ---------------------------------------------------------------------------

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
  openCon(CON_ID.test(id) ? id : '-', { push: false });
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function load({ force = false } = {}) {
  el('browseError').classList.add('hidden');
  try {
    await loadData({ force });
    loadFailed = false;
    lastLoad = Date.now();
  } catch {
    loadFailed = true;
    el('listSkeleton')?.classList.add('hidden');
    el('browseError').classList.remove('hidden');
    for (const id of ['weekOngoing', 'weekUpcoming']) {
      el(id).replaceChildren();
    }
    el('weekEmpty').classList.remove('hidden');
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

function readInitialView() {
  const wanted = new URLSearchParams(location.search).get('view');
  if (wanted === 'calendar' || wanted === 'list') {
    return wanted;
  }
  try {
    return localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'list';
  } catch {
    return 'list';
  }
}

function start() {
  initTheme();
  hydrateIcons();
  wireModals();
  initThemeModal();
  initUpdateBar();
  initAlerts();
  mountTourReplay(el('tourReplay'));
  el('currentYear').textContent = String(new Date().getFullYear());

  wireSearch();
  wireToolbar();
  wireFreshness();

  state.view = readInitialView();
  setView(state.view, { persist: false });

  onData(() => {
    renderAll();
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
  document.addEventListener('furst:follows', (event) => {
    if (state.followingOnly && event.detail && event.detail.source !== 'toggle') {
      render();
    }
  });
  window.addEventListener('popstate', routeFromLocation);

  load().then(() => {
    if (loadFailed) {
      return;
    }
    initTour({
      page: 'home',
      steps: [
        { el: '#searchForm', key: 'tour.home.search' },
        { el: '#week', key: 'tour.home.week' },
        { el: '#viewTabs', key: 'tour.home.views' },
        { el: '#week .con-follow, #listView .con-follow', key: 'home.tour-star' },
        { el: '#alertsBtn', key: 'tour.home.alerts' },
        { el: '#themeBtn', key: 'home.tour-theme' },
      ],
    });
  });
}

start();
