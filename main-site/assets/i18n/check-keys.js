#!/usr/bin/env node
// assets/i18n/check-keys.js
// node assets/i18n/check-keys.js          compare every locale with en.json
// node assets/i18n/check-keys.js --scan   also check keys used in HTML and JS
//
// Section 11.2 of i18n-retrofit-spec.md. Exits non-zero on missing keys,
// stale keys, plural families without .other, placeholder mismatches, and
// (with --scan) keys used in code that en.json does not have. Values
// identical to English, and en.json keys used nowhere, are listed only.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const hereFolder = dirname(fileURLToPath(import.meta.url));
const siteRoot = join(hereFolder, '..', '..');
const PLURAL_SUFFIX = /\.(zero|one|two|few|many|other)$/;

// Reads one JSON file that sits next to this script.
function readJsonFile(fileName) {
  return JSON.parse(readFileSync(join(hereFolder, fileName), 'utf8'));
}

// The sorted placeholder names in a text, as one comma separated string, so
// two texts can be compared for the same set of {placeholders}.
function placeholderNames(text) {
  const names = [...String(text).matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  return names.sort().join(',');
}

// Placeholders only some locales have, by locale and key. The Chinese note 4
// also gives GFTV's mainland China email, since the site can be opened there.
const EXTRA_PLACEHOLDERS = {
  'zh.json': { 'about.note-4': ['chinaEmail'] },
};

// The placeholder names of a locale's text, leaving out the extra ones that
// EXTRA_PLACEHOLDERS allows for this locale and key.
function expectedPlaceholderNames(fileName, key, text) {
  const extraByKey = EXTRA_PLACEHOLDERS[fileName];
  let extraNames = [];
  if (extraByKey !== undefined && extraByKey[key] !== undefined) {
    extraNames = extraByKey[key];
  }
  const names = [...String(text).matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  return names.filter((name) => !extraNames.includes(name)).sort().join(',');
}

// A key without its plural suffix: "cons.count.one" becomes "cons.count".
function baseKey(key) {
  return key.replace(PLURAL_SUFFIX, '');
}

const english = readJsonFile('en.json');
let errorCount = 0;

function reportError(message) {
  errorCount += 1;
  console.log(`  error  ${message}`);
}

function reportNote(message) {
  console.log(`  note   ${message}`);
}

// True when the table has a plural form (.one, .other and so on) of this base key.
function hasPluralForm(table, base) {
  return Object.keys(table).some((key) => PLURAL_SUFFIX.test(key) && baseKey(key) === base);
}

for (const [key, value] of Object.entries(english)) {
  if (typeof value !== 'string') {
    reportError(`en.json ${key} is not a string`);
  } else if (value === '') {
    reportError(`en.json ${key} is empty`);
  }
}
const englishBases = new Set(Object.keys(english).map(baseKey));
for (const base of englishBases) {
  if (hasPluralForm(english, base) && !(`${base}.other` in english)) {
    reportError(`en.json plural ${base} has no .other`);
  }
}

const localeFiles = readdirSync(hereFolder).filter((fileName) => fileName.endsWith('.json') && fileName !== 'en.json');
for (const fileName of localeFiles) {
  console.log(`${fileName}`);
  const table = readJsonFile(fileName);
  const localeBases = new Set(Object.keys(table).map(baseKey));
  for (const base of englishBases) {
    if (!localeBases.has(base)) {
      reportError(`missing ${base}`);
    }
  }
  for (const base of localeBases) {
    if (!englishBases.has(base)) {
      reportError(`not in en.json: ${base}`);
    }
  }
  for (const base of localeBases) {
    if (hasPluralForm(table, base) && !(`${base}.other` in table)) {
      reportError(`plural ${base} has no .other`);
    }
  }
  for (const [key, value] of Object.entries(table)) {
    if (typeof value !== 'string') {
      reportError(`${key} is not a string`);
      continue;
    }
    if (value === '') {
      reportError(`${key} is empty`);
    }
    // The English text to compare against: the exact key, or its .other form.
    let englishText = english[key];
    if (englishText === undefined) {
      englishText = english[`${baseKey(key)}.other`];
    }
    const localeNames = expectedPlaceholderNames(fileName, key, value);
    if (englishText !== undefined && placeholderNames(englishText) !== localeNames) {
      reportError(`placeholders differ in ${key}: en {${placeholderNames(englishText)}} vs {${localeNames}}`);
    }
    if (english[key] === value) {
      reportNote(`same as English: ${key}`);
    }
  }
}

// Every file path under a folder, skipping folders that never hold site code.
function walkFiles(folder) {
  const skipped = ['node_modules', 'api', 'vendor', 'tests'];
  return readdirSync(folder).flatMap((name) => {
    if (skipped.includes(name) || name.startsWith('.')) {
      return [];
    }
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      return walkFiles(path);
    }
    return [path];
  });
}

if (process.argv.includes('--scan')) {
  console.log('scan');
  const usedKeys = new Set();
  // Any quoted literal shaped like a key, for the unused-key notes: keys
  // chosen by an if/else or kept in a lookup table are used, just not through
  // a literal t('...') call.
  const mentionedKeys = new Set();
  const dynamicTemplates = [];
  for (const file of walkFiles(siteRoot)) {
    const extension = extname(file);
    if (extension !== '.html' && extension !== '.js') {
      continue;
    }
    if (file.endsWith('check-keys.js')) {
      continue;
    }
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/data-i18n="([^"]+)"/g)) {
      usedKeys.add(match[1]);
    }
    for (const match of text.matchAll(/data-i18n-attr="([^"]+)"/g)) {
      match[1].split(',').forEach((pair) => usedKeys.add(pair.split(':')[1].trim()));
    }
    // Both the short name t(...) and the long name translate(...) are calls.
    for (const match of text.matchAll(/\b(?:t|translate)\(\s*'([^'$]+)'/g)) {
      usedKeys.add(match[1]);
    }
    for (const match of text.matchAll(/\b(?:t|translate)\(\s*`([^`]*\$\{[^`]*)`/g)) {
      dynamicTemplates.push(match[1]);
    }
    for (const match of text.matchAll(/i18n:\s*'([^']+)'/g)) {
      usedKeys.add(match[1]);
    }
    for (const match of text.matchAll(/['"]([a-z0-9-]+(?:\.[a-z0-9-]+)+)['"]/g)) {
      mentionedKeys.add(match[1]);
    }
  }
  for (const key of usedKeys) {
    if (!englishBases.has(key) && !(key in english)) {
      reportError(`used but not in en.json: ${key}`);
    }
  }
  // Keys reached through a template (error.${code}, theme.mode.${mode} and so
  // on) cannot be checked statically; list their prefixes so an unused-key
  // report does not flag them.
  const prefixes = [...new Set(dynamicTemplates.map((template) => template.split('${')[0]))].filter(Boolean);
  for (const key of englishBases) {
    const isUsed = usedKeys.has(key) || mentionedKeys.has(key);
    if (!isUsed && !prefixes.some((prefix) => key.startsWith(prefix))) {
      reportNote(`in en.json but not found in code: ${key}`);
    }
  }
  reportNote(`dynamic prefixes: ${prefixes.join(' ')}`);
}

if (errorCount > 0) {
  console.log(`\n${errorCount} error(s)`);
  process.exit(1);
}
console.log('\nok');
process.exit(0);
