#!/usr/bin/env node
// node scripts/check-sw.js
//
// The scripted check update-bar-spec.md asks for: the worker calls
// skipWaiting() and clients.claim() only inside its "skip-waiting" message
// handler. Either one anywhere else silently turns the update bar back into
// a worker that takes over mid-session.
//
// It also checks that every file the worker precaches exists, since a single
// missing file fails the whole install, that every module a precached
// script imports statically is precached as well, and that every script,
// stylesheet and image a precached page names is precached.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'sw.js'), 'utf8');
let problems = 0;

// Strip comments, then cut out the message handler and look at what is left.
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const handler = code.match(/self\.addEventListener\(\s*['"]message['"][\s\S]*?\n\}\);/);
let outside = code;
if (handler) {
  outside = code.replace(handler[0], '');
}
for (const call of ['skipWaiting(', 'clients.claim(']) {
  if (outside.includes(call)) {
    console.log(`error  ${call}) appears outside the message handler`);
    problems += 1;
  }
}
if (!handler || !handler[0].includes("'skip-waiting'")) {
  console.log('error  no skip-waiting message handler found');
  problems += 1;
}

// Every path in PRECACHE must be a real file: '/' is index.html, and a clean
// path such as /edit may be edit.html.
const list = code.match(/const PRECACHE = \[([\s\S]*?)\];/);
let paths = [];
if (list) {
  paths = [...list[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}
for (const path of paths) {
  let clean = path;
  if (path === '/') {
    clean = '/index.html';
  }
  const candidates = [clean, `${clean}.html`].map((candidate) => join(root, candidate));
  if (!candidates.some((file) => existsSync(file))) {
    console.log(`error  precached but missing: ${path}`);
    problems += 1;
  }
}
// Every module a precached script imports statically must be precached too:
// offline, an import the cache can't answer fails the whole module graph.
const precached = new Set(paths);
for (const path of paths) {
  if (!path.endsWith('.js')) {
    continue;
  }
  const file = join(root, path);
  if (!existsSync(file)) {
    continue;
  }
  const script = readFileSync(file, 'utf8');
  const imports = [...script.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)];
  for (const match of imports) {
    let specifier = match[1];
    if (!specifier) {
      specifier = match[2];
    }
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
      continue;
    }
    const imported = new URL(specifier, `https://site${path}`).pathname;
    if (!precached.has(imported)) {
      console.log(`error  ${path} imports ${imported}, which is not precached`);
      problems += 1;
    }
  }
}

// Every same-origin script, stylesheet and image a precached page names must
// be precached too. Offline the page itself comes from the cache, but a file
// it needs that was only saved at runtime is gone after the next deploy (the
// worker deletes the old version's cache). A missing page script matters most:
// images are given as data-src and only that script turns them into blob: URLs
// (js/blob-image.js), so without it the page shows no images at all.
const pageFileNames = { '/': 'index.html' };
const pageTagPattern = /<(?:script|link|img)\b[^>]*>/gi;
const pageAddressPattern = /\b(?:src|data-src|href)="(\/[^"]*)"/gi;
for (const path of paths) {
  let pageFileName = pageFileNames[path];
  if (!pageFileName) {
    pageFileName = `${path.slice(1)}.html`;
  }
  const pageFile = join(root, pageFileName);
  if (path.includes('.') || !existsSync(pageFile)) {
    continue;
  }
  const page = readFileSync(pageFile, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const tagMatch of page.matchAll(pageTagPattern)) {
    const tag = tagMatch[0];
    const isLink = tag.toLowerCase().startsWith('<link');
    // Of the link tags only stylesheets are needed to show the page; the
    // manifest, icons and font preload are left to the PRECACHE list itself.
    if (isLink && !/\brel="stylesheet"/i.test(tag)) {
      continue;
    }
    for (const addressMatch of tag.matchAll(pageAddressPattern)) {
      const address = addressMatch[1];
      if (address.startsWith('//')) {
        continue;
      }
      const pathname = new URL(address, 'https://site').pathname;
      if (!precached.has(pathname)) {
        console.log(`error  ${path} (${pageFileName}) uses ${pathname}, which is not precached`);
        problems += 1;
      }
    }
  }
}

const version = source.match(/const VERSION = '([^']+)'/);
let versionText = '(none)';
if (version) {
  versionText = version[1];
}
console.log(`sw.js VERSION ${versionText}, ${paths.length} precached paths`);
if (problems) {
  console.log(`${problems} problem(s)`);
  process.exit(1);
} else {
  console.log('ok');
  process.exit(0);
}
