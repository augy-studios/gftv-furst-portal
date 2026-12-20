// GET /api/config: what the Alerts panel may offer on this deployment.
// Public, no secrets: the VAPID public key is meant to be shared.

import { ok, route, guard } from './_lib/http.js';
import { optionalEnv } from './_lib/env.js';
import { kvConfigured } from './_lib/kv.js';
import { pushConfigured, publicKey } from './_lib/push.js';

function channelUrl() {
  const url = optionalEnv('TELEGRAM_CHANNEL_URL');
  if (/^https:\/\/t\.me\/[A-Za-z0-9_+/-]+$/.test(url)) {
    return url;
  }
  return null;
}

export default route('config', async (request, response) => {
  if (guard(request, response, ['GET'])) {
    return;
  }
  const username = optionalEnv('TELEGRAM_BOT_USERNAME').replace(/^@/, '');
  const telegramEnabled = kvConfigured() && Boolean(optionalEnv('TELEGRAM_BOT_TOKEN')) && Boolean(username);
  const pushEnabled = pushConfigured();

  response.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
  ok(response, {
    push: { enabled: pushEnabled, publicKey: pushEnabled ? publicKey() : null },
    telegram: { enabled: telegramEnabled, username: telegramEnabled ? username : null },
    channel: channelUrl(),
  });
});
