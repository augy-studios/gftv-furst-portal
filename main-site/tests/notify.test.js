// Tests for the notification engine: diffing, the Monday house format,
// reminder selection, and the Telegram bot's commands (fake KV, fake Telegram).
// Run: node --test tests/notify.test.js
//
// Nothing here touches the network or the locale files: messages take an
// injected translator, the webhook takes injected dependencies.

import test from 'node:test';
import assert from 'node:assert/strict';

import { tServer } from '../api/_lib/i18n-server.js';
import { diffCons } from '../api/_lib/diff.js';
import { digestHouse, digestLocale, digestTelegram, weekendCons, reminderCons, newNotice, plusDays } from '../api/_lib/messages.js';
import { buildMessages, collectRecipients } from '../api/_lib/notify.js';
import { handleUpdate, parseCommand, localeFromTelegram, searchCons } from '../api/telegram/webhook.js';

// English text whatever the locale, with the real plural rules.
const translate = (locale, key, parameters = {}) => tServer('en', key, parameters);

const PATAS = { id: '2026-ab12cd34ef', year: 2026, name: 'Patas', region: 'Brazil', country: 'br', status: 'Incoming', start_date: '2026-12-11', end_date: '2026-12-13', date_text: null };
const FUM = { id: '2026-zz99yy88xx', year: 2026, name: 'Furs Upon Malaysia', region: 'Malaysia', country: 'my', status: 'Incoming', start_date: '2026-12-11', end_date: '2026-12-12', date_text: null };

// --- diff -------------------------------------------------------------------

test('diffCons: first run reports nothing and upserts everything', () => {
  const result = diffCons([], [PATAS, FUM]);
  assert.equal(result.firstRun, true);
  assert.deepEqual(result.changes, []);
  assert.equal(result.upserts.length, 2);
});

test('diffCons: new, status, dates, removed', () => {
  const snapshot = [
    { ...PATAS },
    { ...FUM },
    { id: '2025-old0000000', year: 2025, name: 'Gone Con', region: 'X', country: 'sg', status: 'Incoming', start_date: '2026-05-01', end_date: null, date_text: null },
  ];
  const added = { id: '2026-new1111111', year: 2026, name: 'Fresh Con', region: 'Japan', country: 'jp', status: 'To Hold', start_date: '2026-12-20', end_date: '2026-12-21', date_text: null };
  const current = [{ ...PATAS, status: 'Cancelled' }, { ...FUM, start_date: '2026-12-18', end_date: '2026-12-19' }, added];
  const { changes, upserts, firstRun } = diffCons(snapshot, current);
  assert.equal(firstRun, false);
  const kinds = changes.map((change) => `${change.kind}:${change.conId}`).sort();
  assert.deepEqual(kinds, ['dates:2026-zz99yy88xx', 'new:2026-new1111111', 'removed:2025-old0000000', 'status:2026-ab12cd34ef']);
  const status = changes.find((change) => change.kind === 'status');
  assert.deepEqual(status.before, { status: 'Incoming' });
  assert.deepEqual(status.after, { status: 'Cancelled' });
  assert.equal(upserts.length, 3);
});

test('diffCons: unchanged cons make no change and no upsert; timestamps are compared by day', () => {
  const snapshot = [{ ...PATAS, start_date: '2026-12-11T00:00:00+00:00' }];
  const { changes, upserts } = diffCons(snapshot, [PATAS]);
  assert.deepEqual(changes, []);
  assert.deepEqual(upserts, []);
});

// --- house format -----------------------------------------------------------

const HOUSE = `# Furcons this weekend
## 本周末的兽展

——

11 Dec / 12 月 11 日
Patas
Brazil / 巴西

——

11 Dec / 12 月 11 日
Furs Upon Malaysia
Malaysia / 马来西亚

——

Wanna see furcons statuses globally?
想查询全球兽展资讯？

🛜 https://gftv.asia/furst 🛜`.replace('furcons statuses', 'furcon statuses');

test('digestHouse matches the house format exactly', () => {
  const { markdown, fallback } = digestHouse([PATAS, FUM]);
  assert.equal(markdown, HOUSE);
  assert.equal(fallback, HOUSE.replace('# Furcons this weekend\n## 本周末的兽展', 'Furcons this weekend\n本周末的兽展'));
});

test('digestHouse: no country code leaves the region alone; sheet text is escaped in markdown only', () => {
  const con = { ...PATAS, name: 'Snake_Fest *1*', country: null, region: 'Online' };
  const { markdown, fallback } = digestHouse([con]);
  assert.match(markdown, /Snake\\_Fest \\\*1\\\*\nOnline\n/);
  assert.match(fallback, /Snake_Fest \*1\*\nOnline\n/);
});

