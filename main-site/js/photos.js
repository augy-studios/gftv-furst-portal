// The photo strip on the home page: snapshots from past furcons and GFTV meets
// that drift slowly sideways.
//
// The photos themselves are plain markup in index.html: a row that scrolls
// sideways by hand, even before or without this module. Each photo is in the
// row once. This module adds the drift:
//
// - The row scrolls itself slowly towards the last photo, rests there for a
//   few seconds, then drifts back to the first photo, rests, and starts again.
//   Nothing is copied, so no photo is ever shown twice.
// - The drift is ordinary scrolling of the same row people scroll by hand, so
//   whenever it stops, the photos stay exactly where they were, and when it
//   starts again it carries on from wherever the person left the row.
// - A visible Pause button (WCAG 2.2.2: anything that moves for more than five
//   seconds needs one). Pointing at the strip with a mouse also stops it for as
//   long as the pointer stays, and so does keyboard focus on any photo link.
//   On a touch screen, where nothing hovers, touching the strip holds it until
//   a few seconds after the last swipe, so it can be swiped by hand at once.
// - While the strip is scrolled out of sight, or the tab is in the background,
//   the drift rests, so an idle page does no work.
// - With reduced motion the strip never moves on its own: it stays a row that
//   scrolls by hand, and the button is not shown.

import { translate } from '../assets/i18n/i18n.js';

// How fast the row drifts, in CSS pixels per second. Slow enough to read a
// caption as it passes.
const PIXELS_PER_SECOND = 28;

// How long the row rests at either end before it turns round, and before it
// first starts moving when the page opens.
const END_REST_MILLISECONDS = 3000;

// How long the strip stays held after the last touch or swipe on it, so a
// caption can be read before the photos move on.
const TOUCH_HOLD_MILLISECONDS = 4000;

// The longest step one frame may take, in seconds. After the tab has been in
// the background, the gap since the last frame can be minutes long; without
// this the row would leap to the end in one go.
const LONGEST_FRAME_SECONDS = 0.1;

// How far the row may be from where the drift last put it, in pixels, before
// it counts as having been scrolled by hand. The browser rounds scroll
// positions to whole device pixels, so a pixel or so is normal.
const HAND_SCROLL_TOLERANCE = 2;

// The direction values: towards the last photo, and back towards the first.
const FORWARD = 1;
const BACKWARD = -1;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Everything the strip needs to remember between events and frames.
const strip = {
  section: null,
  viewport: null,
  toggle: null,
  toggleText: null,
  pauseIcon: null,
  playIcon: null,
  // True once the person pressed Pause; only they can undo it.
  pausedByPerson: false,
  // True while a mouse pointer is over the row.
  holdingForHover: false,
  // True while a photo link inside the strip has keyboard focus.
  holdingForFocus: false,
  // True from a touch on the strip until a while after the last swipe.
  holdingForTouch: false,
  // False while the row is scrolled out of sight.
  inView: true,
  // The timer that ends a touch hold.
  touchTimer: 0,
  // FORWARD or BACKWARD: which way the row drifts next.
  direction: FORWARD,
  // Where the drift has got to, in pixels from the start of the row. Kept
  // with its fraction, because the browser rounds the real scroll position
  // and a slow drift moves less than a pixel each frame.
  position: 0,
  // The scroll position the drift last set, to notice scrolling by hand.
  lastSetScroll: 0,
  // The time, from performance.now(), until which the row rests at an end.
  restUntil: 0,
  // The time of the previous frame, or 0 when the drift has just (re)started.
  previousFrameTime: 0,
  // The id of the requested animation frame, or 0 when none is waiting.
  frameRequest: 0,
};

// True when the strip should be standing still right now.
function shouldHold() {
  if (reducedMotion.matches || document.hidden || !strip.inView) {
    return true;
  }
  if (strip.pausedByPerson || strip.holdingForHover || strip.holdingForFocus || strip.holdingForTouch) {
    return true;
  }
  return false;
}

// How far the row can scroll, in pixels. 0 when every photo fits.
function furthestScroll() {
  const distance = strip.viewport.scrollWidth - strip.viewport.clientWidth;
  if (distance > 0) {
    return distance;
  }
  return 0;
}

// Picks up the row from wherever it is now, for instance after it was
// scrolled by hand. If the row is at either end, the drift heads away from
// that end but rests there first, just as when it reaches an end by itself,
// so a person who scrolled to the last photo can look at it before the row
// moves back.
function adoptCurrentScroll() {
  strip.position = strip.viewport.scrollLeft;
  strip.lastSetScroll = strip.position;
  const furthest = furthestScroll();
  if (furthest <= 0) {
    // Every photo fits, so there is no end to rest at.
    return;
  }
  if (strip.position >= furthest - 1) {
    strip.direction = BACKWARD;
    strip.restUntil = performance.now() + END_REST_MILLISECONDS;
  } else if (strip.position <= 1) {
    strip.direction = FORWARD;
    strip.restUntil = performance.now() + END_REST_MILLISECONDS;
  }
}

