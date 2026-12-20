// GET /api/config: what the Alerts panel may offer on this deployment.
// Public, no secrets: the VAPID public key is meant to be shared.

import { ok, route, guard } from './_lib/http.js';
import { optionalEnv } from './_lib/env.js';
import { keyValueStoreConfigured } from './_lib/kv.js';
import { pushConfigured, publicKey } from './_lib/push.js';

// The public t.me link of the channel, or null when unset or not a t.me link.
function channelUrl() {
  const url = optionalEnv('TELEGRAM_CHANNEL_URL');
  if (/^https:\/\/t\.me\/[A-Za-z0-9_+/-]+$/.test(url)) {
    return url;
  }
  return null;
}

// Answers with exactly the flags and public keys the Alerts panel needs.
export default route('config', async (request, response) => {
  if (guard(request, response, ['GET'])) {
    return;
  }
  const username = optionalEnv('TELEGRAM_BOT_USERNAME').replace(/^@/, '');
  const telegramEnabled = keyValueStoreConfigured() && Boolean(optionalEnv('TELEGRAM_BOT_TOKEN')) && Boolean(username);
  const pushEnabled = pushConfigured();
  const config = {
    push: { enabled: pushEnabled, publicKey: null },
    telegram: { enabled: telegramEnabled, username: null },
    channel: channelUrl(),
  };
  if (pushEnabled) {
    config.push.publicKey = publicKey();
  }
  if (telegramEnabled) {
    config.telegram.username = username;
  }

  response.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
  ok(response, config);
});
