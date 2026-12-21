// The photo strip on the home page: snapshots from past furcons and GFTV meets
// that drift slowly sideways in an endless loop.
//
// The photos themselves are plain markup in index.html: a row that scrolls
// sideways by hand, even before or without this module. Each photo is in the
// row once. This module adds the drift and the loop:
//
// - The row scrolls itself slowly onwards and never turns round. It is endless
//   without any copies, so no photo is ever shown twice: a photo that has
//   passed well out of sight on the left is moved to the far end of the row,
//   out of sight on the right, and the scroll position is corrected by the
//   same amount in the same frame, so nothing on screen moves.
// - The same happens when the row is scrolled by hand, both ways: past the
//   last photo the first ones come round again, and back past the first photo
//   the last ones come round. To make that possible, about one photo's width
//   of the row is always kept out of sight beyond each edge.
// - The drift is ordinary scrolling of the same row people scroll by hand, so
//   whenever it stops, the photos stay exactly where they were, and when it
//   starts again it carries on from wherever the person left the row.
// - A visible Pause button (WCAG 2.2.2: anything that moves for more than five
//   seconds needs one). Pointing at the strip with a mouse also stops it for as
//   long as the pointer stays, and so does keyboard focus on any photo link.
// - Previous and Next buttons move the row along by most of a screen, wrapping
//   round like any other scroll. The endless row hides its scrollbar, so these
//   are how a mouse moves it (a plain row, which does not loop, keeps a thin
//   scrollbar too).
//   On a touch screen, where nothing hovers, touching the strip holds it until
//   a few seconds after the last swipe, so it can be swiped by hand at once.
// - Photos are never moved while keyboard focus is inside the strip, so the
//   focus is never lost and the tab order never changes under it. Focus inside
//   the strip holds it for as long as it stays there, even while the window
//   itself is in the background.
// - The photos that wait beyond the left edge come first in the page, so a Tab
//   into the strip would land on one out of sight. Focus coming in from
//   outside goes instead to the first photo link in view (or the last, coming
//   back with Shift+Tab).
// - While the strip is scrolled out of sight, or the tab is in the background,
//   the drift rests, so an idle page does no work.
// - With reduced motion the strip never moves on its own: it stays a row that
//   scrolls by hand (still wrapping round), and the button is not shown.
// - On a screen wide enough to show the whole row with little to spare, the
//   strip neither drifts nor loops: the photos are simply shown in order.

import { translate } from '../assets/i18n/i18n.js';

// How fast the row drifts, in CSS pixels per second. Slow enough to read a
// caption as it passes.
const PIXELS_PER_SECOND = 28;

// How long the strip stays held after the last touch or swipe on it, so a
// caption can be read before the photos move on.
const TOUCH_HOLD_MILLISECONDS = 4000;

// The longest step one frame may take, in seconds. After the tab has been in
// the background, the gap since the last frame can be minutes long; without
// this the row would leap ahead in one go.
const LONGEST_FRAME_SECONDS = 0.1;

// How far the row may be from where the drift last put it, in pixels, before
// it counts as having been scrolled by hand. The browser rounds scroll
// positions to whole device pixels, so a pixel or so is normal.
const HAND_SCROLL_TOLERANCE = 2;

// How many times the spare width (one photo and its gap) the hidden parts of
// the row must add up to for the loop to work: a spare width kept beyond each
// edge, and room for a photo to move from one end to the other without either
// end running short.
const SPARE_WIDTHS_NEEDED = 4;

// How long Previous and Next take to move the row, in milliseconds.
const STEP_MILLISECONDS = 450;