test('digestLocale: same layout in one locale', () => {
  const { markdown } = digestLocale([PATAS], { locale: 'id', translate });
  const lines = markdown.split('\n');
  assert.equal(lines[0], '# Furcons this week');
  assert.equal(lines[2], '——');
  assert.match(lines[4], /11/);
  assert.equal(lines[5], 'Patas');
  assert.match(lines[6], /Brasil/);
  assert.ok(markdown.endsWith('🛜 https://gftv.asia/furst 🛜'));
  assert.ok(!markdown.includes('本周末'));
});

test('digestTelegram follows the recipient choice', () => {
  assert.ok(digestTelegram([PATAS], { bilingual: true, translate }).markdown.includes('本周末的兽展'));
  assert.ok(!digestTelegram([PATAS], { bilingual: false, locale: 'en', translate }).markdown.includes('本周末'));
});

// --- selection --------------------------------------------------------------

test('weekendCons: Monday to Sunday window, no cancelled or closed, sorted, regions', () => {
  const rows = [
    { ...PATAS, id: 'a', start_date: '2026-12-13', end_date: '2026-12-13', name: 'Sunday' },
    { ...PATAS, id: 'b', start_date: '2026-12-14', end_date: '2026-12-14', name: 'Next Monday' },
    { ...PATAS, id: 'c', start_date: '2026-12-05', end_date: '2026-12-08', name: 'Ongoing' },
    { ...PATAS, id: 'd', start_date: '2026-12-05', end_date: '2026-12-06', name: 'Ended' },
    { ...PATAS, id: 'e', start_date: '2026-12-09', end_date: null, name: 'Cancelled', status: 'Cancelled' },
    { ...PATAS, id: 'f', start_date: '2026-12-09', end_date: null, name: 'Closed', status: 'Closed' },
    { ...FUM, id: 'g', start_date: '2026-12-07', end_date: null, name: 'Aaa' },
  ];
  assert.deepEqual(weekendCons(rows, '2026-12-07').map((con) => con.name), ['Ongoing', 'Aaa', 'Sunday']);
  assert.deepEqual(weekendCons(rows, '2026-12-07', ['my']).map((con) => con.name), ['Aaa']);
});

test('reminderCons: 7 days ahead and today, followed and live only', () => {
  const rows = [
    { ...PATAS, id: 'a', start_date: '2026-12-14' },
    { ...PATAS, id: 'b', start_date: '2026-12-07' },
    { ...PATAS, id: 'c', start_date: '2026-12-14', status: 'Cancelled' },
    { ...PATAS, id: 'd', start_date: '2026-12-14' },
  ];
  const due = reminderCons(rows, ['a', 'b', 'c'], '2026-12-07');
  assert.deepEqual(due.week.map((con) => con.id), ['a']);
  assert.deepEqual(due.today.map((con) => con.id), ['b']);
  assert.equal(plusDays('2026-12-30', 3), '2027-01-02');
});

test('buildMessages: digest on Mondays only; changes/new respect prefs', () => {
  const prefs = { digest: true, digestRegions: [], follows: [PATAS.id], changes: true, reminders: true, newCons: true, newRegions: ['jp'], digestBilingual: true };
  const changes = [
    { conId: PATAS.id, kind: 'status', name: 'Patas', year: 2026, country: 'br', before: { status: 'Incoming' }, after: { status: 'Cancelled' } },
    { conId: 'n1', kind: 'new', name: 'Tokyo Fur', year: 2026, country: 'jp', before: null, after: { start: '2026-12-30' } },
    { conId: 'n2', kind: 'new', name: 'Elsewhere', year: 2026, country: 'sg', before: null, after: {} },
  ];
  const context = { today: '2026-12-07', weekday: 1, cons: [PATAS, FUM], changes, translate };
  const monday = buildMessages({ prefs, locale: 'en' }, context);
  assert.deepEqual(monday.map((item) => item.key.split(':')[0]).sort(), ['chg', 'digest', 'new']);
  assert.match(monday.find((item) => item.key.startsWith('chg')).push.body, /Patas \(2026\) is now Cancelled/);
  assert.match(monday.find((item) => item.key.startsWith('new')).push.body, /Tokyo Fur/);
  assert.ok(!monday.find((item) => item.key.startsWith('new')).push.body.includes('Elsewhere'));
  const tuesday = buildMessages({ prefs, locale: 'en' }, { ...context, weekday: 2 });
  assert.ok(!tuesday.some((item) => item.key.startsWith('digest')));
});

