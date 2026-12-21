// FURST notifications: web push on this device and/or Telegram, with the same choices
// for both. The panel lives in #alertsModal (#alertsBody); the header bell #alertsBtn
// opens it. Follows the subscribing pattern of sg-psi's js/alerts.js, with these parts:
//
//   1. This device   permission + a PushManager subscription (VAPID key from /api/config)
//   2. What to send  Monday digest (+ regions), bilingual Telegram digest, changes to
//                    followed cons, reminders, new cons (+ regions)
//   3. Telegram      a one-time link through the bot; the site never sees the chat
//   4. Send a test, and Turn everything off
//
// The server keeps one Device per browser, keyed by a random id kept in localStorage
// (gftv-furst.device). Every change is sent with PUT /api/devices/<id>, which is also how
// the page learns that Telegram got linked (its answer carries telegramLinked: bool), because
// there is no GET. prefs.follows is always the live list from follows.js, so the server
// never holds a stale copy.

import { t as translate, onChange, getLocale } from '../assets/i18n/i18n.js';
import { openModal, toast, escapeHtml, setBusy } from './ui.js';
import { icon, hydrateIcons, flag } from './icons.js';
import { countryName, intlLocale, safeCountry } from './format.js';
import { getFollows } from './follows.js';
import { getData } from './data.js';
import { PUSH_STAGES, stageError, isRetryableSubscribeError, isRefusedSubscription, pushProblemSuffix, describeError } from './push-errors.js';

const API = '/api';
const DEVICE_KEY = 'gftv-furst.device';
const ALERTS_KEY = 'gftv-furst.alerts';
const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAXIMUM_REGIONS = 60;
const SYNC_DELAY = 800;
const SERVICE_WORKER_WAIT_MILLISECONDS = 10000;
const LINK_POLL_MILLISECONDS = 4000;
const LINK_WINDOW_MILLISECONDS = 10 * 60 * 1000; // the server's one-time token lives 10 minutes

// Same defaults as the server's DEFAULT_PREFS (api/_lib/prefs.js).
const DEFAULT_PREFS = {
  digest: true,
  digestRegions: [],
  changes: true,
  reminders: true,
  newCons: false,
  newRegions: [],
  digestBilingual: true,
};
const PREF_SWITCHES = ['digest', 'digestBilingual', 'changes', 'reminders', 'newCons'];
const REGION_GROUPS = { digest: 'digestRegions', new: 'newRegions' };

let body = null;
let config = null; // /api/config answer, or null until it arrives
let configFailed = false;
let configLoading = null; // the /api/config request under way, or null
let state = loadState();
let statusMessage = null; // { text, tone: '' | 'bad' | 'good' } shown in the status line
let busy = false;
let syncTimer = null;
// Sends of the device that may run in the background (the sync timer, the Telegram
// check, the resync on load) and are still under way. enablePush waits for them, so two flows never subscribe
// or send the device at the same time.
const backgroundSends = new Set();
let linkPoll = null;
let linkStarted = 0;
let fallbackDeviceId = null;

/* -- Small helpers -- */

// Returns the value when it is truthy, otherwise the fallback. Used instead of "a || b".
function valueOr(value, fallback) {
  if (value) {
    return value;
  }
  return fallback;
}

// "" when the condition is false, the text when it is true. Used to build HTML pieces.
function textIf(condition, text) {
  if (condition) {
    return text;
  }
  return '';
}

// The translated text with HTML special characters escaped, for use inside markup.
function htmlText(key, parameters) {
  return escapeHtml(translate(key, parameters));
}

/* -- Storage -- */

// This browser's random device id, made on first use and kept in localStorage.
// When storage is blocked the id lasts for this page load only.
function deviceId() {
  let id = null;
  try {
    id = localStorage.getItem(DEVICE_KEY);
    if (!id || !DEVICE_ID.test(id)) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
  } catch {
    // Storage is blocked: fall through to the id for this page load only.
  }
  if (id) {
    return id;
  }
  if (!fallbackDeviceId) {
    fallbackDeviceId = crypto.randomUUID();
  }
  return fallbackDeviceId;
}

// Keeps only unique two-letter lower-case country codes, at most MAXIMUM_REGIONS.
function cleanRegions(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  const codes = list.filter((code) => typeof code === 'string' && /^[a-z]{2}$/.test(code));
  return [...new Set(codes)].slice(0, MAXIMUM_REGIONS);
}

// Reads the saved panel state from localStorage, falling back to the defaults for
// anything missing or malformed (the stored text may be old or edited by hand).
function loadState() {
  const fresh = { push: false, telegram: false, linking: false, linkUrl: null, prefs: { ...DEFAULT_PREFS } };
  try {
    const saved = JSON.parse(valueOr(localStorage.getItem(ALERTS_KEY), 'null'));
    if (!saved || typeof saved !== 'object') {
      return fresh;
    }
    let savedPrefs = {};
    if (saved.prefs && typeof saved.prefs === 'object') {
      savedPrefs = saved.prefs;
    }
    const prefs = { ...DEFAULT_PREFS };
    for (const key of PREF_SWITCHES) {
      if (typeof savedPrefs[key] === 'boolean') {
        prefs[key] = savedPrefs[key];
      }
    }
    prefs.digestRegions = cleanRegions(savedPrefs.digestRegions);
    prefs.newRegions = cleanRegions(savedPrefs.newRegions);
    return { ...fresh, push: saved.push === true, telegram: saved.telegram === true, prefs };
  } catch {
    return fresh;
  }
}

