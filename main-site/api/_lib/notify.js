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

import { devices as deviceStore, chats as chatStore, markSent } from './kv.js';
import { sendPush, pushConfigured } from './push.js';
import { sendRichTelegram, channelId, telegramConfigured } from './telegram.js';
import { tServer } from './i18n-server.js';
import { optionalEnv } from './env.js';
import {
  DEFAULT_PROMO_URL,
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

const BATCH = 50;
const PUSH_ICON = '/GFC-192.png';

function promoUrl() {
  return optionalEnv('FURST_PROMO_URL', DEFAULT_PROMO_URL) || DEFAULT_PROMO_URL;
}

// Splits a list into groups of `size`.
function groups(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) {
    out.push(list.slice(i, i + size));
  }
  return out;
}

// Works out what one recipient should hear today. Pure: returns
// [{ key, push: payload, telegram: { markdown, fallback } }]; `key` is the
// dedupe key without the recipient or channel. recipient = { prefs, locale }.
export function buildMessages(recipient, ctx) {
  const { prefs, locale } = recipient;
  const { today, weekday, cons, changes, t = tServer } = ctx;
  const opts = { locale, t };
  const items = [];

  // Monday digest.
  if (weekday === 1 && prefs.digest) {
    const list = weekendCons(cons, today, prefs.digestRegions);
    if (list.length > 0) {
      items.push({
        key: `digest:${today}`,
        push: toPush(digestNotice(list, opts)),
        telegram: digestTelegram(list, { bilingual: prefs.digestBilingual, locale, t, promoUrl: ctx.promoUrl || DEFAULT_PROMO_URL }),
      });
    }
  }

  // Status and date changes of followed cons, one notice per con.
  if (prefs.changes && prefs.follows.length > 0) {
    const followed = new Set(prefs.follows);
    const byCon = new Map();
    for (const change of changes) {
      if ((change.kind === 'status' || change.kind === 'dates') && followed.has(change.conId)) {
        if (!byCon.has(change.conId)) {
          byCon.set(change.conId, []);
        }
        byCon.get(change.conId).push(change);
      }
    }
    for (const [conId, list] of byCon) {
      const n = changeNotice(list, opts);
      items.push({ key: `chg:${conId}:${list.map((c) => c.kind).join('+')}:${today}`, push: toPush(n), telegram: toTelegram(n) });
    }
  }

  // Reminders: 7 days ahead, and on the day.
  if (prefs.reminders && prefs.follows.length > 0) {
    const due = reminderCons(cons, prefs.follows, today);
    for (const [when, list] of [['week', due.week], ['today', due.today]]) {
      for (const con of list) {
        const n = reminderNotice(con, when, opts);
        items.push({ key: `rem:${con.id}:${when}:${con.start_date}`, push: toPush(n), telegram: toTelegram(n) });
      }
    }
  }

  // New cons in the regions this recipient picked, in one message.
  if (prefs.newCons) {
    const fresh = changes.filter((change) => {
      if (change.kind !== 'new') {
        return false;
      }
      return prefs.newRegions.length === 0 || prefs.newRegions.includes(String(change.country || '').toLowerCase());
    });
    if (fresh.length > 0) {
      const n = newNotice(fresh, { ...opts, today });
      items.push({ key: `new:${today}`, push: toPush(n), telegram: toTelegram(n) });
    }
  }
  return items;
}

// Every recipient: devices (push, plus their linked Telegram chat) and
// standalone chats (not linked to a living device). Linked chats are reached
// through their device so they hear each message once, with the device's prefs.
export function collectRecipients(deviceEntries, chatEntries) {
  const chatById = new Map(chatEntries.map(([id, chat]) => [String(id), chat]));
  const deviceById = new Map(deviceEntries);
  const recipients = [];
  for (const [id, device] of deviceEntries) {
    if (!device || !device.prefs) {
      continue;
    }
    const chatId = device.telegram !== null && device.telegram !== undefined ? String(device.telegram) : null;
    const chat = chatId ? chatById.get(chatId) : null;
    recipients.push({
      id: `d:${id}`,
      deviceId: id,
      device,
      prefs: device.prefs,
      locale: device.locale || 'en',
      chatId,
      chatLocale: chat && chat.locale ? chat.locale : device.locale || 'en',
    });
  }
  for (const [id, chat] of chatEntries) {
    if (!chat || !chat.prefs) {
      continue;
    }
    if (chat.device && deviceById.has(chat.device)) {
      continue;
    }
    recipients.push({ id: `c:${id}`, deviceId: null, device: null, prefs: chat.prefs, locale: chat.locale || 'en', chatId: String(id), chatLocale: chat.locale || 'en' });
  }
  return recipients;
}

