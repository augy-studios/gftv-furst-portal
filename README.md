# GFTV FURST portal

**furst.globalfurry.tv**: every furry convention worldwide, with dates, status
and links, from GFTV FURST, Global Furry Television's furry convention status
tracker.

Visitors can search any con by name, region or country, browse this year,
next year and every year the sheet has, switch between a list and a calendar,
open a con for its dates, status and official link (website or socials), and
follow the cons they care about. Notifications come by web push, by Telegram,
or both: a Monday digest of the week's cons, changes to followed cons,
reminders before they start, and new cons in chosen regions. The site is an
installable PWA that keeps working offline with the last list it saw.

The home page greets visitors with HelloSmile, spotlights the next con to
start, and shows a strip of fursuit and plush photos from past cons and meets.
The photos come from GFTV News (globalfurrytv.news.blog) and gftv.asia. Each
shows the credit its source gives, or the GFTV outlet that published it when
the source names no one, and links to its source: the GFTV News story, or
HelloSpot for meet photos.

## How the data flows

```text
GFTV FURST Google Sheet
   |  02:00 SGT daily, OneLink GFTV's Vercel Cron (gftv-linktree, api/cron/furcons)
   v
Supabase: gftvonelink_furcons, gftvonelink_settings (furcons_sync)     <- owned by OneLink, read only here
   |
   |  GET /api/furcons (cached at the edge for 15 minutes)
   v
Browser: list, calendar, search; last good copy kept for offline use

   |  09:00 SGT daily, this project's Vercel Cron (api/cron/daily)
   v
Compare with gftvfurst_con_state -> log to gftvfurst_changes -> notify
   web push (Vercel KV devices) | Telegram chats | GFTV channel | staff alerts
```

FURST never reads the Google Sheet itself. OneLink already syncs it into the
shared Supabase project every night at 02:00 Singapore time, and FURST reads
that table. FURST's own cron runs seven hours later, finds what changed since
yesterday, and sends the notifications.

## Repository layout

| Path | What it is |
| --- | --- |
| `main-site/` | The Vercel project: static pages, CSS, ES modules, and serverless functions in `api/`. See [main-site/README.md](main-site/README.md). |
| `migrations/` | SQL to run once in the Supabase SQL editor. Never edited after being run; changes go in a new numbered file. |
| `docs/` | The GFTV specifications this site follows (theme, official bar, update bar, page tour, i18n, Telegram rich messages, liquid glass). |
| `tools/make-icons.py` | Draws the app icon, favicon and Windows tiles. |
| `SETUP.md` | What to enter in @BotFather for the bot's name, about text, description, picture, commands and settings. |

## Setup

Do these in order. Each step says how to check it worked.

### 1. Before you start

- OneLink GFTV (`augy-studios/gftv-linktree`) is deployed, its migration
  `019_furcons.sql` has been run, and its furcon sync has run at least once.
  FURST reads OneLink's tables, so it shows nothing until they are filled.
- You have the Supabase project both sites share ("UwU Apps"), the Vercel
  account, and access to the FURST Telegram bot in @BotFather.

### 2. Supabase

Open Supabase, SQL editor, and run
[`migrations/001_gftvfurst_schema.sql`](migrations/001_gftvfurst_schema.sql)
once. It creates three tables, all prefixed `gftvfurst_` and all with row
level security on and no policies, so only the server's service key can use
them:

- `gftvfurst_con_state`: yesterday's copy of each con, for spotting changes.
- `gftvfurst_changes`: the log of changes (new, status, dates, removed). The
  site shows it as "Recent updates".
- `gftvfurst_settings`: small state, such as the last cron run's summary.

Check: Table editor lists the three tables. The site works before this step
too (it just shows no recent updates), and the daily cron sends a staff alert
until the tables exist.

If the Vercel logs still say `could not read the change log (is migration 001
run?): PGRST205` after the tables exist, Supabase's API has not noticed the new
tables yet. Run this once in the SQL editor, and the next request finds them:

```sql
notify pgrst, 'reload schema';
```

Do the same after any later migration. The tables stay empty until the first
daily cron run (09:00 SGT), which records every con as its starting point;
changes show from the run after that.

### 3. Vercel project

1. New Project, import `augy-studios/gftv-furst-portal`.
2. **Root Directory: `main-site`**. Framework preset: Other. No build command,
   no output directory: the files are served as they are.
3. Domains: add `furst.globalfurry.tv` (or `staging.furst.globalfurry.tv`
   while the old FURST page still holds the main address). The site accepts
   requests from both addresses, so either works without code changes.
4. Node.js version 22 (set by `package.json`). Functions run in `sin1`
   (Singapore), set by `vercel.json`.