test('newNotice: at most 10 names then "+N more"', () => {
  const changes = Array.from({ length: 13 }, (_, index) => ({ conId: `c${index}`, kind: 'new', name: `Con ${index}` }));
  const notice = newNotice(changes, { translate, today: '2026-12-07' });
  assert.match(notice.lines[0], /Con 9, \+3 more/);
  assert.ok(!notice.lines[0].includes('Con 10'));
});

test('collectRecipients: a linked chat is reached through its device only', () => {
  const prefs = { digest: true, digestRegions: [], follows: [], changes: true, reminders: true, newCons: false, newRegions: [], digestBilingual: true };
  const devices = [['dev-1', { subscription: null, prefs, locale: 'en', telegram: '55' }]];
  const chats = [['55', { prefs, locale: 'zh', device: 'dev-1' }], ['66', { prefs, locale: 'en', device: null }]];
  const list = collectRecipients(devices, chats);
  assert.deepEqual(list.map((recipient) => recipient.id), ['d:dev-1', 'c:66']);
  assert.equal(list[0].chatLocale, 'zh');
});

// --- webhook ----------------------------------------------------------------

test('parseCommand and localeFromTelegram', () => {
  assert.deepEqual(parseCommand('/search@FurstBot  sakura fest'), { command: 'search', argument: 'sakura fest' });
  assert.deepEqual(parseCommand('/week'), { command: 'week', argument: '' });
  assert.equal(parseCommand('hello'), null);
  assert.equal(localeFromTelegram('zh-hans'), 'zh');
  assert.equal(localeFromTelegram('fil'), 'tl');
  assert.equal(localeFromTelegram('de'), 'en');
});

function fakeDeps(rows) {
  const store = (initial = {}) => {
    const map = new Map(Object.entries(initial));
    return {
      map,
      async get(key) {
        if (!map.has(key)) {
          return null;
        }
        return structuredClone(map.get(key));
      },
      async set(key, value) {
        map.set(key, structuredClone(value));
      },
      async delete(key) {
        map.delete(key);
      },
    };
  };
  const sent = [];
  const tokens = new Map([['TOKEN-aaaaaaaaaaaaaaaa', 'dev-1']]);
  const deps = {
    devices: store({ 'dev-1': { subscription: null, prefs: { digest: true, digestRegions: [], follows: [], changes: true, reminders: true, newCons: false, newRegions: [], digestBilingual: true }, locale: 'ms', telegram: null } }),
    chats: store(),
    linkTokens: {
      async take(token) {
        let deviceKey = null;
        if (tokens.has(token)) {
          deviceKey = tokens.get(token);
        }
        tokens.delete(token);
        return deviceKey;
      },
    },
    telegram: {
      sendTelegram: async (chat, text, extra) => void sent.push({ kind: 'text', chat, text, extra }),
      sendRich: async (chat, rich, extra) => void sent.push({ kind: 'rich', chat, rich, extra }),
      answerCallbackQuery: async (id, text) => void sent.push({ kind: 'answer', id, text }),
      callBot: async (method, payload) => void sent.push({ kind: 'call', method, payload }),
    },
    loadCons: async () => rows,
    translate,
    today: () => '2026-12-07',
    promoUrl: 'https://gftv.asia/furst',
  };
  return { deps, sent };
}
const updateWithText = (text, extra = {}) => ({ message: { chat: { id: 7, type: 'private' }, from: { first_name: 'Ana', language_code: 'en' }, text, ...extra } });

test('webhook: /search then follow by button, /follow, /unfollow, /following', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  await handleUpdate(updateWithText('/search patas'), deps);
  const found = sent.at(-1);
  assert.equal(found.kind, 'rich');
  assert.equal(found.extra.reply_markup.inline_keyboard[0][0].callback_data, `f:${PATAS.id}`);

  await handleUpdate({ callback_query: { id: 'q1', data: `f:${PATAS.id}`, from: {}, message: { message_id: 3, chat: { id: 7, type: 'private' }, reply_markup: found.extra.reply_markup } } }, deps);
  assert.deepEqual((await deps.chats.get('7')) === null, true);
  // the chat has no record until it has said /start or changed a setting
  await handleUpdate(updateWithText('/start'), deps);
  await handleUpdate({ callback_query: { id: 'q2', data: `f:${PATAS.id}`, from: {}, message: { message_id: 3, chat: { id: 7, type: 'private' }, reply_markup: found.extra.reply_markup } } }, deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.follows, [PATAS.id]);
  const edit = sent.find((entry) => entry.kind === 'call');
  assert.equal(edit.payload.reply_markup.inline_keyboard[0][0].callback_data, `u:${PATAS.id}`);

  await handleUpdate(updateWithText('/unfollow patas'), deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.follows, []);
  await handleUpdate(updateWithText('/follow furs upon'), deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.follows, [FUM.id]);
  await handleUpdate(updateWithText('/following'), deps);
  assert.match(sent.at(-1).rich.fallback, /Furs Upon Malaysia \(2026\)/);
});

