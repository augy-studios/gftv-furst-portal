// Server side translations: push, Telegram and digest text, from the same
// locale files the browser loads. Static JSON imports so Vercel bundles them.
// A missing key falls back to English, then to the key itself.

import en from '../../assets/i18n/en.json' with { type: 'json' };
import zh from '../../assets/i18n/zh.json' with { type: 'json' };
import ms from '../../assets/i18n/ms.json' with { type: 'json' };
import ta from '../../assets/i18n/ta.json' with { type: 'json' };
import tl from '../../assets/i18n/tl.json' with { type: 'json' };
import id from '../../assets/i18n/id.json' with { type: 'json' };

const TABLES = { en, zh, ms, ta, tl, id };

// "Hello {name}" with { name: 'x' }. Unknown placeholders are left as written.
export function interpolate(text, params = {}) {
  return String(text).replace(/\{(\w+)\}/g, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return whole;
  });
}

export function tServer(locale, key, params = {}) {
  const table = TABLES[locale] || en;
  let text = table[key];
  if (typeof text !== 'string') {
    text = en[key];
  }
  if (typeof text !== 'string') {
    return key;
  }
  return interpolate(text, params);
}
