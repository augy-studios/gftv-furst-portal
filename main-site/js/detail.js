// The detail dialog for one con (#conModal). It has its own address, /con/<id>,
// set with history.pushState when it opens and put back to / when it closes, so a
// con can be shared as a link and the back button closes the dialog.
//
// Sheet text (names, notes, region) only ever goes in through textContent.

import { t as translate, getLocale } from '../assets/i18n/i18n.js';
import { icon, iconNode } from './icons.js';
import { openModal, closeModal, createElement, copyText, toast } from './ui.js';
import {
  statusSlug, formatRange, addDays, localToday, seriesKey, safeUrl, countryName, conSort,
} from './format.js';
import { getData } from './data.js';
import { isFollowing } from './follows.js';
import {
  flagNode, statusBadge, countdownChip, linkButton, followAction, syncFollowButtons, whereText,
} from './list.js';

const MODAL_ID = 'conModal';
const SITE_NAME = 'GFTV FURST';

let currentId = null;
// True while the page itself is closing the dialog because the address changed
// (back button), so closing does not touch history a second time.
let followingAddress = false;
// True when this page pushed /con/<id>, so closing can go back instead of adding
// another history entry.
let pushed = false;
let titleChanged = false;

// Look a con up by id in the loaded data; null when the data is not loaded yet
// or no con has that id.
function findCon(id) {
  const data = getData();
  if (!data) {
    return null;
  }
  const found = data.cons.find((con) => con.id === id);
  if (found === undefined) {
    return null;
  }
  return found;
}

// ---------------------------------------------------------------------------
// Calendar file for one con
// ---------------------------------------------------------------------------

function icsEscape(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
}

// Lines over 75 octets are folded with a CRLF and a space, per RFC 5545.
// Characters are measured in UTF-8 bytes, because the limit counts octets, and
// whole characters are kept together so a multi-byte letter is never split.
// Continuation lines start with a space, so they may hold one byte less.
function icsFold(line) {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) {
    return line;
  }
  const parts = [];
  let chunk = '';
  for (const char of line) {
    let maximumBytes = 75;
    if (parts.length > 0) {
      maximumBytes = 74;
    }
    if (encoder.encode(chunk + char).length > maximumBytes) {
      parts.push(chunk);
      chunk = char;
    } else {
      chunk += char;
    }
  }
  parts.push(chunk);
  return parts.join('\r\n ');
}