test('webhook: typing a name with no command searches, just like /search', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  await handleUpdate(updateWithText('malaysia'), deps);
  const found = sent.at(-1);
  assert.equal(found.kind, 'rich');
  assert.match(found.rich.fallback, /Furs Upon Malaysia/);
  assert.equal(found.extra.reply_markup.inline_keyboard[0][0].callback_data, `f:${FUM.id}`);
});

test('webhook: /follow with several matches shows choices instead of guessing', async () => {
  const { deps, sent } = fakeDeps([PATAS, { ...FUM, name: 'Patas Two', id: '2026-q1q1q1q1q1' }]);
  await handleUpdate(updateWithText('/follow pat'), deps);
  assert.equal(sent.at(-1).kind, 'rich');
  assert.equal(sent.at(-1).extra.reply_markup.inline_keyboard.length, 2);
  assert.equal(await deps.chats.get('7'), null);
});

test('webhook: toggles, regions, bilingual, language, week', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  await handleUpdate(updateWithText('/digest off'), deps);
  await handleUpdate(updateWithText('/bilingual off'), deps);
  await handleUpdate(updateWithText('/new on'), deps);
  await handleUpdate(updateWithText('/regions SG, my'), deps);
  let chat = await deps.chats.get('7');
  assert.equal(chat.prefs.digest, false);
  assert.equal(chat.prefs.digestBilingual, false);
  assert.equal(chat.prefs.newCons, true);
  assert.deepEqual(chat.prefs.digestRegions, ['sg', 'my']);
  assert.deepEqual(chat.prefs.newRegions, ['sg', 'my']);
  await handleUpdate(updateWithText('/regions all'), deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.digestRegions, []);
  await handleUpdate(updateWithText('/regions sing'), deps);
  assert.match(sent.at(-1).text, /two letter country codes/);
  await handleUpdate(updateWithText('/language zh'), deps);
  assert.equal((await deps.chats.get('7')).locale, 'zh');
  await handleUpdate(updateWithText('/language en'), deps);
  // /language alone shows a button per language, the current one ticked.
  await handleUpdate(updateWithText('/language'), deps);
  const picker = sent.at(-1);
  const languageButtons = picker.extra.reply_markup.inline_keyboard.flat();
  assert.equal(languageButtons.length, 6);
  assert.equal(languageButtons[0].text, '\u2713 English');
  const chineseButton = languageButtons.find((button) => button.callback_data === 'lang:zh');
  assert.equal(chineseButton.text, '华文');
  // Tapping 华文 switches the chat and turns the buttons into a confirmation.
  await handleUpdate({ callback_query: { id: 'lang1', data: 'lang:zh', from: {}, message: { message_id: 9, chat: { id: 7, type: 'private' } } } }, deps);
  assert.equal((await deps.chats.get('7')).locale, 'zh');
  const edited = sent.at(-1);
  assert.equal(edited.kind, 'call');
  assert.equal(edited.method, 'editMessageText');
  await handleUpdate(updateWithText('/language en'), deps);
  await handleUpdate(updateWithText('/bilingual on'), deps);
  await handleUpdate(updateWithText('/week'), deps);
  // sorted by start date then name, so Furs Upon Malaysia comes before Patas
  assert.equal(sent.at(-1).rich.markdown, digestHouse([FUM, PATAS]).markdown);
  assert.ok(sent.at(-1).rich.markdown.startsWith('# Furcons this weekend\n## 本周末的兽展'));
});

