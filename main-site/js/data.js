// Loads the convention list from /api/furcons and keeps the last good copy in
// localStorage (gftv-furst.data), so the page still works offline or when the
// server is having a bad day. Every successful load or fallback is published
// to subscribers and as a 'furst:data' event on document.

const CACHE_KEY = 'gftv-furst.data';

let current = null;
let inFlight = null;
const listeners = new Set();

function readCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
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

function publish(data) {
  current = data;
  listeners.forEach((callback) => callback(data));
  document.dispatchEvent(new CustomEvent('furst:data', { detail: data }));
}

function shape(body) {
  return {
    cons: body.cons,
    week: body.week || { ongoing: [], upcoming: [] },
    changes: Array.isArray(body.changes) ? body.changes : [],
    fetchedAt: body.fetchedAt || null,
    today: body.today || null,
    sheetUrl: body.sheetUrl || null,
    stale: Boolean(body.stale),
  };
}

// Resolves with the data, from the network when it can be reached, else from the
// saved copy (offline: true). Rejects only when there is neither.
export function loadData({ force = false } = {}) {
  if (inFlight && !force) {
    return inFlight;
  }
  inFlight = (async () => {
    try {
      const response = await fetch('/api/furcons', {
        headers: { accept: 'application/json' },
        cache: force ? 'reload' : 'default',
      });
      if (!response.ok) {
        throw new Error(`furcons ${response.status}`);
      }
      const body = await response.json();
      if (!body || body.ok === false || !Array.isArray(body.cons)) {
        throw new Error('furcons: unexpected response');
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
      const data = { ...saved, offline: true };
      publish(data);
      return data;
    }
  })();
  const clear = () => { inFlight = null; };
  inFlight.then(clear, clear);
  return inFlight;
}

// The data from the last load, or null before the first one finishes.
export function getData() {
  return current;
}

// Hear about every load. Returns a function that stops listening.
export function onData(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