// Remembers the panel state for the next visit.
function save() {
  try {
    localStorage.setItem(ALERTS_KEY, JSON.stringify({ push: state.push, telegram: state.telegram, prefs: state.prefs }));
  } catch {
    // Not remembered; the panel still works for this visit.
  }
}

/* -- Server -- */

// JSON in, JSON out; 204 gives null. Errors carry the HTTP status.
async function api(method, path, payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(`${API}${path}`, options);
  let data = null;
  if (response.status !== 204) {
    try {
      data = await response.json();
    } catch {
      // The answer had no JSON body.
    }
  }
  if (!response.ok) {
    let message = `the server replied ${response.status}`;
    if (data && data.error) {
      message = data.error;
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

// Reads one section of the /api/config answer, tolerating missing parts.
function configSection(data, name) {
  if (data && data[name] && typeof data[name] === 'object') {
    return data[name];
  }
  return {};
}

// Loads /api/config once. Failure is remembered in configFailed so the panel can say so.
// Calls made while a load is under way share it, so the bell and the push switch
// tapped together make one request.
function loadConfig() {
  if (config) {
    return Promise.resolve(config);
  }
  if (!configLoading) {
    configLoading = fetchConfig().finally(() => {
      configLoading = null;
    });
  }
  return configLoading;
}

// Fetches /api/config and keeps the parts the panel uses.
async function fetchConfig() {
  try {
    const data = await api('GET', '/config');
    const push = configSection(data, 'push');
    const telegram = configSection(data, 'telegram');
    let channel = null;
    if (data) {
      channel = valueOr(data.channel, null);
    }
    config = {
      push: { enabled: Boolean(push.enabled), publicKey: valueOr(push.publicKey, null) },
      telegram: { enabled: Boolean(telegram.enabled), username: valueOr(telegram.username, null) },
      channel,
    };
    configFailed = false;
  } catch {
    configFailed = true;
  }
  return config;
}

// The prefs as the server stores them: the choices plus the live follow list.
function serverPrefs() {
  return { ...state.prefs, follows: getFollows() };
}

/* -- Web push -- */

// True when this browser can do web push at all.
function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// iPhones and iPads only allow web push for sites added to the Home Screen.
function isIos() {
  const isAppleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isIpadAsMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  if (isAppleMobile || isIpadAsMac) {
    return true;
  }
  return false;
}

// True when the site runs as an installed app rather than in a browser tab.
function isStandalone() {
  const isAddedToHomeScreen = navigator.standalone === true;
  const isDisplayStandalone = matchMedia('(display-mode: standalone)').matches;
  if (isAddedToHomeScreen || isDisplayStandalone) {
    return true;
  }
  return false;
}

// The reason this device can't use push, as an i18n suffix, or null.
function pushProblem() {
  if (!pushSupported()) {
    if (isIos() && !isStandalone()) {
      return 'ios-install';
    }
    return 'unsupported';
  }
  if (config && !config.push.enabled) {
    return 'not-configured';
  }
  if (Notification.permission === 'denied') {
    return 'denied';
  }
  return null;
}

// navigator.serviceWorker.ready never settles if registration or the install failed (for
// example in a private window, when the browser blocks site data, or when a precached
// file could not be fetched on a weak connection), so it gets a limit. A failure
// here carries the "worker" stage so the panel can say what happened.
function readyRegistration() {
  let timer = null;
  const timeout = new Promise((ignored, reject) => {
    timer = setTimeout(() => {
      reject(stageError(PUSH_STAGES.worker, new Error(`service worker not ready after ${SERVICE_WORKER_WAIT_MILLISECONDS} ms`)));
    }, SERVICE_WORKER_WAIT_MILLISECONDS);
  });
  const ready = navigator.serviceWorker.ready.then(
    (registration) => {
      clearTimeout(timer);
      return registration;
    },
    (cause) => {
      clearTimeout(timer);
      throw stageError(PUSH_STAGES.worker, cause);
    }
  );
  return Promise.race([ready, timeout]);
}

// Converts the server's base64url VAPID key into the bytes the browser wants.
function urlBase64ToUint8Array(value) {
  const padded = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

// The base64url text of a key's bytes, without padding, to compare with the server's key.
function bytesToBase64Url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// Compares an existing subscription's key with the server's current key. Answers
// 'same', 'different', or 'unknown' when either key is missing. A key that cannot be
// read (an unexpected type) counts as different, so the subscription is made again
// rather than kept with a key that may be wrong.
function compareServerKey(subscription, serverKey) {
  let currentKey = null;
  if (subscription.options) {
    currentKey = subscription.options.applicationServerKey;
  }
  if (!serverKey || !currentKey) {
    return 'unknown';
  }
  try {
    if (bytesToBase64Url(currentKey) === serverKey.replace(/=+$/, '')) {
      return 'same';
    }
    return 'different';
  } catch {
    return 'different';
  }
}

// True when an existing subscription can be kept: it was made with the server's
// current key, or there is nothing to compare, which counts as the same.
function usesServerKey(subscription, serverKey) {
  return compareServerKey(subscription, serverKey) !== 'different';
}

// Asks the browser's push service for a new subscription. A rejection carries the
// "subscribe" stage, with the browser's own error (AbortError, NotAllowedError and
// so on) kept as its cause.
async function subscribeOnce(registration, serverKey) {
  try {
    return await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(serverKey) });
  } catch (cause) {
    throw stageError(PUSH_STAGES.subscribe, cause);
  }
}

// Makes a new subscription. If the browser refuses with InvalidStateError or AbortError
// while an old subscription is still there (often one made with another key), the old
// one is dropped and the browser is asked once more. A subscription known to use the
// server's key (for example one another flow has just made) is kept and returned
// instead; one whose key can't be read is still dropped, as it may be the cause.
async function subscribeWithRetry(registration, serverKey) {
  try {
    return await subscribeOnce(registration, serverKey);
  } catch (error) {
    if (!isRetryableSubscribeError(error.cause)) {
      throw error;
    }
    let leftover = null;
    try {
      leftover = await registration.pushManager.getSubscription();
    } catch {
      // Nothing to read: give up with the first error.
    }
    if (!leftover) {
      throw error;
    }
    if (compareServerKey(leftover, serverKey) === 'same') {
      console.warn('push subscribe failed, keeping the subscription that already uses the server key:', describeError(error));
      return leftover;
    }
    console.warn('push subscribe failed, retrying without the old subscription:', describeError(error));
    try {
      await leftover.unsubscribe();
    } catch (unsubscribeError) {
      console.warn('unsubscribe before retry failed:', describeError(unsubscribeError));
    }
    return subscribeOnce(registration, serverKey);
  }
}

// This browser's subscription, made if there is none. A subscription made with another
// key (the server's key changed) can't be reused, so it is dropped and made again.
async function ensureSubscription() {
  const registration = await readyRegistration();
  let existing = null;
  try {
    existing = await registration.pushManager.getSubscription();
  } catch (cause) {
    throw stageError(PUSH_STAGES.subscribe, cause);
  }
  let serverKey = null;
  if (config) {
    serverKey = config.push.publicKey;
  }
  if (existing) {
    if (usesServerKey(existing, serverKey)) {
      return existing;
    }
    try {
      await existing.unsubscribe();
    } catch (unsubscribeError) {
      // subscribeWithRetry drops it again if it is still in the way.
      console.warn('unsubscribe of the old subscription failed:', describeError(unsubscribeError));
    }
  }
  if (!serverKey) {
    throw new Error('no push key');
  }
  return subscribeWithRetry(registration, serverKey);
}

// Removes this browser's push subscription, if it has one.
async function dropSubscription() {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      return;
    }
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await subscription.unsubscribe();
    }
  } catch (error) {
    console.warn('unsubscribe failed:', error);
  }
}

