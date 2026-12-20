// /api/devices/:id
//   PUT                 store this device's push subscription, prefs and locale
//   DELETE              forget the device (and unlink its Telegram chat)
//   POST ?action=test   send a test web push and/or Telegram message
//
// The device id is a random UUID the browser made; knowing it is the only
// credential, like sg-psi. Rate limited per IP.

import { ok, fail, route, guard, readJson, query, clientIp } from '../_lib/http.js';
import { devices, chats, kvConfigured, rateLimited } from '../_lib/kv.js';
import { parsePrefs, parseSubscription, parseLocale, isDeviceId, ValidationError } from '../_lib/prefs.js';
import { pushConfigured, sendPush } from '../_lib/push.js';
import { sendTelegram } from '../_lib/telegram.js';
import { tServer } from '../_lib/i18n-server.js';

const RATE_LIMIT_PER_MINUTE = 60;

export default route('devices', async (request, response) => {
  if (guard(request, response, ['PUT', 'DELETE', 'POST'])) {
    return;
  }
  if (!kvConfigured()) {
    fail(response, 503, 'alerts_unavailable');
    return;
  }
  if (await rateLimited(clientIp(request), RATE_LIMIT_PER_MINUTE)) {
    fail(response, 429, 'rate_limited');
    return;
  }
  const id = query(request, 'id');
  if (!isDeviceId(id)) {
    fail(response, 400, 'bad_device');
    return;
  }

  if (request.method === 'PUT') {
    await putDevice(request, response, id);
  } else if (request.method === 'DELETE') {
    await deleteDevice(response, id);
  } else {
    await postDevice(request, response, id);
  }
});

async function putDevice(request, response, id) {
  const body = await readJson(request, response);
  if (!body) {
    return;
  }
  let subscription;
  let prefs;
  try {
    subscription = parseSubscription(body.subscription);
    prefs = parsePrefs(body.prefs);
  } catch (cause) {
    if (cause instanceof ValidationError) {
      fail(response, 400, 'invalid', { detail: cause.message });
      return;
    }
    throw cause;
  }
  const existing = await devices.get(id);
  let telegram = null;
  if (existing && existing.telegram) {
    telegram = existing.telegram;
  }
  const device = { subscription, prefs, locale: parseLocale(body.locale), telegram, updatedAt: new Date().toISOString() };
  await devices.set(id, device);
  ok(response, { prefs, telegram: Boolean(telegram) });
}

async function deleteDevice(response, id) {
  const existing = await devices.get(id);
  if (existing && existing.telegram) {
    const chat = await chats.get(existing.telegram);
    if (chat) {
      chat.device = null;
      chat.updatedAt = new Date().toISOString();
      await chats.set(existing.telegram, chat);
    }
  }
  await devices.delete(id);
  response.statusCode = 204;
  response.setHeader('Cache-Control', 'no-store');
  response.end();
}

async function postDevice(request, response, id) {
  if (query(request, 'action') !== 'test') {
    fail(response, 400, 'bad_request');
    return;
  }
  const device = await devices.get(id);
  if (!device) {
    fail(response, 404, 'not_found');
    return;
  }
  const locale = parseLocale(device.locale);
  const sent = { push: false, telegram: false };

  if (device.subscription && pushConfigured()) {
    const result = await sendPush(
      device,
      { title: tServer(locale, 'push.test.title'), body: tServer(locale, 'push.test.body'), url: '/', tag: 'furst-test' },
      { ttl: 300, urgency: 'high', deviceId: id }
    );
    sent.push = result === 'sent';
  }
  if (device.telegram) {
    try {
      await sendTelegram(device.telegram, tServer(locale, 'bot.test'));
      sent.telegram = true;
    } catch (cause) {
      console.error('[furst] telegram test failed:', cause.message || cause);
    }
  }
  ok(response, { sent });
}
