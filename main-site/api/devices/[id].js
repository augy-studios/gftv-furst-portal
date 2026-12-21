// /api/devices/:id
//   PUT                 store this device's push subscription, prefs and locale
//   DELETE              forget the device (and unlink its Telegram chat)
//   POST ?action=test   send a test web push and/or Telegram message
//
// The device id is a random UUID the browser made and keeps private; knowing
// it is the only credential, like sg-psi. The record is stored under a hash of
// it (kv.js deviceKey), and every call reads or writes only that one record.
// Rate limited per IP.
//
// What the answers carry (and nothing more):
//   PUT     { ok, prefs, telegramLinked }
//   POST    { ok, sent: { push, telegram } }
//   DELETE  204 with no body
// The push subscription, the Telegram chat id and the update time never leave
// the server. Errors are short codes; the reason goes to the log.

import { ok, fail, route, guard, readJson, query, clientIp } from '../_lib/http.js';
import { devices, chats, deviceKey, keyValueStoreConfigured, rateLimited } from '../_lib/kv.js';
import { parsePrefs, parseSubscription, parseLocale, isDeviceId, ValidationError } from '../_lib/prefs.js';
import { pushConfigured, sendPush } from '../_lib/push.js';
import { sendTelegram } from '../_lib/telegram.js';
import { tServer } from '../_lib/i18n-server.js';

const RATE_LIMIT_PER_MINUTE = 60;
const TEST_PUSH_TIME_TO_LIVE_SECONDS = 300;

// Handles one device: GET reads prefs, PUT saves them, POST ?action=test sends a test, DELETE forgets the device.
export default route('devices', async (request, response) => {
  if (guard(request, response, ['PUT', 'DELETE', 'POST'])) {
    return;
  }
  if (!keyValueStoreConfigured()) {
    fail(response, 503, 'alerts_unavailable');
    return;
  }
  if (await rateLimited(clientIp(request), RATE_LIMIT_PER_MINUTE)) {
    fail(response, 429, 'rate_limited');
    return;
  }
  const deviceId = query(request, 'id');
  if (!isDeviceId(deviceId)) {
    fail(response, 400, 'bad_device');
    return;
  }
  // From here on only the hash is used, so the raw id cannot reach the store.
  const key = deviceKey(deviceId);

  if (request.method === 'PUT') {
    await putDevice(request, response, key);
  } else if (request.method === 'DELETE') {
    await deleteDevice(response, key);
  } else {
    await postDevice(request, response, key);
  }
});

// Saves the device and answers with the prefs as they were stored, and whether
// a Telegram chat is linked. The existing Telegram link is kept.
async function putDevice(request, response, key) {
  const body = await readJson(request, response);
  if (!body) {
    return;
  }
  // A subscription the server can't accept (for example from a push service it does
  // not know) gets its own code, so the panel can tell it apart from a bad prefs field.
  let subscription;
  try {
    subscription = parseSubscription(body.subscription);
  } catch (cause) {
    if (cause instanceof ValidationError) {
      console.warn('[furst] device subscription rejected:', cause.message);
      fail(response, 400, 'bad_subscription');
      return;
    }
    throw cause;
  }
  let prefs;
  try {
    prefs = parsePrefs(body.prefs);
  } catch (cause) {
    if (cause instanceof ValidationError) {
      console.warn('[furst] device rejected:', cause.message);
      fail(response, 400, 'invalid');
      return;
    }
    throw cause;
  }
  const existing = await devices.get(key);
  let telegram = null;
  if (existing && existing.telegram) {
    telegram = existing.telegram;
  }
  const device = { subscription, prefs, locale: parseLocale(body.locale), telegram, updatedAt: new Date().toISOString() };
  await devices.set(key, device);
  ok(response, { prefs, telegramLinked: Boolean(telegram) });
}

// Forgets the device. Its linked chat, if any, keeps working on its own.
async function deleteDevice(response, key) {
  const existing = await devices.get(key);
  if (existing && existing.telegram) {
    const chat = await chats.get(String(existing.telegram));
    // Only release the chat if it is still linked to this device.
    if (chat && chat.device === key) {
      chat.device = null;
      chat.updatedAt = new Date().toISOString();
      await chats.set(String(existing.telegram), chat);
    }
  }
  await devices.delete(key);
  response.statusCode = 204;
  response.setHeader('Cache-Control', 'no-store');
  response.end();
}

// Sends a test message to this device's push subscription and linked chat.
async function postDevice(request, response, key) {
  if (query(request, 'action') !== 'test') {
    fail(response, 400, 'bad_request');
    return;
  }
  const device = await devices.get(key);
  if (!device) {
    fail(response, 404, 'not_found');
    return;
  }
  const locale = parseLocale(device.locale);
  const sent = { push: false, telegram: false };

  if (device.subscription && pushConfigured()) {
    const payload = { title: tServer(locale, 'push.test.title'), body: tServer(locale, 'push.test.body'), url: '/', tag: 'furst-test' };
    const result = await sendPush(device, payload, { timeToLive: TEST_PUSH_TIME_TO_LIVE_SECONDS, urgency: 'high', deviceKey: key });
    sent.push = result === 'sent';
  }
  if (device.telegram) {
    try {
      await sendTelegram(device.telegram, tServer(locale, 'bot.test'));
      sent.telegram = true;
    } catch (cause) {
      console.error('[furst] telegram test failed:', describeError(cause));
    }
  }
  ok(response, { sent });
}

function describeError(cause) {
  if (cause && cause.message) {
    return cause.message;
  }
  return String(cause);
}
