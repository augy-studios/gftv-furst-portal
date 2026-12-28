# Setting up the FURST bot in BotFather

What to enter in [@BotFather](https://t.me/BotFather) for the GFTV FURST
Telegram bot. This covers only the bot's profile in Telegram. The webhook,
tokens and Vercel variables are in the root [README](README.md), section
**7. Telegram bot**.

In BotFather, send `/mybots`, pick the FURST bot, then use **Edit Bot** for
each item below. Each item also has a command (shown in brackets), which asks
you to pick the bot and then send the new value.

Copy the text exactly as it is inside each box. Telegram's length limits are
noted beside each one, and every text below fits.

## 1. Name (`/setname`)

The bold name at the top of the chat and in chat lists. Up to 64 characters.

```text
GFTV FURST
```

## 2. About (`/setabouttext`)

The short line on the bot's profile page, and the text shown when someone
shares the bot. Up to 120 characters (this one is 105).

```text
Furry convention dates, status and links worldwide, with a Monday digest and alerts. furst.globalfurry.tv
```

## 3. Description (`/setdescription`)

The "What can this bot do?" text people see in an empty chat, before they
press **Start**. Up to 512 characters (this one is 408). Paste it as one
message, blank lines included.

```text
GFTV FURST, the furry convention status tracker.

See which furcons are on this week, find any con by typing its name, country or year, and follow the ones you care about.

/week - furcons this week
/follow - alerts when a con's status or dates change, and reminders before it starts
/digest - every Monday, the furcons of the coming week, in English, or English and 华文

Also on the web: furst.globalfurry.tv
```

## 4. Profile picture (`/setuserpic`)

Send `main-site/GFC-512.png` from this repository as a **photo** (not as a
file). It is the FURST app icon: the globe, red paw pin and green tick over
the GFTV wordmark, on GFTV yellow. Telegram crops it to a circle, and the
icon is drawn to survive that.

## 5. Description picture (`/setdescriptionpic`, optional)

An image shown above the description in an empty chat. It must be exactly
640 by 360 pixels. Skip this unless you have one; the description reads fine
without it.

## 6. Commands (`/setcommands`)

You do not need to enter these by hand: `scripts/telegram-setup.mjs` (step 6
of the README's Telegram section) sets the same list, and running it again
puts the list back if it was changed here. If you would rather set it in
BotFather, send this as one message:

```text
start - Welcome and how to get started
week - Furcons this week
follow - Follow a furcon
unfollow - Stop following a furcon
following - Furcons you follow
digest - Monday digest on or off
bilingual - Digest in English and Chinese, on or off
changes - Alerts for changes to followed cons
reminders - Reminders before followed cons
new - Alerts for new cons
regions - Countries for the digest and new cons
settings - Your settings
language - Change the bot language
unlink - Unlink from the website
stop - Delete your data from the bot
help - All commands
```

There is no search command to list: typing a con's name, country or year
(with no `/` in front) searches. `/search` still works if someone types it.

None of these commands needs anything typed after it. Sent alone, each one that
changes a setting answers with buttons to tap: **On** and **Off** for `/digest`,
`/bilingual`, `/changes`, `/reminders` and `/new`, a button per country for
`/regions`, a button per language for `/language`, the soonest cons for
`/follow`, and the cons already followed for `/unfollow`. Typing the value
still works for anyone who prefers it, for example `/digest off` or
`/regions sg my`.

`/chatid` is left out on purpose. It is only for staff, to find a chat's id
for `TELEGRAM_STAFF_CHAT_ID`, and still works when typed. `/resend` is left out
too: it sends the Monday digest again, and only works in a staff chat.

## 7. Bot Settings

Under **Edit Bot** > **Bot Settings**:

| Setting | Choose | Why |
| --- | --- | --- |
| **Inline Mode** (`/setinline`) | Off | The bot does not answer `@botname` queries in other chats. |
| **Allow Groups?** (`/setjoingroups`) | **Enable** | Lets the bot be added to the staff group. In any group it only answers `/chatid`, and `/resend` from an admin of the staff group, and ignores everything else; all other commands work in private chats. |
| **Group Privacy** (`/setprivacy`) | **Enable** (the default) | In a group the bot then sees only commands meant for it, never the chat itself. |
| **Payments**, **Domain**, **Web App**, **Business Mode** | Leave unset | FURST uses none of them. |
| **Menu Button** | Leave as the commands list | The menu button then opens the command list above. |

**Adding the bot to a staff group.** To get alerts in a staff group:

1. Check that **Allow Groups?** is **Enabled** (see the table above).
2. Add the bot to the group, and send `/chatid` there. The bot answers with
   the group's id, a negative number starting with `-100`.

Put the number in `TELEGRAM_STAFF_CHAT_ID` in Vercel and redeploy.

**The GFTV channel.** Adding the bot to a channel does not need **Allow
Groups?**. In the channel's settings, add the bot as an administrator with
only **Post Messages** turned on, then follow **The GFTV channel** in the
README.

## 8. Token and username

These are not profile settings, but they come from BotFather too:

- **API Token** (Edit Bot > **API Token**): goes in `TELEGRAM_BOT_TOKEN` in
  Vercel, marked Sensitive. Never put it in a file that is committed, a chat
  or a screenshot. If it ever leaks, press **Revoke current token**, put the
  new token in Vercel, redeploy, and run `scripts/telegram-setup.mjs` again.
- **Username**: goes in `TELEGRAM_BOT_USERNAME`, without the `@`. The site
  uses it for its "Chat with the bot" and "Also send to Telegram" links.

## 9. Check it

Open a new chat with the bot (or clear the existing one). You should see the
profile picture, the name, and the description from step 3 above a **Start**
button. Press **Start**: the bot answers with its welcome and the command
list, and typing `/` shows the menu from step 6.