Then set the environment variables in steps 4 to 7. Every variable is listed,
with an explanation, in [`main-site/.env.example`](main-site/.env.example).
Set them for Production (and Preview if you use preview deployments), then
redeploy so the functions pick them up.

| Variable | Needed for | Required |
| --- | --- | --- |
| `SITE_URL` | The address links in notifications and Telegram messages open, e.g. `https://staging.furst.globalfurry.tv` while on staging. Requests are accepted from both the main and staging addresses either way | Yes |
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | Reading cons, the change log | Yes |
| `CRON_SECRET` | The daily cron | Yes |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | All notifications | For notifications |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push | For web push |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | The Telegram bot | For Telegram |
| `TELEGRAM_CHANNEL_ID`, `TELEGRAM_CHANNEL_URL` | Posting the Monday message to the GFTV channel | Optional |
| `TELEGRAM_STAFF_CHAT_ID` | Staff error alerts | Optional |
| `FURST_PROMO_URL` | Overriding the promo link | Optional |

`SUPABASE_URL` and `SUPABASE_SERVICE_KEY` come from Supabase, Project
Settings, API. Use the same project as OneLink. The service role key bypasses
row level security, so it only ever goes in Vercel, never in browser code.

### 4. Vercel KV (Upstash Redis)

Notification settings live in Upstash Redis, not Supabase: each browser's
choices, each Telegram chat's choices, one-time Telegram link codes, and
markers that stop the same notification being sent twice.

1. In the Vercel project: **Storage**, then **Create Database** (or Marketplace),
   then **Upstash for Redis**. Pick the Singapore region (`ap-southeast-1`) to
   sit next to the functions.
2. Connect it to this project for Production (and Preview if wanted). Vercel
   adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` by itself.
3. Already have an Upstash database from another GFTV or UwU Apps project? It
   can be shared: every key FURST writes starts with `gftvfurst:`, so it cannot
   collide with another project's keys. Connect the existing store instead of
   creating a new one.
4. Made the database on upstash.com directly instead? Copy its REST URL and
   token into `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Either
   pair works.

