// Page tours, from docs/page-tour-spec.md: the first time a page is shown (once its
// content has drawn) the page dims, one thing is lit at a time, and a chalk arrow runs
// to it from a line saying what it does. Next moves on, Skip ends it, and it never
// comes back on its own. FURST is a single page app, so there is one tour ("home"),
// which also serves as the welcome. Replays (the footer's "Show me around" button) don't
// change what has been seen.
//
// Not shown: over a deep link (/con/<id>, or a query or hash that came for a thing), while
// a dialog is open, or when none of the steps' elements are on screen.

import { t as translate } from '../assets/i18n/i18n.js';
import { getData } from './data.js';
import { cameForSection } from './section-links.js';

const APP_KEY = 'gftv-furst';
const WELCOME_KEY = `${APP_KEY}.tour.welcome`;
const PAGES_KEY = `${APP_KEY}.tour.pages`;
const START_PAGE = 'home'; // the start page, whose tour is the welcome
const HOLE_PADDING = 8;
const CARD_MARGIN = 12; // the card's margin from the viewport's edges
const ARROW_EDGE_MARGIN = 20; // the arrow's: more than the head's length
const GAP_MINIMUM = 36;
const GAP_MAXIMUM = 70;
const CARD_MINIMUM_WIDTH = 220; // the narrowest the card goes to fit beside an element
const ARROW_HEAD_LENGTH = 14;
const WAIT_TRIES = 16; // 16 x 500 milliseconds: up to eight seconds for content

// `selector` is a CSS selector (alternatives allowed, the first visible match is lit),
// `key` the i18n key of the one line (or `text` for a literal one). Steps whose element
// is missing are dropped at start.
const DEFAULT_TOURS = {
  home: [
    { selector: '#searchForm', key: 'tour.home.search' },
    { selector: '#week', key: 'tour.home.week' },
    { selector: '#followingOnly', key: 'tour.home.follow' },
    { selector: '#alertsBtn', key: 'tour.home.alerts' },
    { selector: '[data-tour-replay]', key: 'tour.home.replay' },
  ],
};

const tours = {};
let steps = [];
let currentStepIndex = 0;
let layer = null; // the layer, or true while a tour is getting ready
let currentPage = null;
let isReplaying = false;
let returnFocusElement = null;
let waitTimer = null;

// Keeps a value between a lower and an upper bound. If the bounds cross, the lower wins.
function clamp(lower, value, upper) {
  return Math.max(lower, Math.min(value, Math.max(lower, upper)));
}

// True when the person asked their system for less motion.
function prefersReducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/* -- What has been seen -- */

// True when this page's tour has already been shown. Broken storage counts as seen,
// so a person is never shown a tour on every visit.
function hasBeenSeen(pageId) {
  try {
    if (pageId === START_PAGE) {
      return localStorage.getItem(WELCOME_KEY) === 'done';
    }
    const savedText = localStorage.getItem(PAGES_KEY);
    if (savedText === null) {
      return false;
    }
    return JSON.parse(savedText).includes(pageId);
  } catch {
    return true;
  }
}

// Remembers that this page's tour was shown.
function markSeen(pageId) {
  try {
    if (pageId === START_PAGE) {
      localStorage.setItem(WELCOME_KEY, 'done');
      return;
    }
    let seenPages = [];
    const savedText = localStorage.getItem(PAGES_KEY);
    if (savedText !== null) {
      seenPages = JSON.parse(savedText);
    }
    if (!seenPages.includes(pageId)) {
      localStorage.setItem(PAGES_KEY, JSON.stringify([...seenPages, pageId]));
    }
  } catch {
    // Shown again next time.
  }
}

/* -- Finding things -- */

// True when the element is really on screen: not hidden, and with a size.
function isVisible(element) {
  if (!element || element.closest('[hidden], .hidden')) {
    return false;
  }
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
}

// The first visible element matching a step's selector, or null.
function targetOf(step) {
  const matches = [...document.querySelectorAll(step.selector)];
  const visibleMatch = matches.find(isVisible);
  if (visibleMatch) {
    return visibleMatch;
  }
  return null;
}

// True while any dialog is open: a tour never starts on top of one.
function isDialogOpen() {
  if (document.body.classList.contains('modal-open')) {
    return true;
  }
  return Boolean(document.querySelector('.modal-backdrop:not(.hidden)'));
}

