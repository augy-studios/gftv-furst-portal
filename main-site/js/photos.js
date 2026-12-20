// The photo strip on the home page: snapshots from past furcons and GFTV meets
// that drift slowly sideways.
//
// The photos themselves are plain markup in index.html, so they show (as a row
// that scrolls by hand) even before or without this module. This module adds
// the moving loop:
//
// - A second copy of the list sits after the first, and the reel slides left
//   by exactly one copy before starting over, so the loop has no seam. The
//   copy is for looks only: it is aria-hidden, its pictures have no alt text
//   and its links are out of the tab order, so nobody hears or tabs through
//   the photos twice.
// - A visible Pause button (WCAG 2.2.2: anything that moves for more than five
//   seconds needs one). Pointing at the strip also stops it for as long as the
//   pointer stays, and so does keyboard focus on any photo link. On a touch
//   screen, where nothing hovers, touching the strip holds it until a few
//   seconds after the last swipe, so it can be swiped by hand straight away.
// - Holding the strip, by the button, by focus or by touch, swaps the sliding
//   for ordinary sideways scrolling at the same spot, so the picture someone
//   was looking at stays put. A link that gets keyboard focus is then scrolled
//   fully into view, so its focus ring is never cut off at the window's edge.
// - With reduced motion the strip never starts moving: it stays a row that
//   scrolls by hand, and the button is not shown.

import { translate } from '../assets/i18n/i18n.js';

// How fast the reel drifts, in CSS pixels per second. Slow enough to read a
// caption as it passes.
const PIXELS_PER_SECOND = 28;

// How long the strip stays held after the last touch or swipe on it, so a
// caption can be read before the photos move on.
const TOUCH_HOLD_MILLISECONDS = 4000;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Everything the strip needs to remember between events.
const strip = {
  section: null,
  viewport: null,
  reel: null,
  list: null,
  copy: null,
  toggle: null,
  toggleText: null,
  pauseIcon: null,
  playIcon: null,
  // True once the person pressed Pause; only they can undo it.
  pausedByPerson: false,
  // True while a photo link inside the strip has keyboard focus.
  holdingForFocus: false,
  // True from a touch on the strip until a while after the last swipe.
  holdingForTouch: false,
  // The timer that ends a touch hold.
  touchTimer: 0,
  // Seconds one loop takes, worked out from the width of one copy.
  loopSeconds: 0,
};

// Builds the copy of the list that follows the original, so that sliding by
// one copy's width lands on the same picture. The copy keeps the translated
// captions (they are re-translated with the page) but is hidden from screen
// readers, its pictures carry no alt text, and its links cannot be tabbed to.
function buildLoopCopy(list) {
  const copy = list.cloneNode(true);
  copy.removeAttribute('id');
  copy.setAttribute('aria-hidden', 'true');
  copy.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
  copy.querySelectorAll('img').forEach((image) => {
    // Without the binding, a language change would put the alt text back.
    image.removeAttribute('data-i18n-attr');
    image.setAttribute('alt', '');
  });
  copy.querySelectorAll('a').forEach((link) => link.setAttribute('tabindex', '-1'));
  return copy;
}

// Width in pixels of one copy of the list, which is how far one loop slides.
function loopWidth() {
  return strip.list.getBoundingClientRect().width;
}

// Sets the loop's duration from the width of one copy, so the drift speed is
// the same on a phone and on a wide screen.
function updateLoopSpeed() {
  const width = loopWidth();
  if (width <= 0) {
    return;
  }
  strip.loopSeconds = width / PIXELS_PER_SECOND;
  strip.reel.style.setProperty('--photos-duration', `${strip.loopSeconds.toFixed(2)}s`);
}

// How far the reel has slid so far, in pixels, read from the running animation.
function currentSlide() {
  const transform = getComputedStyle(strip.reel).transform;
  if (!transform || transform === 'none') {
    return 0;
  }
  const matrix = new DOMMatrixReadOnly(transform);
  return Math.abs(matrix.m41);
}

// True when the strip should be standing still right now.
function shouldHold() {
  if (strip.pausedByPerson || strip.holdingForFocus || strip.holdingForTouch) {
    return true;
  }
  return false;
}

// The padding before the first photo while the row stands still. It lines
// the photos up with the page's text, and goes while the reel moves.
function stillInset() {
  const inset = parseFloat(getComputedStyle(strip.viewport).paddingLeft);
  if (Number.isFinite(inset)) {
    return inset;
  }
  return 0;
}

// Stops the slide and shows the same pictures as a row that scrolls by hand,
// starting where the slide had got to. The still row has an inset the moving
// one lacks, so the scroll position makes up for it and nothing jumps.
function hold() {
  if (!strip.section.classList.contains('is-moving')) {
    return;
  }
  const slide = currentSlide();
  strip.section.classList.remove('is-moving');
  strip.viewport.scrollLeft = slide + stillInset();
}

// Starts the slide again from wherever the row has been scrolled to, so the
// pictures carry on from the spot the person left them at.
function move() {
  if (reducedMotion.matches || strip.section.classList.contains('is-moving')) {
    return;
  }
  const width = loopWidth();
  let offset = 0;
  if (width > 0) {
    // Remainder that is never negative, even when the row is scrolled less
    // than its inset.
    offset = (((strip.viewport.scrollLeft - stillInset()) % width) + width) % width;
  }
  strip.viewport.scrollLeft = 0;
  let delaySeconds = 0;
  if (width > 0 && strip.loopSeconds > 0) {
    // A negative delay starts the animation part of the way through.
    delaySeconds = -(offset / width) * strip.loopSeconds;
  }
  strip.reel.style.animationDelay = `${delaySeconds.toFixed(2)}s`;
  strip.section.classList.add('is-moving');
}

