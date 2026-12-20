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
// the page learns that Telegram got linked (its answer carries telegram: bool), because
// there is no GET. prefs.follows is always the live list from follows.js, so the server
// never holds a stale copy.

import { t, onChange, getLocale } from '../assets/i18n/i18n.js';
import { openModal, toast, escapeHtml } from './ui.js';
import { icon, hydrateIcons, flag } from './icons.js';
import { countryName } from './format.js';
import { getFollows } from './follows.js';
import { getData } from './data.js';

const API = '/api';
const DEVICE_KEY = 'gftv-furst.device';
const ALERTS_KEY = 'gftv-furst.alerts';
const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_REGIONS = 60;
const SYNC_DELAY = 800;
const LINK_POLL_MS = 4000;
const LINK_WINDOW_MS = 10 * 60 * 1000; // the server's one-time token lives 10 minutes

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
let state = loadState();
let message = null; // { text, tone: '' | 'bad' | 'good' } shown in the status line
let busy = false;
let syncTimer = null;
let linkPoll = null;
let linkStarted = 0;

/* -- Storage -- */

function deviceId() {
  let id = null;
  try {
    id = localStorage.getItem(DEVICE_KEY);
    if (!id || !DEVICE_ID.test(id)) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
  } catch { /* storage blocked: an id for this page load only */ }
  return id || (deviceId.fallback ||= crypto.randomUUID());
}

function cleanRegions(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((c) => typeof c === 'string' && /^[a-z]{2}$/.test(c)))].slice(0, MAX_REGIONS);
}

