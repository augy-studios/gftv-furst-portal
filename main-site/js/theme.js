// js/theme.js
// This is the code from gftv-theme.md (section 2) rewritten for readability:
// same exports, same storage keys (gftv-furst.mode, gftv-furst.colorTheme),
// same daylight hours, same behaviour. Only the names and the control flow
// were spelled out in plain words.
//
// Two axes: colour theme and light/dark mode.
// Default is always classic + light, regardless of the OS preference.

const APP_KEY = "gftv-furst";

export const COLOR_THEMES = [
  { id: "classic", label: "Classic", hex: "#ffffff" },
  { id: "hello", label: "Hello", hex: "#fedc00" },
];

// Page background per combination, for meta[name=theme-color].
const THEME_COLOR = {
  "classic:light": "#ffffff",
  "classic:dark": "#0f1317",
  "hello:light": "#fffde0",
  "hello:dark": "#14120a",
};

const KEY_COLOR = `${APP_KEY}.colorTheme`;
const KEY_MODE = `${APP_KEY}.mode`;
const LEGACY_KEY = "gftv-theme";

// Old single key mapped onto the two axes.
const LEGACY_MAP = {
  light: { colorTheme: "classic", mode: "light" },
  hello: { colorTheme: "hello", mode: "light" },
};

// Moves a value saved under the old single "gftv-theme" key onto the two new
// keys, once. If the new colour key already exists there is nothing to do.
function migrateLegacy() {
  if (localStorage.getItem(KEY_COLOR)) {
    return;
  }
  const legacyValue = localStorage.getItem(LEGACY_KEY);
  let mapped = LEGACY_MAP[legacyValue];
  if (!mapped) {
    mapped = { colorTheme: "classic", mode: "light" };
  }
  localStorage.setItem(KEY_COLOR, mapped.colorTheme);
  localStorage.setItem(KEY_MODE, mapped.mode);
  localStorage.removeItem(LEGACY_KEY);
}

// The saved colour theme id, or "classic" when nothing valid is saved.
export function getStoredColorTheme() {
  const storedValue = localStorage.getItem(KEY_COLOR);
  const isKnownTheme = COLOR_THEMES.some((theme) => theme.id === storedValue);
  if (isKnownTheme) {
    return storedValue;
  }
  return "classic";
}

/* Mode preference and mode are different things. The preference is what the
   person chose and can be "time"; the mode is what the document is in and is
   only ever light or dark. An app that does not ship the time based option can
   drop MODE_PREFERENCES down to two entries and delete everything under
   "Keeping the time based mode honest" below. */

export const MODE_PREFERENCES = ["light", "dark", "time"];

/* The daylight window. Duplicated in the pre-paint script in every head, which
   has to resolve this before first paint and cannot import anything. Change
   both together. */
export const LIGHT_FROM_HOUR = 9;
export const LIGHT_UNTIL_HOUR = 18;

// The saved mode preference ("light", "dark" or "time"), defaulting to light.
export function getModePreference() {
  const storedValue = localStorage.getItem(KEY_MODE);
  if (MODE_PREFERENCES.includes(storedValue)) {
    return storedValue;
  }
  return "light";
}

// True between 09:00 and 17:59 local time.
export function isDaylightHours(now = new Date()) {
  const hour = now.getHours();
  return hour >= LIGHT_FROM_HOUR && hour < LIGHT_UNTIL_HOUR;
}

// Turns a preference into the mode the document should be in: "time" becomes
// light or dark depending on the clock, anything unknown becomes light.
export function resolveMode(preference) {
  if (preference === "time") {
    if (isDaylightHours()) {
      return "light";
    }
    return "dark";
  }
  if (preference === "dark") {
    return "dark";
  }
  return "light";
}

// The mode the document is in right now, resolved. What syncMeta, the theme
// button label, and withLightMode all want.
export function getStoredMode() {
  return resolveMode(getModePreference());
}

// Keeps the browser chrome colour (meta theme-color) matching the page.
function syncMeta() {
  const metaElement = document.querySelector('meta[name="theme-color"]');
  if (!metaElement) {
    return;
  }
  const combination = `${getStoredColorTheme()}:${getStoredMode()}`;
  metaElement.setAttribute("content", THEME_COLOR[combination]);
}

