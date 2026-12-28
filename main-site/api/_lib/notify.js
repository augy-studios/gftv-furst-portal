// Sends the day's notifications: web push to devices, Telegram to linked and
// standalone chats, and the channel posts. Called once a day by api/cron/daily.js.
//
// Who gets what (prefs, shared by Device and Chat):
//   digest     Mondays (SGT): cons ongoing or starting in the next 7 days,
//              limited to digestRegions. Telegram uses the house bilingual
//              format unless prefs.digestBilingual is false.
//   changes    status or date changes of followed cons.
//   reminders  a followed con starts in 7 days, and on the day.
//   newCons    a new con appears in newRegions ([] = everywhere).
//
// A chat linked to a device uses the DEVICE's prefs, and is reached through
// the device, so it is never counted twice. Every message is deduped per
// recipient and channel with markSent, so a re-run the same day sends nothing twice.
//
// Devices are identified here only by their hashed key (kv.js deviceKey), the
// field they are stored under. Logs show at most the first 8 characters of it
// and never a chat id.

import { devices as deviceStore, chats as chatStore, markSent, unmarkSent } from './kv.js';
import { sendPush, pushConfigured } from './push.js';
import { sendRichTelegram, channelId, telegramConfigured } from './telegram.js';
import { tServer } from './i18n-server.js';
import { optionalEnv, siteUrl } from './env.js';
import {
  DEFAULT_PROMO_URL,
  textOr,
  weekendCons,
  reminderCons,
  digestNotice,
  digestTelegram,
  digestHouse,
  changeNotice,
  reminderNotice,
  newNotice,
  channelChangesTelegram,
  toPush,
  toTelegram,
} from './messages.js';

// Recipients served at once. Kept low so Telegram's limit (about 30 messages
// a second) is not hit.
const BATCH_SIZE = 20;
// Telegram refuses messages over 4096 characters; digests are split below this.
const DIGEST_LENGTH_LIMIT = 3800;
const PUSH_ICON = '/GFC-192.png';
const LOG_ID_LENGTH = 8;

function promoUrl() {
  return optionalEnv('FURST_PROMO_URL', DEFAULT_PROMO_URL);
}

// The recipient id as it may be printed in a log: the first few characters of
// a device hash, and never any part of a chat id.
function shortId(recipientId) {
  const text = String(recipientId);
  if (text.startsWith('c:')) {
    return 'chat';
  }
  return text.slice(0, LOG_ID_LENGTH);
}

// Lets a message be sent again later, after its send failed. A failure to
// release is only logged: the worst case is one missed message.
async function releaseClaim(dependencies, key) {
  try {
    await dependencies.unmarkSent(key);
  } catch (error) {
    console.warn(`[furst] could not release a dedupe key: ${error.message}`);
  }
}

// True when the Telegram error says the chat can never be reached again
// (the user blocked the bot, or the chat no longer exists).
function isChatGone(error) {
  return /\b403\b|chat not found/i.test(String(error.message));
}

// Forgets a chat that can no longer be reached: removes its record and clears
// the link on its device.
async function forgetChat(recipient, dependencies) {
  try {
    await dependencies.chats.delete(recipient.chatId);
    if (recipient.deviceKey) {
      const device = await dependencies.devices.get(recipient.deviceKey);
      if (device) {
        device.telegram = null;
        await dependencies.devices.set(recipient.deviceKey, device);
      }
    }
  } catch (error) {
    console.warn(`[furst] could not forget an unreachable chat for ${shortId(recipient.id)}: ${error.message}`);
  }
}

// Splits a list into groups of `size`.
function groups(list, size) {
  const result = [];
  for (let start = 0; start < list.length; start += size) {
    result.push(list.slice(start, start + size));
  }
  return result;
}

// Splits cons into groups whose rendered digest stays under the length limit,
// so Telegram never refuses a long week. `build(group)` renders one group.
function splitDigest(list, build) {
  const groupsOfCons = [];
  let current = [];
  for (const con of list) {
    const candidate = [...current, con];
    if (current.length > 0 && build(candidate).markdown.length > DIGEST_LENGTH_LIMIT) {
      groupsOfCons.push(current);
      current = [con];
    } else {
      current = candidate;
    }
  }
  groupsOfCons.push(current);
  return groupsOfCons;
}

// The dedupe key of one digest part: the first keeps the plain key.
function digestKey(prefix, today, partIndex) {
  if (partIndex === 0) {
    return `${prefix}${today}`;
  }
  return `${prefix}${today}:${partIndex}`;
}

