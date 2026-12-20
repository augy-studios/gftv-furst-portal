// /api/telegram/link?device=:id
//   POST    a one-time t.me deep link: tapping Start in the bot sends
//           "/start <token>" to the webhook, which links that chat to this
//           device. The token lives 10 minutes and works once. Answers
//           { ok, url }.
//   DELETE  unlink: the chat keeps working as a standalone chat with the
//           prefs it had, and the device forgets it. Answers { ok }.
//
// The device must already exist (the site saves it with PUT /api/devices/:id
// first). Only the hash of the device id is stored, in the token and in KV.
// Rate limited per IP like the device routes. POST needs a JSON content type
// (an empty {} body is fine), like every state-changing route.

import { ok, fail, route, guard, query, clientIp } from '../_lib/http.js';
import { devices, chats, linkTokens, deviceKey, keyValueStoreConfigured, rateLimited } from '../_lib/kv.js';
import { isDeviceId, parsePrefs } from '../_lib/prefs.js';
import { telegramConfigured, botUsername } from '../_lib/telegram.js';

const RATE_LIMIT_PER_MINUTE = 60;

export default route('telegram/link', async (request, response) => {
  if (guard(request, response, ['POST', 'DELETE'])) {
    return;
  }
  if (!keyValueStoreConfigured() || !telegramConfigured()) {
    fail(response, 503, 'telegram_unavailable');
    return;
  }
  if (await rateLimited(clientIp(request), RATE_LIMIT_PER_MINUTE)) {
    fail(response, 429, 'rate_limited');
    return;
  }
  const deviceId = query(request, 'device');
  if (!isDeviceId(deviceId)) {
    fail(response, 400, 'bad_device');
    return;
  }
  const key = deviceKey(deviceId);
  const device = await devices.get(key);
  if (!device) {
    fail(response, 404, 'unknown_device');
    return;
  }

  if (request.method === 'POST') {
    const token = await linkTokens.create(key);
    ok(response, { url: `https://t.me/${botUsername()}?start=${token}` });
    return;
  }
  await unlinkChat(device, key);
  ok(response);
});

// Releases the chat from the device. The chat keeps the settings the person
// had, so the bot does not go quiet.
async function unlinkChat(device, key) {
  if (!device.telegram) {
    return;
  }
  const chatId = String(device.telegram);
  const chat = await chats.get(chatId);
  if (chat && chat.device === key) {
    chat.prefs = parsePrefs(device.prefs);
    chat.device = null;
    chat.updatedAt = new Date().toISOString();
    await chats.set(chatId, chat);
  }
  device.telegram = null;
  device.updatedAt = new Date().toISOString();
  await devices.set(key, device);
}
