// assets/i18n/i18n.js
// The i18n runtime from i18n-retrofit-spec.md section 15, same behaviour,
// written in plain words. It picks the person's language, looks text up by
// key (falling back to English), fills {placeholders}, writes translations
// into elements marked with data-i18n, and tells listeners when the language
// changes. Other modules import it as `t` (the short export name is kept so
// the rest of the site does not change) or as `translate`.

let locales = {};
let registry = [];
let activeLocale = 'en';
let fallbackLocale = 'en';
let storageKey = 'locale';
let isDebugging = false;
const changeListeners = new Set();
// Browser language codes that name a language we ship under another code:
// Filipino is served as Tagalog, and "in" is the old Indonesian code.
const LANGUAGE_ALIASES = { fil: 'tl', in: 'id' };

// Prints a warning about a missing key or placeholder, but only while
// developing on localhost, so visitors never see console noise.
function warn(...messages) {
  if (isDebugging) {
    console.warn('[i18n]', ...messages);
  }
}

// The saved language code, or null when nothing is saved or storage is blocked.
function readStoredLocale() {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

// Saves the chosen language. A blocked storage just means it is not remembered.
function writeStoredLocale(code) {
  try {
    localStorage.setItem(storageKey, code);
  } catch {
    /* not remembered */
  }
}

// The registry entry for a code (compared without regard to letter case),
// or undefined when the language is not one we ship.
function findKnownLocale(code) {
  return registry.find((entry) => entry.code.toLowerCase() === String(code).toLowerCase());
}

// The registry entry for a browser language tag: the tag itself, then its
// base language ("zh" for "zh-TW"), each also tried through the alias table.
// Registry codes are bare base languages, so the base match is also the
// closest-code match of the spec.
function findForBrowserTag(languageTag) {
  const lowerTag = languageTag.toLowerCase();
  const baseLanguage = lowerTag.split('-')[0];
  const candidates = [lowerTag, LANGUAGE_ALIASES[lowerTag], baseLanguage, LANGUAGE_ALIASES[baseLanguage]];
  for (const candidate of candidates) {
    if (candidate) {
      const match = findKnownLocale(candidate);
      if (match) {
        return match;
      }
    }
  }
  return undefined;
}

// Chooses the starting language: the saved one first, then the browser's
// language list (the tag, then its base such as "zh" for "zh-SG", each also through the alias table), then
// the fallback.
function detectLocale() {
  const storedCode = readStoredLocale();
  if (storedCode && findKnownLocale(storedCode)) {
    return findKnownLocale(storedCode).code;
  }
  let browserLanguages = [navigator.language];
  if (navigator.languages) {
    browserLanguages = navigator.languages;
  }
  for (const languageTag of browserLanguages) {
    const match = findForBrowserTag(languageTag);
    if (match) {
      return match.code;
    }
  }
  return fallbackLocale;
}

// Replaces each {name} in the text with the matching value. A placeholder
// with no value is left as written, so the gap is visible instead of silent.
function interpolate(text, parameters) {
  return text.replace(/\{(\w+)\}/g, (placeholder, name) => {
    if (parameters && name in parameters) {
      return String(parameters[name]);
    }
    warn('unmatched placeholder', name, 'in', text);
    return placeholder;
  });
}

// The text for a key in one locale, or undefined when that locale lacks it.
function lookup(key, code) {
  const table = locales[code];
  if (table && Object.prototype.hasOwnProperty.call(table, key)) {
    return table[key];
  }
  return undefined;
}

// Translates a key. When parameters.count is a number the plural form for the
// active language is used (key.one, key.other and so on). A key missing in the
// active language falls back to English, then to the key itself.
export function translate(key, parameters) {
  let chosenKey = key;
  if (parameters && typeof parameters.count === 'number') {
    const pluralCategory = new Intl.PluralRules(activeLocale).select(parameters.count);
    if (lookup(`${key}.${pluralCategory}`, activeLocale) !== undefined) {
      chosenKey = `${key}.${pluralCategory}`;
    } else if (lookup(`${key}.other`, activeLocale) !== undefined) {
      chosenKey = `${key}.other`;
    }
  }
  let text = lookup(chosenKey, activeLocale);
  if (text === undefined) {
    warn('missing key', chosenKey, 'in', activeLocale);
    text = lookup(chosenKey, fallbackLocale);
  }
  if (text === undefined) {
    warn('missing key', chosenKey, 'in fallback', fallbackLocale);
    return key;
  }
  return interpolate(text, parameters);
}

export { translate as t };

// Reads the JSON in an element's data-i18n-params attribute, if it has one.
function readElementParameters(element) {
  const rawParameters = element.getAttribute('data-i18n-params');
  if (!rawParameters) {
    return undefined;
  }
  try {
    return JSON.parse(rawParameters);
  } catch {
    warn('bad data-i18n-params on', element);
    return undefined;
  }
}

// Translates everything under root: data-i18n sets the text, and
// data-i18n-attr="attribute:key,attribute:key" sets attributes.
export function applyTo(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = translate(element.getAttribute('data-i18n'), readElementParameters(element));
  });
  root.querySelectorAll('[data-i18n-attr]').forEach((element) => {
    element.getAttribute('data-i18n-attr').split(',').forEach((pair) => {
      const [attributeName, key] = pair.split(':').map((part) => part.trim());
      if (attributeName && key) {
        element.setAttribute(attributeName, translate(key, readElementParameters(element)));
      }
    });
  });
}

// Sets <html lang> and <html dir> for the active language, then translates
// the whole page.
function applyDocument() {
  const entry = findKnownLocale(activeLocale);
  document.documentElement.lang = activeLocale;
  if (entry && entry.htmlLang) {
    document.documentElement.lang = entry.htmlLang;
  }
  if (entry && entry.dir) {
    document.documentElement.dir = entry.dir;
  } else {
    document.documentElement.dir = 'ltr';
  }
  applyTo(document);
}

// Switches language: saves it, retranslates the page and tells listeners.
// Unknown codes and the language already active do nothing.
export function setLocale(code) {
  const entry = findKnownLocale(code);
  if (!entry || entry.code === activeLocale) {
    return;
  }
  activeLocale = entry.code;
  writeStoredLocale(activeLocale);
  applyDocument();
  changeListeners.forEach((listener) => listener(activeLocale));
}

// The active language code.
export function getLocale() {
  return activeLocale;
}

// A copy of the language registry (code, name, dir, flag), for the picker.
export function getLocales() {
  return registry.slice();
}

// Registers a function to call after each language change. Returns a function
// that removes it again.
export function onChange(listener) {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

// Starts the runtime. options: { locales, registry, defaultLocale?, storageKey?,
// debug? }. Returns the language chosen. Debug warnings default to on only
// for localhost.
export function init(options) {
  locales = options.locales;
  registry = options.registry;
  fallbackLocale = 'en';
  if (options.defaultLocale) {
    fallbackLocale = options.defaultLocale;
  }
  storageKey = 'locale';
  if (options.storageKey) {
    storageKey = options.storageKey;
  }
  if (options.debug === undefined || options.debug === null) {
    isDebugging = ['localhost', '127.0.0.1'].includes(location.hostname);
  } else {
    isDebugging = options.debug;
  }
  activeLocale = detectLocale();
  applyDocument();
  return activeLocale;
}