// Moves or holds the strip to match the current reasons for holding it.
function settle() {
  if (shouldHold()) {
    hold();
  } else {
    move();
  }
}

// Shows Pause or Play on the button, with its icon, in the page's language.
function syncToggle() {
  let key = 'photos.pause';
  if (strip.pausedByPerson) {
    key = 'photos.play';
  }
  strip.toggleText.setAttribute('data-i18n', key);
  strip.toggleText.textContent = translate(key);
  strip.pauseIcon.toggleAttribute('hidden', strip.pausedByPerson);
  strip.playIcon.toggleAttribute('hidden', !strip.pausedByPerson);
}

// Pause and Play on the button.
function onToggle() {
  strip.pausedByPerson = !strip.pausedByPerson;
  syncToggle();
  settle();
}

// Keyboard focus on a photo link holds the strip, so the link stays still
// while it has focus. Holding sets the scroll position from where the slide
// had got to, which can leave the link partly or wholly outside the window, and
// the browser does not scroll a link that is already partly in view. So the
// focused link is brought fully into view here, at once rather than smoothly,
// so the focus ring is in view the moment it moves. The viewport's scroll
// padding keeps it clear of the window's edge.
function onFocusIn(event) {
  strip.holdingForFocus = true;
  settle();
  event.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
}

// Focus leaving the strip altogether lets it move again, unless the person
// paused it.
function onFocusOut(event) {
  if (event.relatedTarget && strip.viewport.contains(event.relatedTarget)) {
    return;
  }
  strip.holdingForFocus = false;
  settle();
}

// A finger on the strip holds it, so the swipe that follows scrolls the photos
// by hand. A mouse or pen is left to the hover rule in home.css.
function onPointerDown(event) {
  if (event.pointerType !== 'touch') {
    return;
  }
  clearTimeout(strip.touchTimer);
  strip.holdingForTouch = true;
  settle();
}

// Lets the strip move again a few seconds after the finger lifts or the last
// swipe scrolls it. Each new scroll starts the wait again, so the photos never
// move on while someone is still swiping through them.
function releaseTouchLater() {
  if (!strip.holdingForTouch) {
    return;
  }
  clearTimeout(strip.touchTimer);
  strip.touchTimer = setTimeout(() => {
    strip.holdingForTouch = false;
    settle();
  }, TOUCH_HOLD_MILLISECONDS);
}

// The person turned reduced motion on or off while the page is open.
function onMotionPreferenceChange() {
  if (reducedMotion.matches) {
    strip.toggle.hidden = true;
    hold();
    strip.viewport.scrollLeft = 0;
    return;
  }
  strip.toggle.hidden = false;
  settle();
}

// Rests the animation while the strip is scrolled out of sight, so an idle
// page does no work for pictures nobody can see.
function watchVisibility() {
  if (!('IntersectionObserver' in window)) {
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      strip.section.classList.toggle('is-offscreen', !entry.isIntersecting);
    });
  });
  observer.observe(strip.viewport);
}

// Keeps the drift speed right when the row changes width: a new language
// with longer captions, a font arriving, or the window being resized.
function watchSize() {
  if (!('ResizeObserver' in window)) {
    return;
  }
  const observer = new ResizeObserver(() => updateLoopSpeed());
  observer.observe(strip.list);
}

// Sets up the photo strip on the home page. Does nothing on a page without
// one. Call it after the page's icons are drawn, so the copy carries them too.
export function initPhotoStrip() {
  strip.section = document.getElementById('photos');
  if (!strip.section) {
    return;
  }
  strip.viewport = document.getElementById('photosViewport');
  strip.reel = document.getElementById('photosReel');
  strip.list = document.getElementById('photosList');
  strip.toggle = document.getElementById('photosToggle');
  strip.toggleText = document.getElementById('photosToggleText');
  strip.pauseIcon = strip.toggle.querySelector('.photos-toggle-pause');
  strip.playIcon = strip.toggle.querySelector('.photos-toggle-play');

  strip.copy = buildLoopCopy(strip.list);
  strip.reel.append(strip.copy);

  updateLoopSpeed();
  syncToggle();
  strip.toggle.addEventListener('click', onToggle);
  strip.viewport.addEventListener('focusin', onFocusIn);
  strip.viewport.addEventListener('focusout', onFocusOut);
  strip.viewport.addEventListener('pointerdown', onPointerDown);
  strip.viewport.addEventListener('pointerup', releaseTouchLater);
  strip.viewport.addEventListener('pointercancel', releaseTouchLater);
  strip.viewport.addEventListener('scroll', releaseTouchLater, { passive: true });
  reducedMotion.addEventListener('change', onMotionPreferenceChange);
  watchVisibility();
  watchSize();

  if (reducedMotion.matches) {
    return;
  }
  strip.toggle.hidden = false;
  // The first start begins at the first photo rather than at the still row's
  // inset, so the photos in view are the real ones and not the loop's copy.
  // This runs once as the page starts, while the photos are still loading.
  strip.reel.style.animationDelay = '0s';
  strip.section.classList.add('is-moving');
}