// How much of the visible row Previous and Next move it by.
const STEP_SHARE_OF_VIEW = 0.75;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Everything the strip needs to remember between events and frames.
const strip = {
  section: null,
  viewport: null,
  list: null,
  toggle: null,
  toggleText: null,
  pauseIcon: null,
  playIcon: null,
  previousButton: null,
  nextButton: null,
  // The photos in the order the page lists them, to put them back in that
  // order when the screen becomes too wide for the loop.
  originalOrder: [],
  // True when the row is long enough, next to the window, for the loop.
  loopable: false,
  // True when the row is wider than the window, so there is anything to
  // scroll to at all.
  overflows: false,
  // The width of the widest photo plus the gap between photos, in pixels. The
  // loop keeps at least this much of the row out of sight beyond each edge.
  spareWidth: 0,
  // True once the person pressed Pause; only they can undo it.
  pausedByPerson: false,
  // True while a mouse pointer is over the row.
  holdingForHover: false,
  // True from a touch on the strip until a while after the last swipe.
  holdingForTouch: false,
  // False while the row is scrolled out of sight.
  inView: true,
  // The timer that ends a touch hold.
  touchTimer: 0,
  // Where the drift has got to, in pixels from the start of the row. Kept
  // with its fraction, because the browser rounds the real scroll position
  // and a slow drift moves less than a pixel each frame.
  position: 0,
  // The scroll position the drift last set, to notice scrolling by hand.
  lastSetScroll: 0,
  // The time of the previous frame, or 0 when the drift has just (re)started.
  previousFrameTime: 0,
  // The id of the requested animation frame, or 0 when none is waiting.
  frameRequest: 0,
  // A move by Previous or Next under way: its whole distance in pixels (minus
  // for Previous), how much of it is done, when it started (0 until its first
  // frame), and the id of its next frame (0 when no move is under way).
  stepDistance: 0,
  stepDone: 0,
  stepStartTime: 0,
  stepRequest: 0,
};

// True while keyboard focus (or a clicked link) is inside the strip. Photos
// are never moved then, so the focused one stays put and keeps its focus.
// This stays true while the window is in the background, since the browser
// gives the focus back to the same link when the window comes forward.
function focusIsInside() {
  return strip.viewport.contains(document.activeElement);
}

// True when a node (from a focus event, so possibly null) is inside the strip.
function isInsideStrip(node) {
  if (node === null) {
    return false;
  }
  return strip.viewport.contains(node);
}

// True when the strip should be standing still right now. Focus inside the
// strip is asked about directly rather than remembered from focus events,
// because the window losing focus sends a focus-leaving event while the
// focus in fact stays on the link; the drift must not start then, since the
// photos cannot be moved round while focus is inside.
function shouldHold() {
  if (reducedMotion.matches || document.hidden || !strip.inView || !strip.loopable) {
    return true;
  }
  if (strip.pausedByPerson || strip.holdingForHover || strip.holdingForTouch) {
    return true;
  }
  if (focusIsInside()) {
    return true;
  }
  return false;
}

// Measures the row against the window: how much spare to keep beyond each
// edge, and whether the row is long enough to loop at all. Runs at start and
// whenever the window or the photos change size.
function measureRow() {
  const items = Array.from(strip.list.children);
  let widest = 0;
  items.forEach((item) => {
    if (item.offsetWidth > widest) {
      widest = item.offsetWidth;
    }
  });
  let gap = parseFloat(window.getComputedStyle(strip.list).columnGap);
  if (Number.isNaN(gap)) {
    gap = 0;
  }
  strip.spareWidth = widest + gap;

  const firstRect = strip.list.firstElementChild.getBoundingClientRect();
  const lastRect = strip.list.lastElementChild.getBoundingClientRect();
  const rowWidth = lastRect.right - firstRect.left;
  const hiddenWidth = rowWidth - strip.viewport.clientWidth;
  strip.loopable = hiddenWidth > SPARE_WIDTHS_NEEDED * strip.spareWidth;
  strip.overflows = strip.viewport.scrollWidth > strip.viewport.clientWidth + 1;
}

// Moves one photo from one end of the row to the other, and scrolls the row
// by exactly as far as the photos that stay have moved, so nothing on screen
// moves. The photo next to the moved one stands still on screen throughout:
// its place is read before and after the move, and the difference is the
// correction, which also covers fractions of a pixel.
function movePhoto(photo, anchor, placeAtEnd) {
  const before = anchor.getBoundingClientRect().left;
  if (placeAtEnd) {
    strip.list.appendChild(photo);
  } else {
    strip.list.insertBefore(photo, strip.list.firstElementChild);
  }
  const shift = anchor.getBoundingClientRect().left - before;
  strip.viewport.scrollLeft = strip.viewport.scrollLeft + shift;
  strip.position = strip.position + shift;
  strip.lastSetScroll = strip.lastSetScroll + shift;
}

