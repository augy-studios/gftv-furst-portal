// The cons this device follows, kept in localStorage (gftv-furst.follows) as a
// list of con ids. Everything that shows a follow star, the calendar feed link and
// the notification sync reads from here, and hears about changes through the
// 'furst:follows' event on document.

const KEY = 'gftv-furst.follows';
export const FOLLOW_LIMIT = 200;
const ID_PATTERN = /^[0-9]{4}-[a-z0-9]{10}(-[a-z0-9]{1,8})?$/;

let cache = null;
const listeners = new Set();

function read() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.filter((id) => typeof id === 'string' && ID_PATTERN.test(id)))].slice(0, FOLLOW_LIMIT);
    }
  } catch {
    // Unreadable: start empty.
  }
  return [];
}

function ids() {
  if (cache === null) {
    cache = read();
  }
  return cache;
}

function save(next, source) {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full disk: the choice still holds for this visit.
  }
  announce(source);
}

function announce(source) {
  const detail = { ids: cache.slice(), source };
  listeners.forEach((callback) => callback(detail.ids));
  document.dispatchEvent(new CustomEvent('furst:follows', { detail }));
}

export function getFollows() {
  return ids().slice();
}

export function isFollowing(id) {
  return ids().includes(id);
}

// Follow or unfollow. Returns true when the con is followed afterwards, so a
// caller that hit the limit can tell it from success by checking the result.
export function toggleFollow(id) {
  if (!ID_PATTERN.test(String(id))) {
    return false;
  }
  const current = ids();
  if (current.includes(id)) {
    save(current.filter((item) => item !== id), 'toggle');
    return false;
  }
  if (current.length >= FOLLOW_LIMIT) {
    return false;
  }
  save([...current, id], 'toggle');
  return true;
}

export function setFollows(list) {
  const clean = [...new Set((list || []).filter((id) => typeof id === 'string' && ID_PATTERN.test(id)))].slice(0, FOLLOW_LIMIT);
  save(clean, 'set');
}

export function onFollowsChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

// Another tab changed the list: pick it up.
window.addEventListener('storage', (event) => {
  if (event.key === KEY) {
    cache = read();
    announce('storage');
  }
});
