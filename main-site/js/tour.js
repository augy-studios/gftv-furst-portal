// Page tours, from docs/page-tour-spec.md: the first time a page is shown (once its
// content has drawn) the page dims, one thing is lit at a time, and a chalk arrow runs
// to it from a line saying what it does. Next moves on, Skip ends it, and it never
// comes back on its own. FURST is a single page app, so there is one tour ("home"),
// which also serves as the welcome. Replays (the footer's "Show me around" button) don't
// change what has been seen.
//
// Not shown: over a deep link (/con/<id>, or a query or hash that came for a thing), while
// a dialog is open, or when none of the steps' elements are on screen.

import { t } from '../assets/i18n/i18n.js';
import { getData } from './data.js';

const APP_KEY = 'gftv-furst';
const WELCOME_KEY = `${APP_KEY}.tour.welcome`;
const PAGES_KEY = `${APP_KEY}.tour.pages`;
const START = 'home'; // the start page, whose tour is the welcome
const PAD = 8;
const M = 12; // the card's margin from the viewport's edges
const EDGE = 20; // the arrow's: more than the head's length
const GAP_MIN = 36;
const GAP_MAX = 70;
const CARD_MIN = 220; // the narrowest the card goes to fit beside an element
const WAIT_TRIES = 16; // 16 x 500 ms: up to eight seconds for content

// `el` is a selector (alternatives allowed, the first visible match is lit), `key` the
// i18n key of the one line (or `text` for a literal one). Steps whose element is missing are dropped at start.
const DEFAULT_TOURS = {
  home: [
    { el: '#searchForm', key: 'tour.home.search' },
    { el: '#week', key: 'tour.home.week' },
    { el: '#viewTabs', key: 'tour.home.views' },
    { el: '#followingOnly', key: 'tour.home.follow' },
    { el: '#alertsBtn', key: 'tour.home.alerts' },
    { el: '[data-tour-replay]', key: 'tour.home.replay' },
  ],
};

const tours = {};
let steps = [];
let at = 0;
let root = null; // the layer, or true while a tour is getting ready
let page = null;
let replaying = false;
let returnFocus = null;
let waiting = null;

