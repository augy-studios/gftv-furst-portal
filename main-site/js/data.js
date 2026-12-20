// Loads the convention list from /api/furcons and keeps the last good copy in
// localStorage (gftv-furst.data), so the page still works offline or when the
// server is having a bad day. Every successful load or fallback is published
// to subscribers and as a 'furst:data' event on document.

const CACHE_KEY = 'gftv-furst.data';

let currentData = null;
let loadInFlight = null;
const listeners = new Set();

// The saved copy from the last good load, or null when there is none or it is
// unreadable.
function readCache() {
  try {
    const savedText = localStorage.getItem(CACHE_KEY);
    if (savedText === null) {
      return null;
    }
    const saved = JSON.parse(savedText);
    if (saved && Array.isArray(saved.cons)) {
      return saved;
    }
  } catch {
    // Unreadable cache: treated as none.
  }
  return null;
}

function writeCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // Over quota or private mode: the page just has no offline copy.
  }
}

// Remembers the data, tells every subscriber and fires the document event.
function publish(data) {
  currentData = data;
  listeners.forEach((callback) => callback(data));
  document.dispatchEvent(new CustomEvent('furst:data', { detail: data }));
}

// Returns the value, or the fallback when the value is missing (null or undefined).
function valueOrFallback(value, fallback) {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  return value;
}

// Keeps only the fields the page uses, and gives every missing one a safe default,
// so the rest of the app never has to check whether a field exists.
function shape(body) {
  let changes = [];
  if (Array.isArray(body.changes)) {
    changes = body.changes;
  }
  return {
    cons: body.cons,
    week: valueOrFallback(body.week, { ongoing: [], upcoming: [] }),
    changes,
    fetchedAt: valueOrFallback(body.fetchedAt, null),
    today: valueOrFallback(body.today, null),
    sheetUrl: valueOrFallback(body.sheetUrl, null),
    stale: Boolean(body.stale),
  };
}

// Fetches the list from the server. Forcing a reload skips the browser's own cache.
async function fetchFromNetwork(force) {
  let cacheMode = 'default';
  if (force) {
    cacheMode = 'reload';
  }
  const response = await fetch('/api/furcons', {
    headers: { accept: 'application/json' },
    cache: cacheMode,
  });
  if (!response.ok) {
    throw new Error(`furcons ${response.status}`);
  }
  const body = await response.json();
  if (!body || body.ok === false || !Array.isArray(body.cons)) {
    throw new Error('furcons: unexpected response');
  }
  // The service worker marks an answer it replayed from its saved copy.
  const fromSavedCopy = response.headers.get('X-Furst-Cache') === 'offline';
  return { body, fromSavedCopy };
}

// Tries the network first. If that fails, falls back to the saved copy and marks it
// offline. Throws the original error only when there is no saved copy either.
async function loadFromNetworkOrCache(force) {
  try {
    const { body, fromSavedCopy } = await fetchFromNetwork(force);
    if (fromSavedCopy) {
      // Old data: keep the time it was really saved, and do not overwrite the copy.
      const saved = readCache();
      let savedAt = null;
      if (saved) {
        savedAt = saved.savedAt;
      }
      const staleData = { ...shape(body), offline: true, savedAt };
      publish(staleData);
      return staleData;
    }
    const data = { ...shape(body), offline: navigator.onLine === false, savedAt: Date.now() };
    writeCache(data);
    publish(data);
    return data;
  } catch (error) {
    const saved = readCache();
    if (!saved) {
      throw error;
    }
    // Offline only when the device says so; any other failure (a server error, a
    // malformed reply) shows the saved copy as stale instead.
    const offline = navigator.onLine === false;
    const data = { ...saved, offline, stale: !offline };
    publish(data);
    return data;
  }
}

// Resolves with the data, from the network when it can be reached, else from the
// saved copy (offline: true). Rejects only when there is neither.
export function loadData({ force = false } = {}) {
  if (loadInFlight && !force) {
    return loadInFlight;
  }
  loadInFlight = loadFromNetworkOrCache(force);
  const clearInFlight = () => {
    loadInFlight = null;
  };
  loadInFlight.then(clearInFlight, clearInFlight);
  return loadInFlight;
}

// The data from the last load, or null before the first one finishes.
export function getData() {
  return currentData;
}

// Hear about every load. Returns a function that stops listening.
export function onData(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