/* -- Sync -- */

// True while anything needs the server to hold a record of this device.
function wanted() {
  if (state.push || state.telegram || state.linking) {
    return true;
  }
  return false;
}

// Sends the device to the server: the subscription (null when push is off, as Telegram
// alone needs a device record too), the choices, the language. The answer says whether
// Telegram is linked.
async function putDevice() {
  let subscription = null;
  if (state.push) {
    subscription = (await ensureSubscription()).toJSON();
  }
  let response = null;
  try {
    response = await api('PUT', `/devices/${deviceId()}`, { subscription, prefs: serverPrefs(), locale: getLocale() });
  } catch (error) {
    // A 400 bad_subscription means the server does not accept this browser's subscription
    // (for example a push service it does not know), so it gets its own message. Any other
    // 400 (a bad prefs field, an unreadable body) keeps the general one.
    if (subscription && isRefusedSubscription(error)) {
      error.stage = PUSH_STAGES.refused;
    }
    throw error;
  }
  let linked = false;
  if (response) {
    linked = Boolean(response.telegramLinked);
  }
  if (linked !== state.telegram) {
    state.telegram = linked;
    if (linked) {
      stopLinkPoll();
    }
    save();
    if (!linked && !wanted()) {
      // The link was cut from the bot's side and nothing else is on: forget the device.
      await api('DELETE', `/devices/${deviceId()}`).catch(() => {});
      syncBell();
    }
  }
  return response;
}

// What every change calls: PUT while anything is on, forget the device when nothing is.
// The PUT is tracked, as the load-time resync sends it in the background.
async function commit() {
  if (wanted()) {
    return trackedPutDevice();
  }
  return api('DELETE', `/devices/${deviceId()}`).catch(() => {});
}

// Sends the device again shortly after the last change, so a burst of clicks is one request.
// While a button's action runs (busy), the send waits for another delay instead, so it
// never runs alongside that action's own subscribe and send.
function scheduleSync() {
  if (!wanted()) {
    return;
  }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if (busy) {
      scheduleSync();
      return;
    }
    syncNow();
  }, SYNC_DELAY);
}

// The send scheduleSync waits for. Never throws: a failure is shown in the panel.
async function syncNow() {
  // Everything may have been switched off during the delay: sending now would
  // create a device record again.
  if (!wanted()) {
    return;
  }
  try {
    await trackedPutDevice();
    render();
  } catch (error) {
    console.warn('alerts sync failed:', describeError(error), error);
    say(translate(`alerts.problem.${pushProblemSuffix(error)}`), 'bad');
    render();
  }
}

// putDevice, remembered in backgroundSends until it settles. Errors still reach the caller.
function trackedPutDevice() {
  const sending = putDevice();
  const settled = sending.then(
    () => {},
    () => {}
  );
  backgroundSends.add(settled);
  settled.then(() => {
    backgroundSends.delete(settled);
  });
  return sending;
}

// Waits for the background sends already under way, if any. Never throws.
async function waitForBackgroundSends() {
  await Promise.all([...backgroundSends]);
}

