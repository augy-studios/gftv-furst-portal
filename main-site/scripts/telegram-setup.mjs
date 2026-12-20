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

// Telegram accepts only these characters in a webhook secret. A secret with
// anything else (quotes, spaces, a stray line ending) would be refused below
// with a less helpful message.
const SECRET_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
if (!SECRET_PATTERN.test(secret)) {
  console.error(`TELEGRAM_WEBHOOK_SECRET may only use A-Z, a-z, 0-9, _ and -, up to 256 characters.
Check it has no quotes or spaces around it, in .env.local and in Vercel.`);
  process.exit(1);
}

const webhookUrl = `${site}/api/telegram/webhook`;

// Before telling Telegram anything, check that the site at this address is
// FURST and holds the same secret: send it an empty update with the secret,
// as Telegram would. The webhook ignores an empty update, so nothing changes.
async function checkWebhook() {
  let response;
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: '{}',
    });
  } catch (error) {
    console.error(`Could not reach ${webhookUrl}: ${error.message}`);
    process.exit(1);
  }
  if (response.status === 200) {
    console.log(`Checked ${webhookUrl}: the site is up and accepts this secret.`);
    return;
  }
  if (response.status === 404) {
    console.error(`${webhookUrl} answered 404 (not found).
This address is not serving FURST. Check SITE_URL (for staging, SITE_URL=https://staging.furst.globalfurry.tv)
and that the domain is attached to the FURST project in Vercel.`);
    process.exit(1);
  }
  if (response.status === 401) {
    console.error(`${webhookUrl} refused the secret (401).
TELEGRAM_WEBHOOK_SECRET here is not the same as in Vercel, or Vercel does not have it yet.
Make the two the same, redeploy in Vercel, and run this again.`);
    process.exit(1);
  }
  console.error(`${webhookUrl} answered ${response.status}. Check the Vercel logs, then run this again.`);
  process.exit(1);
}

await checkWebhook();

await callTelegram('setWebhook', {
  url: webhookUrl,
  secret_token: secret,
  allowed_updates: ['message', 'callback_query'],
  drop_pending_updates: false,
});
await callTelegram('setMyCommands', { commands });
console.log(`Webhook set to ${webhookUrl} with ${commands.length} commands.`);

// A plain summary of what Telegram now has, so a problem is easy to spot.
const info = await callTelegram('getWebhookInfo', {});
console.log('');
console.log(`Telegram sends messages to: ${info.url}`);
console.log(`Messages waiting to be delivered: ${info.pending_update_count}`);
if (info.last_error_message) {
  let when = 'at an unknown time';
  if (info.last_error_date) {
    when = new Date(info.last_error_date * 1000).toISOString();
  }
  console.log(`Last delivery error (${when}): ${info.last_error_message}`);
  console.log('An error from before this run can be ignored; send /start to the bot and run this again to check.');
} else {
  console.log('Last delivery error: none');
}
console.log('Now send /start to the bot.');