// Digest notice for a Monday, or nothing when no con is in the window.
function digestItems(prefs, locale, context) {
  const { today, weekday, cons, translate } = context;
  if (weekday !== 1 || !prefs.digest) {
    return [];
  }
  const list = weekendCons(cons, today, prefs.digestRegions);
  if (list.length === 0) {
    return [];
  }
  const promo = textOr(context.promoUrl, DEFAULT_PROMO_URL);
  const buildTelegram = (group) => digestTelegram(group, { bilingual: prefs.digestBilingual, locale, translate, promoUrl: promo });
  return splitDigest(list, buildTelegram).map((group, partIndex) => ({
    key: digestKey('digest:', today, partIndex),
    push: toPush(digestNotice(group, { locale, translate, site: siteUrl() })),
    telegram: buildTelegram(group),
  }));
}

// Status and date changes of followed cons, one notice per con.
function changeItems(prefs, locale, context) {
  if (!prefs.changes || prefs.follows.length === 0) {
    return [];
  }
  const followed = new Set(prefs.follows);
  const changesByCon = new Map();
  for (const change of context.changes) {
    if ((change.kind === 'status' || change.kind === 'dates') && followed.has(change.conId)) {
      if (!changesByCon.has(change.conId)) {
        changesByCon.set(change.conId, []);
      }
      changesByCon.get(change.conId).push(change);
    }
  }
  const items = [];
  for (const [conId, conChanges] of changesByCon) {
    const notice = changeNotice(conChanges, { locale, translate: context.translate, site: siteUrl() });
    const kinds = conChanges.map((change) => change.kind).join('+');
    items.push({ key: `chg:${conId}:${kinds}:${context.today}`, push: toPush(notice), telegram: toTelegram(notice) });
  }
  return items;
}

// Reminders: 7 days ahead, and on the day.
function reminderItems(prefs, locale, context) {
  if (!prefs.reminders || prefs.follows.length === 0) {
    return [];
  }
  const due = reminderCons(context.cons, prefs.follows, context.today);
  const items = [];
  for (const [when, list] of [['week', due.week], ['today', due.today]]) {
    for (const con of list) {
      const notice = reminderNotice(con, when, { locale, translate: context.translate, site: siteUrl() });
      items.push({ key: `rem:${con.id}:${when}:${con.start_date}`, push: toPush(notice), telegram: toTelegram(notice) });
    }
  }
  return items;
}

// New cons in the regions this recipient picked, in one message.
function newConItems(prefs, locale, context) {
  if (!prefs.newCons) {
    return [];
  }
  const fresh = context.changes.filter((change) => {
    if (change.kind !== 'new') {
      return false;
    }
    if (prefs.newRegions.length === 0) {
      return true;
    }
    return prefs.newRegions.includes(String(textOr(change.country, '')).toLowerCase());
  });
  if (fresh.length === 0) {
    return [];
  }
  const notice = newNotice(fresh, { locale, translate: context.translate, today: context.today, site: siteUrl() });
  return [{ key: `new:${context.today}`, push: toPush(notice), telegram: toTelegram(notice) }];
}

// Works out what one recipient should hear today. Pure: returns
// [{ key, push: payload, telegram: { markdown, fallback } }]; `key` is the
// dedupe key without the recipient or channel. recipient = { prefs, locale }.
// context = { today, weekday, cons, changes, translate, promoUrl }.
export function buildMessages(recipient, context) {
  const { prefs, locale } = recipient;
  return [
    ...digestItems(prefs, locale, context),
    ...changeItems(prefs, locale, context),
    ...reminderItems(prefs, locale, context),
    ...newConItems(prefs, locale, context),
  ];
}

// Every recipient: devices (push, plus their linked Telegram chat) and
// standalone chats (not linked to a living device). Linked chats are reached
// through their device so they hear each message once, with the device's prefs.
// Entries are [key, record] pairs; device keys are the hashed keys.
export function collectRecipients(deviceEntries, chatEntries) {
  const chatById = new Map(chatEntries.map(([chatId, chat]) => [String(chatId), chat]));
  const deviceByKey = new Map(deviceEntries);
  const recipients = [];
  for (const [deviceKey, device] of deviceEntries) {
    if (!device || !device.prefs) {
      continue;
    }
    let chatId = null;
    if (device.telegram !== null && device.telegram !== undefined) {
      chatId = String(device.telegram);
    }
    let chat = null;
    if (chatId) {
      chat = chatById.get(chatId);
    }
    const locale = textOr(device.locale, 'en');
    let chatLocale = locale;
    if (chat && chat.locale) {
      chatLocale = chat.locale;
    }
    recipients.push({ id: `d:${deviceKey}`, deviceKey, device, prefs: device.prefs, locale, chatId, chatLocale });
  }
  for (const [chatId, chat] of chatEntries) {
    if (!chat || !chat.prefs) {
      continue;
    }
    if (chat.device && deviceByKey.has(chat.device)) {
      continue;
    }
    const locale = textOr(chat.locale, 'en');
    recipients.push({ id: `c:${chatId}`, deviceKey: null, device: null, prefs: chat.prefs, locale, chatId: String(chatId), chatLocale: locale });
  }
  return recipients;
}

