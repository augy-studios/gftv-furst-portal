// The convention list: one card per con, grouped under month headings, plus the
// pieces the calendar and detail view reuse (the follow button, the link button,
// the status badge) and the country picker used by the browse toolbar.
//
// Cards are built with the DOM, never with markup strings that hold sheet text:
// con names and notes come from a Google Sheet that people edit.

import { t as translate, getLocale } from '../assets/i18n/i18n.js';
import { icon, iconNode, flag, linkPlatform } from './icons.js';
import { createElement, toast } from './ui.js';
import {
  statusSlug, statusKey, countdownText, relativeDays, formatRange, formatMonth, conSort,
  countryName, localToday, safeUrl, safeCountry, fold, isCalledOff,
} from './format.js';
import { isFollowing, toggleFollow, FOLLOW_LIMIT } from './follows.js';

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

// The icon name for a link platform from icons.js.
const PLATFORM_ICONS = { website: 'globe', x: 'x-brand', other: 'link' };

// Some link platforms use a differently named icon; the rest use their own id.
export function platformIconName(id) {
  if (PLATFORM_ICONS[id]) {
    return PLATFORM_ICONS[id];
  }
  return id;
}

// A con's flag, or the globe for a con with no country. Decorative: the country
// is also written out as text next to it.
export function flagNode(country, className = 'con-flag') {
  const span = createElement('span', { class: className, 'aria-hidden': 'true' });
  span.innerHTML = flag(safeCountry(country));
  return span;
}

// The coloured status label of a con (confirmed, cancelled and so on).
export function statusBadge(con) {
  return createElement('span', {
    class: `status status-${statusSlug(con.status)}`,
    text: translate(statusKey(con.status)),
  });
}

// A small "in 3 days" style chip, or null when there is nothing to say.
export function countdownChip(con, today) {
  const text = countdownText(con, today);
  if (!text) {
    return null;
  }
  const kind = relativeDays(con, today).kind;
  return createElement('span', { class: `con-countdown is-${kind}`, text });
}

// The "where" line: region, plus the country when it adds something.
export function whereText(con, locale) {
  let region = '';
  if (con.region) {
    region = String(con.region).trim();
  }
  let country = '';
  if (con.country) {
    country = countryName(con.country, locale);
  }
  if (region && country && fold(region) !== fold(country)) {
    return `${region} \u00b7 ${country}`;
  }
  if (region) {
    return region;
  }
  return country;
}

// The link button: platform icon and label, opens in a new tab.
export function linkButton(con, className = 'btn btn-small con-link') {
  const href = safeUrl(con.link);
  if (!href) {
    return null;
  }
  const platform = linkPlatform(href);
  const label = translate(platform.labelKey);
  const anchor = createElement('a', {
    class: className,
    href,
    target: '_blank',
    rel: 'noopener noreferrer',
    'aria-label': translate('list.open-link', { name: con.name, platform: label }),
  });
  anchor.append(iconNode(platformIconName(platform.id)), createElement('span', { text: label }));
  return anchor;
}

// ---------------------------------------------------------------------------
// Following
// ---------------------------------------------------------------------------

// The star icon markup: filled when the con is followed.
function followIcon(following) {
  if (following) {
    return icon('star-filled');
  }
  return icon('star');
}

// A follow star for a card. Several can show the same con at once (a week card,
// the list and the open detail), so they are all kept in step by syncFollowButtons.
export function followButton(con) {
  const following = isFollowing(con.id);
  const button = createElement('button', {
    class: 'icon-btn con-follow',
    type: 'button',
    'data-follow-id': con.id,
    'data-follow-name': con.name,
    'aria-pressed': String(following),
    'aria-label': translate('list.follow-label', { name: con.name }),
  });
  const mark = createElement('span', { class: 'icon', 'aria-hidden': 'true', 'data-follow-icon': '' });
  mark.innerHTML = followIcon(following);
  button.append(mark);
  button.addEventListener('click', () => followAction(con.id));
  return button;
}

