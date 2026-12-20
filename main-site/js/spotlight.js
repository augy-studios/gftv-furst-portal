// The "next furcon" spotlight on the home page: one highlighted card, above
// "This week", for the very next furcon to start. It shows a big countdown
// ("in 3 days", "Starts tomorrow", "Starts today"), the flag, name, place,
// dates and status, and the same link and follow buttons as the other cards.
// Clicking the name opens the con dialog, like every other card.
//
// It follows the same rules as the rest of the app: a con that is called off
// never counts, days are calendar days counted from the app's "today", and the
// card is built with the DOM because con names come from a sheet people edit.
// With no upcoming con the whole section hides itself.

import { t as translate, getLocale } from '../assets/i18n/i18n.js';
import { iconNode } from './icons.js';
import { createElement } from './ui.js';
import {
  conSort, dayNumber, formatRange, formatDay, isCalledOff, relativeDays,
} from './format.js';
import {
  flagNode, statusBadge, linkButton, followButton, whereText,
  localeFrom, todayFrom, openDialogOnPlainClick,
} from './list.js';

// The next con to start on or after today: the earliest start date, ties
// broken by name the same way the lists sort. Cons with no start date and cons
// that are called off are left out. Returns null when nothing is coming up.
export function nextCon(cons, today) {
  const todayNumber = dayNumber(today);
  if (todayNumber === null) {
    return null;
  }
  const candidates = cons.filter((con) => {
    if (!con.start || isCalledOff(con)) {
      return false;
    }
    const startNumber = dayNumber(con.start);
    return startNumber !== null && startNumber >= todayNumber;
  });
  if (candidates.length === 0) {
    return null;
  }
  candidates.sort((first, second) => conSort(first, second));
  return candidates[0];
}

// Whole days from today until the con starts: 0 when it starts today. The
// spotlight only ever shows a con that has not started yet or starts today,
// which relativeDays reports as "upcoming" (with the days) or "ongoing".
function daysUntilStart(con, today) {
  const relative = relativeDays(con, today);
  if (relative.kind === 'upcoming') {
    return relative.days;
  }
  return 0;
}

// The big countdown line: "Starts today", "Starts tomorrow" or "in 12 days".
// It always counts in days, however far away the con is, so the number is
// exact rather than rounded to months.
export function spotlightCountdown(con, today) {
  const days = daysUntilStart(con, today);
  if (days <= 0) {
    return translate('spotlight.today');
  }
  if (days === 1) {
    return translate('spotlight.tomorrow');
  }
  return translate('spotlight.in-days', { count: days });
}

// The link that holds the flag, name, place and dates. A plain click opens the
// con dialog through options.onOpen; a modified click (new tab, new window) is
// left to the browser, which follows the /con/<id> address.
function spotlightMain(con, locale, onOpen) {
  const main = createElement('a', { class: 'spotlight-main', href: `/con/${encodeURIComponent(con.id)}` });
  openDialogOnPlainClick(main, con, onOpen);
  const text = createElement('span', { class: 'spotlight-text' }, [
    createElement('span', { class: 'spotlight-name', text: con.name }),
    createElement('span', { class: 'spotlight-where', text: whereText(con, locale) }),
    createElement('span', { class: 'spotlight-dates', text: formatRange(con, locale) }),
  ]);
  main.append(flagNode(con.country, 'con-flag spotlight-flag'), text);
  return main;
}

// The countdown tile: the big "in 3 days" and, under it, the weekday and date
// the con starts on, so the number has something to hold on to.
function countdownTile(con, today, locale) {
  const tile = createElement('div', { class: 'spotlight-when' });
  tile.append(createElement('p', { class: 'spotlight-countdown', text: spotlightCountdown(con, today) }));
  const startText = formatDay(con.start, locale);
  if (startText) {
    tile.append(createElement('p', { class: 'spotlight-start', text: startText }));
  }
  return tile;
}

// Draw the spotlight into its section, or hide the section when no con is
// coming up (pass null for cons to just clear and hide it). Called whenever
// the week cards are drawn: after a data load or reload, on a language change
// and when the day changes. The card only pops in when it shows a different
// con from last time, so a redraw with the same con does not move.
// options: { today, locale, onOpen(id, opener) }, where onOpen opens the con
// dialog and opener is the link that was clicked, which gets focus back when
// the dialog closes.
export function renderSpotlight(section, cons, options = {}) {
  if (!section) {
    return;
  }
  const today = todayFrom(options);
  const locale = localeFrom(options);
  let con = null;
  if (Array.isArray(cons)) {
    con = nextCon(cons, today);
  }
  if (!con) {
    section.replaceChildren();
    section.classList.add('hidden');
    delete section.dataset.conId;
    return;
  }

  const heading = createElement('h2', { class: 'spotlight-label', id: 'spotlightTitle' }, [
    iconNode('paw'),
    createElement('span', { text: translate('spotlight.title') }),
  ]);

  const side = createElement('div', { class: 'spotlight-side' });
  side.append(statusBadge(con));
  const actions = createElement('div', { class: 'spotlight-actions' });
  const link = linkButton(con, 'btn btn-small con-link spotlight-link');
  if (link) {
    actions.append(link);
  }
  actions.append(followButton(con));
  side.append(actions);

  let cardClass = 'spotlight-card glass-card';
  if (section.dataset.conId !== con.id) {
    cardClass += ' is-new';
  }
  section.dataset.conId = con.id;
  const card = createElement('div', { class: cardClass, 'data-id': con.id }, [
    heading,
    createElement('div', { class: 'spotlight-body' }, [
      countdownTile(con, today, locale),
      spotlightMain(con, locale, options.onOpen),
      side,
    ]),
  ]);
  section.replaceChildren(card);
  section.classList.remove('hidden');
}
