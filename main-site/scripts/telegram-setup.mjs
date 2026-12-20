// Points Telegram at the webhook and sets the bot's command menu.
// Run once after deploying, and again whenever the commands change. From
// main-site/, with the two values in a git-ignored .env.local file (works in
// every terminal, Windows included):
//
//   node --env-file=.env.local scripts/telegram-setup.mjs
//
// or with them set in the shell first (the root README shows PowerShell and
// Command Prompt too):
//
//   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... node scripts/telegram-setup.mjs
//
// SITE_URL is optional (default https://furst.globalfurry.tv). The secret must
// be the same value the deployed function has in TELEGRAM_WEBHOOK_SECRET.

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
let site = 'https://furst.globalfurry.tv';
if (process.env.SITE_URL) {
  site = process.env.SITE_URL;
}
// Drop a trailing slash so the webhook path below never gets a double slash.
site = site.replace(/\/$/, '');

if (!token || !secret) {
  console.error(`TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are not set.

Easiest, in any terminal: put these two lines in main-site/.env.local
  TELEGRAM_BOT_TOKEN=your-token
  TELEGRAM_WEBHOOK_SECRET=your-secret
then run, from main-site/:
  node --env-file=.env.local scripts/telegram-setup.mjs

Or in PowerShell (VS Code on Windows):
  $env:TELEGRAM_BOT_TOKEN = "your-token"
  $env:TELEGRAM_WEBHOOK_SECRET = "your-secret"
  node scripts/telegram-setup.mjs`);
  process.exit(1);
}

// Sends one request to the Telegram Bot API and returns its "result" field.
// Any failure throws, so a half-configured bot never looks like a success.
async function callTelegram(method, payload) {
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
  ['start', 'Welcome and how to get started'],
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

await callTelegram('setWebhook', {
  url: `${site}/api/telegram/webhook`,
  secret_token: secret,
  allowed_updates: ['message', 'callback_query'],
  drop_pending_updates: false,
});
await callTelegram('setMyCommands', { commands });
console.log(`Webhook set to ${site}/api/telegram/webhook with ${commands.length} commands.`);
console.log(JSON.stringify(await callTelegram('getWebhookInfo', {}), null, 2));