function loadState() {
  const fresh = { push: false, telegram: false, linking: false, linkUrl: null, prefs: { ...DEFAULT_PREFS } };
  try {
    const saved = JSON.parse(localStorage.getItem(ALERTS_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return fresh;
    const p = saved.prefs && typeof saved.prefs === 'object' ? saved.prefs : {};
    const prefs = { ...DEFAULT_PREFS };
    for (const key of PREF_SWITCHES) if (typeof p[key] === 'boolean') prefs[key] = p[key];
    prefs.digestRegions = cleanRegions(p.digestRegions);
    prefs.newRegions = cleanRegions(p.newRegions);
    return { ...fresh, push: saved.push === true, telegram: saved.telegram === true, prefs };
  } catch {
    return fresh;
  }
}

function save() {
  try {
    localStorage.setItem(ALERTS_KEY, JSON.stringify({ push: state.push, telegram: state.telegram, prefs: state.prefs }));
  } catch { /* not remembered */ }
}

/* -- Server -- */

// JSON in, JSON out; 204 gives null. Errors carry the HTTP status.
async function api(method, path, payload) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: payload === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  let data = null;
  if (res.status !== 204) {
    try { data = await res.json(); } catch { /* no body */ }
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `the server replied ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function loadConfig() {
  if (config) return config;
  try {
    const data = await api('GET', '/config');
    config = {
      push: { enabled: Boolean(data?.push?.enabled), publicKey: data?.push?.publicKey || null },
      telegram: { enabled: Boolean(data?.telegram?.enabled), username: data?.telegram?.username || null },
      channel: data?.channel || null,
    };
    configFailed = false;
  } catch {
    configFailed = true;
  }
  return config;
}

const serverPrefs = () => ({ ...state.prefs, follows: getFollows() });

/* -- Web push -- */

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function isIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// The reason this device can't use push, as an i18n suffix, or null.
function pushProblem() {
  if (!pushSupported()) return isIos() && !isStandalone() ? 'ios-install' : 'unsupported';
  if (config && !config.push.enabled) return 'not-configured';
  if (Notification.permission === 'denied') return 'denied';
  return null;
}

// navigator.serviceWorker.ready never settles if registration failed, so it gets a limit.
function readyRegistration() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('service worker not ready')), 10000)),
  ]);
}

function urlBase64ToUint8Array(value) {
  const padded = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

// This browser's subscription, made if there is none. A subscription made with another
// key (the server's key changed) can't be reused, so it is dropped and made again.
async function ensureSubscription() {
  const reg = await readyRegistration();
  const existing = await reg.pushManager.getSubscription();
  const key = config?.push.publicKey;
  if (existing) {
    const current = existing.options?.applicationServerKey;
    const same = !key || !current || btoa(String.fromCharCode(...new Uint8Array(current)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === key.replace(/=+$/, '');
    if (same) return existing;
    await existing.unsubscribe();
  }
  if (!key) throw new Error('no push key');
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
}

async function dropSubscription() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
  } catch (err) {
    console.warn('unsubscribe failed:', err);
  }
}

/* -- Sync -- */

const wanted = () => state.push || state.telegram || state.linking;

// Sends the device to the server: the subscription (null when push is off, as Telegram
// alone needs a device record too), the choices, the language. The answer says whether
// Telegram is linked.
async function putDevice() {
  const subscription = state.push ? (await ensureSubscription()).toJSON() : null;
  const res = await api('PUT', `/devices/${deviceId()}`, { subscription, prefs: serverPrefs(), locale: getLocale() });
  const linked = Boolean(res?.telegram);
  if (linked !== state.telegram) {
    state.telegram = linked;
    if (linked) stopLinkPoll();
    save();
  }
  return res;
}

// What every change calls: PUT while anything is on, forget the device when nothing is.
async function commit() {
  if (wanted()) return putDevice();
  return api('DELETE', `/devices/${deviceId()}`).catch(() => {});
}

function scheduleSync() {
  if (!wanted()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try {
      await putDevice();
      render();
    } catch (err) {
      console.warn('alerts sync failed:', err);
    }
  }, SYNC_DELAY);
}

// On load: refresh the server's copy and the subscription. A permission revoked in the
// browser's settings turns push off here too.
async function resync() {
  if (!state.push && !state.telegram) return;
  await loadConfig();
  if (state.push && (!pushSupported() || Notification.permission !== 'granted')) {
    state.push = false;
    save();
  }
  try {
    await commit();
  } catch (err) {
    console.warn('alerts resync failed:', err);
  }
  syncBell();
  render();
}

/* -- Actions -- */

function say(text, tone = '') {
  message = text ? { text, tone } : null;
  const el = body?.querySelector('#alertsStatus');
  if (el) {
    el.textContent = text || '';
    el.dataset.tone = tone;
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  render();
  try {
    await action();
  } catch (err) {
    console.warn('alerts action failed:', err);
    say(t(err?.status === 429 ? 'alerts.problem.rate' : 'alerts.problem.failed'), 'bad');
  } finally {
    busy = false;
    syncBell();
    render();
  }
}

async function enablePush() {
  await loadConfig();
  const problem = pushProblem();
  if (problem) return say(t(`alerts.problem.${problem}`), 'bad');
  if (!config) return say(t('alerts.problem.failed'), 'bad');
  // Asked from the click that got us here, so browsers allow the prompt.
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (permission !== 'granted') {
    return say(t(permission === 'denied' ? 'alerts.problem.denied' : 'alerts.problem.dismissed'), 'bad');
  }
  state.push = true;
  save();
  try {
    await putDevice();
  } catch (err) {
    state.push = false;
    save();
    throw err;
  }
  say(t('alerts.device.now-on'), 'good');
}

async function disablePush() {
  await dropSubscription();
  state.push = false;
  save();
  await commit();
  say(t('alerts.device.now-off'));
}

async function linkTelegram() {
  await loadConfig();
  if (!config?.telegram.enabled) return say(t('alerts.telegram.unavailable'), 'bad');
  state.linking = true;
  let res;
  try {
    // The device has to exist before a link token can be made for it.
    await putDevice();
    if (state.telegram) { state.linking = false; return; }
    res = await api('POST', `/telegram/link?device=${encodeURIComponent(deviceId())}`);
  } catch (err) {
    state.linking = false;
    throw err;
  }
  state.linkUrl = res?.url || null;
  linkStarted = Date.now();
  startLinkPoll();
  say(t('alerts.telegram.pending'));
  // After awaits a popup blocker may refuse this; the panel also shows the link.
  if (state.linkUrl) window.open(state.linkUrl, '_blank', 'noopener');
}

async function unlinkTelegram() {
  stopLinkPoll();
  await api('DELETE', `/telegram/link?device=${encodeURIComponent(deviceId())}`).catch(() => {});
  state.telegram = false;
  state.linking = false;
  state.linkUrl = null;
  save();
  await commit();
  say(t('alerts.telegram.now-unlinked'));
}

// Asks the server whether the link went through, by sending the device again.
async function checkTelegram() {
  if (!state.linking && !state.telegram) return;
  const was = state.telegram;
  try {
    await putDevice();
  } catch { return; }
  if (state.telegram && !was) {
    state.linking = false;
    state.linkUrl = null;
    say(t('alerts.telegram.now-linked'), 'good');
    toast(t('alerts.telegram.now-linked'));
    syncBell();
  } else if (state.linking && Date.now() - linkStarted > LINK_WINDOW_MS) {
    stopLinkPoll();
    state.linking = false;
    state.linkUrl = null;
    say(t('alerts.telegram.expired'), 'bad');
    if (!wanted()) await commit();
  }
  render();
}

function startLinkPoll() {
  stopLinkPoll();
  linkPoll = setInterval(() => { if (!document.hidden) checkTelegram(); }, LINK_POLL_MS);
}
function stopLinkPoll() {
  clearInterval(linkPoll);
  linkPoll = null;
}

async function sendTest() {
  const ask = () => api('POST', `/devices/${deviceId()}?action=test`);
  let res;
  try {
    res = await ask();
  } catch (err) {
    // The server doesn't know this device (or its subscription died): sign up again, once.
    if (err.status === 404 || err.status === 410) {
      await putDevice();
      res = await ask();
    } else throw err;
  }
  const sent = res?.sent || {};
  if (sent.push && sent.telegram) say(t('alerts.test.sent-both'), 'good');
  else if (sent.push) say(t('alerts.test.sent-push'), 'good');
  else if (sent.telegram) say(t('alerts.test.sent-telegram'), 'good');
  else say(t('alerts.test.none'), 'bad');
}

async function turnOff() {
  stopLinkPoll();
  clearTimeout(syncTimer);
  if (pushSupported()) await dropSubscription();
  await api('DELETE', `/devices/${deviceId()}`).catch((err) => console.warn('device delete failed:', err));
  state.push = false;
  state.telegram = false;
  state.linking = false;
  state.linkUrl = null;
  save();
  say(t('alerts.off.done'));
}

/* -- Rendering -- */

const h = (key, params) => escapeHtml(t(key, params));

function switchRow(id, labelKey, hintKey, on, { disabled = false } = {}) {
  return `<div class="al-row">
    <div class="al-text">
      <span class="al-label" id="al-${id}-l">${h(labelKey)}</span>
      <span class="al-hint" id="al-${id}-h">${h(hintKey)}</span>
    </div>
    <button type="button" class="al-switch" role="switch" id="al-${id}" data-switch="${id}" aria-checked="${on}" aria-labelledby="al-${id}-l" aria-describedby="al-${id}-h"${disabled ? ' disabled' : ''}><span class="al-track" aria-hidden="true"></span></button>
  </div>`;
}

// Every country in the loaded data, plus any already picked, by name in this language.
function countryOptions(selected) {
  const codes = new Set(selected);
  const cons = getData()?.cons || [];
  for (const con of cons) if (con.country) codes.add(con.country);
  const locale = getLocale();
  return [...codes]
    .map((code) => ({ code, name: countryName(code, locale) || code.toUpperCase() }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

function regionPicker(group, labelKey) {
  const selected = state.prefs[REGION_GROUPS[group]];
  const chosen = new Set(selected);
  const summary = selected.length ? t('alerts.regions.count', { count: selected.length }) : t('alerts.regions.everywhere');
  const options = countryOptions(selected).map(({ code, name }) => `
      <label class="al-region" data-name="${escapeHtml(name.toLowerCase())}" data-code="${code}">
        <input type="checkbox" value="${code}" data-region="${group}"${chosen.has(code) ? ' checked' : ''}>
        <span class="al-flag" aria-hidden="true">${flag(code)}</span>
        <span>${escapeHtml(name)}</span>
      </label>`).join('');
  return `<details class="al-regions" id="al-reg-${group}" data-keep>
    <summary><span>${h(labelKey)}</span><span class="al-reg-sum">${escapeHtml(summary)}</span></summary>
    <div class="al-reg-body">
      <input type="search" class="al-reg-search" id="al-reg-search-${group}" data-keep data-group="${group}" placeholder="${h('alerts.regions.search')}" aria-label="${h('alerts.regions.search')}" autocomplete="off">
      <div class="al-reg-actions">
        <span class="al-hint">${h('alerts.regions.hint', { max: MAX_REGIONS })}</span>
        <button type="button" class="btn btn-quiet btn-small" id="al-act-clear-${group}" data-act="clear-regions" data-group="${group}"${selected.length ? '' : ' disabled'}>${h('alerts.regions.clear')}</button>
      </div>
      <div class="al-reg-list" id="al-reg-list-${group}" data-keep role="group" aria-label="${h(labelKey)}">${options}</div>
      <p class="al-reg-empty hidden" id="al-reg-empty-${group}" role="status">${h('alerts.regions.none')}</p>
    </div>
  </details>`;
}

function deviceSection() {
  const problem = pushProblem();
  const on = state.push;
  let hint = h('alerts.device.hint');
  if (problem) hint = h(`alerts.problem.${problem}`);
  else if (configFailed) hint = h('alerts.problem.failed');
  const blocked = Boolean(problem) && !on;
  return `<section class="al-section" aria-labelledby="al-device-title">
    <h3 id="al-device-title">${h('alerts.device.title')}</h3>
    <div class="al-row">
      <div class="al-text">
        <span class="al-label" id="al-push-l">${h('alerts.device.label')}</span>
        <span class="al-hint" id="al-push-h">${hint}</span>
      </div>
      <button type="button" class="al-switch" role="switch" id="al-push" data-switch="push" aria-checked="${on}" aria-labelledby="al-push-l" aria-describedby="al-push-h"${blocked || busy ? ' disabled' : ''}><span class="al-track" aria-hidden="true"></span></button>
    </div>
  </section>`;
}

function prefsSection() {
  const p = state.prefs;
  const count = getFollows().length;
  return `<section class="al-section" aria-labelledby="al-send-title">
    <h3 id="al-send-title">${h('alerts.send.title')}</h3>
    ${switchRow('digest', 'alerts.pref.digest', 'alerts.pref.digest-hint', p.digest)}
    ${p.digest ? regionPicker('digest', 'alerts.pref.digest-regions') : ''}
    ${switchRow('digestBilingual', 'alerts.pref.bilingual', 'alerts.pref.bilingual-hint', p.digestBilingual)}
    ${switchRow('changes', 'alerts.pref.changes', 'alerts.pref.changes-hint', p.changes)}
    ${switchRow('reminders', 'alerts.pref.reminders', 'alerts.pref.reminders-hint', p.reminders)}
    <p class="al-note">${h('alerts.follows.count', { count })} ${h('alerts.follows.how')}</p>
    ${switchRow('newCons', 'alerts.pref.new', 'alerts.pref.new-hint', p.newCons)}
    ${p.newCons ? regionPicker('new', 'alerts.pref.new-regions') : ''}
  </section>`;
}

function telegramSection() {
  const tg = config?.telegram;
  const disabledAttr = busy ? ' disabled' : '';
  let main;
  if (configFailed && !config) main = `<p class="al-hint">${h('alerts.problem.failed')}</p>`;
  else if (config && !tg.enabled) main = `<p class="al-hint">${h('alerts.telegram.unavailable')}</p>`;
  else if (state.telegram) {
    main = `<div class="al-row">
      <div class="al-text"><span class="al-label"><span class="al-ok" aria-hidden="true">${icon('check')}</span>${h('alerts.telegram.linked')}</span>
      <span class="al-hint">${h('alerts.telegram.linked-hint')}</span></div>
      <button type="button" class="btn btn-small" id="al-act-unlink" data-act="unlink"${disabledAttr}>${h('alerts.telegram.unlink')}</button>
    </div>`;
  } else if (state.linking) {
    main = `<p class="al-hint">${h('alerts.telegram.pending')}</p>
      <div class="al-actions">
        ${state.linkUrl ? `<a class="btn btn-primary btn-small" href="${escapeHtml(state.linkUrl)}" target="_blank" rel="noopener"><span data-icon="telegram"></span>${h('alerts.telegram.open')}</a>` : ''}
        <button type="button" class="btn btn-small" id="al-act-check" data-act="check"${disabledAttr}>${h('alerts.telegram.check')}</button>
      </div>`;
  } else {
    main = `<p class="al-hint">${h('alerts.telegram.intro')}</p>
      <div class="al-actions"><button type="button" class="btn btn-primary btn-small" id="al-act-link" data-act="link"${disabledAttr}><span data-icon="telegram"></span>${h('alerts.telegram.link')}</button></div>`;
  }
  const links = [];
  if (tg?.enabled && tg.username) {
    links.push(`<a class="btn btn-quiet btn-small" href="https://t.me/${encodeURIComponent(tg.username)}" target="_blank" rel="noopener"><span data-icon="send"></span>${h('alerts.telegram.bot')}</a>`);
  }
  if (config?.channel) {
    links.push(`<a class="btn btn-quiet btn-small" href="${escapeHtml(config.channel)}" target="_blank" rel="noopener"><span data-icon="external-link"></span>${h('alerts.telegram.channel')}</a>`);
  }
  return `<section class="al-section" aria-labelledby="al-tg-title">
    <h3 id="al-tg-title">${h('alerts.telegram.title')}</h3>
    ${main}
    ${links.length ? `<div class="al-actions">${links.join('')}</div>` : ''}
  </section>`;
}

function footSection() {
  const active = state.push || state.telegram;
  const off = busy ? ' disabled' : '';
  return `<section class="al-section" aria-labelledby="al-more-title">
    <h3 id="al-more-title" class="visually-hidden">${h('alerts.more.title')}</h3>
    <div class="al-actions">
      <button type="button" class="btn btn-small" id="al-act-test" data-act="test"${active ? '' : ' disabled'}${off}><span data-icon="send"></span>${h('alerts.test.button')}</button>
      <button type="button" class="btn btn-danger btn-small" id="al-act-off" data-act="off"${active || state.linking ? '' : ' disabled'}${off}><span data-icon="trash"></span>${h('alerts.off.button')}</button>
    </div>
    <p class="al-hint">${h('alerts.off.hint')}</p>
    <p class="al-hint"><a class="text-link" href="/privacy">${h('alerts.privacy-link')}</a></p>
  </section>`;
}

// What to put back after a redraw: which pickers were open, what was typed in their
// searches, how far their lists were scrolled, and which control had focus.
function snapshot() {
  const keep = {};
  body.querySelectorAll('[data-keep][id]').forEach((el) => {
    keep[el.id] = { open: el.open, value: el.value, scroll: el.scrollTop };
  });
  const active = document.activeElement;
  return { keep, focus: active && body.contains(active) ? active.id : null };
}

function restore(snap) {
  for (const [id, saved] of Object.entries(snap.keep)) {
    const el = body.querySelector(`#${CSS.escape(id)}`);
    if (!el) continue;
    if (el.tagName === 'DETAILS') el.open = saved.open;
    else if (el.tagName === 'INPUT') {
      el.value = saved.value;
      if (saved.value) filterRegions(el.dataset.group, saved.value);
    } else el.scrollTop = saved.scroll;
  }
  if (snap.focus) body.querySelector(`#${CSS.escape(snap.focus)}`)?.focus({ preventScroll: true });
}

function render() {
  if (!body) return;
  const snap = snapshot();
  body.innerHTML = `
    <p id="alertsStatus" class="al-status" role="status" aria-live="polite" data-tone="${message?.tone || ''}">${message ? escapeHtml(message.text) : ''}</p>
    ${deviceSection()}
    ${prefsSection()}
    ${telegramSection()}
    ${footSection()}`;
  hydrateIcons(body);
  restore(snap);
}

// The header bell: bell when something is on, bell-off when nothing is.
function syncBell() {
  const button = document.getElementById('alertsBtn');
  if (!button) return;
  const on = state.push || state.telegram;
  button.innerHTML = icon(on ? 'bell' : 'bell-off');
  button.classList.toggle('on', on);
  button.setAttribute('aria-label', t(on ? 'alerts.button-on' : 'alerts.button'));
}

function filterRegions(group, query) {
  const q = query.trim().toLowerCase();
  let shown = 0;
  body.querySelectorAll(`#al-reg-list-${group} .al-region`).forEach((label) => {
    const match = !q || label.dataset.name.includes(q) || label.dataset.code === q;
    label.hidden = !match;
    if (match) shown++;
  });
  body.querySelector(`#al-reg-empty-${group}`)?.classList.toggle('hidden', shown > 0);
}

/* -- Events -- */

function onSwitch(id) {
  if (busy) return;
  if (id === 'push') {
    run(state.push ? disablePush : enablePush);
    return;
  }
  if (!PREF_SWITCHES.includes(id)) return;
  state.prefs[id] = !state.prefs[id];
  save();
  render();
  scheduleSync();
}

function onRegionChange(input) {
  const key = REGION_GROUPS[input.dataset.region];
  const checked = [...body.querySelectorAll(`input[data-region="${input.dataset.region}"]:checked`)].map((i) => i.value);
  if (checked.length > MAX_REGIONS) {
    input.checked = false;
    say(t('alerts.regions.hint', { max: MAX_REGIONS }), 'bad');
    return;
  }
  state.prefs[key] = checked;
  save();
  render();
  scheduleSync();
}

function onClick(event) {
  const toggle = event.target.closest('[data-switch]');
  if (toggle) return onSwitch(toggle.dataset.switch);
  const act = event.target.closest('[data-act]');
  if (!act || act.disabled) return;
  switch (act.dataset.act) {
    case 'link': run(linkTelegram); break;
    case 'unlink': run(unlinkTelegram); break;
    case 'check': run(checkTelegram); break;
    case 'test': run(sendTest); break;
    case 'off': run(turnOff); break;
    case 'clear-regions':
      state.prefs[REGION_GROUPS[act.dataset.group]] = [];
      save();
      render();
      scheduleSync();
      break;
    default: break;
  }
}

export function initAlerts() {
  body = document.getElementById('alertsBody');
  const button = document.getElementById('alertsBtn');
  if (!body) return;

  body.addEventListener('click', onClick);
  body.addEventListener('change', (event) => {
    if (event.target.matches('input[data-region]')) onRegionChange(event.target);
  });
  body.addEventListener('input', (event) => {
    if (event.target.matches('.al-reg-search')) filterRegions(event.target.dataset.group, event.target.value);
  });

  button?.addEventListener('click', async () => {
    render();
    openModal('alertsModal');
    if (!config) {
      await loadConfig();
      render();
    }
    // Back from Telegram in another tab: this is where the page learns it is linked.
    checkTelegram();
  });

  // Follows change while a device is on: the server's copy follows (debounced).
  document.addEventListener('furst:follows', () => { render(); scheduleSync(); });
  document.addEventListener('furst:data', () => render());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (state.linking || state.telegram)) checkTelegram();
  });
  onChange(() => { syncBell(); render(); scheduleSync(); });

  // Pending links don't survive a reload: the token's page is gone.
  state.linking = false;
  syncBell();
  render();
  resync();
}