// The text of a step: a literal `text` when it has one, else its translated `key`.
function stepText(step) {
  if (step.text !== undefined && step.text !== null) {
    return step.text;
  }
  return translate(step.key);
}

/* -- The layer -- */

// Builds the dim layer, the chalk arrow, the card and the two buttons, and starts
// listening for keys, resizes and scrolls.
function build() {
  layer = document.createElement('div');
  layer.className = 'tour';
  layer.setAttribute('role', 'dialog');
  layer.setAttribute('aria-modal', 'true');
  layer.setAttribute('aria-labelledby', 'tourText');
  layer.innerHTML =
    '<div class="tour-hole"></div>' +
    '<svg class="tour-arrow" aria-hidden="true"><defs><filter id="tourChalk"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" result="noise"/><feDisplacementMap in="SourceGraphic" in2="noise" scale="2.5"/></filter></defs>' +
    '<path class="tour-line" filter="url(#tourChalk)"/><path class="tour-head" filter="url(#tourChalk)"/></svg>' +
    '<button class="tour-skip" type="button"></button>' +
    '<div class="tour-card"><p id="tourText" class="tour-text" aria-live="polite"></p>' +
    '<div class="tour-foot"><span class="tour-dots" aria-hidden="true"></span><button class="tour-next" type="button"></button></div></div>';
  layer.querySelector('.tour-skip').textContent = translate('tour.skip');
  document.body.appendChild(layer);
  layer.querySelector('.tour-skip').addEventListener('click', end);
  layer.querySelector('.tour-next').addEventListener('click', next);
  // On the document, not the layer: a click on the dim moves focus to the body, and the
  // keys must keep working from there.
  document.addEventListener('keydown', handleKey);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
}

// Escape ends the tour, the arrow key in reading direction moves on, and Tab stays
// between the two buttons.
function handleKey(event) {
  if (!layer || layer === true) {
    return;
  }
  // Arrow keys follow reading direction: in right-to-left the way on is the left arrow.
  let forwardKey = 'ArrowRight';
  if (document.documentElement.dir === 'rtl') {
    forwardKey = 'ArrowLeft';
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    end();
  } else if (event.key === forwardKey) {
    event.preventDefault();
    next();
  } else if (event.key === 'Tab') {
    // Keep focus on the two buttons: the page under the tour is not for use.
    const buttons = [...layer.querySelectorAll('button')];
    const focusedIndex = buttons.indexOf(document.activeElement);
    let stepSize = 1;
    if (event.shiftKey) {
      stepSize = buttons.length - 1;
    }
    event.preventDefault();
    // From outside the buttons (focusedIndex -1) the first press lands on the first button.
    buttons[(focusedIndex + stepSize) % buttons.length].focus({ preventScroll: true });
  }
}

// The step's element, looked up again when the page was redrawn since the tour started
// and the stored one is no longer in the document. Null when it is gone.
function liveTarget(step) {
  if (step.target && step.target.isConnected) {
    return step.target;
  }
  step.target = targetOf(step);
  return step.target;
}

// Shows one step: scrolls its element into view, writes its line, updates the dots
// and the button label, then places the card and arrow.
function show(stepIndex) {
  currentStepIndex = stepIndex;
  const element = liveTarget(steps[stepIndex]);
  if (!element) {
    // Its element vanished: move past this step, or end if it was the last.
    if (stepIndex < steps.length - 1) {
      show(stepIndex + 1);
    } else {
      end();
    }
    return;
  }
  // A tall element is shown from its top, so its top edge isn't lost.
  const isTall = element.getBoundingClientRect().height > innerHeight * 0.6;
  let scrollAlignment = 'center';
  if (isTall) {
    scrollAlignment = 'start';
  }
  element.scrollIntoView({ block: scrollAlignment, behavior: 'instant' });
  layer.querySelector('.tour-text').textContent = stepText(steps[stepIndex]);
  const dots = steps.map((unusedStep, dotIndex) => {
    if (dotIndex === stepIndex) {
      return '<span class="on"></span>';
    }
    return '<span></span>';
  });
  layer.querySelector('.tour-dots').innerHTML = dots.join('');
  const nextButton = layer.querySelector('.tour-next');
  let buttonKey = 'tour.next';
  if (stepIndex === steps.length - 1) {
    buttonKey = 'tour.done';
  }
  nextButton.textContent = translate(buttonKey);
  requestAnimationFrame(place);
  nextButton.focus({ preventScroll: true });
}

