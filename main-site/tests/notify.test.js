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
import { mondayOf } from '../api/_lib/dates.js';
import { digestHouse, digestLocale, digestTelegram, weekendCons, reminderCons, newNotice, plusDays } from '../api/_lib/messages.js';
import { buildMessages, collectRecipients, previewResend, resendDigest } from '../api/_lib/notify.js';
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
  // Rich Markdown turns a single newline into a space, so lines are joined with <br>.
  const [heading, ...rest] = HOUSE.split('\n\n');
  assert.equal(markdown, [heading, ...rest.map((block) => block.replaceAll('\n', '<br>'))].join('\n\n'));
  assert.ok(markdown.includes('11 Dec / 12 月 11 日<br>Patas<br>Brazil / 巴西'));
  assert.equal(fallback, HOUSE.replace('# Furcons this weekend\n## 本周末的兽展', 'Furcons this weekend\n本周末的兽展'));
});

test('digestHouse: no country code leaves the region alone; sheet text is escaped in markdown only', () => {
  const con = { ...PATAS, name: 'Snake_Fest *1*', country: null, region: 'Online' };
  const { markdown, fallback } = digestHouse([con]);
  assert.match(markdown, /Snake\\_Fest \\\*1\\\*<br>Online\n/);
  assert.match(fallback, /Snake_Fest \*1\*\nOnline\n/);
});

