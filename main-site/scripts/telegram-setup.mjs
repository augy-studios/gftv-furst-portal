// Points Telegram at the webhook and sets the bot's command menu.
// Run once after deploying, and again whenever the commands change:
//
//   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... node scripts/telegram-setup.mjs
//
// SITE_URL is optional (default https://furst.globalfurry.tv). The secret must
// be the same value the deployed function has in TELEGRAM_WEBHOOK_SECRET.

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const site = (process.env.SITE_URL || 'https://furst.globalfurry.tv').replace(/\/$/, '');

if (!token || !secret) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET.');
  process.exit(1);
}

async function call(method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.ok) {
    throw new Error(`${method} failed: ${response.status} ${JSON.stringify(body)}`);
  }
  return body.result;
}

const commands = [
  ['week', 'Furcons this week'],
  ['search', 'Find a furcon by name or country'],
  ['follow', 'Follow a furcon'],
  ['unfollow', 'Stop following a furcon'],
  ['following', 'Furcons you follow'],
  ['digest', 'Monday digest on or off'],
  ['bilingual', 'Digest in English and Chinese, on or off'],
  ['changes', 'Alerts for changes to followed cons'],
  ['reminders', 'Reminders before followed cons'],
  ['new', 'Alerts for new cons'],
  ['regions', 'Countries for the digest and new cons'],
  ['settings', 'Your settings'],
  ['language', 'Change the bot language'],
  ['unlink', 'Unlink from the website'],
  ['stop', 'Delete your data from the bot'],
  ['help', 'All commands'],
].map(([command, description]) => ({ command, description }));

await call('setWebhook', {
  url: `${site}/api/telegram/webhook`,
  secret_token: secret,
  allowed_updates: ['message', 'callback_query'],
  drop_pending_updates: false,
});
await call('setMyCommands', { commands });
console.log(`Webhook set to ${site}/api/telegram/webhook with ${commands.length} commands.`);
console.log(JSON.stringify(await call('getWebhookInfo', {}), null, 2));