// On load: refresh the server's copy and the subscription. A permission revoked in the
// browser's settings turns push off here too.
async function resync() {
  if (!state.push && !state.telegram) {
    return;
  }
  await loadConfig();
  if (state.push && (!pushSupported() || Notification.permission !== 'granted')) {
    state.push = false;
    save();
  }
  try {
    await commit();
  } catch (error) {
    console.warn('alerts resync failed:', describeError(error), error);
  }
  syncBell();
  render();
}

/* -- Actions -- */

// Shows a short status line in the panel (and remembers it across redraws).
// An empty text clears it. The tone is '', 'bad' or 'good'.
function say(text, tone = '') {
  if (text) {
    statusMessage = { text, tone };
  } else {
    statusMessage = null;
  }
  if (!body) {
    return;
  }
  const element = body.querySelector('#alertsStatus');
  if (element) {
    element.textContent = valueOr(text, '');
    element.dataset.tone = tone;
  }
}

// Runs a button's action with the panel locked, and shows a friendly message if it fails.
async function run(action) {
  if (busy) {
    return;
  }
  // Remember the pressed control: the redraws replace it, and a disabled one cannot hold focus.
  let pressedId = '';
  if (body && body.contains(document.activeElement)) {
    pressedId = document.activeElement.id;
  }
  const workingText = translate('alerts.working');
  say(workingText);
  busy = true;
  render();
  let pressedButton = null;
  if (pressedId) {
    pressedButton = body.querySelector(`#${CSS.escape(pressedId)}`);
  }
  if (pressedButton && !pressedButton.matches('.al-switch')) {
    setBusy(pressedButton, true);
  }
  try {
    await action();
  } catch (error) {
    // The name and message (and the browser's own error, for push failures) are
    // logged so the cause can be read in the console.
    console.warn('alerts action failed:', describeError(error), error);
    say(translate(`alerts.problem.${pushProblemSuffix(error)}`), 'bad');
  } finally {
    busy = false;
    if (statusMessage && statusMessage.text === workingText) {
      say('');
    }
    syncBell();
    render();
    focusAfterAction(pressedId);
  }
}

// Gives focus back to the control that was pressed, or to the status line when that
// control is gone, so keyboard users are not dropped on the page behind the panel.
function focusAfterAction(pressedId) {
  let target = null;
  if (pressedId) {
    target = body.querySelector(`#${CSS.escape(pressedId)}`);
  }
  if (!target || target.disabled) {
    target = body.querySelector('#alertsStatus');
  }
  if (target) {
    target.focus({ preventScroll: true });
  }
}

// Asks for notification permission straight away, inside the tap. Firefox shows the
// prompt only while the tap still counts as a user gesture, so nothing may be awaited
// before this call. Resolves to 'granted', 'denied' or 'default'.
function askPermission() {
  if (Notification.permission !== 'default') {
    return Promise.resolve(Notification.permission);
  }
  const request = Notification.requestPermission();
  if (request && typeof request.then === 'function') {
    return request;
  }
  // Very old browsers answer through a callback and return nothing.
  return Promise.resolve(Notification.permission);
}

// Turns web push on: asks permission first (synchronously in the click, so browsers
// show the prompt), loads the config at the same time, subscribes, and tells the
// server. Rolls back if subscribing or the server call fails.
async function enablePush() {
  const earlyProblem = pushProblem();
  if (earlyProblem) {
    say(translate(`alerts.problem.${earlyProblem}`), 'bad');
    return;
  }
  const permissionRequest = askPermission();
  const configRequest = loadConfig();
  const permission = await permissionRequest;
  await configRequest;
  if (permission !== 'granted') {
    let reasonKey = 'alerts.problem.dismissed';
    if (permission === 'denied') {
      reasonKey = 'alerts.problem.denied';
    }
    say(translate(reasonKey), 'bad');
    return;
  }
  const problem = pushProblem();
  if (problem) {
    say(translate(`alerts.problem.${problem}`), 'bad');
    return;
  }
  if (!config) {
    say(translate('alerts.problem.failed'), 'bad');
    return;
  }
  // A background send that started before this tap must finish first, or it (sent
  // without a subscription) could reach the server after this one. A send still
  // waiting for its delay holds off until this action is done (see scheduleSync).
  await waitForBackgroundSends();
  state.push = true;
  save();
  try {
    await putDevice();
  } catch (error) {
    state.push = false;
    save();
    throw error;
  }
  say(translate('alerts.device.now-on'), 'good');
}

// Turns web push off for this device (Telegram, if linked, keeps working).
async function disablePush() {
  clearTimeout(syncTimer);
  await dropSubscription();
  state.push = false;
  save();
  await commit();
  say(translate('alerts.device.now-off'));
}

// Opens an empty tab straight away, while the tap that asked for Telegram is
// still fresh. Browsers (Safari above all) refuse to open a tab once a script
// has waited on the network, so the tab is opened first and sent to Telegram
// when the one-time link arrives. The new tab gets no handle back to this
// page. Returns null when the browser refused anyway.
function openWaitingTab() {
  const waitingTab = window.open('', '_blank');
  if (!waitingTab) {
    return null;
  }
  waitingTab.opener = null;
  return waitingTab;
}

// Closes the waiting tab when there turns out to be nothing to open in it.
function closeWaitingTab(waitingTab) {
  if (waitingTab && !waitingTab.closed) {
    waitingTab.close();
  }
}