const clamp = (lo, v, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* -- What has been seen -- */

function seen(id) {
  try {
    if (id === START) return localStorage.getItem(WELCOME_KEY) === 'done';
    return JSON.parse(localStorage.getItem(PAGES_KEY) || '[]').includes(id);
  } catch { return true; } // broken storage must never show a tour on every visit
}

function markSeen(id) {
  try {
    if (id === START) return localStorage.setItem(WELCOME_KEY, 'done');
    const list = JSON.parse(localStorage.getItem(PAGES_KEY) || '[]');
    if (!list.includes(id)) localStorage.setItem(PAGES_KEY, JSON.stringify([...list, id]));
  } catch { /* shown again next time */ }
}

/* -- Finding things -- */

function visible(el) {
  if (!el || el.closest('[hidden], .hidden')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}
const targetOf = (step) => [...document.querySelectorAll(step.el)].find(visible) || null;

const dialogOpen = () =>
  document.body.classList.contains('modal-open') ||
  Boolean(document.querySelector('.modal-backdrop:not(.hidden)'));

/* -- The layer -- */

function build() {
  root = document.createElement('div');
  root.className = 'tour';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'tourText');
  root.innerHTML =
    '<div class="tour-hole"></div>' +
    '<svg class="tour-arrow" aria-hidden="true"><defs><filter id="tourChalk"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.5"/></filter></defs>' +
    '<path class="tour-line" filter="url(#tourChalk)"/><path class="tour-head" filter="url(#tourChalk)"/></svg>' +
    '<button class="tour-skip" type="button"></button>' +
    '<div class="tour-card"><p id="tourText" class="tour-text" aria-live="polite"></p>' +
    '<div class="tour-foot"><span class="tour-dots" aria-hidden="true"></span><button class="tour-next" type="button"></button></div></div>';
  root.querySelector('.tour-skip').textContent = t('tour.skip');
  document.body.appendChild(root);
  root.querySelector('.tour-skip').addEventListener('click', end);
  root.querySelector('.tour-next').addEventListener('click', next);
  root.addEventListener('keydown', onKey);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
}

function onKey(event) {
  // Arrow keys follow reading direction: in right-to-left the way on is the left arrow.
  const forward = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  if (event.key === 'Escape') { event.preventDefault(); end(); }
  else if (event.key === forward) { event.preventDefault(); next(); }
  else if (event.key === 'Tab') {
    // Keep focus on the two buttons: the page under the tour is not for use.
    const buttons = [...root.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    event.preventDefault();
    buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus({ preventScroll: true });
  }
}

function show(i) {
  at = i;
  const el = steps[i].target;
  // A tall element is shown from its top, so its top edge isn't lost.
  const tall = el.getBoundingClientRect().height > innerHeight * 0.6;
  el.scrollIntoView({ block: tall ? 'start' : 'center', behavior: 'instant' });
  root.querySelector('.tour-text').textContent = steps[i].text ?? t(steps[i].key);
  root.querySelector('.tour-dots').innerHTML = steps.map((_, n) => `<span${n === i ? ' class="on"' : ''}></span>`).join('');
  const nextButton = root.querySelector('.tour-next');
  nextButton.textContent = t(i === steps.length - 1 ? 'tour.done' : 'tour.next');
  requestAnimationFrame(place);
  nextButton.focus({ preventScroll: true });
}

// The hole, the card on the side with room, lined up with the element, and the arrow
// between them, all of it on screen (spec section 3).
function place() {
  if (!root || root === true) return;
  const el = steps[at]?.target;
  if (!el || !el.isConnected) return;
  const r = el.getBoundingClientRect();
  const vw = innerWidth;
  const vh = innerHeight;
  const hole = root.querySelector('.tour-hole');
  Object.assign(hole.style, {
    left: `${r.left - PAD}px`, top: `${r.top - PAD}px`,
    width: `${r.width + PAD * 2}px`, height: `${r.height + PAD * 2}px`,
  });

  // The element's visible part: all placement works from it.
  const v = {
    left: Math.max(r.left, 0), right: Math.min(r.right, vw),
    top: Math.max(r.top, 0), bottom: Math.min(r.bottom, vh),
  };
  const card = root.querySelector('.tour-card');
  card.classList.remove('solid');
  card.style.width = '';
  let cw = card.offsetWidth;
  let ch = card.offsetHeight;
  const room = {
    below: vh - v.bottom - PAD - M, above: v.top - PAD - M,
    right: vw - v.right - PAD - M, left: v.left - PAD - M,
  };
  let side = null;
  if (Math.max(room.below, room.above) >= ch + GAP_MIN) side = room.below >= room.above ? 'below' : 'above';
  else {
    // Beside it, narrowing the card to fit if need be, while its text still fits the height.
    const s = room.right >= room.left ? 'right' : 'left';
    const fit = room[s] - GAP_MIN;
    if (fit >= Math.min(cw, CARD_MIN)) {
      if (fit < cw) {
        card.style.width = `${fit}px`;
        cw = card.offsetWidth;
        ch = card.offsetHeight;
      }
      if (ch <= vh - M * 2) side = s;
      else card.style.width = '';
    }
  }

  const line = root.querySelector('.tour-line');
  const head = root.querySelector('.tour-head');
  let left;
  let top;
  if (!side) {
    // No room: the card on a backing at the end away from most of the element, no arrow,
    // measured with the backing on.
    card.classList.add('solid');
    cw = card.offsetWidth;
    ch = card.offsetHeight;
    left = (vw - cw) / 2;
    top = (v.top + v.bottom) / 2 > vh / 2 ? M : vh - ch - M;
    Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
    line.setAttribute('d', '');
    head.setAttribute('d', '');
    return;
  }

  const midX = (v.left + v.right) / 2;
  const midY = (v.top + v.bottom) / 2;
  let sx; let sy; let tx; let ty;
  if (side === 'below' || side === 'above') {
    const gap = clamp(GAP_MIN, room[side] - ch, GAP_MAX);
    left = clamp(M, midX - cw / 2, vw - cw - M);
    top = side === 'below' ? v.bottom + PAD + gap : v.top - PAD - gap - ch;
    top = clamp(M, top, vh - ch - M);
    tx = clamp(v.left + 12, midX, v.right - 12);
    ty = side === 'below' ? v.bottom + PAD + 4 : v.top - PAD - 4;
    sx = clamp(left + 24, tx, left + cw - 24);
    sy = side === 'below' ? top - 6 : top + ch + 6;
  } else {
    const gap = clamp(GAP_MIN, room[side] - cw, GAP_MAX);
    left = side === 'right' ? v.right + PAD + gap : v.left - PAD - gap - cw;
    left = clamp(M, left, vw - cw - M);
    top = clamp(M, midY - ch / 2, vh - ch - M);
    tx = side === 'right' ? v.right + PAD + 4 : v.left - PAD - 4;
    ty = clamp(v.top + 12, midY, v.bottom - 12);
    sx = side === 'right' ? left - 6 : left + cw + 6;
    sy = clamp(top + 16, ty, top + ch - 16);
  }
  Object.assign(card.style, { left: `${left}px`, top: `${top}px` });

  // Every point of the arrow EDGE in from the viewport, so none of it is cut off.
  const inX = (x) => clamp(EDGE, x, vw - EDGE);
  const inY = (y) => clamp(EDGE, y, vh - EDGE);
  tx = inX(tx); ty = inY(ty); sx = inX(sx); sy = inY(sy);
  const dx = tx - sx;
  const dy = ty - sy;
  const mx = inX((sx + tx) / 2 - dy * 0.2);
  const my = inY((sy + ty) / 2 + dx * 0.2);

  root.querySelector('.tour-arrow').setAttribute('viewBox', `0 0 ${vw} ${vh}`);
  line.setAttribute('d', `M${sx},${sy} Q${mx},${my} ${tx},${ty}`);
  line.style.setProperty('--len', String(Math.ceil(line.getTotalLength()) + 10));
  // Draws in afresh on each step (restart the animation); reduced motion shows it at once.
  if (!reduced()) {
    line.style.animation = 'none';
    void line.getBoundingClientRect();
    line.style.animation = '';
  }
  const ang = Math.atan2(ty - my, tx - mx);
  const a1 = ang + Math.PI * 0.8;
  const a2 = ang - Math.PI * 0.8;
  const len = 14;
  head.setAttribute('d',
    `M${tx + Math.cos(a1) * len},${ty + Math.sin(a1) * len} L${tx},${ty} L${tx + Math.cos(a2) * len},${ty + Math.sin(a2) * len}`);
}

function next() {
  if (at < steps.length - 1) show(at + 1);
  else end();
}

function end() {
  if (page && !replaying) markSeen(page);
  window.removeEventListener('resize', place);
  window.removeEventListener('scroll', place, true);
  if (root && root !== true) root.remove();
  root = null;
  page = null;
  replaying = false;
  document.body.classList.remove('touring');
  if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
  returnFocus = null;
}

/* -- Starting -- */

function start(id, { replay = false } = {}) {
  if (root || !tours[id]) return false;
  const list = tours[id]
    .map((step) => ({ ...step, target: targetOf(step) }))
    .filter((step) => step.target);
  if (!list.length) {
    if (!replay) markSeen(id);
    return false;
  }
  steps = list;
  page = id;
  replaying = replay;
  returnFocus = document.activeElement;
  document.body.classList.add('touring');
  build();
  show(0);
  return true;
}

// The first time the page is shown, once its content has drawn: waits for data (up to about
// eight seconds), and at least a second so the page has settled.
function whenReady(id) {
  if (seen(id) || !tours[id]) return;
  if (location.pathname.startsWith('/con/') || location.search || location.hash.length > 1) return;
  clearInterval(waiting);
  let tries = 0;
  waiting = setInterval(() => {
    tries++;
    if (root) return clearInterval(waiting);
    const drawn = Boolean(getData());
    if (tries < 2 || (!drawn && tries <= WAIT_TRIES)) return;
    clearInterval(waiting);
    if (!dialogOpen() && !document.hidden) start(id);
  }, 500);
}

// Replay from the footer: a tour started on purpose, so seen or not doesn't matter.
export function replayTour(id = START) {
  return start(id, { replay: true });
}

// The footer's "Show me around" button, for apps with no Settings page.
export function mountTourReplay(container) {
  if (!container || container.querySelector('[data-tour-replay]')) return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-quiet btn-small';
  button.setAttribute('data-tour-replay', '');
  button.textContent = t('tour.replay');
  container.appendChild(button);
  wireReplay();
  return button;
}

function wireReplay() {
  document.querySelectorAll('[data-tour-replay]').forEach((el) => {
    if (el.dataset.tourWired) return;
    el.dataset.tourWired = '1';
    el.addEventListener('click', () => replayTour(START));
  });
}

// `steps` may be given by the app; each is { el, key } (an i18n key) or { el, text }.
export function initTour({ page: id = START, steps: custom } = {}) {
  tours[id] = custom || DEFAULT_TOURS[id] || [];
  wireReplay();
  whenReady(id);
}