test('digestLocale: same layout in one locale', () => {
  const { markdown } = digestLocale([PATAS], { locale: 'id', translate });
  const lines = markdown.split('\n');
  assert.equal(lines[0], '# Furcons this week');
  assert.equal(lines[2], '——');
  const [date, name, country] = lines[4].split('<br>');
  assert.match(date, /11/);
  assert.equal(name, 'Patas');
  assert.match(country, /Brasil/);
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
  // Something that is not country codes shows the country buttons instead.
  await handleUpdate(updateWithText('/regions sing'), deps);
  assert.equal(sent.at(-1).extra.reply_markup.inline_keyboard[0][0].callback_data, 'reg:all');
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

// A tap on an inline button in chat 7, on the message with id `messageId`.
const tapButton = (data, messageId = 21) => ({
  callback_query: { id: `tap-${data}`, data, from: { language_code: 'en' }, message: { message_id: messageId, chat: { id: 7, type: 'private' } } },
});

// A tap on an inline button of a message the bot sent or edited (an entry of
// sent[]), with that message's text and buttons, as Telegram sends them.
const tapOn = (data, shown, messageId = 21) => {
  const update = tapButton(data, messageId);
  let text = shown.text;
  let replyMarkup = undefined;
  if (shown.kind === 'call') {
    text = shown.payload.text;
    replyMarkup = shown.payload.reply_markup;
  } else if (shown.extra) {
    replyMarkup = shown.extra.reply_markup;
  }
  update.callback_query.message.text = text;
  update.callback_query.message.reply_markup = replyMarkup;
  return update;
};

// The text of every button in a keyboard, row after row.
const buttonTexts = (replyMarkup) => replyMarkup.inline_keyboard.flat().map((button) => button.text);

test('webhook: an on/off command alone shows On and Off; a tap switches it and edits the message', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  await handleUpdate(updateWithText('/digest'), deps);
  const picker = sent.at(-1);
  assert.equal(picker.kind, 'text');
  assert.equal(picker.text, 'Monday digest: on now.');
  assert.deepEqual(picker.extra.reply_markup.inline_keyboard.flat().map((button) => button.callback_data), ['set:digest:on', 'set:digest:off']);
  assert.deepEqual(buttonTexts(picker.extra.reply_markup), ['\u2713 On', 'Off']);
  // A word it does not understand shows the buttons too.
  await handleUpdate(updateWithText('/new maybe'), deps);
  assert.equal(sent.at(-1).text, 'New con alerts: off now.');
  assert.deepEqual(buttonTexts(sent.at(-1).extra.reply_markup), ['On', '\u2713 Off']);

  // A tap works before /start, like typing does.
  await handleUpdate(tapButton('set:digest:off'), deps);
  assert.equal((await deps.chats.get('7')).prefs.digest, false);
  const toast = sent.at(-2);
  assert.equal(toast.kind, 'answer');
  assert.equal(toast.text, 'Monday digest is off.');
  const edit = sent.at(-1);
  assert.equal(edit.kind, 'call');
  assert.equal(edit.method, 'editMessageText');
  assert.equal(edit.payload.message_id, 21);
  assert.equal(edit.payload.text, 'Monday digest: off now.');
  assert.deepEqual(buttonTexts(edit.payload.reply_markup), ['On', '\u2713 Off']);

  // Tapping the ticked button again on that message only answers: it already
  // shows the right state, so there is nothing to redraw.
  const countBefore = sent.length;
  await handleUpdate(tapOn('set:digest:off', edit), deps);
  assert.equal(sent.length, countBefore + 1);
  assert.equal(sent.at(-1).kind, 'answer');

  // An older message that is out of date is redrawn, even when the tap
  // changes nothing: here /reminders shows On, then "/reminders off" is
  // typed, then Off is tapped on the older message.
  await handleUpdate(updateWithText('/reminders'), deps);
  const olderMessage = sent.at(-1);
  assert.deepEqual(buttonTexts(olderMessage.extra.reply_markup), ['\u2713 On', 'Off']);
  await handleUpdate(updateWithText('/reminders off'), deps);
  await handleUpdate(tapOn('set:reminders:off', olderMessage, 22), deps);
  assert.equal(sent.at(-2).text, 'Reminders are off.');
  assert.equal(sent.at(-1).method, 'editMessageText');
  assert.equal(sent.at(-1).payload.message_id, 22);
  assert.match(sent.at(-1).payload.text, /off now\./);
  assert.deepEqual(buttonTexts(sent.at(-1).payload.reply_markup), ['On', '\u2713 Off']);

  await handleUpdate(tapButton('set:bilingual:off'), deps);
  assert.equal((await deps.chats.get('7')).prefs.digestBilingual, false);
  // Typing the value still works.
  await handleUpdate(updateWithText('/digest on'), deps);
  assert.equal((await deps.chats.get('7')).prefs.digest, true);
  assert.equal(sent.at(-1).text, 'Monday digest is on.');

  // Unknown commands and values are ignored.
  for (const data of ['set:constructor:on', 'set:digest:maybe', 'nope:1', 'set']) {
    await handleUpdate(tapButton(data), deps);
    assert.equal(sent.at(-1).kind, 'answer');
    assert.equal(sent.at(-1).text, '');
  }
  assert.equal((await deps.chats.get('7')).prefs.digest, true);
});

test('webhook: /regions alone shows a button per country with cons to come; taps add and remove', async () => {
  const pastCon = { ...PATAS, id: '2025-pastpast00', country: 'jp', start_date: '2025-01-01', end_date: '2025-01-02' };
  const calledOff = { ...PATAS, id: '2026-calledoff0', country: 'au', status: 'Cancelled' };
  const { deps, sent } = fakeDeps([PATAS, FUM, pastCon, calledOff]);
  await handleUpdate(updateWithText('/regions'), deps);
  const picker = sent.at(-1);
  assert.equal(picker.kind, 'text');
  assert.match(picker.text, /Digest countries: everywhere/);
  assert.deepEqual(picker.extra.reply_markup.inline_keyboard, [
    [{ text: '\u2713 All countries', callback_data: 'reg:all' }],
    [{ text: 'Brazil', callback_data: 'reg:br' }, { text: 'Malaysia', callback_data: 'reg:my' }],
  ]);

  await handleUpdate(tapButton('reg:my'), deps);
  let prefs = (await deps.chats.get('7')).prefs;
  assert.deepEqual(prefs.digestRegions, ['my']);
  assert.deepEqual(prefs.newRegions, ['my']);
  assert.equal(sent.at(-2).text, 'Malaysia added.');
  const edit = sent.at(-1);
  assert.equal(edit.kind, 'call');
  assert.equal(edit.method, 'editMessageText');
  assert.match(edit.payload.text, /Digest countries: Malaysia\. New con countries: Malaysia\./);
  assert.deepEqual(buttonTexts(edit.payload.reply_markup), ['All countries', 'Brazil', '\u2713 Malaysia']);

  await handleUpdate(tapButton('reg:br'), deps);
  await handleUpdate(tapButton('reg:my'), deps);
  assert.equal(sent.at(-2).text, 'Malaysia removed.');
  prefs = (await deps.chats.get('7')).prefs;
  assert.deepEqual(prefs.digestRegions, ['br']);
  assert.deepEqual(prefs.newRegions, ['br']);
  await handleUpdate(tapButton('reg:all'), deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.digestRegions, []);
  assert.deepEqual(buttonTexts(sent.at(-1).payload.reply_markup), ['\u2713 All countries', 'Brazil', 'Malaysia']);

  // Not a country code: ignored.
  await handleUpdate(tapButton('reg:sgp'), deps);
  assert.equal(sent.at(-1).text, '');

  // Typed codes still work, and a chosen country with no cons keeps its button.
  await handleUpdate(updateWithText('/regions sg my'), deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.newRegions, ['sg', 'my']);
  assert.equal(sent.at(-1).text, 'Countries set to: Singapore and Malaysia.');
  await handleUpdate(updateWithText('/regions'), deps);
  const typedView = sent.at(-1);
  assert.deepEqual(buttonTexts(typedView.extra.reply_markup), ['All countries', 'Brazil', '\u2713 Malaysia', '\u2713 Singapore']);

  // An older message that is out of date is redrawn even when the tap
  // changes nothing: "All countries" tapped after "/regions all" was typed.
  await handleUpdate(updateWithText('/regions all'), deps);
  await handleUpdate(tapOn('reg:all', typedView, 23), deps);
  assert.equal(sent.at(-1).method, 'editMessageText');
  assert.equal(sent.at(-1).payload.message_id, 23);
  assert.deepEqual(buttonTexts(sent.at(-1).payload.reply_markup), ['\u2713 All countries', 'Brazil', 'Malaysia']);
  // Tapped again on the redrawn message: nothing to redraw, only the toast.
  const countBefore = sent.length;
  await handleUpdate(tapOn('reg:all', sent.at(-1), 23), deps);
  assert.equal(sent.length, countBefore + 1);
  assert.equal(sent.at(-1).kind, 'answer');
});

test('webhook: a country tap keeps a separate new con country list', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  const prefs = { digest: true, digestBilingual: true, digestRegions: ['sg'], changes: true, reminders: true, newCons: true, newRegions: ['my', 'th'], follows: [] };
  await deps.chats.set('7', { prefs, locale: 'en', device: null, kind: 'private' });
  await handleUpdate(updateWithText('/regions'), deps);
  // Every country in either list is ticked.
  assert.match(sent.at(-1).text, /Digest countries: Singapore\. New con countries: Malaysia and Thailand\./);
  assert.deepEqual(buttonTexts(sent.at(-1).extra.reply_markup), ['All countries', 'Brazil', '\u2713 Malaysia', '\u2713 Singapore', '\u2713 Thailand']);

  // Adding a country adds it to both lists and keeps the rest.
  await handleUpdate(tapButton('reg:br'), deps);
  let stored = (await deps.chats.get('7')).prefs;
  assert.deepEqual(stored.digestRegions, ['sg', 'br']);
  assert.deepEqual(stored.newRegions, ['my', 'th', 'br']);
  assert.equal(sent.at(-2).text, 'Brazil added.');

  // Removing a country takes it off whichever list has it, and only it.
  await handleUpdate(tapButton('reg:sg'), deps);
  stored = (await deps.chats.get('7')).prefs;
  assert.deepEqual(stored.digestRegions, ['br']);
  assert.deepEqual(stored.newRegions, ['my', 'th', 'br']);
  await handleUpdate(tapButton('reg:my'), deps);
  stored = (await deps.chats.get('7')).prefs;
  assert.deepEqual(stored.digestRegions, ['br']);
  assert.deepEqual(stored.newRegions, ['th', 'br']);
  assert.match(sent.at(-1).payload.text, /Digest countries: Brazil\. New con countries: Thailand and Brazil\./);

  // "All countries" still clears both.
  await handleUpdate(tapButton('reg:all'), deps);
  stored = (await deps.chats.get('7')).prefs;
  assert.deepEqual(stored.digestRegions, []);
  assert.deepEqual(stored.newRegions, []);
});