// Starts linking Telegram: makes sure the server knows this device, asks for a one-time
// link and opens it in the tab opened at the tap, then polls until the bot confirms.
// If no tab could be opened, the panel's "Open Telegram" button carries the link.
async function linkTelegram(waitingTab) {
  await loadConfig();
  if (!config || !config.telegram.enabled) {
    closeWaitingTab(waitingTab);
    say(translate('alerts.telegram.unavailable'), 'bad');
    return;
  }
  state.linking = true;
  let response = null;
  try {
    // The device has to exist before a link token can be made for it.
    await putDevice();
    if (state.telegram) {
      state.linking = false;
      closeWaitingTab(waitingTab);
      return;
    }
    response = await api('POST', `/telegram/link?device=${encodeURIComponent(deviceId())}`);
  } catch (error) {
    state.linking = false;
    closeWaitingTab(waitingTab);
    if (!wanted()) {
      await api('DELETE', `/devices/${deviceId()}`).catch(() => {});
    }
    throw error;
  }
  state.linkUrl = null;
  if (response && response.url) {
    state.linkUrl = response.url;
  }
  linkStarted = Date.now();
  startLinkPoll();
  say(translate('alerts.telegram.pending'));
  if (!state.linkUrl) {
    closeWaitingTab(waitingTab);
    return;
  }
  if (waitingTab && !waitingTab.closed) {
    waitingTab.location.href = state.linkUrl;
    return;
  }
  // No waiting tab: try once more. A popup blocker may refuse this; the panel
  // shows an "Open Telegram" button with the same link either way.
  window.open(state.linkUrl, '_blank', 'noopener');
}

// Unlinks Telegram. The chat keeps its own settings on the server side.
async function unlinkTelegram() {
  stopLinkPoll();
  clearTimeout(syncTimer);
  await api('DELETE', `/telegram/link?device=${encodeURIComponent(deviceId())}`).catch(() => {});
  state.telegram = false;
  state.linking = false;
  state.linkUrl = null;
  save();
  await commit();
  say(translate('alerts.telegram.now-unlinked'));
}

// checkTelegram from a timer or an event, skipped while a button's action runs: that
// action sends the device itself, and the next check comes soon after.
function checkTelegramInBackground() {
  if (busy) {
    return;
  }
  checkTelegram();
}

// Asks the server whether the link went through, by sending the device again.
async function checkTelegram() {
  if (!state.linking && !state.telegram) {
    return;
  }
  const wasLinked = state.telegram;
  try {
    await trackedPutDevice();
  } catch {
    return;
  }
  if (state.telegram && !wasLinked) {
    state.linking = false;
    state.linkUrl = null;
    say(translate('alerts.telegram.now-linked'), 'good');
    toast(translate('alerts.telegram.now-linked'));
    syncBell();
  } else if (state.linking && Date.now() - linkStarted > LINK_WINDOW_MILLISECONDS) {
    stopLinkPoll();
    state.linking = false;
    state.linkUrl = null;
    say(translate('alerts.telegram.expired'), 'bad');
    if (!wanted()) {
      await commit();
    }
  }
  render();
}

// Checks for the link every few seconds, but only while the tab is visible.
function startLinkPoll() {
  stopLinkPoll();
  linkPoll = setInterval(() => {
    if (!document.hidden) {
      checkTelegramInBackground();
    }
  }, LINK_POLL_MILLISECONDS);
}

function stopLinkPoll() {
  clearInterval(linkPoll);
  linkPoll = null;
}

// Asks the server to send a test notification to every place that is on.
async function sendTest() {
  const askForTest = () => api('POST', `/devices/${deviceId()}?action=test`);
  let response = null;
  try {
    response = await askForTest();
  } catch (error) {
    // The server doesn't know this device (or its subscription died): sign up again, once.
    if (error.status === 404 || error.status === 410) {
      await putDevice();
      response = await askForTest();
    } else {
      throw error;
    }
  }
  let sent = {};
  if (response && response.sent) {
    sent = response.sent;
  }
  if (sent.push && sent.telegram) {
    say(translate('alerts.test.sent-both'), 'good');
  } else if (sent.push) {
    say(translate('alerts.test.sent-push'), 'good');
  } else if (sent.telegram) {
    say(translate('alerts.test.sent-telegram'), 'good');
  } else {
    say(translate('alerts.test.none'), 'bad');
  }
}

// Forgets this device everywhere: subscription, server record and local state.
async function turnOff() {
  stopLinkPoll();
  clearTimeout(syncTimer);
  if (pushSupported()) {
    await dropSubscription();
  }
  await api('DELETE', `/devices/${deviceId()}`).catch((error) => console.warn('device delete failed:', error));
  state.push = false;
  state.telegram = false;
  state.linking = false;
  state.linkUrl = null;
  save();
  say(translate('alerts.off.done'));
}

/* -- Rendering -- */

// One on/off row: a label, a hint and a switch button.
function switchRow(id, labelKey, hintKey, isOn) {
  return `<div class="al-row">
    <div class="al-text">
      <span class="al-label" id="al-${id}-l">${htmlText(labelKey)}</span>
      <span class="al-hint" id="al-${id}-h">${htmlText(hintKey)}</span>
    </div>
    <button type="button" class="al-switch" role="switch" id="al-${id}" data-switch="${id}" aria-checked="${isOn}" aria-labelledby="al-${id}-l" aria-describedby="al-${id}-h"><span class="al-track" aria-hidden="true"></span></button>
  </div>`;
}