function emptyCounts() {
  return { recipients: 0, push: { sent: 0, dropped: 0, failed: 0 }, telegram: { sent: 0, failed: 0 }, channel: { digest: false, changes: false } };
}

async function deliver(recipient, ctx, counts, deps) {
  const canPush = Boolean(recipient.device && recipient.device.subscription) && deps.pushOn;
  const canTelegram = Boolean(recipient.chatId) && deps.telegramOn;
  if (!canPush && !canTelegram) {
    return;
  }
  counts.recipients += 1;

  if (canPush) {
    for (const item of buildMessages({ prefs: recipient.prefs, locale: recipient.locale }, ctx)) {
      if (!(await deps.markSent(`${recipient.id}:push:${item.key}`))) {
        continue;
      }
      const result = await deps.sendPush(recipient.device, { ...item.push, icon: PUSH_ICON }, { deviceId: recipient.deviceId });
      counts.push[result] = (counts.push[result] || 0) + 1;
      if (result === 'dropped') {
        break;
      }
    }
  }
  if (canTelegram) {
    for (const item of buildMessages({ prefs: recipient.prefs, locale: recipient.chatLocale }, ctx)) {
      if (!(await deps.markSent(`${recipient.id}:tg:${item.key}`))) {
        continue;
      }
      try {
        await deps.sendRich(recipient.chatId, item.telegram);
        counts.telegram.sent += 1;
      } catch (error) {
        counts.telegram.failed += 1;
        console.warn(`[furst] telegram to ${recipient.chatId}: ${error.message}`);
      }
    }
  }
}

// The channel is public and always bilingual: the Monday digest, and one
// summary of the day's new, status and date changes.
async function postChannel(ctx, counts, deps) {
  const channel = deps.channelId();
  if (!channel || !deps.telegramOn) {
    return;
  }
  if (ctx.weekday === 1) {
    const list = weekendCons(ctx.cons, ctx.today);
    if (list.length > 0 && (await deps.markSent(`channel:digest:${ctx.today}`))) {
      await deps.sendRich(channel, digestHouse(list, { promoUrl: ctx.promoUrl }));
      counts.channel.digest = true;
    }
  }
  const notable = ctx.changes.filter((c) => c.kind === 'new' || c.kind === 'status' || c.kind === 'dates');
  if (notable.length > 0 && (await deps.markSent(`channel:changes:${ctx.today}`))) {
    await deps.sendRich(channel, channelChangesTelegram(notable, { t: ctx.t }));
    counts.channel.changes = true;
  }
}

// { today, weekday (SGT 0..6), cons (DB rows), changes (from diffCons) } -> counts.
export async function runNotifications({ today, weekday, cons, changes }, overrides = {}) {
  const deps = {
    devices: deviceStore,
    chats: chatStore,
    markSent,
    sendPush,
    sendRich: sendRichTelegram,
    channelId,
    pushOn: pushConfigured(),
    telegramOn: telegramConfigured() || Boolean(optionalEnv('TELEGRAM_BOT_TOKEN')),
    ...overrides,
  };
  const ctx = { today, weekday, cons, changes, t: deps.t || tServer, promoUrl: promoUrl() };
  const counts = emptyCounts();

  const [deviceEntries, chatEntries] = await Promise.all([deps.devices.all(), deps.chats.all()]);
  const recipients = collectRecipients(deviceEntries, chatEntries);

  for (const batch of groups(recipients, BATCH)) {
    await Promise.all(batch.map((recipient) => deliver(recipient, ctx, counts, deps).catch((error) => {
      console.warn(`[furst] notify ${recipient.id}: ${error.message}`);
    })));
  }
  try {
    await postChannel(ctx, counts, deps);
  } catch (error) {
    console.warn(`[furst] channel post: ${error.message}`);
  }
  return counts;
}