// Keeps the row endless: while too little of the row is left out of sight
// beyond one edge, a photo from out of sight beyond the other edge is moved
// round to that end. Called after every step of the drift and every scroll,
// by hand or not, so it keeps up with a fast swipe in either direction.
function wrapRow() {
  if (!strip.loopable || focusIsInside()) {
    return;
  }
  const photoCount = strip.list.children.length;
  // Each pass moves one photo; a full lap is the most there can be to do.
  for (let moves = 0; moves < photoCount; moves += 1) {
    const viewportRect = strip.viewport.getBoundingClientRect();
    const first = strip.list.firstElementChild;
    const last = strip.list.lastElementChild;
    const hiddenBefore = viewportRect.left - first.getBoundingClientRect().left;
    const hiddenAfter = last.getBoundingClientRect().right - viewportRect.right;
    if (hiddenAfter < strip.spareWidth && hiddenBefore >= 2 * strip.spareWidth) {
      // Nearing the end: the first photo, well out of sight on the left,
      // goes round to the end.
      movePhoto(first, first.nextElementSibling, true);
    } else if (hiddenBefore < strip.spareWidth && hiddenAfter >= 2 * strip.spareWidth) {
      // Nearing the start: the last photo, well out of sight on the right,
      // comes round to the front.
      movePhoto(last, first, false);
    } else {
      return;
    }
  }
}

// Puts the photos back in the page's order, at the start of the row, when the
// row no longer loops (the window became too wide for it).
function restoreOriginalOrder() {
  if (focusIsInside()) {
    return;
  }
  const current = Array.from(strip.list.children);
  const inOrder = current.every((item, index) => item === strip.originalOrder[index]);
  if (inOrder) {
    return;
  }
  strip.originalOrder.forEach((item) => {
    strip.list.appendChild(item);
  });
  strip.viewport.scrollLeft = 0;
}

// Picks up the row from wherever it is now, for instance after it was
// scrolled by hand.
function adoptCurrentScroll() {
  strip.position = strip.viewport.scrollLeft;
  strip.lastSetScroll = strip.position;
}

// Moves the row along by a distance in pixels (minus for backwards) by
// scrolling it, and wraps it round on the way. Used by the drift and by
// Previous and Next. A long distance is taken in pieces of at most half the
// spare kept beyond each edge, with a wrap after each, so the row never
// reaches its real end before a photo has been moved round. All the pieces
// land before the next paint, so they show as one move.
function moveRowBy(distance) {
  // Someone scrolled the row by a means that set no hold, such as a trackpad
  // swipe or the keyboard: carry on from where they left it.
  if (Math.abs(strip.viewport.scrollLeft - strip.lastSetScroll) > HAND_SCROLL_TOLERANCE) {
    adoptCurrentScroll();
  }
  let largestPiece = strip.spareWidth / 2;
  if (largestPiece < 1) {
    largestPiece = 1;
  }
  let remaining = distance;
  while (remaining !== 0) {
    let piece = remaining;
    if (piece > largestPiece) {
      piece = largestPiece;
    }
    if (piece < -largestPiece) {
      piece = -largestPiece;
    }
    strip.position = strip.position + piece;
    strip.viewport.scrollLeft = strip.position;
    strip.lastSetScroll = strip.viewport.scrollLeft;
    remaining = remaining - piece;
    wrapRow();
    // The browser stopped the scroll at the real end of the row, which only
    // happens on a row that does not loop (or while focus is inside): stay
    // there rather than count on going further.
    if (Math.abs(strip.viewport.scrollLeft - strip.position) > HAND_SCROLL_TOLERANCE) {
      adoptCurrentScroll();
      return;
    }
  }
}

// Moves the row one frame's worth onwards, then wraps it round. Runs once per
// animation frame while the strip is allowed to move.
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
  // Frame times only ever go up, but should one ever go back, the row must
  // still never drift backwards.
  if (elapsedSeconds < 0) {
    elapsedSeconds = 0;
  }
  strip.previousFrameTime = frameTime;

  moveRowBy(PIXELS_PER_SECOND * elapsedSeconds);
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

// How far Previous and Next move the row: three quarters of the part of the
// window the photos line up in, and at least one photo.
function stepLength() {
  let inset = parseFloat(window.getComputedStyle(strip.viewport).paddingLeft);
  if (Number.isNaN(inset)) {
    inset = 0;
  }
  let length = (strip.viewport.clientWidth - 2 * inset) * STEP_SHARE_OF_VIEW;
  if (length < strip.spareWidth) {
    length = strip.spareWidth;
  }
  return length;
}