// Chooses which side of the element the card goes on, and narrows the card when the
// only room is beside the element. Returns 'below', 'above', 'right', 'left', or null
// when there is no room anywhere (the card then sits on a backing, with no arrow).
function chooseSide(card, room, cardSize) {
  if (Math.max(room.below, room.above) >= cardSize.height + GAP_MINIMUM) {
    if (room.below >= room.above) {
      return 'below';
    }
    return 'above';
  }
  // Beside it, narrowing the card to fit if need be, while its text still fits the height.
  let side = 'left';
  if (room.right >= room.left) {
    side = 'right';
  }
  const fittingWidth = room[side] - GAP_MINIMUM;
  if (fittingWidth < Math.min(cardSize.width, CARD_MINIMUM_WIDTH)) {
    return null;
  }
  if (fittingWidth < cardSize.width) {
    card.style.width = `${fittingWidth}px`;
    cardSize.width = card.offsetWidth;
    cardSize.height = card.offsetHeight;
  }
  if (cardSize.height <= innerHeight - CARD_MARGIN * 2) {
    return side;
  }
  card.style.width = '';
  return null;
}

// Works out the arrow's start and end points and the card's position for a card
// above or below the element. Returns { left, top, startX, startY, targetX, targetY }.
function layoutVertical(side, visibleBox, room, cardSize) {
  const middleX = (visibleBox.left + visibleBox.right) / 2;
  const gap = clamp(GAP_MINIMUM, room[side] - cardSize.height, GAP_MAXIMUM);
  const left = clamp(CARD_MARGIN, middleX - cardSize.width / 2, innerWidth - cardSize.width - CARD_MARGIN);
  let top = visibleBox.top - HOLE_PADDING - gap - cardSize.height;
  let targetY = visibleBox.top - HOLE_PADDING - 4;
  let startY = 0;
  if (side === 'below') {
    top = visibleBox.bottom + HOLE_PADDING + gap;
    targetY = visibleBox.bottom + HOLE_PADDING + 4;
  }
  top = clamp(CARD_MARGIN, top, innerHeight - cardSize.height - CARD_MARGIN);
  if (side === 'below') {
    startY = top - 6;
  } else {
    startY = top + cardSize.height + 6;
  }
  const targetX = clamp(visibleBox.left + 12, middleX, visibleBox.right - 12);
  const startX = clamp(left + 24, targetX, left + cardSize.width - 24);
  return { left, top, startX, startY, targetX, targetY };
}

// The same as layoutVertical, for a card to the left or right of the element.
function layoutHorizontal(side, visibleBox, room, cardSize) {
  const middleY = (visibleBox.top + visibleBox.bottom) / 2;
  const gap = clamp(GAP_MINIMUM, room[side] - cardSize.width, GAP_MAXIMUM);
  let left = visibleBox.left - HOLE_PADDING - gap - cardSize.width;
  if (side === 'right') {
    left = visibleBox.right + HOLE_PADDING + gap;
  }
  left = clamp(CARD_MARGIN, left, innerWidth - cardSize.width - CARD_MARGIN);
  const top = clamp(CARD_MARGIN, middleY - cardSize.height / 2, innerHeight - cardSize.height - CARD_MARGIN);
  let targetX = visibleBox.left - HOLE_PADDING - 4;
  let startX = left + cardSize.width + 6;
  if (side === 'right') {
    targetX = visibleBox.right + HOLE_PADDING + 4;
    startX = left - 6;
  }
  const targetY = clamp(visibleBox.top + 12, middleY, visibleBox.bottom - 12);
  const startY = clamp(top + 16, targetY, top + cardSize.height - 16);
  return { left, top, startX, startY, targetX, targetY };
}

