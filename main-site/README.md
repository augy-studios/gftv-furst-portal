# main-site

The Vercel project for GFTV FURST at furst.globalfurry.tv. Static HTML, CSS
and ES modules with no build step, plus Node serverless functions under
`api/`. Setup, environment variables, Vercel KV, VAPID keys, the cron and the
Telegram bot are in the [project README](../README.md).

## Liquid glass

The header, the month headings, the offline banner, the country picker, the
search suggestions, the toast and the dialogs are liquid glass, to
[`docs/liquid-glass-spec.md`](../docs/liquid-glass-spec.md): they bend the page
behind them in Chromium, and are frosted with lit edges elsewhere. Cards are
content, so they stay plain. `js/glass-page.js`, `js/glass-blobs.js` and `css/liquid-glass.css` are
copied from the spec unchanged; `js/glass.js` says what is glass here. The
theme window has the Graphics setting: Low brings back plain frosted glass.

## Pages

| URL | File | Script |
| --- | --- | --- |
| `/` | `index.html` | `js/app.js` |
| `/con/<id>` | `index.html` with that con's link preview, served by `api/share.js` (rewrite in `vercel.json`); opens that con's details | `js/app.js`, `js/detail.js` |
| `/?view=calendar` | `index.html`, opens on the calendar | `js/app.js`, `js/calendar.js` |
| `/privacy` | `privacy.html` | `js/privacy.js` |
| `/about` | `about.html`: GFTV's notes on FURST and the advisory on how it labels Taiwan (`#taiwan`) | `js/about.js` |
| `/?q=<text>` | `index.html`, opens with that search filled in (the 404 page's search box sends it) | `js/app.js` |
| any address that does not exist | `404.html`, served with status 404 by Vercel and by the dev server | `js/notfound.js` |

All four pages share the same head, official bar, header, theme modal and
footer (with its About and Privacy links). Change them on all of them together. Every address in `404.html`
starts with `/`, since it is served at whatever address was asked for. Its
styles are the `.not-found` block in `css/app.css`.

The home page, top to bottom: the hero on a solid colour band (a "Hello! 哈喽!"
greeting with HelloSmile, search and the stat chips), the next furcon
spotlight, the photo strip, This week, Browse furcons, Recent updates and the
About card (GFTV's first four notes, linking to `/about`). When there is
nothing to show (no cons this week, no search results, nothing followed yet)
HelloSmile says so with a friendly line. Home-only styles are in
`css/home.css`; the spotlight and empty states are in `css/app.css`.

### Photos

`images/cons/` and `images/meets/` hold the 16 photos in the home photo strip,
fursuits and plush only. The convention photos come from GFTV News stories
(globalfurrytv.news.blog) and the meet photos from gftv.asia (GFTV's
HelloSpot meets). Every photo shows the credit its source gives, for example
"Photo: Blue Wendel (FurTimes)" or "Photo via Facebook"; where the source names
no one, the credit is the GFTV outlet that published it ("Photo: GFTV News",
"Photo: GFTV"). Each caption links to its source: the GFTV News story for con
photos, HelloSpot for meet photos. Add a photo only with its credit
and source link, and add it to `PRECACHE` in `sw.js`. In `index.html` an image
gives its address as `data-src`, not `src` (see `js/blob-image.js`). `images/hellosmile-256.webp`
and `hellosmile-512.webp` are the HelloSmile mascot.

## Browser modules (`js/`)

| File | What it does |
| --- | --- |
| `app.js` | Entry point of the home page: filters, search, views, routing, wiring everything below. |
| `privacy.js`, `about.js`, `notfound.js` | Entry points of the privacy page, the About page and the 404 page: the shared wiring only, plus the 404 page's search box, which goes to `/?q=<text>#browse`. |
| `spotlight.js` | The next furcon spotlight at the top of the page: picks the next con to start that is not called off, and shows a countdown ("Starts today", "in 3 days"). |
| `photos.js` | The home photo strip: each photo shown once, drifting slowly onwards in an endless loop (photos that pass out of sight move round to the far end, with no copies), and wrapping round when swiped by hand either way; its Pause and Play button; holding on hover, focus, touch and off screen; standing still with reduced motion. |
| `section-links.js` | Links to a part of the page (`#week`, `#browse`, Skip to content) scroll there without `#...` showing in the address bar. A notification link that arrives with `#week` or `#updates` still lands there (and again once the list has drawn, unless the visitor has scrolled by then), and the address is then tidied. |
| `data.js` | Loads `/api/furcons`, keeps the last good copy in localStorage for offline use. |
| `format.js` | Dates (Singapore conventions, `en-SG` and `zh-SG`), countdowns, status names, country names and the where line. Taiwan's shown name always has an asterisk (`countryName`: "Taiwan*", "台湾*"); `plainCountryName` is the name without it, for search and comparisons. |
| `linked-text.js` | Translated text with links in its `{placeholders}` (`data-linked-text`, links marked `data-slot`), such as the About notes' email address. |
| `list.js`, `calendar.js`, `detail.js` | The list view (20 cons a page, with Previous, page numbers and Next under it), the month calendar, and a con's details dialog (with `.ics` download and share). |
| `pages.js` | Page arithmetic for the browse list: page count, which cons a page shows, which page numbers to draw. Pure, tested in `tests/pages.test.js`. |
| `follows.js` | The cons this browser follows (localStorage, up to 200). |
| `alerts.js` | The notifications panel: web push, what to send, Telegram linking, test, turn off. |
| `tour.js` | The first-visit page tour (`docs/page-tour-spec.md`). |
| `theme.js`, `prepaint.js`, `theme-modal.js` | Colour theme and light, dark or time-based mode (`docs/gftv-theme.md`). |
| `official-bar.js`, `update-bar.js` | The official GFTV bar and the "new version ready" bar. |
| `icons.js`, `ui.js`, `analytics.js` | Inline SVG icons and flags, dialogs and toasts, Google Analytics. |
| `blob-image.js` | Every image is shown from a `blob:` URL, never its real address: markup and code write the address as `data-src` (and `data-srcset`), and this fetches each address once per page and puts an object URL in `src`. It watches the page for images added later, loads `loading="lazy"` ones as they come near the screen, and loads everything inside a `data-load-together` element (the photo strip) together. Each page's entry module calls `startBlobImages()`. |

Language files and the switcher are in `assets/i18n/`. English (`en.json`) is
the source of truth; `zh` is Singapore Chinese (华文), plus `ms`, `ta`, `tl` and
`id`. Every file has exactly the same keys; `npm run check-i18n` checks it.
Server messages (push notifications and the Telegram bot) use the same files
through `api/_lib/i18n-server.js`.

## API (`api/`)

| Route | What it does |
| --- | --- |
| `GET /api/furcons` | Every con, this week's cons and recent changes, from OneLink's table. Only the fields the page uses. |
| `GET /api/config` | Whether web push and Telegram are set up, the VAPID public key, the bot's username. |
| `PUT /api/devices/:id` | Save this browser's notification choices (and push subscription). Answers only `{ ok, prefs, telegramLinked }`. |
| `DELETE /api/devices/:id` | Forget this browser entirely. |
| `POST /api/devices/:id?action=test` | Send a test notification to this browser and its linked Telegram chat. |
| `POST`, `DELETE /api/telegram/link?device=:id` | Make a one-time Telegram link, or unlink. |
| `GET /api/calendar.ics?ids=...` or `?countries=...` | A calendar feed of upcoming cons. |
| `POST /api/telegram/webhook` | Telegram updates. Refused without the webhook secret. |
| `GET /api/cron/daily` | The daily job, 09:00 Singapore time. Refused without `CRON_SECRET`. |
| `GET /con/<id>` (`api/share.js`) | The home page with one con's title, description and card image in its `<head>`, for link previews. Unknown con: the plain home page with 404. |
| `GET /api/og?id=<id>&v=<version>` | That con's preview card, a 1200 x 630 PNG (satori and resvg). Unknown con or a failure: redirect to `GFC-main.png`. |

The device id a browser sends is its private key: the server only ever stores
a SHA-256 hash of it, and every device route reads or changes only the record
for that key. No route lists or searches other devices or chats. Shared code
lives in `api/_lib/`.

Country names in server messages (share pages, preview cards, Telegram, the
calendar feed) come from `api/_lib/countries.js`, which gives Taiwan its
asterisk the same way `js/format.js` does in the browser. Nothing the site or
the API sends links to or names the Google Sheet behind OneLink's table.

Link previews: `api/_lib/share.js` builds the share page's meta tags and the
English facts (dates, country, status); `api/_lib/og-card.js` draws the card in
the hero band's colours with `assets/fonts/ProximaNova-Regular.otf` (the site
font converted from woff2, since satori's font reader fails on the woff2's
`ltag` table) and the flags in `assets/flags/`. Letters the font lacks
(Chinese, Japanese, Thai and so on) are fetched from Google Fonts while
drawing. The card's address carries a version made from everything it shows,
so a changed con gets a new image; change `CARD_DESIGN` in `share.js` after
changing the card's look.

## Telegram bot commands

`/start`, `/help`, `/week`, `/follow`, `/unfollow`, `/following`, `/digest`,
`/bilingual`, `/changes`, `/reminders`, `/new`, `/regions`, `/settings`,
`/language`, `/unlink`, `/stop`, and `/chatid` (for setting up staff alerts).
Typing a con's name with no command searches (`/search <name>` does the same).

A command that takes a value answers with buttons when sent alone: On and Off
for the on/off commands, a button per country for `/regions`, a button per
language for `/language`, the soonest cons for `/follow`, and the followed cons
for `/unfollow`. A tap changes the setting and edits that message in place.
Typing the value is still a shortcut: `/digest off`, `/regions sg my`,
`/regions all`, `/language zh`, `/follow <name>`, `/unfollow <name>`.
The buttons send `set:<command>:on|off`, `reg:<code>` or `reg:all`,
`lang:<code>`, `f:<con id>` and `u:<con id>` (see `api/telegram/webhook.js`).

A chat linked from the site follows the choices made on the site; its
commands and buttons say so and suggest `/unlink`, which lets it manage its own.
`scripts/telegram-setup.mjs` registers the webhook and the command menu.

## Offline

`sw.js` precaches every page, script, style, language file, the font, the
icons, HelloSmile and the photo strip images. `/api/furcons` is fetched network first and falls back to the last
copy; flags are saved the first time they are shown. A new version never
takes over by itself: the update bar asks first (`docs/update-bar-spec.md`).
**Bump `VERSION` in `sw.js` on every change to the site**, or nobody is told
about it. `npm run check-sw` checks the precache list and the waiting rule.

## GFTV specifications followed

`docs/gftv-theme.md` (with the Proxima Nova and time-based mode retrofits),
`docs/gftv-official.md`, `docs/update-bar-spec.md`, `docs/page-tour-spec.md`,
`docs/i18n-retrofit-spec.md`, and `docs/telethon-richmessage-retrofit.md`
(adapted to the Bot API for the webhook bot).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Local server on port 4173 with production headers, data from `tests/fixtures/`, including `/con/<id>` share pages and `/api/og` cards. |
| `npm test` | Unit tests for the API, notifications and the bot. |
| `npm run check-sw` | Service worker checks. |
| `npm run check-i18n` | Language files have identical keys. |
| `node --env-file=.env.local scripts/telegram-setup.mjs` | Point the bot at the webhook and set its commands (token and secret in a git-ignored `.env.local`; see the root README for PowerShell). |