function emptyCounts() {
  return { recipients: 0, push: { sent: 0, dropped: 0, failed: 0 }, telegram: { sent: 0, failed: 0 }, channel: { digest: false, changes: false } };
}

// True when the recipient is a device that registered a push subscription.
function hasPushSubscription(recipient) {
  if (!recipient.device) {
    return false;
  }
  return Boolean(recipient.device.subscription);
}

// Sends one recipient's messages by push and by Telegram, each at most once.
async function deliver(recipient, context, counts, dependencies) {
  let canPush = false;
  if (dependencies.pushOn) {
    canPush = hasPushSubscription(recipient);
  }
  let canTelegram = false;
  if (dependencies.telegramOn) {
    canTelegram = Boolean(recipient.chatId);
  }
  if (!canPush && !canTelegram) {
    return;
  }
  counts.recipients += 1;

  if (canPush) {
    for (const item of buildMessages({ prefs: recipient.prefs, locale: recipient.locale }, context)) {
      if (!(await dependencies.markSent(`${recipient.id}:push:${item.key}`))) {
        continue;
      }
      const result = await dependencies.sendPush(recipient.device, { ...item.push, icon: PUSH_ICON }, { deviceKey: recipient.deviceKey });
      counts.push[result] = textOr(counts.push[result], 0) + 1;
      if (result === 'failed') {
        await releaseClaim(dependencies, `${recipient.id}:push:${item.key}`);
      }
      if (result === 'dropped') {
        break;
      }
    }
  }
  if (canTelegram) {
    for (const item of buildMessages({ prefs: recipient.prefs, locale: recipient.chatLocale }, context)) {
      if (!(await dependencies.markSent(`${recipient.id}:tg:${item.key}`))) {
        continue;
      }
      try {
        await dependencies.sendRich(recipient.chatId, item.telegram);
        counts.telegram.sent += 1;
      } catch (error) {
        counts.telegram.failed += 1;
        // The chat id is left out on purpose.
        console.warn(`[furst] telegram send failed for ${shortId(recipient.id)}: ${error.message}`);
        if (isChatGone(error)) {
          await forgetChat(recipient, dependencies);
          break;
        }
        await releaseClaim(dependencies, `${recipient.id}:tg:${item.key}`);
      }
    }
  }
}

// The channel is public and always bilingual: the Monday digest, and one
// summary of the day's new, status and date changes.
async function postChannel(context, counts, dependencies) {
  const channel = dependencies.channelId();
  if (!channel || !dependencies.telegramOn) {
    return;
  }
  if (context.weekday === 1) {
    await postChannelDigest(channel, context, counts, dependencies);
  }
  const notable = context.changes.filter((change) => change.kind === 'new' || change.kind === 'status' || change.kind === 'dates');
  if (notable.length > 0) {
    await postChannelOnce(`channel:changes:${context.today}`, dependencies, async () => {
      await dependencies.sendRich(channel, channelChangesTelegram(notable, { translate: context.translate, site: siteUrl() }));
      counts.channel.changes = true;
    });
  }
}

// Runs one channel post at most once a day. A failure is logged and the claim
// is released, so a re-run can try again and the other post is not skipped.
async function postChannelOnce(key, dependencies, send) {
  if (!(await dependencies.markSent(key))) {
    return;
  }
  try {
    await send();
  } catch (error) {
    console.warn(`[furst] channel post failed: ${error.message}`);
    await releaseClaim(dependencies, key);
  }
}

// The Monday digest for the channel, in as many parts as the length limit needs.
async function postChannelDigest(channel, context, counts, dependencies) {
  const list = weekendCons(context.cons, context.today);
  if (list.length === 0) {
    return;
  }
  const build = (group) => digestHouse(group, { promoUrl: context.promoUrl });
  const parts = splitDigest(list, build);
  for (const [partIndex, group] of parts.entries()) {
    await postChannelOnce(digestKey('channel:digest:', context.today, partIndex), dependencies, async () => {
      await dependencies.sendRich(channel, build(group));
      counts.channel.digest = true;
    });
  }
}