// Every country in the loaded data, plus any already picked, by name in this language.
function countryOptions(selected) {
  const codes = new Set(selected.filter((code) => safeCountry(code)));
  const data = getData();
  let cons = [];
  if (data && data.cons) {
    cons = data.cons;
  }
  for (const con of cons) {
    if (safeCountry(con.country)) {
      codes.add(con.country);
    }
  }
  const locale = getLocale();
  return [...codes]
    .map((code) => ({ code, name: valueOr(countryName(code, locale), code.toUpperCase()) }))
    .sort((first, second) => first.name.localeCompare(second.name, intlLocale(locale)));
}

// One checkbox row of the country picker.
function regionOption(code, name, group, isChosen) {
  return `
      <label class="al-region" data-name="${escapeHtml(name.toLowerCase())}" data-code="${escapeHtml(code)}">
        <input type="checkbox" id="al-region-${group}-${escapeHtml(code)}" value="${escapeHtml(code)}" data-region="${group}"${textIf(isChosen, ' checked')}>
        <span class="al-flag" aria-hidden="true">${flag(code)}</span>
        <span>${escapeHtml(name)}</span>
      </label>`;
}

// The collapsible country picker for the digest or the new-cons alert.
function regionPicker(group, labelKey) {
  const selected = state.prefs[REGION_GROUPS[group]];
  const chosen = new Set(selected);
  let summary = translate('alerts.regions.everywhere');
  if (selected.length > 0) {
    summary = translate('alerts.regions.count', { count: selected.length });
  }
  const options = countryOptions(selected)
    .map(({ code, name }) => regionOption(code, name, group, chosen.has(code)))
    .join('');
  const clearDisabled = textIf(selected.length === 0, ' disabled');
  return `<details class="al-regions" id="al-reg-${group}" data-keep>
    <summary><span>${htmlText(labelKey)}</span><span class="al-reg-sum">${escapeHtml(summary)}</span></summary>
    <div class="al-reg-body">
      <input type="search" class="al-reg-search" id="al-reg-search-${group}" data-keep data-group="${group}" placeholder="${htmlText('alerts.regions.search')}" aria-label="${htmlText('alerts.regions.search')}" autocomplete="off">
      <div class="al-reg-actions">
        <span class="al-hint">${htmlText('alerts.regions.hint', { max: MAXIMUM_REGIONS })}</span>
        <button type="button" class="btn btn-quiet btn-small" id="al-act-clear-${group}" data-act="clear-regions" data-group="${group}"${clearDisabled}>${htmlText('alerts.regions.clear')}</button>
      </div>
      <div class="al-reg-list" id="al-reg-list-${group}" data-keep role="group" aria-label="${htmlText(labelKey)}">${options}</div>
      <p class="al-reg-empty hidden" id="al-reg-empty-${group}" role="status">${htmlText('alerts.regions.none')}</p>
    </div>
  </details>`;
}

// The "this device" section: the web push switch and why it may be unavailable.
function deviceSection() {
  const problem = pushProblem();
  const isOn = state.push;
  let hint = htmlText('alerts.device.hint');
  if (problem) {
    hint = htmlText(`alerts.problem.${problem}`);
  } else if (configFailed) {
    hint = htmlText('alerts.problem.failed');
  }
  const isBlocked = Boolean(problem) && !isOn;
  let disabled = '';
  if (isBlocked || busy) {
    disabled = ' disabled';
  }
  return `<section class="al-section" aria-labelledby="al-device-title">
    <h3 id="al-device-title">${htmlText('alerts.device.title')}</h3>
    <div class="al-row">
      <div class="al-text">
        <span class="al-label" id="al-push-l">${htmlText('alerts.device.label')}</span>
        <span class="al-hint" id="al-push-h">${hint}</span>
      </div>
      <button type="button" class="al-switch" role="switch" id="al-push" data-switch="push" aria-checked="${isOn}" aria-labelledby="al-push-l" aria-describedby="al-push-h"${disabled}><span class="al-track" aria-hidden="true"></span></button>
    </div>
  </section>`;
}

// The "what to send" section: the five switches and their country pickers.
function prefsSection() {
  const prefs = state.prefs;
  const followCount = getFollows().length;
  let digestRegions = '';
  if (prefs.digest) {
    digestRegions = regionPicker('digest', 'alerts.pref.digest-regions');
  }
  let newRegions = '';
  if (prefs.newCons) {
    newRegions = regionPicker('new', 'alerts.pref.new-regions');
  }
  return `<section class="al-section" aria-labelledby="al-send-title">
    <h3 id="al-send-title">${htmlText('alerts.send.title')}</h3>
    ${switchRow('digest', 'alerts.pref.digest', 'alerts.pref.digest-hint', prefs.digest)}
    ${digestRegions}
    ${switchRow('digestBilingual', 'alerts.pref.bilingual', 'alerts.pref.bilingual-hint', prefs.digestBilingual)}
    ${switchRow('changes', 'alerts.pref.changes', 'alerts.pref.changes-hint', prefs.changes)}
    ${switchRow('reminders', 'alerts.pref.reminders', 'alerts.pref.reminders-hint', prefs.reminders)}
    <p class="al-note">${htmlText('alerts.follows.count', { count: followCount })} ${htmlText('alerts.follows.how')}</p>
    ${switchRow('newCons', 'alerts.pref.new', 'alerts.pref.new-hint', prefs.newCons)}
    ${newRegions}
  </section>`;
}

