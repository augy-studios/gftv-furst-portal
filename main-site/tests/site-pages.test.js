// Checks on the HTML pages themselves (no browser): the About page, the About
// link in every footer, and that no page, script, language file or API answer
// points at or names the Google Sheet, which is GFTV's private working copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteRoot = fileURLToPath(new URL('..', import.meta.url));
const PAGES = ['index.html', 'privacy.html', '404.html', 'about.html'];

// The text of a file in the site folder.
function siteFile(relativePath) {
  return readFileSync(join(siteRoot, relativePath), 'utf8');
}

// Every file under a folder of the site with one of the extensions, as paths
// relative to the site folder.
function filesUnder(folder, extensions) {
  const found = [];
  for (const name of readdirSync(join(siteRoot, folder))) {
    const relativePath = join(folder, name);
    if (statSync(join(siteRoot, relativePath)).isDirectory()) {
      found.push(...filesUnder(relativePath, extensions));
    } else if (extensions.includes(extname(name))) {
      found.push(relativePath);
    }
  }
  return found;
}

test('every page has an About link in its footer, next to Privacy', () => {
  for (const page of PAGES) {
    const html = siteFile(page);
    const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
    assert.match(footer, /<a href="\/about" data-i18n="footer\.about">About<\/a>\s*<a href="\/privacy"/, `${page} footer`);
  }
});

test('the About page: notes 1 to 5, the email link, the Taiwan advisory with its link', () => {
  const html = siteFile('about.html');
  for (const note of [1, 2, 3, 5]) {
    assert.ok(html.includes(`data-i18n="about.note-${note}"`), `note ${note}`);
  }
  assert.ok(html.includes('data-linked-text="about.note-4"'));
  assert.match(html, /<a class="text-link" data-slot="email" href="mailto:hello@globalfurry\.tv">hello@globalfurry\.tv<\/a>/);
  assert.match(html, /<section class="about-taiwan" id="taiwan"/);
  assert.match(html, /data-slot="mfaLink" href="https:\/\/www\.mfa\.gov\.sg\/Countries-Regions\/T\/Taiwan\/Travel-Page" target="_blank" rel="noopener noreferrer" data-i18n="about\.taiwan-mfa-link"/);
  assert.ok(html.includes('<script type="module" src="/js/about.js"></script>'));
  assert.ok(html.includes('<link rel="canonical" href="https://furst.globalfurry.tv/about">'));
});

test('note 4 holds the mainland China email link, hidden until the Chinese text uses it', () => {
  const chinaLink = '<a class="text-link" data-slot="chinaEmail" href="mailto:gftvchn1808@qq.com" hidden>gftvchn1808@qq.com</a>';
  for (const page of ['about.html', 'index.html']) {
    assert.ok(siteFile(page).includes(chinaLink), page);
  }
  const chinese = JSON.parse(siteFile('assets/i18n/zh.json'));
  assert.ok(chinese['about.note-4'].includes('{email}'));
  assert.ok(chinese['about.note-4'].includes('{chinaEmail}'));
  for (const locale of ['en', 'ms', 'ta', 'tl', 'id']) {
    const table = JSON.parse(siteFile(`assets/i18n/${locale}.json`));
    assert.ok(table['about.note-4'].includes('{email}'), locale);
    assert.equal(table['about.note-4'].includes('{chinaEmail}'), false, locale);
  }
});

test('the home page has the About card after Recent updates, with notes 1 to 4 and a link to /about', () => {
  const html = siteFile('index.html');
  const updatesAt = html.indexOf('<section id="updates"');
  const aboutAt = html.indexOf('<section id="about"');
  assert.ok(updatesAt > 0 && aboutAt > updatesAt);
  assert.ok(aboutAt < html.indexOf('<footer'));
  const card = html.slice(aboutAt, html.indexOf('</section>', aboutAt));
  assert.ok(card.includes('data-i18n="home.about-title"'));
  for (const note of [1, 2, 3]) {
    assert.ok(card.includes(`data-i18n="about.note-${note}"`));
  }
  assert.ok(card.includes('data-linked-text="about.note-4"'));
  assert.equal(card.includes('about.note-5'), false);
  assert.match(card, /href="\/about"><span data-i18n="home\.about-more">/);
});

test('nothing public links to or names the Google Sheet', () => {
  const files = [
    ...PAGES, 'manifest.json', 'sw.js',
    ...filesUnder('js', ['.js']), ...filesUnder('assets/i18n', ['.json']), ...filesUnder('api', ['.js']),
  ];
  for (const file of files) {
    assert.equal(siteFile(file).includes('docs.google'), false, `${file} links to Google Docs`);
  }
  const namingTheSheet = [];
  for (const file of filesUnder('assets/i18n', ['.json'])) {
    const strings = Object.entries(JSON.parse(siteFile(file)));
    for (const [key, text] of strings) {
      if (/spreadsheet|\bsheet\b|表格|helaian|lembar|தாள/i.test(text)) {
        namingTheSheet.push(`${file} ${key}`);
      }
    }
    assert.equal(strings.some(([key]) => key === 'footer.source' || key === 'footer.source-link'), false);
  }
  assert.deepEqual(namingTheSheet, [], 'these strings still name the sheet');
  assert.equal(siteFile('index.html').includes('id="dataSource"'), false);
});

test('the service worker keeps /about and its scripts offline', () => {
  const worker = siteFile('sw.js');
  for (const path of ['/about', '/js/about.js', '/js/linked-text.js']) {
    assert.ok(worker.includes(`  '${path}',\n`), path);
  }
});
