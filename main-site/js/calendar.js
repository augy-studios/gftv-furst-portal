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

import { t as translate, getLocale } from '../assets/i18n/i18n.js';
import { icon } from './icons.js';
import { createElement } from './ui.js';
import {
  intlLocale, parseDay, toIsoDay, addDays, dayNumber, localToday, formatMonth, formatDay, statusSlug,
} from './format.js';
import { conCard, syncFollowButtons } from './list.js';

const states = new WeakMap();
const MAX_CHIPS = 3;
const MAX_DOTS = 4;
// A dot's shape as well as its colour tells the status: round is the usual, square is
// called off or put off, so colour is never the only cue.
const DOT_RADIUS = { cancelled: '0', closed: '0', deferred: '2px', 'to-hold': '2px' };

// 'YYYY-MM-DD' to 'YYYY-MM'.
function monthOf(iso) {
  return iso.slice(0, 7);
}

// Move a 'YYYY-MM' month forward or back by a number of months. Date.UTC rolls
// the year over by itself, so December plus one is January of the next year.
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
    // A missing or backwards end date means a one-day con.
    let end = dayNumber(con.end);
    if (end === null || end < start) {
      end = start;
    }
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

// Draw (or redraw) the calendar into a container.
// options: { month: 'YYYY-MM' (first draw only), today, onSelectDay(iso), onOpen(id),
//   firstMonth and lastMonth: 'YYYY-MM' ends the month buttons stop at (optional) }
// The month, selected day and focus live in the state kept for this container, so
// calling this again after a filter change keeps the reader where they were.
export function renderCalendar(container, cons, options = {}) {
  const locale = getLocale();
  const today = todayFrom(options);
  let state = states.get(container);
  if (!state) {
    let startMonth = monthOf(today);
    if (options.month) {
      startMonth = options.month;
    }
    state = { month: startMonth, selected: null, focus: null, refocus: false };
    states.set(container, state);
  }
  state.cons = cons;
  state.options = options;
  draw(container, state, locale, today);
}

// The "today" date from the options, or the real local today when none was given
// (tests and the page pass their own so the calendar can be pinned to a date).
function todayFrom(options) {
  if (options.today) {
    return options.today;
  }
  return localToday();
}

// Build the whole calendar (header, weekday row, day grid, selected-day panel)
// and swap it into the container. Everything is rebuilt each time because the
// grid is small and this keeps the state and the screen from drifting apart.
function draw(container, state, locale, today) {
  state.month = clampMonth(state.month, state.options);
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
    if (state.selected && state.selected >= gridStart && state.selected <= gridEnd) {
      focus = state.selected;
    } else if (monthOf(today) === month) {
      focus = today;
    } else {
      focus = `${month}-01`;
    }
  }
  state.focus = focus;

  // Header (kept between draws so focus and the live month title survive).
  const shell = ensureShell(container, state);
  shell.title.textContent = formatMonth(month, locale);
  shell.previousButton.setAttribute('aria-label', translate('cal.prev'));
  shell.nextButton.setAttribute('aria-label', translate('cal.next'));
  // At either end of the data the step button is marked unavailable. It stays
  // focusable (aria-disabled, not disabled) so keyboard focus is not lost.
  shell.previousButton.setAttribute('aria-disabled', String(isOutOfRange(shiftMonth(month, -1), state.options)));
  shell.nextButton.setAttribute('aria-disabled', String(isOutOfRange(shiftMonth(month, 1), state.options)));
  shell.todayButton.textContent = translate('cal.today');

  // Weekday names, Monday first. 2024-01-01 was a Monday.
  const weekdays = createElement('div', { class: 'cal-row cal-weekdays', role: 'row' });
  for (let weekdayIndex = 0; weekdayIndex < 7; weekdayIndex++) {
    const date = new Date(Date.UTC(2024, 0, 1 + weekdayIndex));
    let short = '';
    let long = '';
    try {
      short = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'short', timeZone: 'UTC' }).format(date);
      long = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'long', timeZone: 'UTC' }).format(date);
    } catch {
      short = String(weekdayIndex + 1);
      long = short;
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
    for (let column = 0; column < 7; column++) {
      const iso = addDays(gridStart, row * 7 + column);
      let consOnDay = [];
      if (index.has(iso)) {
        consOnDay = index.get(iso);
      }
      line.append(dayCell(iso, month, consOnDay, { focus, today, selected: state.selected, locale }));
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

  shell.panel.replaceChildren();
  fillDayPanel(shell.panel, state, locale, today);
  if (shell.grid) {
    shell.grid.replaceWith(grid);
  } else {
    shell.head.after(grid);
  }
  shell.grid = grid;

  if (state.refocus) {
    state.refocus = false;
    const cell = grid.querySelector(`[data-day="${state.focus}"]`);
    if (cell) {
      cell.focus();
    }
  }
}

// The parts of the calendar that stay on the page between draws: the header with its
// buttons and live month title, and the live selected-day panel. Changing them in
// place keeps keyboard focus on the buttons and lets screen readers announce changes.
function ensureShell(container, state) {
  if (state.shell && state.shell.head.parentNode === container) {
    return state.shell;
  }
  const title = createElement('h3', { class: 'cal-title', id: 'calTitle', 'aria-live': 'polite' });
  const previousButton = navButton('chevron-left', () => goToMonth(container, state, -1));
  const nextButton = navButton('chevron-right', () => goToMonth(container, state, 1));
  const todayButton = createElement('button', { class: 'btn btn-small cal-today', type: 'button' });
  todayButton.addEventListener('click', () => {
    const today = todayFrom(state.options);
    state.month = monthOf(today);
    state.focus = today;
    state.refocus = false;
    draw(container, state, getLocale(), today);
  });
  const head = createElement('div', { class: 'cal-head' }, [
    createElement('div', { class: 'cal-nav' }, [previousButton, nextButton]),
    title,
    todayButton,
  ]);
  const panel = createElement('div', { class: 'cal-day', id: 'calDay', 'aria-live': 'polite' });
  container.replaceChildren(head, panel);
  state.shell = { head, title, previousButton, nextButton, todayButton, panel, grid: null };
  return state.shell;
}

// An icon-only step button; its label is set on each draw.
function navButton(iconName, handler) {
  const button = createElement('button', { class: 'icon-btn cal-step', type: 'button' });
  button.innerHTML = icon(iconName);
  button.addEventListener('click', handler);
  return button;
}

// Show the month before or after the current one. Focus is cleared so the grid
// picks a sensible tab stop for the new month.
function goToMonth(container, state, step) {
  const wanted = shiftMonth(state.month, step);
  if (isOutOfRange(wanted, state.options)) {
    return;
  }
  state.month = wanted;
  state.focus = null;
  state.refocus = false;
  draw(container, state, getLocale(), todayFrom(state.options));
}

// The distinct statuses of a day's cons in words, for the cell's accessible label.
function statusSummary(cons) {
  const slugs = [...new Set(cons.map((con) => statusSlug(con.status)))];
  return slugs.map((slug) => translate(`status.${slug}`)).join(', ');
}

// One day of the grid: its number, the status-coloured chips and dots for the
// cons running that day, and the ARIA state a screen reader needs.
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
    label += `, ${translate('browse.count', { count: cons.length })}`;
    label += `, ${statusSummary(cons)}`;
  }
  // Roving tabindex: only the focused day is a tab stop.
  let tabIndex = '-1';
  if (iso === focus) {
    tabIndex = '0';
  }
  const cell = createElement('div', {
    class: classes.join(' '),
    role: 'gridcell',
    tabindex: tabIndex,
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
    chips.append(createElement('span', { class: 'cal-more', text: translate('cal.more', { count: cons.length - MAX_CHIPS }) }));
  }
  const dots = createElement('span', { class: 'cal-dots', 'aria-hidden': 'true' });
  cons.slice(0, MAX_DOTS).forEach((con) => {
    const slug = statusSlug(con.status);
    const dot = createElement('span', { class: `cal-dot status-${slug}` });
    if (DOT_RADIUS[slug]) {
      dot.style.borderRadius = DOT_RADIUS[slug];
    }
    dots.append(dot);
  });
  cell.append(chips, dots);
  return cell;
}

