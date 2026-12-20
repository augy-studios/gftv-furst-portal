// The month calendar. A grid of days, Monday first, with every con drawn on each
// day it runs. Selecting a day lists its cons underneath.
//
// renderCalendar() can be called again and again (every filter change does) and
// the calendar keeps its own month, selected day and focus between calls, in a
// WeakMap keyed by its container, so a re-render never throws the reader back to
// the current month.
//
// Keyboard (a WAI-ARIA grid with one tab stop): arrows move a day or a week,
// Home and End go to the start and end of the week, PageUp and PageDown change
// month, Enter or Space selects the day.

import { t, getLocale } from '../assets/i18n/i18n.js';
import { icon } from './icons.js';
import { createElement } from './ui.js';
import {
  parseDay, toIsoDay, addDays, dayNumber, localToday, formatMonth, formatDay, statusSlug,
} from './format.js';
import { conCard, syncFollowButtons } from './list.js';

const states = new WeakMap();
const MAX_CHIPS = 3;
const MAX_DOTS = 4;

function monthOf(iso) {
  return iso.slice(0, 7);
}

function shiftMonth(month, count) {
  const date = parseDay(`${month}-01`);
  return toIsoDay(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1))).slice(0, 7);
}

// Monday-first offset of a day: Monday is 0, Sunday is 6.
function mondayIndex(date) {
  return (date.getUTCDay() + 6) % 7;
}

// Index of the cons by day for the days on show.
function indexByDay(cons, firstDay, lastDay) {
  const first = dayNumber(firstDay);
  const last = dayNumber(lastDay);
  const index = new Map();
  for (const con of cons) {
    const start = dayNumber(con.start);
    if (start === null) {
      continue;
    }
    const endRaw = dayNumber(con.end);
    const end = endRaw === null || endRaw < start ? start : endRaw;
    if (end < first || start > last) {
      continue;
    }
    for (let day = Math.max(start, first); day <= Math.min(end, last); day++) {
      const key = toIsoDay(new Date(day * 86400000));
      if (!index.has(key)) {
        index.set(key, []);
      }
      index.get(key).push(con);
    }
  }
  return index;
}

// options: { month: 'YYYY-MM' (first draw only), today, onSelectDay(iso), onOpen(id) }
export function renderCalendar(container, cons, options = {}) {
  const locale = getLocale();
  const today = options.today || localToday();
  let state = states.get(container);
  if (!state) {
    state = { month: options.month || monthOf(today), selected: null, focus: null, refocus: false };
    states.set(container, state);
  }
  state.cons = cons;
  state.options = options;
  draw(container, state, locale, today);
}

function draw(container, state, locale, today) {
  const { month, cons } = state;
  const first = parseDay(`${month}-01`);
  const offset = mondayIndex(first);
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const rows = Math.ceil((offset + daysInMonth) / 7);
  const gridStart = addDays(`${month}-01`, -offset);
  const gridEnd = addDays(gridStart, rows * 7 - 1);
  const index = indexByDay(cons, gridStart, gridEnd);

  // The one tab stop: the focused day if it is in the grid, else the selected
  // day, else today, else the first of the month.
  let focus = state.focus;
  if (!focus || focus < gridStart || focus > gridEnd) {
    focus = state.selected && state.selected >= gridStart && state.selected <= gridEnd ? state.selected
      : (monthOf(today) === month ? today : `${month}-01`);
  }
  state.focus = focus;

  // Header: previous, the month, next, today.
  const title = createElement('h3', {
    class: 'cal-title',
    id: 'calTitle',
    'aria-live': 'polite',
    text: formatMonth(month, locale),
  });
  const prev = navButton('chevron-left', t('cal.prev'), () => go(container, state, -1));
  const next = navButton('chevron-right', t('cal.next'), () => go(container, state, 1));
  const todayButton = createElement('button', { class: 'btn btn-small cal-today', type: 'button', text: t('cal.today') });
  todayButton.addEventListener('click', () => {
    state.month = monthOf(today);
    state.focus = today;
    state.refocus = false;
    draw(container, state, locale, today);
  });
  const head = createElement('div', { class: 'cal-head' }, [
    createElement('div', { class: 'cal-nav' }, [prev, next]),
    title,
    todayButton,
  ]);

  // Weekday names, Monday first. 2024-01-01 was a Monday.
  const weekdays = createElement('div', { class: 'cal-row cal-weekdays', role: 'row' });
  for (let i = 0; i < 7; i++) {
    const date = new Date(Date.UTC(2024, 0, 1 + i));
    let short = '';
    let long = '';
    try {
      short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(date);
      long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(date);
    } catch {
      short = long = String(i + 1);
    }
    weekdays.append(createElement('div', { class: 'cal-weekday', role: 'columnheader', 'aria-label': long, text: short }));
  }

  const grid = createElement('div', {
    class: 'cal-grid',
    role: 'grid',
    'aria-labelledby': 'calTitle',
  });
  grid.append(weekdays);

  for (let row = 0; row < rows; row++) {
    const line = createElement('div', { class: 'cal-row', role: 'row' });
    for (let col = 0; col < 7; col++) {
      const iso = addDays(gridStart, row * 7 + col);
      line.append(dayCell(iso, month, index.get(iso) || [], { focus, today, selected: state.selected, locale }));
    }
    grid.append(line);
  }

  grid.addEventListener('keydown', (event) => onKey(event, container, state, locale, today));
  grid.addEventListener('click', (event) => {
    const cell = event.target.closest('[data-day]');
    if (cell) {
      select(container, state, cell.getAttribute('data-day'), locale, today, true);
    }
  });

  const panel = createElement('div', { class: 'cal-day', id: 'calDay', 'aria-live': 'polite' });
  fillDayPanel(panel, state, locale, today);

  container.replaceChildren(head, grid, panel);

  if (state.refocus) {
    state.refocus = false;
    const cell = grid.querySelector(`[data-day="${state.focus}"]`);
    if (cell) {
      cell.focus();
    }
  }
}