// Build the text of an .ics calendar file for one con, or null when the con has
// no start date. The end date is inclusive on the sheet but exclusive in iCalendar
// (all-day events end the day after), so one day is added to it.
export function buildIcs(con) {
  if (!con.start) {
    return null;
  }
  const compact = (isoDate) => isoDate.replace(/-/g, '');
  let end = con.start;
  if (con.end && con.end >= con.start) {
    end = con.end;
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const description = [con.status, con.link].filter(Boolean).join('\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//GFTV FURST//furst.globalfurry.tv//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${con.id}@furst.globalfurry.tv`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compact(con.start)}`,
    `DTEND;VALUE=DATE:${compact(addDays(end, 1))}`,
    `SUMMARY:${icsEscape(con.name)}`,
  ];
  let country = '';
  if (con.country) {
    country = countryName(con.country, 'en');
  }
  // The country is left out when it only repeats the region text.
  const placeParts = [con.region];
  if (country !== con.region) {
    placeParts.push(country);
  }
  const where = placeParts.filter(Boolean).join(', ');
  if (where) {
    lines.push(`LOCATION:${icsEscape(where)}`);
  }
  if (description) {
    lines.push(`DESCRIPTION:${icsEscape(description)}`);
  }
  if (safeUrl(con.link)) {
    lines.push(`URL:${con.link}`);
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}

// Save the calendar file by clicking a temporary link. The object URL is freed
// after a moment, once the browser has started the download.
function downloadIcs(con) {
  const text = buildIcs(con);
  if (!text) {
    return;
  }
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  let slug = con.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) {
    slug = 'furcon';
  }
  const anchor = createElement('a', { href: url, download: `${slug}.ics` });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Share a con's link with the system share sheet when there is one, otherwise
// copy it to the clipboard. Closing the share sheet is not an error.
async function shareCon(con) {
  const url = `${location.origin}/con/${encodeURIComponent(con.id)}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: con.name, text: `${con.name} | ${SITE_NAME}`, url });
      return;
    } catch (error) {
      if (error !== null && error !== undefined && error.name === 'AbortError') {
        return;
      }
    }
  }
  await copyText(url);
  toast(translate('con.link-copied'));
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

// One label and value pair for the facts list. The content is a list of nodes.
function fact(labelKey, content) {
  const value = createElement('dd', { class: 'fact-value' });
  value.append(...content);
  return [createElement('dt', { class: 'fact-label', text: translate(labelKey) }), value];
}

// A small button with an icon and a text, used for the calendar and share actions.
function actionButton(iconName, text, handler, extraAttributes = {}) {
  const button = createElement('button', { class: 'btn btn-small', type: 'button', ...extraAttributes });
  button.append(iconNode(iconName), createElement('span', { text }));
  button.addEventListener('click', handler);
  return button;
}

// The other editions of the same con (same series name, other year), newest first.
function otherYears(con) {
  const data = getData();
  if (!data) {
    return [];
  }
  const key = seriesKey(con.name);
  if (!key) {
    return [];
  }
  return data.cons
    .filter((other) => other.id !== con.id && seriesKey(other.name) === key)
    .sort((first, second) => {
      if (first.year !== second.year) {
        return second.year - first.year;
      }
      return conSort(first, second);
    });
}

// Fill the dialog with everything known about one con: badges, facts, the
// action buttons and links to the other years. Sheet text only goes in through
// textContent (createElement text), never as html.
function renderBody(con) {
  const locale = getLocale();
  const today = localToday();
  const title = document.getElementById('conTitle');
  const body = document.getElementById('conBody');
  if (!title || !body) {
    return;
  }
  title.textContent = con.name;

  const top = createElement('div', { class: 'detail-badges' }, [statusBadge(con)]);
  const chip = countdownChip(con, today);
  if (chip) {
    top.append(chip);
  }

  const facts = createElement('dl', { class: 'detail-facts' });
  const where = whereText(con, locale);
  let whereLabel = where;
  if (!where) {
    whereLabel = translate('con.unknown');
  }
  facts.append(...fact('con.where', [flagNode(con.country), createElement('span', { text: whereLabel })]));
  facts.append(...fact('con.dates', [createElement('span', { text: formatRange(con, locale) })]));
  if (con.online) {
    facts.append(...fact('con.online', [createElement('span', { text: con.online })]));
  }
  if (con.coverage) {
    // Known coverage values have a translation; anything else is shown as typed.
    let coverageText = con.coverage;
    if (['planned', 'attended', 'published', 'cancelled'].includes(con.coverage)) {
      coverageText = translate(`con.coverage-${con.coverage}`);
    }
    facts.append(...fact('con.coverage', [createElement('span', { text: coverageText })]));
  }
  if (con.note) {
    facts.append(...fact('con.note', [createElement('span', { class: 'detail-note', text: con.note })]));
  }

  const actions = createElement('div', { class: 'detail-actions' });
  const link = linkButton(con, 'btn btn-primary detail-link');
  if (link) {
    actions.append(link);
  }
  const following = isFollowing(con.id);
  const follow = createElement('button', {
    class: 'btn btn-small detail-follow',
    type: 'button',
    'data-follow-id': con.id,
    'aria-pressed': String(following),
    'aria-label': translate('list.follow-label', { name: con.name }),
  });
  const star = createElement('span', { class: 'icon', 'aria-hidden': 'true', 'data-follow-icon': '' });
  let starIconName = 'star';
  let followTextKey = 'con.follow';
  if (following) {
    starIconName = 'star-filled';
    followTextKey = 'con.following';
  }
  star.innerHTML = icon(starIconName);
  follow.append(star, createElement('span', { 'data-follow-text': '', 'aria-hidden': 'true', text: translate(followTextKey) }));
  follow.addEventListener('click', () => followAction(con.id));
  actions.append(follow);
  if (con.start) {
    actions.append(actionButton('calendar', translate('con.add-calendar'), () => downloadIcs(con)));
  }
  actions.append(actionButton('share', translate('con.share'), () => shareCon(con)));

  body.replaceChildren(top, facts, actions);

  const others = otherYears(con);
  if (others.length) {
    const list = createElement('ul', { class: 'year-list' });
    for (const other of others) {
      const row = createElement('li');
      const open = createElement('button', { class: 'year-row', type: 'button' }, [
        createElement('span', { class: 'year-num', text: String(other.year) }),
        createElement('span', { class: `status status-${statusSlug(other.status)}`, text: translate(`status.${statusSlug(other.status)}`) }),
        createElement('span', { class: 'year-dates', text: formatRange(other, locale) }),
      ]);
      open.addEventListener('click', () => openCon(other.id, { push: true, replace: true }));
      row.append(open);
      list.append(row);
    }
    body.append(createElement('section', { class: 'detail-years' }, [
      createElement('h3', { text: translate('con.other-years') }),
      list,
    ]));
  }
  syncFollowButtons(body);
}

// Moves focus to the dialog heading, so a screen reader announces a different edition
// after the body (and the focused year button in it) was replaced.
function focusTitle() {
  const title = document.getElementById('conTitle');
  if (title) {
    title.setAttribute('tabindex', '-1');
    title.focus();
  }
}

// Shown when the address names a con that is not in the data.
function renderMissing() {
  const title = document.getElementById('conTitle');
  const body = document.getElementById('conBody');
  if (!title || !body) {
    return;
  }
  title.textContent = translate('con.not-found-title');
  body.replaceChildren(createElement('p', { class: 'muted', text: translate('con.not-found') }));
}

// ---------------------------------------------------------------------------
// Open, close, address
// ---------------------------------------------------------------------------

// Runs whenever the dialog has closed, however it was closed. It restores the
// page title and puts the address back to / without stacking history entries:
// if this page pushed /con/<id> it steps back, otherwise it replaces the address.
function afterClose() {
  currentId = null;
  if (titleChanged) {
    document.title = translate('meta.title');
    titleChanged = false;
  }
  if (followingAddress) {
    followingAddress = false;
    pushed = false;
    return;
  }
  if (location.pathname.startsWith('/con/')) {
    if (pushed) {
      pushed = false;
      history.back();
    } else {
      history.replaceState(null, '', '/');
    }
  }
}

// Open the dialog for a con id. options.push false is for the router, which has
// already moved the address; options.replace swaps the address instead of adding
// to history (moving from one year of a con to another).
export function openCon(id, { push = true, replace = false } = {}) {
  const con = findCon(id);
  currentId = id;
  if (con) {
    renderBody(con);
    if (replace) {
      focusTitle();
    }
    titleChanged = true;
    document.title = `${con.name} | ${SITE_NAME}`;
  } else {
    renderMissing();
  }
  const address = `/con/${encodeURIComponent(id)}`;
  if (push && location.pathname !== address) {
    if (replace) {
      history.replaceState({ con: id }, '', address);
    } else {
      history.pushState({ con: id }, '', address);
      pushed = true;
    }
  }
  const backdrop = document.getElementById(MODAL_ID);
  if (backdrop && backdrop.classList.contains('hidden')) {
    openModal(MODAL_ID, { onClose: afterClose });
  }
}

// Close the dialog. options.navigate false is for the router, when the address
// has already changed on its own.
export function closeCon({ navigate = true } = {}) {
  const backdrop = document.getElementById(MODAL_ID);
  if (!backdrop || backdrop.classList.contains('hidden')) {
    return;
  }
  if (!navigate) {
    followingAddress = true;
  }
  closeModal(MODAL_ID);
}

// True while the detail dialog is visible.
export function isConOpen() {
  const backdrop = document.getElementById(MODAL_ID);
  return Boolean(backdrop) && !backdrop.classList.contains('hidden');
}

// The id of the con the dialog was last opened for, or null when closed.
export function currentConId() {
  return currentId;
}

// Redraw the open dialog after the language or the data changed.
export function refreshCon() {
  if (currentId && isConOpen()) {
    const con = findCon(currentId);
    if (con) {
      renderBody(con);
    } else {
      renderMissing();
    }
  }
}