// Draws the curved chalk line from the card to the element, with a head at the
// element's end. Every point is kept ARROW_EDGE_MARGIN in from the viewport edge so
// none of it is cut off.
function drawArrow(layout) {
  const keepInsideX = (value) => clamp(ARROW_EDGE_MARGIN, value, innerWidth - ARROW_EDGE_MARGIN);
  const keepInsideY = (value) => clamp(ARROW_EDGE_MARGIN, value, innerHeight - ARROW_EDGE_MARGIN);
  const targetX = keepInsideX(layout.targetX);
  const targetY = keepInsideY(layout.targetY);
  const startX = keepInsideX(layout.startX);
  const startY = keepInsideY(layout.startY);
  const deltaX = targetX - startX;
  const deltaY = targetY - startY;
  const bendX = keepInsideX((startX + targetX) / 2 - deltaY * 0.2);
  const bendY = keepInsideY((startY + targetY) / 2 + deltaX * 0.2);

  const line = layer.querySelector('.tour-line');
  const head = layer.querySelector('.tour-head');
  layer.querySelector('.tour-arrow').setAttribute('viewBox', `0 0 ${innerWidth} ${innerHeight}`);
  line.setAttribute('d', `M${startX},${startY} Q${bendX},${bendY} ${targetX},${targetY}`);
  line.style.setProperty('--len', String(Math.ceil(line.getTotalLength()) + 10));
  // Draws in afresh on each step (restart the animation); reduced motion shows it at once.
  if (!prefersReducedMotion()) {
    line.style.animation = 'none';
    void line.getBoundingClientRect();
    line.style.animation = '';
  }
  const angle = Math.atan2(targetY - bendY, targetX - bendX);
  const firstWingAngle = angle + Math.PI * 0.8;
  const secondWingAngle = angle - Math.PI * 0.8;
  const firstWingX = targetX + Math.cos(firstWingAngle) * ARROW_HEAD_LENGTH;
  const firstWingY = targetY + Math.sin(firstWingAngle) * ARROW_HEAD_LENGTH;
  const secondWingX = targetX + Math.cos(secondWingAngle) * ARROW_HEAD_LENGTH;
  const secondWingY = targetY + Math.sin(secondWingAngle) * ARROW_HEAD_LENGTH;
  head.setAttribute('d', `M${firstWingX},${firstWingY} L${targetX},${targetY} L${secondWingX},${secondWingY}`);
}

// The hole, the card on the side with room, lined up with the element, and the arrow
// between them, all of it on screen (spec section 3).
function place() {
  if (!layer || layer === true) {
    return;
  }
  const step = steps[currentStepIndex];
  if (!step) {
    return;
  }
  const target = liveTarget(step);
  if (!target) {
    return;
  }
  const box = target.getBoundingClientRect();
  const hole = layer.querySelector('.tour-hole');
  Object.assign(hole.style, {
    left: `${box.left - HOLE_PADDING}px`,
    top: `${box.top - HOLE_PADDING}px`,
    width: `${box.width + HOLE_PADDING * 2}px`,
    height: `${box.height + HOLE_PADDING * 2}px`,
  });

  // The element's visible part: all placement works from it.
  const visibleBox = {
    left: Math.max(box.left, 0),
    right: Math.min(box.right, innerWidth),
    top: Math.max(box.top, 0),
    bottom: Math.min(box.bottom, innerHeight),
  };
  const card = layer.querySelector('.tour-card');
  card.classList.remove('solid');
  card.style.width = '';
  const cardSize = { width: card.offsetWidth, height: card.offsetHeight };
  const room = {
    below: innerHeight - visibleBox.bottom - HOLE_PADDING - CARD_MARGIN,
    above: visibleBox.top - HOLE_PADDING - CARD_MARGIN,
    right: innerWidth - visibleBox.right - HOLE_PADDING - CARD_MARGIN,
    left: visibleBox.left - HOLE_PADDING - CARD_MARGIN,
  };
  const side = chooseSide(card, room, cardSize);

  if (side === null) {
    placeOnBacking(card, visibleBox);
    return;
  }
  let layout = layoutHorizontal(side, visibleBox, room, cardSize);
  if (side === 'below' || side === 'above') {
    layout = layoutVertical(side, visibleBox, room, cardSize);
  }
  Object.assign(card.style, { left: `${layout.left}px`, top: `${layout.top}px` });
  drawArrow(layout);
}

