// /api/telegram/link?device=:id
//   POST    a one-time t.me deep link: tapping Start in the bot sends
//           "/start <token>" to the webhook, which links that chat to this
//           device. The token lives 10 minutes and works once.
//   DELETE  unlink: the chat keeps working as a standalone chat with the
//           prefs it had, and the device forgets it.
//
// The device must already exist (the site saves it with PUT /api/devices/:id
// first). Rate limited per IP like the device routes. POST needs a JSON
// content type (an empty {} body is fine), like every state-changing route.

import { ok, fail, route, guard, query, clientIp } from '../_lib/http.js';
import { devices, chats, linkTokens, kvConfigured, rateLimited } from '../_lib/kv.js';
import { isDeviceId, parsePrefs } from '../_lib/prefs.js';
import { telegramConfigured, botUsername } from '../_lib/telegram.js';

const RATE_LIMIT_PER_MINUTE = 60;

export default route('telegram/link', async (request, response) => {
  if (guard(request, response, ['POST', 'DELETE'])) {
    return;
  }
  if (!kvConfigured() || !telegramConfigured()) {
    return fail(response, 503, 'telegram_unavailable');
  }
  if (await rateLimited(clientIp(request), RATE_LIMIT_PER_MINUTE)) {
    return fail(response, 429, 'rate_limited');
  }
  const id = query(request, 'device');
  if (!isDeviceId(id)) {
    return fail(response, 400, 'bad_device');
  }
  const device = await devices.get(id);
  if (!device) {
    return fail(response, 404, 'unknown_device');
  }

  if (request.method === 'POST') {
    const token = await linkTokens.create(id);
    return ok(response, { url: `https://t.me/${botUsername()}?start=${token}` });
  }

  if (device.telegram) {
    const chat = await chats.get(String(device.telegram));
    if (chat && chat.device === id) {
      // Keep the settings the person had, so the bot does not go quiet.
      chat.prefs = parsePrefs(device.prefs);
      chat.device = null;
      chat.updatedAt = new Date().toISOString();
      await chats.set(String(device.telegram), chat);
    }
    device.telegram = null;
    device.updatedAt = new Date().toISOString();
    await devices.set(id, device);
  }
  return ok(response);
});