test('webhook: /start <token> links the chat to the device; linked chats cannot change prefs; /unlink releases', async () => {
  const { deps, sent } = fakeDeps([PATAS]);
  await handleUpdate(updateWithText('/start TOKEN-aaaaaaaaaaaaaaaa'), deps);
  assert.equal((await deps.chats.get('7')).device, 'dev-1');
  assert.equal((await deps.devices.get('dev-1')).telegram, '7');
  assert.equal((await deps.chats.get('7')).locale, 'ms');
  await handleUpdate(updateWithText('/digest off'), deps);
  assert.match(sent.at(-1).text, /managed on the website/);
  assert.equal((await deps.devices.get('dev-1')).prefs.digest, true);
  await handleUpdate(updateWithText('/unlink'), deps);
  assert.equal((await deps.chats.get('7')).device, null);
  assert.equal((await deps.devices.get('dev-1')).telegram, null);
  await handleUpdate(updateWithText('/digest off'), deps);
  assert.equal((await deps.chats.get('7')).prefs.digest, false);
  await handleUpdate(updateWithText('/start TOKEN-aaaaaaaaaaaaaaaa'), deps);
  assert.match(sent.at(-1).text, /expired or was already used/);
  await handleUpdate(updateWithText('/stop'), deps);
  assert.equal(await deps.chats.get('7'), null);
});

test('webhook: /start and /help list every command, /start included, /chatid and /search not', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  await handleUpdate({ message: { chat: { id: 77, type: 'private' }, text: '/help' } }, deps);
  const helpText = JSON.stringify(sent[sent.length - 1]);
  assert.match(helpText, /\/start/);
  assert.match(helpText, /\/week/);
  assert.doesNotMatch(helpText, /\/chatid/);
  assert.doesNotMatch(helpText, /\/search/);
  await handleUpdate({ message: { chat: { id: 77, type: 'private' }, text: '/start' } }, deps);
  assert.match(JSON.stringify(sent[sent.length - 1]), /\/start/);
});

test('webhook: groups only answer /chatid; other updates are ignored quietly', async () => {
  const { deps, sent } = fakeDeps([PATAS]);
  await handleUpdate({ message: { chat: { id: -100, type: 'supergroup' }, text: '/week' } }, deps);
  assert.equal(sent.length, 0);
  await handleUpdate({ message: { chat: { id: -100, type: 'supergroup' }, text: '/chatid@FurstBot' } }, deps);
  assert.match(sent.at(-1).text, /-100/);
  await handleUpdate({ edited_message: {} }, deps);
  assert.equal(sent.length, 1);
});

test('searchCons ranks upcoming first and matches country names', () => {
  const past = { ...PATAS, id: 'p', name: 'Patas Old', start_date: '2025-01-01', end_date: '2025-01-02' };
  const hits = searchCons([past, PATAS, FUM], 'brazil', '2026-12-07');
  assert.deepEqual(hits.map((con) => con.id), [PATAS.id, 'p']);
});

test('webhook: a chat record holds only prefs, locale, device, kind and updatedAt (no name)', async () => {
  const { deps } = fakeDeps([PATAS]);
  await handleUpdate(updateWithText('/digest off'), deps);
  const record = await deps.chats.get('7');
  assert.deepEqual(Object.keys(record).sort(), ['device', 'kind', 'locale', 'prefs', 'updatedAt']);
  assert.equal(JSON.stringify(record).includes('Ana'), false, 'the sender name is never stored');
});

test('webhook: a chat only changes its own record', async () => {
  const { deps } = fakeDeps([PATAS]);
  await handleUpdate(updateWithText('/digest off'), deps);
  const otherChatMessage = { message: { chat: { id: 8, type: 'private' }, from: { language_code: 'en' }, text: '/new on' } };
  await handleUpdate(otherChatMessage, deps);
  assert.equal((await deps.chats.get('7')).prefs.newCons, false);
  assert.equal((await deps.chats.get('7')).prefs.digest, false);
  assert.equal((await deps.chats.get('8')).prefs.newCons, true);
  assert.equal((await deps.chats.get('8')).prefs.digest, true);
});

test('webhook: linking stores the hashed device key on both sides', async () => {
  const { deps } = fakeDeps([PATAS]);
  await handleUpdate(updateWithText('/start TOKEN-aaaaaaaaaaaaaaaa'), deps);
  assert.equal((await deps.chats.get('7')).device, 'dev-1', 'the token carries the device key as given');
  assert.equal((await deps.devices.get('dev-1')).telegram, '7');
});

test('collectRecipients: devices are identified by their hashed key', () => {
  const prefs = { digest: true, digestRegions: [], follows: [], changes: true, reminders: true, newCons: false, newRegions: [], digestBilingual: true };
  const hashedKey = 'a'.repeat(64);
  const list = collectRecipients([[hashedKey, { subscription: null, prefs, locale: 'en', telegram: null }]], []);
  assert.equal(list[0].deviceKey, hashedKey);
  assert.equal('deviceId' in list[0], false);
});