// Select a day, switching month if it lies in another one, and tell the caller.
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

// Keyboard handling for the grid, following the WAI-ARIA grid pattern: arrows
// move the focus by a day or a week, Home and End go to the week's ends, PageUp
// and PageDown change month, Enter and Space select the day.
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
  // Past either end of the data the focus stays where it is, unless the day
  // is drawn in this grid (the days of the next or last month that fill the
  // first and last weeks), which the mouse can reach too.
  const targetIsDrawn = container.querySelector(`[data-day="${target}"]`) !== null;
  if (!targetIsDrawn && isOutOfRange(monthOf(target), state.options)) {
    return;
  }
  state.focus = target;
  state.refocus = true;
  if (monthOf(target) !== state.month) {
    state.month = monthOf(target);
  }
  draw(container, state, locale, today);
}

// True when a month ('YYYY-MM') is before options.firstMonth or after
// options.lastMonth. With no ends given, every month is in range.
function isOutOfRange(month, options) {
  if (!options) {
    return false;
  }
  if (options.firstMonth && month < options.firstMonth) {
    return true;
  }
  if (options.lastMonth && month > options.lastMonth) {
    return true;
  }
  return false;
}

// A month moved inside options.firstMonth and options.lastMonth, for a month
// set from outside (the year menu, an old saved state) that is past an end.
function clampMonth(month, options) {
  if (!options) {
    return month;
  }
  if (options.firstMonth && month < options.firstMonth) {
    return options.firstMonth;
  }
  if (options.lastMonth && month > options.lastMonth) {
    return options.lastMonth;
  }
  return month;
}

// The same day number one month later or earlier, clamped to that month's length.
function shiftDay(iso, step) {
  const month = shiftMonth(monthOf(iso), step);
  const daysInThatMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const day = Math.min(Number(iso.slice(8, 10)), daysInThatMonth);
  return `${month}-${String(day).padStart(2, '0')}`;
}

// Fill the panel under the grid: a hint when no day is selected, otherwise the
// cons running on the selected day as cards.
function fillDayPanel(panel, state, locale, today) {
  if (!state.selected) {
    panel.append(createElement('p', { class: 'muted cal-hint', text: translate('cal.select-hint') }));
    return;
  }
  const selectedDayNumber = dayNumber(state.selected);
  const onDay = state.cons.filter((con) => {
    const start = dayNumber(con.start);
    if (start === null) {
      return false;
    }
    // A missing or backwards end date means a one-day con.
    let end = dayNumber(con.end);
    if (end === null || end < start) {
      end = start;
    }
    return selectedDayNumber >= start && selectedDayNumber <= end;
  });
  panel.append(createElement('h4', { class: 'cal-day-title', text: translate('cal.day-heading', { date: formatDay(state.selected, locale) }) }));
  if (!onDay.length) {
    panel.append(createElement('p', { class: 'muted', text: translate('cal.day-empty') }));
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