What is stored is kept small on purpose (see the site's privacy page): a
browser's notification choices are filed under a SHA-256 hash of its random
device key, never the key itself, and Telegram chats keep only their choices,
language and link, no names. Rate limit counters are filed under a hash of the
IP address.

Check: after redeploying, `https://furst.globalfurry.tv/api/config` answers
with `"push": { "enabled": ... }` and `"telegram": { "enabled": ... }`. With KV
missing, both are `false` and the alerts panel says alerts are not set up.

### 5. Web push (VAPID keys)

Browsers only accept push messages signed with the site's VAPID key pair.

1. On any computer with Node.js, run once:

   ```sh
   npx web-push generate-vapid-keys
   ```

2. Copy the two keys into `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.
3. Set `VAPID_SUBJECT` to a contact the push services can reach if something
   goes wrong, as `mailto:` or `https:`, for example
   `mailto:globalfurrytv@gmail.com`.
4. Mark `VAPID_PRIVATE_KEY` as Sensitive in Vercel. Redeploy.

**Generate the pair once and keep it.** A new pair makes every existing
browser subscription stop working, and every visitor would have to turn
notifications on again.

Check: `/api/config` shows `"push": { "enabled": true, "publicKey": "B..." }`.
On the site, open the bell, turn on "Notify this device", allow notifications,
then press **Send test**. A test notification should arrive within seconds.
On iPhone and iPad, web push only works once the site is added to the Home
Screen (Share, Add to Home Screen) and opened from there.

### 6. Daily cron

`vercel.json` schedules `GET /api/cron/daily` at `0 1 * * *`: 01:00 UTC,
which is 09:00 Singapore time, every day. It:

1. checks OneLink's last sync and alerts staff if it is more than 36 hours old
   or failed;
2. compares the current cons with yesterday's copy and logs what changed;
3. sends reminders (7 days before a followed con, and on its first day),
   changes to followed cons, and new cons in chosen regions;
4. on Mondays (Singapore time), sends the weekly digest and posts the "Furcons
   this weekend" message to the GFTV channel;
5. saves a summary of the run in `gftvfurst_settings` (`daily_run`).

Set `CRON_SECRET` to a long random string (`openssl rand -hex 32`). Vercel
Cron sends it as a bearer token, and the route refuses anything else. The
first run only records the current cons; changes are reported from the second
run on, so the first night does not announce 1,600 "new" cons.

Run it by hand (for example right after setup) with:

```sh
curl -H "Authorization: Bearer $CRON_SECRET" https://furst.globalfurry.tv/api/cron/daily
```

Check: the answer is `{"ok":true,...}`, and Vercel, Cron Jobs, shows the job.

### 7. Telegram bot

FURST uses the existing FURST Telegram bot, now driven by a webhook on this
site instead of the old Python program in `augy-studios/gftv-furstbot`.
The bot's profile in Telegram (name, about text, description, picture,
command menu and group settings) is set in @BotFather, as listed in
[SETUP.md](SETUP.md).

1. **Stop the old Python bot.** A Telegram bot delivers its updates to one
   place only. While `gftv-furstbot/telegram-bot` is still running somewhere,
   it competes with the webhook. Stop that process (and its service or
   scheduled task) for good.
2. **Get the token.** In Telegram, open @BotFather, `/mybots`, the FURST bot,
   **API Token**. Copy it into `TELEGRAM_BOT_TOKEN` (mark it Sensitive). If the
   token was ever committed or shared, press **Revoke current token** first
   and use the new one.
3. **Username.** Set `TELEGRAM_BOT_USERNAME` to the bot's username without the
   `@`. The site uses it for the "Chat with the bot" and "Also send to
   Telegram" links.
4. **Webhook secret.** Set `TELEGRAM_WEBHOOK_SECRET` to a random string of 1 to
   256 characters from `A-Z a-z 0-9 _ -`. This makes one in any terminal,
   Windows included:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Telegram sends it back on every update, and the
   webhook refuses any call without it.
5. **Redeploy**, so the function has the new variables.
6. **Point Telegram at the webhook and set the command menu.** The script
   needs the same token and secret as the deployed site. The easiest way,
   which works in every terminal (Windows PowerShell and Command Prompt,
   macOS and Linux), is a file:

   1. In `main-site/`, create a file called `.env.local` with these two
      lines, putting in your real values (no quotes, no spaces around `=`):

      ```
      TELEGRAM_BOT_TOKEN=123456:ABC-your-token
      TELEGRAM_WEBHOOK_SECRET=your-secret
      ```

      Git ignores every `.env` file except `.env.example`, so this file is
      never committed. Delete it afterwards if you prefer.
   2. In the terminal, go to `main-site/` and run:

      ```sh
      node --env-file=.env.local scripts/telegram-setup.mjs
      ```

   Or set the two values in the terminal itself. Each shell writes this
   differently, and the token then stays in the shell's history, so the file
   above is usually better.

   - **PowerShell** (VS Code's terminal on Windows):

     ```powershell
     $env:TELEGRAM_BOT_TOKEN = "123456:ABC-your-token"
     $env:TELEGRAM_WEBHOOK_SECRET = "your-secret"
     node scripts/telegram-setup.mjs
     ```

   - **Command Prompt** (`cmd`):

     ```bat
     set TELEGRAM_BOT_TOKEN=123456:ABC-your-token
     set TELEGRAM_WEBHOOK_SECRET=your-secret
     node scripts/telegram-setup.mjs
     ```

   - **macOS, Linux, Git Bash or WSL:**

     ```sh
     TELEGRAM_BOT_TOKEN=123456:ABC-your-token TELEGRAM_WEBHOOK_SECRET=your-secret node scripts/telegram-setup.mjs
     ```

   The site must already be deployed at its address (step 5). The script
   first sends the site an empty update with the secret, and stops with a
   plain explanation if the address is wrong (404) or the secret differs from
   Vercel's (401). Then it calls `setWebhook` with
   `https://furst.globalfurry.tv/api/telegram/webhook`, the secret, and
   `allowed_updates` of `message` and `callback_query`, sets the bot's command
   menu, and prints where Telegram now sends messages and its last delivery
   error. While the site is on staging, add
   `SITE_URL=https://staging.furst.globalfurry.tv` as a third line in the file
   (or a third variable), so Telegram calls the staging site. Run the script
   again when the site moves to its main address (with `SITE_URL` changed or
   removed), and whenever the command list changes.
7. **Check the webhook.** Open this address in a browser, with your token
   in place of `<TELEGRAM_BOT_TOKEN>` (the script in step 6 prints the same
   answer at the end):

   ```
   https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo
   ```

   `url` should be the address above, `pending_update_count` near 0, and there
   should be no `last_error_message`. Then send `/start` to the bot: it answers
   with the welcome and help.

**The GFTV channel (optional).** To post the Monday "Furcons this weekend"
message, always in the bilingual English and 华文 house format:

1. Add the bot to the channel as an administrator with permission to post.
2. Set `TELEGRAM_CHANNEL_ID` to `@channelname` for a public channel, or the
   numeric id (`-100...`) for a private one.
3. Set `TELEGRAM_CHANNEL_URL` to the channel's public link
   (`https://t.me/channelname`), so the site can link to it. Leave it blank
   for a private channel.

**Staff alerts (optional).** The cron tells staff when it fails, when the
migration is missing, or when OneLink's sync is stale. `TELEGRAM_STAFF_CHAT_ID`
takes one or more chats separated by commas:

- a group: add the bot to the group, send `/chatid` there, and use the number
  it answers (starts with `-100`);
- a person's DMs: they send `/chatid` to the bot in a private chat, and use
  that number;
- `@username` of a staff member who has messaged the bot at least once.

**Sending the digest again (staff).** `/resend`, sent to the bot in a chat
listed in `TELEGRAM_STAFF_CHAT_ID`, shows this week's "Furcons this weekend"
message and asks before sending it to anyone: to every Telegram subscriber, or
to the channel as well. Each subscriber gets it in their own language and
regions, and one tap sends once. In a staff group only the group's admins can
use it. The chat has to be listed by its number, not its `@username`. Web push
is not sent again.

**How people subscribe.** From the site: the bell, then **Also send to
Telegram**, opens the bot with a one-time code that links that chat to the
browser's choices (the chat then follows whatever is chosen on the site).
Or straight in the bot, with no site visit: `/start`, `/week`, `/follow`,
`/unfollow`, `/following`, `/digest`, `/bilingual`, `/changes`, `/reminders`,
`/new`, `/regions`, `/settings`, `/language`, `/unlink`, `/stop`, `/help`.
Nobody has to type anything after a command: `/digest` and the other on/off
commands answer with **On** and **Off** buttons, `/regions` with a button per
country, `/language` with a button per language, and `/follow` and `/unfollow`
with a list of cons to tap. Typing the value still works as a shortcut
(`/digest off`, `/regions sg my`, `/language zh`, `/follow sakura`). Typing a
con's name without a command searches for it.

**Message format.** Lists and help go out as Telegram Rich Messages
(`sendRichMessage`, per `docs/telethon-richmessage-retrofit.md`), with a plain
text copy sent instead whenever the rich send is refused, so every message
arrives either way. Rich Markdown shows a single newline as a space, so lines
within a block are joined with `<br>`. The Monday digest uses the bilingual house format by
default; each person can switch to their own language with `/bilingual`
or the "Bilingual Telegram digest" switch on the site.

**When the bot goes quiet:**

- `getWebhookInfo` shows `last_error_message: "Wrong response from the
  webhook: 401 Unauthorized"`: `TELEGRAM_WEBHOOK_SECRET` in Vercel does not
  match the secret given to `setWebhook`. Fix one, redeploy, run the setup
  script again.
- `url` is empty: the old Python bot (or something else) called
  `deleteWebhook` or is polling. Stop it and run the setup script again.
- The bot reads messages but never answers: `TELEGRAM_BOT_TOKEN` is missing or
  wrong in Vercel (the function logs say so).
- Channel posts missing: the bot is not an admin of the channel, or
  `TELEGRAM_CHANNEL_ID` is wrong. The cron's staff alert names the error.

## Local development

```sh
cd main-site
npm install
npm run dev      # http://localhost:4173, served from a fixture, no database needed
npm test         # unit tests (node:test)
npm run check-sw # every precached file exists, the worker never skips waiting on its own
npm run check-i18n
```

`npm run dev` serves the site with the same security headers as production
and answers `/api/furcons` from the fixture in `main-site/tests/fixtures/`,
so the list, calendar and details work offline from Supabase. Share links
(`/con/<id>`) and their preview cards (`/api/og`) are served from the same
fixture, so `http://localhost:4173/con/2026-9078eed44e` shows a con's preview
tags, and the `og:image` address in them opens its card. An address that
is not a page answers 404 with `404.html`, as Vercel does. Notifications
need the real services.

## Code style

This is an open source project meant to be read and handed over easily, so
the code follows a few strict rules:

- Names are whole English words in camelCase: no one-letter names (not even
  `i` in a loop) and no short forms such as `err`, `res`, `btn` or `msg`.
  Well-known acronyms (`id`, `url`, `api`, `json`, `html`) and the community
  words "con" and "furcon" are fine.
- No shorthand that hides a decision: no `condition ? a : b`, no `?.`, no
  `??`, no `||` or `&&` to pick a value. Write the `if` and `else` out.
- A comment above every exported or longer function, and at the top of every
  file, saying what it is for and why.
- No em dashes and no emoji in code or interface text (the Telegram house
  format message is the one deliberate exception).

## Licence

See [LICENSE](LICENSE). Contributors follow the
[Code of Conduct](CODE_OF_CONDUCT.md).