// Applies and saves a colour theme. An unknown id falls back to the first one.
export function applyColorTheme(themeId) {
  let theme = COLOR_THEMES.find((candidate) => candidate.id === themeId);
  if (!theme) {
    theme = COLOR_THEMES[0];
  }
  document.documentElement.setAttribute("data-color-theme", theme.id);
  localStorage.setItem(KEY_COLOR, theme.id);
  syncMeta();
  return theme;
}

// Applies and saves a mode preference, and returns the resolved mode
// (light or dark). An unknown preference falls back to light.
export function applyMode(preference) {
  let chosenPreference = "light";
  if (MODE_PREFERENCES.includes(preference)) {
    chosenPreference = preference;
  }
  const resolvedMode = resolveMode(chosenPreference);

  document.documentElement.setAttribute("data-mode", resolvedMode);
  document.documentElement.setAttribute("data-mode-preference", chosenPreference);
  localStorage.setItem(KEY_MODE, chosenPreference);

  syncMeta();
  scheduleModeCheck();

  return resolvedMode;
}

/* Keeping the time based mode honest while the page stays open. Delete this
   block in an app that ships the two button toggle. */

let modeTimer = null;
let watchingVisibility = false;

// Milliseconds until the next 09:00 or 18:00, whichever comes first.
function millisecondsUntilNextBoundary(now = new Date()) {
  const nextBoundary = new Date(now);
  nextBoundary.setMinutes(0, 0, 0);

  const hour = now.getHours();
  if (hour < LIGHT_FROM_HOUR) {
    nextBoundary.setHours(LIGHT_FROM_HOUR);
  } else if (hour < LIGHT_UNTIL_HOUR) {
    nextBoundary.setHours(LIGHT_UNTIL_HOUR);
  } else {
    nextBoundary.setDate(nextBoundary.getDate() + 1);
    nextBoundary.setHours(LIGHT_FROM_HOUR);
  }

  // A second of slack, so a timer that fires a fraction early does not land
  // back in the hour it just left and reschedule itself in a tight loop.
  return Math.max(1000, nextBoundary.getTime() - now.getTime() + 1000);
}

// Sets (or clears) the timer that re-checks the mode at the next boundary.
// Only the "time" preference needs a timer. The first call also starts
// listening for the tab becoming visible, because browsers pause timers in
// background tabs and the mode could be stale when the person comes back.
function scheduleModeCheck() {
  if (modeTimer !== null) {
    clearTimeout(modeTimer);
    modeTimer = null;
  }

  if (getModePreference() !== "time") {
    return;
  }

  modeTimer = setTimeout(() => {
    modeTimer = null;
    refreshTimeMode();
  }, millisecondsUntilNextBoundary());

  if (!watchingVisibility && typeof document !== "undefined") {
    watchingVisibility = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        refreshTimeMode();
      }
    });
  }
}

// Re-resolves the time based mode. If it flipped (for example it just became
// evening) the document is updated and a "gftv:modechange" event is sent so
// the theme dialog can redraw. Does nothing for the light and dark preferences.
export function refreshTimeMode() {
  if (getModePreference() !== "time") {
    return;
  }

  const resolvedMode = resolveMode("time");
  const currentMode = document.documentElement.getAttribute("data-mode");

  if (resolvedMode !== currentMode) {
    document.documentElement.setAttribute("data-mode", resolvedMode);
    syncMeta();
    document.dispatchEvent(
      new CustomEvent("gftv:modechange", {
        detail: { mode: resolvedMode, preference: "time" },
      })
    );
  }

  scheduleModeCheck();
}

// Call once at start up: migrates old storage, then applies the saved theme.
export function initTheme() {
  migrateLegacy();
  applyColorTheme(getStoredColorTheme());
  // The preference, not the resolved mode. Passing the resolved one would
  // quietly rewrite a stored "time" into "dark" the first evening.
  applyMode(getModePreference());
}

// PDF export forces a light document, then restores both axes.
export function withLightMode(callbackFunction) {
  const savedMode = getStoredMode();
  const savedTheme = getStoredColorTheme();
  document.documentElement.setAttribute("data-color-theme", "classic");
  document.documentElement.setAttribute("data-mode", "light");
  return Promise.resolve()
    .then(callbackFunction)
    .finally(() => {
      document.documentElement.setAttribute("data-color-theme", savedTheme);
      document.documentElement.setAttribute("data-mode", savedMode);
    });
}