// One frame of a move by Previous or Next, easing out so it slows to a stop.
function stepFrame(frameTime) {
  strip.stepRequest = 0;
  if (strip.stepStartTime === 0) {
    strip.stepStartTime = frameTime;
  }
  let progress = (frameTime - strip.stepStartTime) / STEP_MILLISECONDS;
  if (progress > 1) {
    progress = 1;
  }
  if (progress < 0) {
    progress = 0;
  }
  const target = strip.stepDistance * (1 - Math.pow(1 - progress, 3));
  moveRowBy(target - strip.stepDone);
  strip.stepDone = target;
  if (progress < 1) {
    strip.stepRequest = window.requestAnimationFrame(stepFrame);
  }
}

// Previous (direction -1) or Next (direction 1): moves the row along by most
// of a screen, wrapping round like any other scroll. It moves smoothly over a
// short while, or at once with reduced motion. A press while a move is under
// way adds on to what is left of it. The drift, if running, carries on from
// wherever the move leaves the row.
function step(direction) {
  let distance = direction * stepLength();
  if (reducedMotion.matches) {
    moveRowBy(distance);
    return;
  }
  if (strip.stepRequest !== 0) {
    window.cancelAnimationFrame(strip.stepRequest);
    distance = distance + strip.stepDistance - strip.stepDone;
  }
  strip.stepDistance = distance;
  strip.stepDone = 0;
  strip.stepStartTime = 0;
  strip.stepRequest = window.requestAnimationFrame(stepFrame);
}