// The main block of the Telegram section, which depends on how far linking has got.
function telegramMainBlock(telegramConfig) {
  const disabledAttribute = textIf(busy, ' disabled');
  if (configFailed && !config) {
    return `<p class="al-hint">${htmlText('alerts.problem.failed')}</p>`;
  }
  if (config && !telegramConfig.enabled) {
    return `<p class="al-hint">${htmlText('alerts.telegram.unavailable')}</p>`;
  }
  if (state.telegram) {
    return `<div class="al-row">
      <div class="al-text"><span class="al-label"><span class="al-ok" aria-hidden="true">${icon('check')}</span>${htmlText('alerts.telegram.linked')}</span>
      <span class="al-hint">${htmlText('alerts.telegram.linked-hint')}</span></div>
      <button type="button" class="btn btn-small" id="al-act-unlink" data-act="unlink"${disabledAttribute}>${htmlText('alerts.telegram.unlink')}</button>
    </div>`;
  }
  if (state.linking) {
    let openLink = '';
    if (state.linkUrl) {
      openLink = `<a class="btn btn-primary btn-small" href="${escapeHtml(state.linkUrl)}" target="_blank" rel="noopener"><span data-icon="telegram"></span>${htmlText('alerts.telegram.open')}</a>`;
    }
    return `<p class="al-hint">${htmlText('alerts.telegram.pending')}</p>
      <div class="al-actions">
        ${openLink}
        <button type="button" class="btn btn-small" id="al-act-check" data-act="check"${disabledAttribute}>${htmlText('alerts.telegram.check')}</button>
      </div>`;
  }
  return `<p class="al-hint">${htmlText('alerts.telegram.intro')}</p>
      <div class="al-actions"><button type="button" class="btn btn-primary btn-small" id="al-act-link" data-act="link"${disabledAttribute}><span data-icon="telegram"></span>${htmlText('alerts.telegram.link')}</button></div>`;
}

// The Telegram section: the main block plus links to the bot and the channel.
function telegramSection() {
  let telegramConfig = null;
  if (config) {
    telegramConfig = config.telegram;
  }
  const links = [];
  if (telegramConfig && telegramConfig.enabled && telegramConfig.username) {
    links.push(`<a class="btn btn-quiet btn-small" href="https://t.me/${encodeURIComponent(telegramConfig.username)}" target="_blank" rel="noopener"><span data-icon="send"></span>${htmlText('alerts.telegram.bot')}</a>`);
  }
  if (config && config.channel) {
    links.push(`<a class="btn btn-quiet btn-small" href="${escapeHtml(config.channel)}" target="_blank" rel="noopener"><span data-icon="external-link"></span>${htmlText('alerts.telegram.channel')}</a>`);
  }
  let linksBlock = '';
  if (links.length > 0) {
    linksBlock = `<div class="al-actions">${links.join('')}</div>`;
  }
  return `<section class="al-section" aria-labelledby="al-tg-title">
    <h3 id="al-tg-title">${htmlText('alerts.telegram.title')}</h3>
    ${telegramMainBlock(telegramConfig)}
    ${linksBlock}
  </section>`;
}

// The bottom section: send a test, turn everything off, and the privacy link.
function footSection() {
  const isActive = state.push === true || state.telegram === true;
  const busyDisabled = textIf(busy, ' disabled');
  const testDisabled = textIf(!isActive, ' disabled');
  const offDisabled = textIf(!isActive && !state.linking, ' disabled');
  return `<section class="al-section" aria-labelledby="al-more-title">
    <h3 id="al-more-title" class="visually-hidden">${htmlText('alerts.more.title')}</h3>
    <div class="al-actions">
      <button type="button" class="btn btn-small" id="al-act-test" data-act="test"${testDisabled}${busyDisabled}><span data-icon="send"></span>${htmlText('alerts.test.button')}</button>
      <button type="button" class="btn btn-danger btn-small" id="al-act-off" data-act="off"${offDisabled}${busyDisabled}><span data-icon="trash"></span>${htmlText('alerts.off.button')}</button>
    </div>
    <p class="al-hint">${htmlText('alerts.off.hint')}</p>
    <p class="al-hint"><a class="text-link" href="/privacy">${htmlText('alerts.privacy-link')}</a></p>
  </section>`;
}

// What to put back after a redraw: which pickers were open, what was typed in their
// searches, how far their lists were scrolled, and which control had focus.
function snapshot() {
  const kept = {};
  body.querySelectorAll('[data-keep][id]').forEach((element) => {
    kept[element.id] = { open: element.open, value: element.value, scroll: element.scrollTop };
  });
  const active = document.activeElement;
  let focusId = null;
  if (active && body.contains(active)) {
    focusId = active.id;
  }
  return { kept, focusId };
}

// Puts back what snapshot() saved, after the panel was redrawn.
function restore(savedView) {
  for (const [id, saved] of Object.entries(savedView.kept)) {
    const element = body.querySelector(`#${CSS.escape(id)}`);
    if (!element) {
      continue;
    }
    if (element.tagName === 'DETAILS') {
      element.open = saved.open;
    } else if (element.tagName === 'INPUT') {
      element.value = saved.value;
      if (saved.value) {
        filterRegions(element.dataset.group, saved.value);
      }
    } else {
      element.scrollTop = saved.scroll;
    }
  }
  if (savedView.focusId) {
    const focused = body.querySelector(`#${CSS.escape(savedView.focusId)}`);
    if (focused) {
      focused.focus({ preventScroll: true });
    }
  }
}