// Moves the row one frame's worth, turning round with a rest at either end.
// Runs once per animation frame while the strip is allowed to move.
function stepDrift(frameTime) {
  strip.frameRequest = 0;
  if (shouldHold()) {
    return;
  }

  let elapsedSeconds = 0;
  if (strip.previousFrameTime > 0) {
    elapsedSeconds = (frameTime - strip.previousFrameTime) / 1000;
  }
  if (elapsedSeconds > LONGEST_FRAME_SECONDS) {
    elapsedSeconds = LONGEST_FRAME_SECONDS;
  }
  strip.previousFrameTime = frameTime;

  // Someone scrolled the row by a means that set no hold, such as a trackpad
  // swipe or the scrollbar: carry on from where they left it.
  if (Math.abs(strip.viewport.scrollLeft - strip.lastSetScroll) > HAND_SCROLL_TOLERANCE) {
    adoptCurrentScroll();
  }

  if (frameTime < strip.restUntil) {
    requestNextFrame();
    return;
  }

  const furthest = furthestScroll();
  if (furthest <= 0) {
    // Every photo fits on screen, so there is nowhere to drift. Check again
    // now and then, in case the window gets narrower.
    strip.restUntil = frameTime + END_REST_MILLISECONDS;
    requestNextFrame();
    return;
  }

  strip.position = strip.position + strip.direction * PIXELS_PER_SECOND * elapsedSeconds;

  if (strip.direction === FORWARD && strip.position >= furthest) {
    strip.position = furthest;
    strip.direction = BACKWARD;
    strip.restUntil = frameTime + END_REST_MILLISECONDS;
  }
  if (strip.direction === BACKWARD && strip.position <= 0) {
    strip.position = 0;
    strip.direction = FORWARD;
    strip.restUntil = frameTime + END_REST_MILLISECONDS;
  }

  strip.viewport.scrollLeft = strip.position;
  strip.lastSetScroll = strip.viewport.scrollLeft;
  requestNextFrame();
}

// Asks for the next frame of the drift, unless one is already on its way.
function requestNextFrame() {
  if (strip.frameRequest !== 0) {
    return;
  }
  strip.frameRequest = window.requestAnimationFrame(stepDrift);
}

// Starts or stops the drift to match the current reasons for holding it.
// Starting again picks up from wherever the row is, with no jump.
function settle() {
  if (shouldHold()) {
    if (strip.frameRequest !== 0) {
      window.cancelAnimationFrame(strip.frameRequest);
      strip.frameRequest = 0;
    }
    strip.previousFrameTime = 0;
    return;
  }
  if (strip.frameRequest !== 0) {
    return;
  }
  adoptCurrentScroll();
  strip.previousFrameTime = 0;
  requestNextFrame();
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

// A mouse over the row holds it; a finger or pen is handled by the touch hold.
function onPointerEnter(event) {
  if (event.pointerType !== 'mouse') {
    return;
  }
  strip.holdingForHover = true;
  settle();
}

// The mouse leaving the row lets it move again, unless something else holds it.
function onPointerLeave(event) {
  if (event.pointerType !== 'mouse') {
    return;
  }
  strip.holdingForHover = false;
  settle();
}

// Keyboard focus on a photo link holds the row, so the link stays still while
// it has focus. The drift may have left the link partly outside the window,
// and the browser does not scroll a link that is already partly in view. So
// the focused link is brought fully into view here, at once rather than
// smoothly, so the focus ring is in view the moment it moves. The viewport's
// scroll padding keeps it clear of the window's edge. The drift carries on
// from this new place when it starts again, so nothing jumps.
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
// by hand. A mouse is left to the hover hold.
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
  strip.toggle.hidden = reducedMotion.matches;
  settle();
}

// Rests the drift while the strip is scrolled out of sight.
function watchVisibility() {
  if (!('IntersectionObserver' in window)) {
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      strip.inView = entry.isIntersecting;
    });
    settle();
  });
  observer.observe(strip.viewport);
}

// Sets up the photo strip on the home page. Does nothing on a page without one.
export function initPhotoStrip() {
  strip.section = document.getElementById('photos');
  if (!strip.section) {
    return;
  }
  strip.viewport = document.getElementById('photosViewport');
  strip.toggle = document.getElementById('photosToggle');
  strip.toggleText = document.getElementById('photosToggleText');
  strip.pauseIcon = strip.toggle.querySelector('.photos-toggle-pause');
  strip.playIcon = strip.toggle.querySelector('.photos-toggle-play');

  syncToggle();
  strip.toggle.hidden = reducedMotion.matches;
  strip.toggle.addEventListener('click', onToggle);
  strip.viewport.addEventListener('pointerenter', onPointerEnter);
  strip.viewport.addEventListener('pointerleave', onPointerLeave);
  strip.viewport.addEventListener('focusin', onFocusIn);
  strip.viewport.addEventListener('focusout', onFocusOut);
  strip.viewport.addEventListener('pointerdown', onPointerDown);
  strip.viewport.addEventListener('pointerup', releaseTouchLater);
  strip.viewport.addEventListener('pointercancel', releaseTouchLater);
  strip.viewport.addEventListener('scroll', releaseTouchLater, { passive: true });
  reducedMotion.addEventListener('change', onMotionPreferenceChange);
  document.addEventListener('visibilitychange', settle);
  watchVisibility();

  // Rest at the first photo for a moment before the first drift, so the page
  // has settled and the first captions can be read.
  strip.restUntil = performance.now() + END_REST_MILLISECONDS;
  settle();
}