// The window or the photos changed size: measure again, then wrap the row
// round or, if it no longer loops, show it from the start in order. Previous
// and Next show whenever the row is wider than the window, and the scrollbar
// is hidden only while the row loops.
function onLayoutChange() {
  measureRow();
  if (strip.loopable) {
    wrapRow();
  } else {
    restoreOriginalOrder();
  }
  strip.previousButton.toggleAttribute('hidden', !strip.overflows);
  strip.nextButton.toggleAttribute('hidden', !strip.overflows);
  strip.viewport.classList.toggle('photos-viewport-endless', strip.loopable);
  settle();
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

// The left and right edges of the part of the strip on screen: the viewport,
// cut to the window, since the viewport runs the full width of the page.
function visibleSpan() {
  const viewportRect = strip.viewport.getBoundingClientRect();
  let left = viewportRect.left;
  if (left < 0) {
    left = 0;
  }
  let right = viewportRect.right;
  if (right > document.documentElement.clientWidth) {
    right = document.documentElement.clientWidth;
  }
  return { left, right };
}

// The photo link to give focus to instead of one out of sight: the first
// link fully on screen, or the last when coming back from after the strip.
// Falls back to a link partly on screen, or null when there is none.
function linkInSight(comingBack) {
  const span = visibleSpan();
  const fullyInSight = [];
  const partlyInSight = [];
  strip.list.querySelectorAll('a[href]').forEach((link) => {
    const linkRect = link.getBoundingClientRect();
    if (linkRect.left >= span.left && linkRect.right <= span.right) {
      fullyInSight.push(link);
    } else if (linkRect.right > span.left && linkRect.left < span.right) {
      partlyInSight.push(link);
    }
  });
  let choices = fullyInSight;
  if (choices.length === 0) {
    choices = partlyInSight;
  }
  if (choices.length === 0) {
    return null;
  }
  if (comingBack) {
    return choices[choices.length - 1];
  }
  return choices[0];
}

// True when an element is wholly outside the part of the strip on screen.
function isOutOfSight(element) {
  const span = visibleSpan();
  const elementRect = element.getBoundingClientRect();
  return elementRect.right <= span.left || elementRect.left >= span.right;
}

// True when focus came from somewhere after the strip in the page, as with
// Shift+Tab from the section below.
function cameFromAfter(previousFocus) {
  if (previousFocus === null) {
    return false;
  }
  const position = strip.viewport.compareDocumentPosition(previousFocus);
  return (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

// Keyboard focus on a photo link holds the row, so the link stays still while
// it has focus (shouldHold asks about the focus directly).
// - Tab from outside would land on the first photo link in the page, which is
//   one of the photos waiting out of sight beyond the left edge, and the row
//   would then jump back to show it. So focus coming in from outside onto a
//   link wholly out of sight goes to the first link on screen instead (the
//   last one with Shift+Tab). A click never lands out of sight, so is left be.
// - The drift may have left the link partly outside the window, and the
//   browser does not scroll a link that is already partly in view. So the
//   focused link is brought fully into view here, at once rather than
//   smoothly, so the focus ring is in view the moment it moves. The
//   viewport's scroll padding keeps it clear of the window's edge, and the
//   spare kept beyond each edge leaves room to scroll. The drift carries on
//   from this new place when it starts again, so nothing jumps.
function onFocusIn(event) {
  if (!isInsideStrip(event.relatedTarget) && isOutOfSight(event.target)) {
    const replacement = linkInSight(cameFromAfter(event.relatedTarget));
    if (replacement !== null && replacement !== event.target) {
      // This focus comes from inside the strip, so it goes through this
      // handler again without being moved on.
      replacement.focus({ preventScroll: true });
      return;
    }
  }
  settle();
  event.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
}

// Focus leaving the strip altogether lets it move again, unless something
// else holds it. Focus is still on its way out while this event runs, and when
// the window itself loses focus it does not leave the link at all, so the
// check waits a frame: then, if focus has really gone, the row is wrapped
// round at once (in case focus left it near an end) and the drift starts.
function onFocusOut(event) {
  if (isInsideStrip(event.relatedTarget)) {
    return;
  }
  window.requestAnimationFrame(() => {
    wrapRow();
    settle();
  });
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

// Any scroll of the row, by hand or by the drift: wrap it round if it nears
// an end, and keep a touch hold going while someone swipes.
function onScroll() {
  wrapRow();
  releaseTouchLater();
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

// Measures again whenever the window or the row of photos changes size, for
// instance when the phone turns or the caption font arrives.
function watchSize() {
  if (!('ResizeObserver' in window)) {
    window.addEventListener('resize', onLayoutChange);
    return;
  }
  const observer = new ResizeObserver(onLayoutChange);
  observer.observe(strip.viewport);
  observer.observe(strip.list);
}

// Sets up the photo strip on the home page. Does nothing on a page without one.
export function initPhotoStrip() {
  strip.section = document.getElementById('photos');
  if (!strip.section) {
    return;
  }
  strip.viewport = document.getElementById('photosViewport');
  strip.list = document.getElementById('photosList');
  strip.toggle = document.getElementById('photosToggle');
  strip.toggleText = document.getElementById('photosToggleText');
  strip.pauseIcon = strip.toggle.querySelector('.photos-toggle-pause');
  strip.playIcon = strip.toggle.querySelector('.photos-toggle-play');
  strip.previousButton = document.getElementById('photosPrevious');
  strip.nextButton = document.getElementById('photosNext');
  strip.originalOrder = Array.from(strip.list.children);

  syncToggle();
  strip.toggle.hidden = reducedMotion.matches;
  strip.toggle.addEventListener('click', onToggle);
  strip.previousButton.addEventListener('click', () => {
    step(-1);
  });
  strip.nextButton.addEventListener('click', () => {
    step(1);
  });
  strip.viewport.addEventListener('pointerenter', onPointerEnter);
  strip.viewport.addEventListener('pointerleave', onPointerLeave);
  strip.viewport.addEventListener('focusin', onFocusIn);
  strip.viewport.addEventListener('focusout', onFocusOut);
  strip.viewport.addEventListener('pointerdown', onPointerDown);
  strip.viewport.addEventListener('pointerup', releaseTouchLater);
  strip.viewport.addEventListener('pointercancel', releaseTouchLater);
  strip.viewport.addEventListener('scroll', onScroll, { passive: true });
  reducedMotion.addEventListener('change', onMotionPreferenceChange);
  document.addEventListener('visibilitychange', settle);
  watchVisibility();
  watchSize();

  // Measure and wrap at once, so the last photos already wait before the
  // first one, ready for a swipe backwards. The first photo stays where the
  // page put it, lined up with the text. On a narrow screen the photos before
  // it are out of sight beyond the window's left edge. On a wider one, where
  // the first photo is set in from that edge to line up with the text, the
  // last photo or two fill that margin, so the row shows as endless from the
  // start; none of them is ever on screen twice.
  onLayoutChange();
}