test('webhook: country names are listed the way the chat\'s language lists things', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  // The real translations, not English only.
  deps.translate = (locale, key, parameters = {}) => tServer(locale, key, parameters);
  await handleUpdate(updateWithText('/language zh'), deps);
  await handleUpdate(updateWithText('/regions sg my'), deps);
  assert.equal(sent.at(-1).text, '国家已设为：新加坡和马来西亚。');
  assert.ok(!sent.at(-1).text.includes(', '));
  await handleUpdate(updateWithText('/regions sg my br'), deps);
  assert.equal(sent.at(-1).text, '国家已设为：新加坡、马来西亚和巴西。');
});

test('webhook: /follow alone lists the soonest cons; /unfollow alone lists the followed ones', async () => {
  const pastCon = { ...PATAS, id: '2025-pastpast00', name: 'Old Con', start_date: '2025-01-01', end_date: '2025-01-02' };
  const calledOff = { ...PATAS, id: '2026-calledoff0', name: 'Called Off', status: 'Cancelled' };
  const ongoing = { ...PATAS, id: '2026-ongoing000', name: 'Started Yesterday', start_date: '2026-12-06', end_date: '2026-12-08' };
  const { deps, sent } = fakeDeps([PATAS, FUM, pastCon, calledOff, ongoing]);
  await handleUpdate(updateWithText('/unfollow'), deps);
  assert.match(sent.at(-1).text, /not following any furcons yet/);

  await handleUpdate(updateWithText('/follow'), deps);
  const list = sent.at(-1);
  assert.equal(list.kind, 'rich');
  assert.match(list.rich.fallback, /^Coming up soon\. Tap one to follow it/);
  assert.deepEqual(list.extra.reply_markup.inline_keyboard.flat().map((button) => button.callback_data), [`f:${FUM.id}`, `f:${PATAS.id}`]);

  await handleUpdate(updateWithText('/start'), deps);
  const followTap = tapButton(`f:${PATAS.id}`);
  followTap.callback_query.message.reply_markup = list.extra.reply_markup;
  await handleUpdate(followTap, deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.follows, [PATAS.id]);
  assert.equal(sent.at(-1).kind, 'call');
  assert.equal(sent.at(-1).method, 'editMessageReplyMarkup');
  assert.equal(sent.at(-1).payload.reply_markup.inline_keyboard[1][0].callback_data, `u:${PATAS.id}`);

  await handleUpdate(updateWithText('/unfollow'), deps);
  const followed = sent.at(-1);
  assert.match(followed.rich.fallback, /^You follow 1\. Tap one to stop following it\./);
  const unfollowButton = followed.extra.reply_markup.inline_keyboard[0][0];
  assert.equal(unfollowButton.callback_data, `u:${PATAS.id}`);
  await handleUpdate({ callback_query: { id: 'u1', data: unfollowButton.callback_data, from: {}, message: { message_id: 30, chat: { id: 7, type: 'private' }, reply_markup: followed.extra.reply_markup } } }, deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.follows, []);
  assert.equal(sent.at(-1).kind, 'call');
  assert.equal(sent.at(-1).payload.reply_markup.inline_keyboard[0][0].callback_data, `f:${PATAS.id}`);

  // Typing a name after /follow still follows at once.
  await handleUpdate(updateWithText('/follow patas'), deps);
  assert.deepEqual((await deps.chats.get('7')).prefs.follows, [PATAS.id]);
});

