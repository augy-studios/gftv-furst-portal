// The cons this device follows, kept in localStorage (gftv-furst.follows) as a
// list of con ids. Everything that shows a follow star, the calendar feed link and
// the notification sync reads from here, and hears about changes through the
// 'furst:follows' event on document.

const KEY = 'gftv-furst.follows';
export const FOLLOW_LIMIT = 200;
const ID_PATTERN = /^[0-9]{4}-[a-z0-9]{10}(-[a-z0-9]{1,8})?$/;

let cachedIds = null;
const listeners = new Set();

// True when the value is a con id in the shape the server accepts.
function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

// Drops anything that is not a valid id, removes repeats and applies the limit.
// Used for everything read from storage or passed in, so a damaged list can never
// reach the rest of the app.
function cleanIds(list) {
  const validIds = list.filter(isValidId);
  return [...new Set(validIds)].slice(0, FOLLOW_LIMIT);
}

// Reads the saved list from localStorage, or an empty list when there is none.
function read() {
  try {
    const savedText = localStorage.getItem(KEY);
    if (savedText === null) {
      return [];
    }
    const parsed = JSON.parse(savedText);
    if (Array.isArray(parsed)) {
      return cleanIds(parsed);
    }
  } catch {
    // Unreadable: start empty.
  }
  return [];
}

// The list in memory, loaded from storage the first time it is needed.
function ids() {
  if (cachedIds === null) {
    cachedIds = read();
  }
  return cachedIds;
}

// Keeps the new list in memory and in storage, then tells everyone who listens.
function save(newIds, source) {
  cachedIds = newIds;
  try {
    localStorage.setItem(KEY, JSON.stringify(newIds));
  } catch {
    // Private mode or a full disk: the choice still holds for this visit.
  }
  announce(source);
}

function announce(source) {
  const detail = { ids: cachedIds.slice(), source };
  listeners.forEach((callback) => callback(detail.ids));
  document.dispatchEvent(new CustomEvent('furst:follows', { detail }));
}

// A copy of the followed ids, so callers cannot change the saved list by accident.
export function getFollows() {
  return ids().slice();
}

// True when this device follows the con with this id.
export function isFollowing(id) {
  return ids().includes(id);
}

// Follow or unfollow. Returns true when the con is followed afterwards, so a
// caller that hit the limit can tell it from success by checking the result.
export function toggleFollow(id) {
  if (!isValidId(id)) {
    return false;
  }
  const currentIds = ids();
  if (currentIds.includes(id)) {
    save(currentIds.filter((item) => item !== id), 'toggle');
    return false;
  }
  if (currentIds.length >= FOLLOW_LIMIT) {
    return false;
  }
  save([...currentIds, id], 'toggle');
  return true;
}

// Replaces the whole list (for example after restoring from the server).
export function setFollows(list) {
  let givenIds = [];
  if (Array.isArray(list)) {
    givenIds = list;
  }
  save(cleanIds(givenIds), 'set');
}

// Hear about every change. Returns a function that stops listening.
export function onFollowsChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

// Another tab changed the list: pick it up.
window.addEventListener('storage', (event) => {
  if (event.key === KEY) {
    cachedIds = read();
    announce('storage');
  }
});
