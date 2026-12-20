// Service worker registration and the update prompt bar, see
// update-bar-spec.md. A new worker never activates on its own; only the
// Reload button promotes it, and the reload happens on controllerchange.
//
// Reload promotes the newest version, not whichever one was waiting when the
// page opened. Two deploys close together leave an older worker waiting while
// a newer one installs; promoting the older one brings the page back on files
// that are already out of date, which looks like a Reload that did nothing.
// So the button first asks the server for the latest sw.js, waits for any
// install in progress to finish, and only then sends skip-waiting to
// registration.waiting as it is at that moment.

import { translate, onChange } from '../assets/i18n/i18n.js';
import { icon } from './icons.js';
import { escapeHtml } from './ui.js';

const SERVICE_WORKER_URL = '/sw.js';
// How often coming back to the tab looks for a new sw.js. Phones keep a page
// (and an installed app) open for days, and the browser only checks on its own
// when a page is opened.
const CHECK_EVERY_MILLISECONDS = 10 * 60 * 1000;
// The longest Reload waits for a newer version to finish installing before
// promoting what is already waiting.
const INSTALL_WAIT_MILLISECONDS = 30 * 1000;
// If the page has not reloaded this long after skip-waiting is sent, reload
// anyway, so the button is never a dead end.
const RELOAD_FALLBACK_MILLISECONDS = 10 * 1000;

let registration = null;
let reloading = false;
// For this page view only. Never stored: "Not now" means not now.
let dismissed = false;
// Reload has been pressed and the newest version is being promoted.
let updating = false;
let lastCheck = 0;
const watched = new WeakSet();

// A worker is ready to take over: installed and waiting, with a page already
// controlled (with no controller it is a first install, nothing to prompt).
function updateReady() {
  if (!registration) {
    return false;
  }
  const hasWaitingWorker = Boolean(registration.waiting);
  const hasControlledPage = Boolean(navigator.serviceWorker.controller);
  if (hasWaitingWorker && hasControlledPage) {
    return true;
  }
  return false;
}

// Moves focus to the main content, so dismissing the bar does not leave
// keyboard focus on a removed button.
function focusPageStart() {
  const main = document.getElementById('main');
  if (main) {
    main.focus();
  }
}

// Draws, updates or removes the update bar to match the current state:
// hidden when nothing is waiting or the person said "Not now", otherwise
// shown with Reload and Not now buttons (marked aria-disabled while updating, so focus is kept).
function render() {
  const existing = document.querySelector('.update-notice');

  if (!updateReady() || (dismissed && !updating)) {
    if (existing) {
      existing.remove();
    }
    return;
  }

  let bar = existing;
  if (!bar) {
    bar = document.createElement('div');
  }
  bar.className = 'update-notice';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-label', translate('update.label'));
  let label = escapeHtml(translate('update.reload'));
  if (updating) {
    label = escapeHtml(translate('update.updating'));
  }
  let updateButtonState = '';
  let laterButtonState = '';
  if (updating) {
    updateButtonState = 'aria-disabled="true" aria-busy="true"';
    laterButtonState = 'aria-disabled="true"';
  }
  // The markup is rewritten, so remember which button had focus and give it back.
  let focusedSelector = null;
  if (existing && existing.contains(document.activeElement)) {
    focusedSelector = '[data-sw-update]';
    if (document.activeElement.hasAttribute('data-sw-later')) {
      focusedSelector = '[data-sw-later]';
    }
  }
  bar.innerHTML = `
    <div class="update-notice-inner">
      <p>${escapeHtml(translate('update.ready'))}</p>
      <button type="button" class="btn btn-primary" data-sw-update ${updateButtonState}>
        ${icon('refresh')}${label}
      </button>
      <button type="button" class="btn btn-quiet" data-sw-later ${laterButtonState}>
        ${escapeHtml(translate('update.later'))}
      </button>
    </div>
  `;

  bar.querySelector('[data-sw-update]').addEventListener('click', applyUpdate);

  bar.querySelector('[data-sw-later]').addEventListener('click', () => {
    if (updating) {
      return;
    }
    dismissed = true;
    render();
    focusPageStart();
  });

  if (focusedSelector) {
    bar.querySelector(focusedSelector).focus();
  }

  if (!existing) {
    // The official banner is permanent chrome and stays topmost; the notice
    // sits directly beneath it.
    const official = document.getElementById('officialBar');
    if (official) {
      official.insertAdjacentElement('afterend', bar);
    } else {
      document.body.prepend(bar);
    }
  }
}