test('webhook: a chat managed on the website gets no buttons and cannot change anything by tapping', async () => {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  await handleUpdate(updateWithText('/start TOKEN-aaaaaaaaaaaaaaaa'), deps);
  const devicePrefsBefore = (await deps.devices.get('dev-1')).prefs;
  const chatPrefsBefore = (await deps.chats.get('7')).prefs;
  for (const command of ['/digest', '/regions']) {
    await handleUpdate(updateWithText(command), deps);
    assert.match(sent.at(-1).text, /managed on the website/);
    assert.equal(sent.at(-1).extra, undefined);
  }
  for (const data of ['set:digest:off', 'set:new:on', 'reg:my', 'reg:all', `f:${PATAS.id}`]) {
    await handleUpdate(tapButton(data), deps);
    assert.equal(sent.at(-1).kind, 'answer');
    assert.match(sent.at(-1).text, /managed on the website/);
  }
  assert.equal(sent.some((entry) => entry.kind === 'call'), false);
  assert.deepEqual((await deps.devices.get('dev-1')).prefs, devicePrefsBefore);
  assert.deepEqual((await deps.chats.get('7')).prefs, chatPrefsBefore);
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

test('webhook: Taiwan is "Taiwan*" on the /regions buttons, in the toast and in search results', async () => {
  const taiwanCon = { ...PATAS, id: '2026-taiwan0000', name: 'Infurnity', region: 'Taiwan**', country: 'tw' };
  const { deps, sent } = fakeDeps([PATAS, taiwanCon]);
  await handleUpdate(updateWithText('/regions'), deps);
  assert.deepEqual(buttonTexts(sent.at(-1).extra.reply_markup), ['\u2713 All countries', 'Brazil', 'Taiwan*']);
  await handleUpdate(tapButton('reg:tw'), deps);
  assert.equal(sent.at(-2).text, 'Taiwan* added.');
  assert.match(sent.at(-1).payload.text, /Digest countries: Taiwan\*\./);
  // The asterisk is never part of what a search matches.
  await handleUpdate(updateWithText('/search taiwan'), deps);
  const found = sent.at(-1);
  assert.match(found.rich.fallback, /Infurnity \(2026\)\n.*, Taiwan\*/);
  assert.match(found.rich.markdown, /Taiwan\\\*/);
  assert.equal(searchCons([taiwanCon], 'taiwan', '2026-12-07').length, 1);
});

// --- /resend ----------------------------------------------------------------

test('mondayOf: the Monday of the same week, Sunday included', () => {
  assert.equal(mondayOf('2026-12-28'), '2026-12-28');
  assert.equal(mondayOf('2027-01-03'), '2026-12-28');
  assert.equal(mondayOf('2027-01-04'), '2027-01-04');
});

const DIGEST_PREFS = { digest: true, digestRegions: [], follows: [], changes: true, reminders: true, newCons: false, newRegions: [], digestBilingual: true };

// Chat 1 gets everything, 2 turned the digest off, 3 wants a country with no
// cons, 4 is linked to a device and wants Malaysia only.
function resendOverrides(sendRich, channel = null) {
  const chats = [
    ['1', { prefs: DIGEST_PREFS, locale: 'en', device: null }],
    ['2', { prefs: { ...DIGEST_PREFS, digest: false }, locale: 'en', device: null }],
    ['3', { prefs: { ...DIGEST_PREFS, digestRegions: ['jp'] }, locale: 'en', device: null }],
    ['4', { prefs: DIGEST_PREFS, locale: 'en', device: 'dev-1' }],
  ];
  const devices = [['dev-1', { subscription: null, prefs: { ...DIGEST_PREFS, digestRegions: ['my'] }, locale: 'en', telegram: '4' }]];
  const deleted = [];
  return {
    deleted,
    devices: { all: async () => devices, get: async () => null },
    chats: { all: async () => chats, delete: async (key) => void deleted.push(key) },
    sendRich,
    translate,
    channelId: () => channel,
  };
}

test('resendDigest: only digest subscribers, each with their own regions; the channel only when asked', async () => {
  const sent = [];
  const overrides = resendOverrides(async (chat, rich) => void sent.push([chat, rich.markdown]), '@channel');
  const options = { monday: '2026-12-07', cons: [PATAS, FUM] };
  const preview = await previewResend(options, overrides);
  assert.equal(preview.chatCount, 2);
  assert.equal(preview.hasChannel, true);
  assert.equal(preview.messages[0].markdown, digestHouse([FUM, PATAS]).markdown);
  assert.equal(sent.length, 0);

  assert.deepEqual(await resendDigest(options, overrides), { sent: 2, failed: 0, channel: null });
  assert.deepEqual(sent.map(([chat]) => chat).sort(), ['1', '4']);
  assert.ok(!sent.find(([chat]) => chat === '4')[1].includes('Patas'));

  sent.length = 0;
  assert.deepEqual(await resendDigest({ ...options, includeChannel: true }, overrides), { sent: 2, failed: 0, channel: true });
  assert.equal(sent.at(-1)[0], '@channel');
});

test('resendDigest: a failed chat is counted, and one that blocked the bot is forgotten', async () => {
  const overrides = resendOverrides(async (chat) => {
    if (chat === '1') {
      throw new Error('telegram sendMessage 403: blocked');
    }
  });
  assert.deepEqual(await resendDigest({ monday: '2026-12-07', cons: [PATAS, FUM] }, overrides), { sent: 1, failed: 1, channel: null });
  assert.deepEqual(overrides.deleted, ['1']);
});

// Bot dependencies for /resend, with chat 7 and group -100 as staff chats and
// user 50 as the group's admin. `resends` lists every resend that ran.
function resendDeps(staffChats = ['7', '-100']) {
  const { deps, sent } = fakeDeps([PATAS, FUM]);
  const resends = [];
  const claimed = new Set();
  const recordCall = deps.telegram.callBot;
  deps.telegram.callBot = async (method, payload) => {
    if (method === 'getChatAdministrators') {
      return [{ status: 'administrator', user: { id: 50 } }];
    }
    return recordCall(method, payload);
  };
  deps.staffChats = () => staffChats;
  deps.markSent = async (key) => {
    const isNew = !claimed.has(key);
    claimed.add(key);
    return isNew;
  };
  deps.previewResend = async ({ cons }) => ({ messages: [digestHouse(cons)], chatCount: 12, hasChannel: true });
  deps.resendDigest = async (options) => {
    resends.push(options);
    return { sent: 11, failed: 1, channel: options.includeChannel ? true : null };
  };
  return { deps, sent, resends };
}

test('webhook: /resend previews and asks first, then one tap sends once', async () => {
  const { deps, sent, resends } = resendDeps();
  await handleUpdate(updateWithText('/resend'), deps);
  assert.deepEqual(sent.map((entry) => [entry.kind, entry.chat]), [['rich', 7], ['text', 7]]);
  const question = sent.at(-1);
  assert.deepEqual(buttonTexts(question.extra.reply_markup), ['Send to 12 chats', 'Send to 12 chats and the channel', 'Cancel']);
  assert.equal(resends.length, 0);

  await handleUpdate(tapOn('resend:chats:2026-12-07', question), deps);
  assert.equal(resends.length, 1);
  assert.equal(resends[0].monday, '2026-12-07');
  assert.equal(resends[0].includeChannel, false);
  assert.equal(sent.at(-1).payload.text, 'Digest sent to 11 chats. Failed for 1 chat.');

  // A double tap, on either button, sends nothing more.
  await handleUpdate(tapOn('resend:chats:2026-12-07', question), deps);
  await handleUpdate(tapOn('resend:all:2026-12-07', question), deps);
  assert.equal(resends.length, 1);
  // A new /resend message can send again, to the channel too.
  await handleUpdate(tapOn('resend:all:2026-12-07', question, 22), deps);
  assert.equal(resends.at(-1).includeChannel, true);
  assert.match(sent.at(-1).payload.text, /Posted to the channel/);
});

test('webhook: /resend cancel and a button from another week send nothing', async () => {
  const { deps, sent, resends } = resendDeps();
  await handleUpdate(tapButton('resend:cancel:2026-12-07', 31), deps);
  assert.match(sent.at(-1).payload.text, /Nothing was sent/);
  await handleUpdate(tapButton('resend:all:2026-11-30', 32), deps);
  assert.match(sent.at(-1).payload.text, /another week/);
  assert.equal(resends.length, 0);
});

test('webhook: /resend is refused outside staff chats and for group members who are not admins', async () => {
  const outsider = resendDeps(['999', '@ana']);
  await handleUpdate(updateWithText('/resend'), outsider.deps);
  assert.match(outsider.sent.at(-1).rich.markdown, /\/week/);
  await handleUpdate(tapButton('resend:all:2026-12-07'), outsider.deps);
  assert.equal(outsider.resends.length, 0);

  const { deps, sent, resends } = resendDeps();
  const inGroup = (userId) => ({ message: { chat: { id: -100, type: 'supergroup' }, from: { id: userId }, text: '/resend@FurstBot' } });
  const tapInGroup = (userId) => ({ callback_query: { id: 'g', data: 'resend:chats:2026-12-07', from: { id: userId }, message: { message_id: 40, chat: { id: -100, type: 'supergroup' } } } });
  await handleUpdate(inGroup(51), deps);
  assert.equal(sent.length, 0);
  await handleUpdate(tapInGroup(51), deps);
  assert.equal(resends.length, 0);
  // The refused tap only stops the button's spinner.
  assert.deepEqual(sent, [{ kind: 'answer', id: 'g', text: '' }]);
  sent.length = 0;
  await handleUpdate(inGroup(50), deps);
  assert.equal(sent.length, 2);
  await handleUpdate(tapInGroup(50), deps);
  assert.equal(resends.length, 1);
});