function navButton(iconName, label, handler) {
  const button = createElement('button', { class: 'icon-btn cal-step', type: 'button', 'aria-label': label });
  button.innerHTML = icon(iconName);
  button.addEventListener('click', handler);
  return button;
}

function go(container, state, step) {
  state.month = shiftMonth(state.month, step);
  state.focus = null;
  state.refocus = false;
  draw(container, state, getLocale(), state.options.today || localToday());
}

function dayCell(iso, month, cons, { focus, today, selected, locale }) {
  const date = parseDay(iso);
  const outside = monthOf(iso) !== month;
  const classes = ['cal-cell'];
  if (outside) {
    classes.push('is-outside');
  }
  if (iso === today) {
    classes.push('is-today');
  }
  if (iso === selected) {
    classes.push('is-selected');
  }
  if (cons.length) {
    classes.push('has-cons');
  }
  let label = formatDay(iso, locale);
  if (cons.length) {
    label += `, ${t('browse.count', { count: cons.length })}`;
  }
  const cell = createElement('div', {
    class: classes.join(' '),
    role: 'gridcell',
    tabindex: iso === focus ? '0' : '-1',
    'data-day': iso,
    'aria-label': label,
    'aria-selected': String(iso === selected),
  });
  if (iso === today) {
    cell.setAttribute('aria-current', 'date');
  }
  cell.append(createElement('span', { class: 'cal-num', 'aria-hidden': 'true', text: String(date.getUTCDate()) }));

  // Chips (wide screens) and dots (480px and below) are both drawn; CSS shows one.
  const chips = createElement('span', { class: 'cal-chips', 'aria-hidden': 'true' });
  cons.slice(0, MAX_CHIPS).forEach((con) => {
    chips.append(createElement('span', { class: `cal-chip status-${statusSlug(con.status)}`, text: con.name }));
  });
  if (cons.length > MAX_CHIPS) {
    chips.append(createElement('span', { class: 'cal-more', text: t('cal.more', { count: cons.length - MAX_CHIPS }) }));
  }
  const dots = createElement('span', { class: 'cal-dots', 'aria-hidden': 'true' });
  cons.slice(0, MAX_DOTS).forEach((con) => {
    dots.append(createElement('span', { class: `cal-dot status-${statusSlug(con.status)}` }));
  });
  cell.append(chips, dots);
  return cell;
}

function select(container, state, iso, locale, today, refocus) {
  state.selected = iso;
  state.focus = iso;
  state.refocus = refocus;
  if (monthOf(iso) !== state.month) {
    state.month = monthOf(iso);
  }
  draw(container, state, locale, today);
  if (state.options.onSelectDay) {
    state.options.onSelectDay(iso);
  }
}

function onKey(event, container, state, locale, today) {
  const cell = event.target.closest('[data-day]');
  if (!cell) {
    return;
  }
  const iso = cell.getAttribute('data-day');
  let target = null;
  switch (event.key) {
    case 'ArrowLeft': target = addDays(iso, -1); break;
    case 'ArrowRight': target = addDays(iso, 1); break;
    case 'ArrowUp': target = addDays(iso, -7); break;
    case 'ArrowDown': target = addDays(iso, 7); break;
    case 'Home': target = addDays(iso, -mondayIndex(parseDay(iso))); break;
    case 'End': target = addDays(iso, 6 - mondayIndex(parseDay(iso))); break;
    case 'PageUp': target = shiftDay(iso, -1); break;
    case 'PageDown': target = shiftDay(iso, 1); break;
    case 'Enter':
    case ' ':
      event.preventDefault();
      select(container, state, iso, locale, today, true);
      return;
    default:
      return;
  }
  event.preventDefault();
  state.focus = target;
  state.refocus = true;
  if (monthOf(target) !== state.month) {
    state.month = monthOf(target);
  }
  draw(container, state, locale, today);
}

// The same day number one month later or earlier, clamped to that month's length.
function shiftDay(iso, step) {
  const month = shiftMonth(monthOf(iso), step);
  const length = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const day = Math.min(Number(iso.slice(8, 10)), length);
  return `${month}-${String(day).padStart(2, '0')}`;
}

function fillDayPanel(panel, state, locale, today) {
  if (!state.selected) {
    panel.append(createElement('p', { class: 'muted cal-hint', text: t('cal.select-hint') }));
    return;
  }
  const dayNo = dayNumber(state.selected);
  const onDay = state.cons.filter((con) => {
    const start = dayNumber(con.start);
    if (start === null) {
      return false;
    }
    const end = dayNumber(con.end);
    return dayNo >= start && dayNo <= (end === null || end < start ? start : end);
  });
  panel.append(createElement('h4', { class: 'cal-day-title', text: t('cal.day-heading', { date: formatDay(state.selected, locale) }) }));
  if (!onDay.length) {
    panel.append(createElement('p', { class: 'muted', text: t('cal.day-empty') }));
    return;
  }
  const list = createElement('ul', { class: 'con-list' }, onDay.map((con) => conCard(con, {
    today, locale, onOpen: state.options.onOpen, withYear: true,
  })));
  panel.append(list);
  syncFollowButtons(panel);
}

// Jump the calendar to a month ('YYYY-MM') the next time it draws, for example when
// the year filter changes to a past year.
export function setCalendarMonth(container, month) {
  const state = states.get(container);
  if (state) {
    state.month = month;
    state.focus = null;
  } else {
    states.set(container, { month, selected: null, focus: null, refocus: false });
  }
}
