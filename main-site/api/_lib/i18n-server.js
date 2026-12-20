// Server side translations: push, Telegram and digest text, from the same
// locale files the browser loads. Static JSON imports so Vercel bundles them.
// A missing key falls back to English, then to the key itself.

import en from '../../assets/i18n/en.json' with { type: 'json' };
import zh from '../../assets/i18n/zh.json' with { type: 'json' };
import malay from '../../assets/i18n/ms.json' with { type: 'json' };
import ta from '../../assets/i18n/ta.json' with { type: 'json' };
import tl from '../../assets/i18n/tl.json' with { type: 'json' };
import id from '../../assets/i18n/id.json' with { type: 'json' };

const TABLES = { en, zh, ms: malay, ta, tl, id };

// "Hello {name}" with { name: 'x' }. Unknown placeholders are left as written.
export function interpolate(text, parameters = {}) {
  return String(text).replace(/\{(\w+)\}/g, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(parameters, name)) {
      return String(parameters[name]);
    }
    return whole;
  });
}

// The locale's table, or English for an unknown locale.
function tableFor(locale) {
  if (TABLES[locale]) {
    return TABLES[locale];
  }
  return en;
}

// Finds a text in the locale's table, then in English.
function findText(table, key) {
  if (typeof table[key] === 'string') {
    return table[key];
  }
  return en[key];
}

// With a numeric parameters.count the plural form is used (key.one, key.other
// and so on), like the browser translate(). Falls back to key.other, then key.
function pluralKey(locale, key, count) {
  const category = new Intl.PluralRules(locale).select(count);
  const table = tableFor(locale);
  if (typeof findText(table, `${key}.${category}`) === 'string') {
    return `${key}.${category}`;
  }
  if (typeof findText(table, `${key}.other`) === 'string') {
    return `${key}.other`;
  }
  return key;
}

// Looks up a translated text for a locale and fills in its placeholders.
export function tServer(locale, key, parameters = {}) {
  const table = tableFor(locale);
  let chosenKey = key;
  if (typeof parameters.count === 'number') {
    chosenKey = pluralKey(locale, key, parameters.count);
  }
  const text = findText(table, chosenKey);
  if (typeof text !== 'string') {
    return key;
  }
  return interpolate(text, parameters);
}