// No room beside the element: the card goes on a backing at the end away from most
// of the element, with no arrow. It is measured with the backing on, because the
// backing changes its size.
function placeOnBacking(card, visibleBox) {
  card.classList.add('solid');
  const cardWidth = card.offsetWidth;
  const cardHeight = card.offsetHeight;
  const left = (innerWidth - cardWidth) / 2;
  let top = innerHeight - cardHeight - CARD_MARGIN;
  if ((visibleBox.top + visibleBox.bottom) / 2 > innerHeight / 2) {
    top = CARD_MARGIN;
  }
  Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
  layer.querySelector('.tour-line').setAttribute('d', '');
  layer.querySelector('.tour-head').setAttribute('d', '');
}

// Moves to the next step, or ends the tour after the last one.
function next() {
  if (currentStepIndex < steps.length - 1) {
    show(currentStepIndex + 1);
  } else {
    end();
  }
}

// Ends the tour: remembers it as seen (unless it was a replay), removes the layer and
// its listeners, and gives focus back to where it was.
function end() {
  if (currentPage && !isReplaying) {
    markSeen(currentPage);
  }
  document.removeEventListener('keydown', handleKey);
  window.removeEventListener('resize', place);
  window.removeEventListener('scroll', place, true);
  if (layer && layer !== true) {
    layer.remove();
  }
  layer = null;
  currentPage = null;
  isReplaying = false;
  document.body.classList.remove('touring');
  if (returnFocusElement && returnFocusElement.isConnected) {
    returnFocusElement.focus({ preventScroll: true });
  }
  returnFocusElement = null;
}

/* -- Starting -- */

// Starts the tour for a page. Returns false when it cannot start: one is already
// running, there is no such tour, or none of its elements are on screen (in which
// case a first-time tour is marked seen so it is not tried again).
function start(pageId, { replay = false } = {}) {
  if (layer || !tours[pageId]) {
    return false;
  }
  const visibleSteps = tours[pageId]
    .map((step) => ({ ...step, target: targetOf(step) }))
    .filter((step) => step.target);
  if (visibleSteps.length === 0) {
    if (!replay) {
      markSeen(pageId);
    }
    return false;
  }
  steps = visibleSteps;
  currentPage = pageId;
  isReplaying = replay;
  returnFocusElement = document.activeElement;
  document.body.classList.add('touring');
  build();
  show(0);
  return true;
}

// The first time the page is shown, once its content has drawn: waits for data (up to about
// eight seconds), and at least a second so the page has settled.
function whenReady(pageId) {
  if (hasBeenSeen(pageId) || !tours[pageId]) {
    return;
  }
  // A deep link came for a thing, not for a welcome.
  if (location.pathname.startsWith('/con/') || location.search || cameForSection()) {
    return;
  }
  clearInterval(waitTimer);
  let tries = 0;
  waitTimer = setInterval(() => {
    tries += 1;
    if (layer) {
      clearInterval(waitTimer);
      return;
    }
    const hasDrawn = Boolean(getData());
    if (tries < 2 || (!hasDrawn && tries <= WAIT_TRIES)) {
      return;
    }
    clearInterval(waitTimer);
    if (!isDialogOpen() && !document.hidden) {
      start(pageId);
    }
  }, 500);
}

// Replay from the footer: a tour started on purpose, so seen or not doesn't matter.
export function replayTour(pageId = START_PAGE) {
  return start(pageId, { replay: true });
}

// The footer's "Show me around" button, for apps with no Settings page.
export function mountTourReplay(container) {
  if (!container || container.querySelector('[data-tour-replay]')) {
    return null;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link-button';
  button.setAttribute('data-tour-replay', '');
  button.textContent = translate('tour.replay');
  container.appendChild(button);
  wireReplay();
  return button;
}

// Makes every replay button start the welcome tour, once each.
function wireReplay() {
  document.querySelectorAll('[data-tour-replay]').forEach((button) => {
    if (button.dataset.tourWired) {
      return;
    }
    button.dataset.tourWired = '1';
    button.addEventListener('click', () => replayTour(START_PAGE));
  });
}

// `steps` may be given by the app; each is { selector, key } (an i18n key) or
// { selector, text }.
export function initTour({ page = START_PAGE, steps: customSteps } = {}) {
  if (customSteps) {
    tours[page] = customSteps;
  } else if (DEFAULT_TOURS[page]) {
    tours[page] = DEFAULT_TOURS[page];
  } else {
    tours[page] = [];
  }
  wireReplay();
  whenReady(page);
}