// { today, weekday (SGT 0..6), cons (DB rows), changes (from diffCons) } -> counts.
// `overrides` replaces the real stores and senders in tests.
export async function runNotifications({ today, weekday, cons, changes }, overrides = {}) {
  const dependencies = withDefaults(overrides);
  const context = { today, weekday, cons, changes, translate: dependencies.translate, promoUrl: promoUrl() };
  const counts = emptyCounts();

  const [deviceEntries, chatEntries] = await Promise.all([dependencies.devices.all(), dependencies.chats.all()]);
  const recipients = collectRecipients(deviceEntries, chatEntries);

  for (const batch of groups(recipients, BATCH_SIZE)) {
    await Promise.all(batch.map((recipient) => deliver(recipient, context, counts, dependencies).catch((error) => {
      console.warn(`[furst] notify failed for ${shortId(recipient.id)}: ${error.message}`);
    })));
  }
  try {
    await postChannel(context, counts, dependencies);
  } catch (error) {
    console.warn(`[furst] channel post failed: ${error.message}`);
  }
  return counts;
}

// The real stores and senders, with any replacements from a test.
function withDefaults(overrides) {
  return {
    devices: deviceStore,
    chats: chatStore,
    markSent,
    unmarkSent,
    sendPush,
    sendRich: sendRichTelegram,
    channelId,
    translate: tServer,
    pushOn: pushConfigured(),
    telegramOn: telegramConfigured() || Boolean(optionalEnv('TELEGRAM_BOT_TOKEN')),
    ...overrides,
  };
}

// Sending the Monday digest again, started by staff with /resend in the bot.
// Telegram only, not web push. The day's dedupe keys are left alone, so the
// caller makes sure one tap sends once.

// Every Telegram chat that gets the digest of the week starting on `monday`,
// as { recipient, messages }, with each chat's own regions and language.
async function digestChats(monday, cons, dependencies) {
  const context = { today: monday, weekday: 1, cons, translate: dependencies.translate, promoUrl: promoUrl() };
  const [deviceEntries, chatEntries] = await Promise.all([dependencies.devices.all(), dependencies.chats.all()]);
  const result = [];
  for (const recipient of collectRecipients(deviceEntries, chatEntries)) {
    if (!recipient.chatId) {
      continue;
    }
    const messages = digestItems(recipient.prefs, recipient.chatLocale, context).map((item) => item.telegram);
    if (messages.length > 0) {
      result.push({ recipient, messages });
    }
  }
  return result;
}

// The whole week's digest in the house format, as the channel gets it.
function houseDigestMessages(monday, cons) {
  const list = weekendCons(cons, monday);
  if (list.length === 0) {
    return [];
  }
  const build = (group) => digestHouse(group, { promoUrl: promoUrl() });
  return splitDigest(list, build).map(build);
}

// What a resend would send, without sending: the messages, how many chats
// would get them, and whether there is a channel to post to.
export async function previewResend({ monday, cons }, overrides = {}) {
  const dependencies = withDefaults(overrides);
  const chats = await digestChats(monday, cons, dependencies);
  return { messages: houseDigestMessages(monday, cons), chatCount: chats.length, hasChannel: Boolean(dependencies.channelId()) };
}

// Sends one chat its digest. True when every part arrived.
async function resendToChat({ recipient, messages }, dependencies) {
  try {
    for (const message of messages) {
      await dependencies.sendRich(recipient.chatId, message);
    }
    return true;
  } catch (error) {
    console.warn(`[furst] digest resend failed for ${shortId(recipient.id)}: ${error.message}`);
    if (isChatGone(error)) {
      await forgetChat(recipient, dependencies);
    }
    return false;
  }
}

// Posts the digest to the channel again. True when every part arrived.
async function resendToChannel(monday, cons, dependencies) {
  try {
    for (const message of houseDigestMessages(monday, cons)) {
      await dependencies.sendRich(dependencies.channelId(), message);
    }
    return true;
  } catch (error) {
    console.warn(`[furst] channel digest resend failed: ${error.message}`);
    return false;
  }
}

// Sends the digest again to every chat that gets it, and to the channel when
// asked. Returns { sent, failed, channel }; channel is null when not asked.
export async function resendDigest({ monday, cons, includeChannel = false }, overrides = {}) {
  const dependencies = withDefaults(overrides);
  const counts = { sent: 0, failed: 0, channel: null };
  for (const batch of groups(await digestChats(monday, cons, dependencies), BATCH_SIZE)) {
    const results = await Promise.all(batch.map((chat) => resendToChat(chat, dependencies)));
    const sentCount = results.filter(Boolean).length;
    counts.sent += sentCount;
    counts.failed += results.length - sentCount;
  }
  if (includeChannel && dependencies.channelId()) {
    counts.channel = await resendToChannel(monday, cons, dependencies);
  }
  return counts;
}
