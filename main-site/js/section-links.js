// Links to a part of the same page ("#week", "#browse", the "Skip to content"
// link's "#main") without "#..." ever showing in the address bar.
//
// - A click on such a link scrolls to the part and moves keyboard focus there,
//   as the browser would, but leaves the address as it was.
// - An address that arrives with "#..." on it (a notification opens
//   /#week or /#updates) still lands on that part, and the "#..." is then
//   taken off the address. Once the furcons have drawn, the page scrolls to
//   that part once more, because the content drawn above it pushes it down.
// - The same goes for a "#..." added while the page is open, such as a
//   notification tapped while the site is already showing.

// The part of the page the address pointed at when the page opened, read
// before the address is tidied. Empty when there was none.
const arrivalSectionId = sectionIdFromHash(location.hash);

// True until the page has scrolled to the arrival section after the first
// draw of the furcons, or until the visitor scrolls or acts on the page
// themselves, whichever comes first.
let arrivalScrollPending = arrivalSectionId !== '';

// The events that show the visitor has taken over: once they scroll, swipe,
// press a key or click, the page stays where they put it.
const VISITOR_ACTION_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'];

// The id named by a "#..." ending, or an empty string when there is none.
function sectionIdFromHash(hash) {
  if (typeof hash !== 'string' || hash.length < 2) {
    return '';
  }
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return '';
  }
}

// True when the page opened with "#..." on its address, meaning the visitor
// came for one part of the page rather than for a first look around.
export function cameForSection() {
  return arrivalSectionId !== '';
}

// 'smooth' normally, 'auto' (a jump) when the visitor asked for less motion.
function scrollBehavior() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return 'auto';
  }
  return 'smooth';
}

// Takes "#..." off the address without loading anything or adding a step to
// the back button's history.
function removeHashFromAddress() {
  if (location.hash === '') {
    return;
  }
  const cleanAddress = location.pathname + location.search;
  history.replaceState(history.state, '', cleanAddress);
}

// Scrolls to the element with this id and gives it keyboard focus, as
// following a "#..." link would. An element that cannot normally take focus is
// made focusable by script only (tabindex -1), so Tab still skips it, and is
// marked with data-section-target so style.css draws no focus ring round the
// whole part of the page: it is a place to read from, not a control.
// Returns false when there is no such element.
function goToSection(sectionId, { moveFocus, behavior }) {
  const target = document.getElementById(sectionId);
  if (!target) {
    return false;
  }
  target.scrollIntoView({ block: 'start', behavior });
  if (moveFocus) {
    if (!target.hasAttribute('tabindex') && target.tabIndex < 0) {
      target.setAttribute('tabindex', '-1');
      target.setAttribute('data-section-target', '');
    }
    target.focus({ preventScroll: true });
  }
  return true;
}

// A click on a link to a part of this page: go there, address unchanged.
// Clicks that mean "open elsewhere" (a modifier key, a middle click) and
// links whose part does not exist are left to the browser.
function onDocumentClick(event) {
  if (event.defaultPrevented || event.button !== 0) {
    return;
  }
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  if (!(event.target instanceof Element)) {
    return;
  }
  const link = event.target.closest('a[href^="#"]');
  if (!link) {
    return;
  }
  const sectionId = sectionIdFromHash(link.getAttribute('href'));
  if (sectionId === '') {
    return;
  }
  if (goToSection(sectionId, { moveFocus: true, behavior: scrollBehavior() })) {
    event.preventDefault();
  }
}

// "#..." was added to the address while the page is open: the browser has
// already scrolled there, so this only tidies the address.
function onHashChange() {
  const sectionId = sectionIdFromHash(location.hash);
  removeHashFromAddress();
  if (sectionId !== '') {
    goToSection(sectionId, { moveFocus: false, behavior: 'auto' });
  }
}

// Stops listening for the visitor taking over the page.
function stopWatchingVisitor() {
  VISITOR_ACTION_EVENTS.forEach((eventName) => {
    window.removeEventListener(eventName, onVisitorAction, { capture: true });
  });
}

// The visitor scrolled, swiped, pressed a key or clicked before the furcons
// drew: leave the page where they put it rather than pulling it back to the
// arrival section.
function onVisitorAction() {
  arrivalScrollPending = false;
  stopWatchingVisitor();
}

// Call once the furcons have drawn for the first time. If the page opened for
// one of its parts, scrolls there again, since content drawn above that part
// has pushed it down. Does nothing after the first call, or once the visitor
// has scrolled or acted on the page.
export function settleArrivalSection() {
  if (!arrivalScrollPending) {
    return;
  }
  arrivalScrollPending = false;
  stopWatchingVisitor();
  goToSection(arrivalSectionId, { moveFocus: false, behavior: 'auto' });
}

// Sets up the links and tidies the address. Call once as the page starts.
export function initSectionLinks() {
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('hashchange', onHashChange);
  if (arrivalSectionId !== '') {
    goToSection(arrivalSectionId, { moveFocus: false, behavior: 'auto' });
  }
  if (arrivalScrollPending) {
    VISITOR_ACTION_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, onVisitorAction, { capture: true, passive: true });
    });
  }
  removeHashFromAddress();
}