// Reloads the page, but only ever once, however many events ask for it.
function reloadOnce() {
  if (reloading) {
    return;
  }
  reloading = true;
  window.location.reload();
}

// Redraw whenever a worker of this registration changes state: one finishing
// its install (the bar appears), or a waiting one being replaced by a newer
// one or activated from another tab (the bar follows).
function watchWorker(worker) {
  if (!worker || watched.has(worker)) {
    return;
  }
  watched.add(worker);
  worker.addEventListener('statechange', render);
}

// Resolves once no worker of this registration is installing, so the waiting
// one is the newest there is.
async function installSettled() {
  for (;;) {
    let installing = null;
    if (registration) {
      installing = registration.installing;
    }
    if (!installing) {
      return;
    }
    await new Promise((resolve) => {
      const checkIfDone = () => {
        if (installing.state === 'installing') {
          return;
        }
        installing.removeEventListener('statechange', checkIfDone);
        resolve();
      };
      installing.addEventListener('statechange', checkIfDone);
      checkIfDone();
    });
  }
}

// The Reload button: promotes the newest waiting worker, then the page
// reloads on controllerchange (or after a fallback timer, so it never hangs).
async function applyUpdate() {
  if (updating || !registration) {
    return;
  }
  updating = true;
  render();

  // A deploy since this page found its update installs now, and is what gets
  // promoted. Offline, or the server refusing, just means promoting what is
  // already waiting.
  const newest = registration
    .update()
    .catch(() => undefined)
    .then(installSettled)
    .catch(() => undefined);
  await Promise.race([newest, new Promise((resolve) => setTimeout(resolve, INSTALL_WAIT_MILLISECONDS))]);

  const worker = registration.waiting;
  if (worker) {
    // The only place anything asks for skipWaiting. The reload happens on
    // controllerchange, once the new worker is in control.
    worker.postMessage('skip-waiting');
    setTimeout(reloadOnce, RELOAD_FALLBACK_MILLISECONDS);
  } else {
    // Nothing waiting any more: another tab already promoted it.
    reloadOnce();
  }
}

// Ask the server for a newer sw.js, at most once per CHECK_EVERY_MILLISECONDS.
function checkForUpdate() {
  if (!registration || updating) {
    return;
  }
  const now = Date.now();
  if (now - lastCheck < CHECK_EVERY_MILLISECONDS) {
    return;
  }
  lastCheck = now;
  registration.update().catch(() => undefined);
}

// Starts following the registration: redraws on worker state changes and
// looks for a new sw.js whenever the tab becomes visible again.
function watchForUpdate() {
  if (!registration) {
    return;
  }
  lastCheck = Date.now();

  // An install the browser started when this page was opened (it checks
  // sw.js on every page load) may already be under way, its updatefound gone
  // before this listener existed. And a worker may already be waiting: the
  // ordinary case on the second page view after a deploy.
  watchWorker(registration.installing);
  watchWorker(registration.waiting);
  render();

  registration.addEventListener('updatefound', () => {
    watchWorker(registration.installing);
    render();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForUpdate();
    }
  });
}

// Registers the service worker. A browser without service worker support
// simply skips this and the site works as a normal website.
function registerWorker() {
  if (!('serviceWorker' in navigator)) {
    return;
  }

  navigator.serviceWorker
    .register(SERVICE_WORKER_URL)
    .then((newRegistration) => {
      registration = newRegistration;
      watchForUpdate();
    })
    .catch((cause) => {
      // A refused registration is not a reason to break the page.
      console.warn('service worker registration failed:', cause);
    });

  navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
}

// Call once at start up: registers the worker and keeps the update bar in step
// with the page language.
export function initUpdateBar() {
  // The bar is written by script, so it is redrawn on a language change.
  onChange(render);
  // Register on load, so precaching does not compete with the page's own
  // first fetches.
  if (document.readyState === 'complete') {
    registerWorker();
  } else {
    window.addEventListener('load', registerWorker, { once: true });
  }
}