// Redraws the whole panel from the current state, keeping open pickers and focus.
function render() {
  if (!body) {
    return;
  }
  const savedView = snapshot();
  let tone = '';
  let statusText = '';
  if (statusMessage) {
    tone = statusMessage.tone;
    statusText = escapeHtml(statusMessage.text);
  }
  body.innerHTML = `
    <p id="alertsStatus" class="al-status" tabindex="-1" role="status" aria-live="polite" data-tone="${tone}">${statusText}</p>
    ${deviceSection()}
    ${prefsSection()}
    ${telegramSection()}
    ${footSection()}`;
  hydrateIcons(body);
  restore(savedView);
}

// The header bell: bell when something is on, bell-off when nothing is.
function syncBell() {
  const button = document.getElementById('alertsBtn');
  if (!button) {
    return;
  }
  const isOn = state.push === true || state.telegram === true;
  let iconName = 'bell-off';
  let labelKey = 'alerts.button';
  if (isOn) {
    iconName = 'bell';
    labelKey = 'alerts.button-on';
  }
  button.innerHTML = icon(iconName);
  button.classList.toggle('on', isOn);
  button.setAttribute('aria-label', translate(labelKey));
}

// Hides the countries that do not match the typed text (by name or exact code).
function filterRegions(group, query) {
  const searchText = query.trim().toLowerCase();
  let shownCount = 0;
  body.querySelectorAll(`#al-reg-list-${group} .al-region`).forEach((label) => {
    const isMatch = !searchText || label.dataset.name.includes(searchText) || label.dataset.code === searchText;
    label.hidden = !isMatch;
    if (isMatch) {
      shownCount += 1;
    }
  });
  const emptyNote = body.querySelector(`#al-reg-empty-${group}`);
  if (emptyNote) {
    emptyNote.classList.toggle('hidden', shownCount > 0);
  }
}

/* -- Events -- */

// A switch was clicked: push runs the permission flow, the others just flip a choice.
function onSwitch(id) {
  if (busy) {
    return;
  }
  if (id === 'push') {
    if (state.push) {
      run(disablePush);
    } else {
      run(enablePush);
    }
    return;
  }
  if (!PREF_SWITCHES.includes(id)) {
    return;
  }
  state.prefs[id] = !state.prefs[id];
  save();
  render();
  scheduleSync();
}

// A country checkbox changed: store the whole checked list, up to the limit.
function onRegionChange(input) {
  const key = REGION_GROUPS[input.dataset.region];
  const checkedBoxes = [...body.querySelectorAll(`input[data-region="${input.dataset.region}"]:checked`)];
  const checked = checkedBoxes.map((checkbox) => checkbox.value);
  if (checked.length > MAXIMUM_REGIONS) {
    input.checked = false;
    say(translate('alerts.regions.hint', { max: MAXIMUM_REGIONS }), 'bad');
    return;
  }
  state.prefs[key] = checked;
  save();
  render();
  scheduleSync();
}

// One click handler for the whole panel (switches and action buttons).
function onClick(event) {
  const toggle = event.target.closest('[data-switch]');
  if (toggle) {
    onSwitch(toggle.dataset.switch);
    return;
  }
  const actionButton = event.target.closest('[data-act]');
  if (!actionButton || actionButton.disabled) {
    return;
  }
  switch (actionButton.dataset.act) {
    case 'link': {
      if (busy) {
        break;
      }
      // Opened here, inside the tap itself, so the browser allows it.
      const waitingTab = openWaitingTab();
      run(() => linkTelegram(waitingTab));
      break;
    }
    case 'unlink': run(unlinkTelegram); break;
    case 'check': run(checkTelegram); break;
    case 'test': run(sendTest); break;
    case 'off': run(turnOff); break;
    case 'clear-regions':
      state.prefs[REGION_GROUPS[actionButton.dataset.group]] = [];
      save();
      render();
      scheduleSync();
      break;
    default: break;
  }
}

// Wires the panel and the header bell. Called once when the page starts.
export function initAlerts() {
  body = document.getElementById('alertsBody');
  const bellButton = document.getElementById('alertsBtn');
  if (!body) {
    return;
  }

  body.addEventListener('click', onClick);
  body.addEventListener('change', (event) => {
    if (event.target.matches('input[data-region]')) {
      onRegionChange(event.target);
    }
  });
  body.addEventListener('input', (event) => {
    if (event.target.matches('.al-reg-search')) {
      filterRegions(event.target.dataset.group, event.target.value);
    }
  });

  if (bellButton) {
    bellButton.addEventListener('click', async () => {
      render();
      openModal('alertsModal');
      if (!config) {
        await loadConfig();
        render();
      }
      // Back from Telegram in another tab: this is where the page learns it is linked.
      checkTelegramInBackground();
    });
  }

  // Follows change while a device is on: the server's copy follows (debounced).
  document.addEventListener('furst:follows', () => {
    render();
    scheduleSync();
  });
  document.addEventListener('furst:data', () => render());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (state.linking || state.telegram)) {
      checkTelegramInBackground();
    }
  });
  onChange(() => {
    syncBell();
    render();
    scheduleSync();
  });

  // Pending links don't survive a reload: the token's page is gone.
  state.linking = false;
  syncBell();
  render();
  resync();
}
