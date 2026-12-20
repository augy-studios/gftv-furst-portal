// Checks what the page (or the bot) sends before it is stored. Anything that
// fails throws a ValidationError, which the route turns into a 400. The
// subscription checks come from sg-psi's api/_push/validate.js.

export class ValidationError extends Error {}

function fail(message) {
  throw new ValidationError(message);
}

export const LOCALES = ['en', 'zh', 'ms', 'ta', 'tl', 'id'];
export const MAX_FOLLOWS = 200;
export const MAX_REGIONS = 60;
const MAX_ENDPOINT_LENGTH = 2048;

export const DEFAULT_PREFS = Object.freeze({
  digest: true,
  digestRegions: [],
  follows: [],
  changes: true,
  reminders: true,
  newCons: false,
  newRegions: [],
  digestBilingual: true,
});

// device id: 8 to 64 letters, digits or dashes
const DEVICE_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
// con id: four-digit year, a dash, 10 characters, and an optional short suffix
const CON_ID_PATTERN = /^[0-9]{4}-[a-z0-9]{10}(-[a-z0-9]{1,8})?$/;
// country code: two lowercase letters
const COUNTRY_PATTERN = /^[a-z]{2}$/;

// The server POSTs to whatever endpoint a subscription names, so only the
// browsers' own push services are accepted. Otherwise anyone could point it at
// an arbitrary URL.
const PUSH_HOSTS = [
  'fcm.googleapis.com', // Chrome, Edge on Android, Samsung Internet, Opera
  '.push.services.mozilla.com', // Firefox
  'web.push.apple.com', // Safari, and iOS home screen apps
  '.notify.windows.com', // Edge on Windows
];
// base64url text (push keys), with optional '=' padding
const BASE64_URL_PATTERN = /^[A-Za-z0-9_-]+=*$/;

// True when the text looks like a browser generated device id.
export function isDeviceId(id) {
  return typeof id === 'string' && DEVICE_ID_PATTERN.test(id);
}

// True when the text looks like a con id.
export function isConId(id) {
  return typeof id === 'string' && CON_ID_PATTERN.test(id);
}

// Returns the locale if it is a supported one, otherwise English.
export function parseLocale(value) {
  if (typeof value === 'string' && LOCALES.includes(value)) {
    return value;
  }
  return 'en';
}

function parseBool(raw, name, fallback) {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== 'boolean') {
    fail(`${name} must be true or false`);
  }
  return raw;
}

// Validates a list of short lowercase strings: trims and lowercases each item,
// drops duplicates, and throws when the value is not a list, is too long, or
// holds an item that is not text or does not match allowedPattern.
function parseList(raw, name, { maximumLength, allowedPattern }) {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    fail(`${name} must be a list`);
  }
  if (raw.length > maximumLength) {
    fail(`${name} may hold at most ${maximumLength}`);
  }
  const cleanedValues = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      fail(`${name} must hold text only`);
    }
    const value = item.trim().toLowerCase();
    if (!allowedPattern.test(value)) {
      fail(`${name} holds a bad value`);
    }
    if (!cleanedValues.includes(value)) {
      cleanedValues.push(value);
    }
  }
  return cleanedValues;
}

// raw is body.prefs. Missing fields take their defaults; unknown fields are
// dropped; wrong types throw.
export function parsePrefs(raw) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_PREFS, digestRegions: [], follows: [], newRegions: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    fail('prefs must be an object');
  }
  return {
    digest: parseBool(raw.digest, 'digest', DEFAULT_PREFS.digest),
    digestRegions: parseList(raw.digestRegions, 'digestRegions', { maximumLength: MAX_REGIONS, allowedPattern: COUNTRY_PATTERN }),
    follows: parseList(raw.follows, 'follows', { maximumLength: MAX_FOLLOWS, allowedPattern: CON_ID_PATTERN }),
    changes: parseBool(raw.changes, 'changes', DEFAULT_PREFS.changes),
    reminders: parseBool(raw.reminders, 'reminders', DEFAULT_PREFS.reminders),
    newCons: parseBool(raw.newCons, 'newCons', DEFAULT_PREFS.newCons),
    newRegions: parseList(raw.newRegions, 'newRegions', { maximumLength: MAX_REGIONS, allowedPattern: COUNTRY_PATTERN }),
    digestBilingual: parseBool(raw.digestBilingual, 'digestBilingual', DEFAULT_PREFS.digestBilingual),
  };
}

// True when the push endpoint host is one of the known push services. Entries
// starting with a dot match any subdomain; the others must match exactly.
function isKnownPushHost(host) {
  for (const allowed of PUSH_HOSTS) {
    if (allowed.startsWith('.') && host.endsWith(allowed)) {
      return true;
    }
    if (host === allowed) {
      return true;
    }
  }
  return false;
}

// A browser PushSubscription as JSON, or null (no push on this device).
export function parseSubscription(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    fail('subscription must be an object');
  }
  if (typeof raw.endpoint !== 'string' || raw.endpoint.length > MAX_ENDPOINT_LENGTH) {
    fail('subscription.endpoint must be a URL of at most 2048 characters');
  }
  let url;
  try {
    url = new URL(raw.endpoint);
  } catch {
    fail('subscription.endpoint must be a URL');
  }
  if (url.protocol !== 'https:') {
    fail('subscription.endpoint must be https');
  }
  if (url.username || url.password || url.port) {
    fail('subscription.endpoint must not carry credentials or a port');
  }
  const host = url.hostname;
  if (!isKnownPushHost(host)) {
    fail('subscription.endpoint is not a known push service');
  }
  let keys = {};
  if (raw.keys && typeof raw.keys === 'object') {
    keys = raw.keys;
  }
  const { p256dh, auth } = keys;
  if (typeof p256dh !== 'string' || p256dh.length > 200 || !BASE64_URL_PATTERN.test(p256dh)) {
    fail('bad subscription.keys.p256dh');
  }
  if (typeof auth !== 'string' || auth.length > 100 || !BASE64_URL_PATTERN.test(auth)) {
    fail('bad subscription.keys.auth');
  }
  return { endpoint: url.href, keys: { p256dh, auth } };
}