// The one place a follow is toggled from the UI, so the limit message is the same
// everywhere.
export function followAction(id) {
  const before = isFollowing(id);
  const after = toggleFollow(id);
  if (!before && !after) {
    toast(translate('list.follow-limit', { max: FOLLOW_LIMIT }));
  }
  syncFollowButtons();
  return after;
}

// Bring every follow control on the page in line with the stored list.
export function syncFollowButtons(root = document) {
  root.querySelectorAll('[data-follow-id]').forEach((button) => {
    const following = isFollowing(button.getAttribute('data-follow-id'));
    button.setAttribute('aria-pressed', String(following));
    const mark = button.querySelector('[data-follow-icon]');
    if (mark) {
      mark.innerHTML = followIcon(following);
    }
    const text = button.querySelector('[data-follow-text]');
    if (text) {
      if (following) {
        text.textContent = translate('con.following');
      } else {
        text.textContent = translate('con.follow');
      }
    }
  });
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

// The locale from the options, or the page's current locale when none was given.
function localeFrom(options) {
  if (options.locale) {
    return options.locale;
  }
  return getLocale();
}

// The "today" date from the options, or the real local today when none was given.
function todayFrom(options) {
  if (options.today) {
    return options.today;
  }
  return localToday();
}

// One con as a list item: name, place, dates, badges and the link and follow
// buttons. Clicking the main part opens the detail dialog through options.onOpen,
// but a modified click (new tab, new window) is left to the browser.
// options: { today, locale, compact, withYear, onOpen(id) }
export function conCard(con, options = {}) {
  const locale = localeFrom(options);
  const today = todayFrom(options);
  const slug = statusSlug(con.status);

  let cardClass = 'con-card glass-card';
  if (options.compact) {
    cardClass += ' compact';
  }
  if (isCalledOff(con)) {
    cardClass += ' called-off';
  }
  const card = createElement('li', {
    class: cardClass,
    'data-id': con.id,
    'data-status': slug,
  });

  const main = createElement('a', { class: 'con-main', href: `/con/${encodeURIComponent(con.id)}` });
  main.addEventListener('click', (event) => {
    // Let the browser handle new-tab clicks; a plain click opens the dialog.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (options.onOpen) {
      event.preventDefault();
      options.onOpen(con.id, main);
    }
  });
  const text = createElement('span', { class: 'con-text' }, [
    createElement('span', { class: 'con-name', text: con.name }),
    createElement('span', { class: 'con-where', text: whereText(con, locale) }),
    createElement('span', { class: 'con-dates', text: formatRange(con, locale, { year: Boolean(options.withYear) }) }),
  ]);
  main.append(flagNode(con.country), text);

  const badges = createElement('div', { class: 'con-badges' });
  const chip = countdownChip(con, today);
  if (chip) {
    badges.append(chip);
  }
  badges.append(statusBadge(con));

  const actions = createElement('div', { class: 'con-actions' });
  const link = linkButton(con);
  if (link) {
    actions.append(link);
  }
  actions.append(followButton(con));

  card.append(main, badges, actions);
  return card;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

// Which heading a con falls under: its start month, or "tba" with no date.
function groupKey(con) {
  if (con.start) {
    return con.start.slice(0, 7);
  }
  return 'tba';
}

// Draw the cons grouped under month headings.
// options: { today, locale, limit, order: 'asc'|'desc', onOpen, onMore }
// limit caps how many cards are drawn; a "Show more" button calls onMore().
export function renderList(container, cons, options = {}) {
  const locale = localeFrom(options);
  const today = todayFrom(options);
  let direction = 1;
  if (options.order === 'desc') {
    direction = -1;
  }
  let limit = 60;
  if (options.limit) {
    limit = options.limit;
  }
  const sorted = cons.slice().sort((first, second) => conSort(first, second, direction));
  const shown = sorted.slice(0, limit);

  const groups = [];
  const byKey = new Map();
  for (const con of shown) {
    const key = groupKey(con);
    let group = byKey.get(key);
    if (!group) {
      group = { key, cons: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.cons.push(con);
  }

  const fragment = document.createDocumentFragment();
  for (const group of groups) {
    let headingText = formatMonth(group.key, locale);
    if (group.key === 'tba') {
      headingText = translate('list.tba');
    }
    const heading = createElement('h3', { class: 'month-heading', text: headingText });
    const list = createElement('ul', { class: 'con-list' }, group.cons.map((con) => conCard(con, {
      today, locale, onOpen: options.onOpen, withYear: false,
    })));
    fragment.append(createElement('section', { class: 'month-group' }, [heading, list]));
  }

  const remaining = sorted.length - shown.length;
  if (remaining > 0) {
    const more = createElement('button', {
      class: 'btn show-more',
      type: 'button',
      text: translate('browse.show-more', { count: remaining }),
    });
    more.addEventListener('click', () => {
      if (options.onMore) {
        options.onMore();
      }
    });
    fragment.append(createElement('div', { class: 'show-more-row' }, [more]));
  }
  container.replaceChildren(fragment);
  return { shown: shown.length, total: sorted.length };
}

// ---------------------------------------------------------------------------
// Country picker
//
// A native select cannot show flags, and the brief asks for flags and counts, so
// this is a small listbox: a button that opens a list of options. Keyboard: the
// button opens it with Enter, Space or the arrow keys; inside, arrows move,
// Home/End jump, typing jumps to a name, Enter picks, Escape closes.
// ---------------------------------------------------------------------------

// Builds the picker into `root` (an element that holds the trigger button with
// id "countrySelect"). Returns { setOptions(options, value), setValue(value) }.
// An option is { value, label, count, country }.
export function createCountryPicker(root, { onChange }) {
  // Everything below is local to one picker: the elements, the current options
  // and value, and the small functions that keep the screen in step with them.
  const button = createElement('button', {
    class: 'picker-btn',
    type: 'button',
    id: 'countrySelect',
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
    'aria-labelledby': 'countryLabel countrySelect',
  });
  const buttonFlag = createElement('span', { class: 'con-flag', 'aria-hidden': 'true' });
  const buttonText = createElement('span', { class: 'picker-text' });
  const chevron = createElement('span', { class: 'icon picker-chevron', 'aria-hidden': 'true' });
  chevron.innerHTML = icon('chevron-down');
  button.append(buttonFlag, buttonText, chevron);

  const panel = createElement('div', { class: 'picker-panel glass-card hidden' });
  const list = createElement('ul', {
    class: 'picker-list',
    role: 'listbox',
    id: 'countryListbox',
    tabindex: '-1',
    'aria-labelledby': 'countryLabel',
  });
  panel.append(list);
  button.setAttribute('aria-controls', 'countryListbox');
  root.append(button, panel);

  let options = [];
  let value = 'all';
  let active = 0;
  let typed = '';
  let typedTimer = null;

  // The chosen option, or the first one (All countries) if the value is unknown.
  function currentOption() {
    const found = options.find((option) => option.value === value);
    if (found) {
      return found;
    }
    return options[0];
  }

  // The flag markup for an option; "all" gets the globe.
  function optionFlag(option) {
    if (option.value === 'all') {
      return icon('globe');
    }
    return flag(safeCountry(option.country));
  }

  // Show the chosen option on the trigger button.
  function paintButton() {
    const option = currentOption();
    if (!option) {
      return;
    }
    buttonFlag.innerHTML = optionFlag(option);
    if (option.value === 'all') {
      buttonText.textContent = option.label;
    } else {
      buttonText.textContent = `${option.label} (${option.count})`;
    }
  }

  // Rebuild the list of options, with the chosen one marked selected.
  function paintList() {
    list.replaceChildren();
    options.forEach((option, index) => {
      const item = createElement('li', {
        class: 'picker-option',
        role: 'option',
        id: `countryOpt${index}`,
        'aria-selected': String(option.value === value),
        'data-value': option.value,
      });
      const mark = createElement('span', { class: 'con-flag', 'aria-hidden': 'true' });
      mark.innerHTML = optionFlag(option);
      item.append(
        mark,
        createElement('span', { class: 'picker-label', text: option.label }),
        createElement('span', { class: 'picker-count', text: String(option.count) }),
      );
      item.addEventListener('click', () => choose(index));
      list.append(item);
    });
    highlight(active, false);
  }

  // Move the highlight to an option, kept inside the list, and scroll it into
  // view unless asked not to. aria-activedescendant tells screen readers which
  // option is current while the keyboard focus stays on the list itself.
  function highlight(index, scroll = true) {
    active = Math.max(0, Math.min(options.length - 1, index));
    list.querySelectorAll('.picker-option').forEach((item, itemIndex) => {
      item.classList.toggle('is-active', itemIndex === active);
    });
    const item = list.children[active];
    if (item) {
      list.setAttribute('aria-activedescendant', item.id);
      if (scroll && typeof item.scrollIntoView === 'function') {
        item.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function isOpen() {
    return !panel.classList.contains('hidden');
  }

  // Open the list with the highlight on the chosen option.
  function open() {
    if (isOpen() || options.length === 0) {
      return;
    }
    active = Math.max(0, options.findIndex((option) => option.value === value));
    paintList();
    panel.classList.remove('hidden');
    button.setAttribute('aria-expanded', 'true');
    list.focus();
    highlight(active);
  }

  // Close the list. Focus goes back to the button unless the user moved on
  // (Tab or a click elsewhere), where pulling focus back would be wrong.
  function close(returnFocus = true) {
    if (!isOpen()) {
      return;
    }
    panel.classList.add('hidden');
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) {
      button.focus();
    }
  }

  // Pick an option: close the list and tell the caller only if the value changed.
  function choose(index) {
    const option = options[index];
    close();
    if (option && option.value !== value) {
      value = option.value;
      paintButton();
      onChange(value);
    }
  }

  button.addEventListener('click', () => {
    if (isOpen()) {
      close();
    } else {
      open();
    }
  });
  button.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      open();
    }
  });

  // Listbox keyboard: arrows, Home, End and PageUp/PageDown move the highlight,
  // Enter or Space picks, Escape closes, and typing letters jumps to a name
  // (the typed text is forgotten after 700 milliseconds).
  list.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); highlight(active + 1); break;
      case 'ArrowUp': event.preventDefault(); highlight(active - 1); break;
      case 'Home': event.preventDefault(); highlight(0); break;
      case 'End': event.preventDefault(); highlight(options.length - 1); break;
      case 'PageDown': event.preventDefault(); highlight(active + 8); break;
      case 'PageUp': event.preventDefault(); highlight(active - 8); break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(active);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close();
        break;
      case 'Tab':
        close(false);
        break;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          typed += fold(event.key);
          clearTimeout(typedTimer);
          typedTimer = setTimeout(() => { typed = ''; }, 700);
          const found = options.findIndex((option) => fold(option.label).startsWith(typed));
          if (found >= 0) {
            highlight(found);
          }
        }
    }
  });

  // Clicking anywhere else closes it.
  document.addEventListener('pointerdown', (event) => {
    if (isOpen() && !root.contains(event.target)) {
      close(false);
    }
  });

  return {
    // Replace the options (for example after the filters change the counts).
    setOptions(nextOptions, nextValue) {
      options = nextOptions;
      value = nextValue;
      if (!options.some((option) => option.value === value)) {
        value = 'all';
      }
      paintButton();
      if (isOpen()) {
        paintList();
      }
    },
    // Change the chosen value without calling onChange.
    setValue(nextValue) {
      value = nextValue;
      paintButton();
    },
  };
}
