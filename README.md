> **Discord project** by Muhammad Tayyab — part of his [project portfolio](https://github.com/tabi-malikx), listed separately from his games and web apps. This repository publishes the Guildwarden source (sanitized: no tokens, server IDs or live data). The live bot's `.env`, SQLite database and uploaded spreadsheets are not included.

# Guildwarden

A universal Discord bot with server-specific setup, built around the Morphic features you described and an optional Rise of Kingdoms toolkit. It uses Node.js, discord.js, slash commands, buttons, and a persistent SQLite database. It can be installed in multiple servers; every server has its own configuration, cases, warnings, ticket records, self-roles, events and KvK spreadsheets.

**Version 1.7.2:** Adds `/vote` kingdom/community polls (2–5 choices, optional required role, early close and results), single-choice self-role panels with published-panel tracking, join/leave analytics and saved presence. `/id` posts a normal stats message in the linked KvK channel for everyone with access to see. Excel uploads and staff replies stay private. Includes the channel picker, achievement titles, separate KvKs per channel and a Yes/No everyone option on `/announce`. Read [KVK-STATS.md](KVK-STATS.md). For the bot already running on Oracle, use [UPDATE-ORACLE.md](UPDATE-ORACLE.md) to keep its live settings, scheduled messages and welcome assets.

This is a fresh implementation of those features. Morphic's original source was not available for an exact code migration. Morphic's token, files, settings, and running process are not part of this package.

## Included

| Area | Features |
| --- | --- |
| Moderation | Warn, view/revoke warnings, case history, kick, ban/unban, timeout/remove timeout, clear messages, slowmode, lock/restore channel permissions |
| Community | Rich configurable welcome embeds with avatars, counts, links, banner uploads and private previews, safe auto-role, join/leave and bot join/leave logs, edited/deleted message logs, private support tickets, close/reopen/delete tickets, private text transcripts, self-role buttons |
| Protection | Optional burst-message filter with a 60-second timeout, optional Discord invite-link filter, actor/bot permission checks and role hierarchy checks |
| Announcements | Formatted embeds, explicit everyone True/False switch or subscriber-role pings, per-server bot nicknames and embed names |
| Scheduled notices | Private calendar/time planner, your written messages at uploaded UTC times, configurable reminders, bulk imports, queue editing/cancellation, pause/resume, and delivery history |
| Rise of Kingdoms | Headline/body form → date → exact hour/minute → ping Yes/No, full event messages delivered at their scheduled UTC time, local-time display, manual 2777 DKP calculator; existing RSVP events retain their records |
| KvK stats | Staff-only XLSX uploads, channel dropdown, one KvK per linked channel, public `/id` lookup cards in that channel, all uploaded columns, pagination, KP/dead progress and fun titles, safe refresh, archive/rename/move/remove, private upload history |
| Hosting | Separate PM2 app, restart-safe database, live database backup script, modest message cache |
| Web dashboard | Landing page + full per-server admin dashboard (`dashboard/`) backed by a Discord-OAuth API (`api/`, v2.0.0): welcome/self-role builders, announcements, scheduled notices, events/DKP, tickets, moderation actions, KvK upload/lookup, members, analytics, polls, backup/audit. See [api/README.md](api/README.md) |

There are 28 top-level slash commands. AutoMod and mass mentions start disabled. New event messages are saved privately and sent to the chosen channel at their scheduled time with the selected ping. Existing events keep their previous reminder behavior. KvK stats come from staff-uploaded workbooks; no live game-account data or RoK statistics API is included.

## 1. Create a NEW Discord application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications).
2. Create an application, for example **Guildwarden**. You can rename it later.
3. Under **Bot**, obtain the new bot token. Save it only in this bot's local `.env` file. Never paste it into ChatGPT or publish it.
4. Enable **Server Members Intent** and **Message Content Intent** under the bot's privileged gateway intents. Presence intent is not needed. Discord may require privileged-intent approval as the app grows; follow the Portal's eligibility instructions before larger-scale distribution.
5. Copy the application's **Application ID** from General Information.
6. Use **Guild Install / Server Install**, with the `bot` and `applications.commands` scopes. User Install is not used.
7. To let other server managers install this bot, enable the Portal's **Public Bot** setting. That allows invites; it does not itself place the app in Discord's App Directory. Each server manager still authorizes the installation.

## 2. Run locally first

Use **Node.js 24.17.0 or newer in the 24.x line**. The database uses Node's built-in `node:sqlite`, so no native SQLite module or compiler is needed.

Extract this entire folder. In a terminal inside it:

```bash
npm ci
```

Copy `.env.example` to `.env`. On Windows PowerShell:

```powershell
Copy-Item .env.example .env
notepad .env
```

On Ubuntu:

```bash
cp .env.example .env
chmod 600 .env
nano .env
```

Fill in the new `DISCORD_TOKEN` and `CLIENT_ID`. `BOT_NAME` controls the default embed name. `DATA_DIR` can stay `./data`. This is a distinct token from Morphic's.

Register the commands globally so they are available in every server that installs this bot, print the invite link, then start:

```bash
npm run deploy
npm run invite
npm start
```

Open the printed invite link and choose Kingdom 2777's server. You need permission to manage that server. Move the new bot role above the member roles it should manage. The generated invite requests the individual permissions needed by these features, without Administrator.

For instant command testing in one server, set `TEST_GUILD_ID` and run:

```bash
npm run deploy -- --guild
```

When you move to global commands, run `npm run deploy` and then `npm run deploy -- --clear-guild` to remove duplicate test-server commands. Command deployment overwrites this NEW application's command scope. Run it after command changes, not on every restart.

## 3. Each server configures itself in Discord

See [SETUP-IN-DISCORD.md](SETUP-IN-DISCORD.md) for the complete setup. Members with Administrator or Manage Server choose channels and roles from Discord pickers; no manual channel IDs or source edits are required. `/setup brand name:<KD bot name>` sets the bot nickname and embed name for that server (1–32 characters; bot needs Change Nickname). Announcements and the KvK timeline have separate defaults.

Create your channels and roles in Discord first. Discord supplies the actual choices when you run these slash commands; the names below are examples.

```text
/setup brand name:Kingdom 2777
/setup channels announcements:#announcements timeline:#kvk-timeline welcome:#welcome staff_logs:#staff-logs ticket_panel:#open-a-ticket self_roles:#choose-roles
/setup logs channel:#staff-logs
/setup welcome channel:#welcome role:@Community text:Welcome {user} to {server}! enabled:true
/setup tickets category:PRIVATE TICKETS support:@Support
/ticket panel
/setup alerts role:@KvK Alerts everyone:false
/selfrole add role:@KvK Alerts label:KvK Alerts
/selfrole add role:@Ark Team label:Ark of Osiris
/selfrole panel
/settings
```

Choose a **staff-only log channel** because edited/deleted message excerpts and moderation reasons are sent there. Use a dedicated ticket category. Only the opener, configured support role, bot, and server administrators get ticket access; administrators bypass Discord channel restrictions.

The support team role must not be an auto-role or a self-role. Self-roles and auto-roles must be normal member/interest roles below the bot and have no moderation powers. Their current permissions are checked when used, including channel-specific moderation grants. Removing a role from `/selfrole` disables old buttons for that role immediately, but does not remove roles already held by members.

Optional protections:

```text
/setup automod spam:true invites:true limit:6 window:8
```

This deletes the triggering messages, and burst spam can apply a 60-second timeout. It does not bulk-delete all previous messages. Staff with Manage Messages or Manage Server are exempt. This is a basic burst/invite filter, not a complete anti-raid or anti-nuke system.

Turn off a feature with `/setup reset feature:welcome`, `logs`, `tickets`, `alerts`, `announcements`, `timeline`, or `automod`. Existing tickets/events keep their records. Resetting alerts disables future everyone mentions but does not cancel silent event reminders; use `/event cancel` to cancel an event itself.

## Rich welcome embeds

See [WELCOME-SETUP.md](WELCOME-SETUP.md). Apply `/setup welcome preset:kingdom` or `community`, personalize the wording and gold/blue accent, select useful channel links, upload a persistent banner, and use `/welcome preview` privately before enabling automatic welcomes.

## Scheduled written notices

See [NOTICE-SCHEDULER.md](NOTICE-SCHEDULER.md) for bulk uploads and reminders. You write the whole notice; the bot stores it and sends it to the chosen Discord channel at the uploaded UTC time. Supports 10000 queued notices per server, up to 1000 rows per CSV/JSON/TXT upload, editable schedules, pause/resume, exports, and delivery history. Use `/notice templates` to get sample files.

For one notice, run **`/notice schedule`** to write its headline and message, then choose **date → time → ping Yes/No → save**. Channel and reminder defaults are automatic. Optional title/body fields prefill the popup. See [EVENT-PLANNER.md](EVENT-PLANNER.md).

## 4. RoK event examples

Run **`/event create` with no options**: **headline and body → date → time → ping Yes/No → save**. Every minute **00–59** is directly available. The full saved text is posted at the selected UTC time, with no initial event post or early reminders. The saved timeline channel is used automatically; without a default channel, the invoking channel is used. Optional `title` and `details` prefill the popup. The picker also displays your local time. See [EVENT-PLANNER.md](EVENT-PLANNER.md) for instructions and Windows update steps.

The advanced typed options still accept UTC, matching your usual kingdom event notices:

```text
/event create title:Pass 7 opens utc:2026-11-01 01:57 details:Stage your marches and follow rally leaders. ping:role
/event list
/event status id:<event ID>
/event cancel id:<event ID>
```

Replace the sample date with the real next opening time. The bot does not calculate the KvK chronicle automatically. The setup panel shows UTC and local time; the scheduled post retains your complete headline and body. Older events' RSVP records remain accessible with `/event roster`.

To use everyone mentions, explicitly enable the server policy, then select the ping when posting:

```text
/setup alerts role:@KvK Alerts everyone:true
/announce title:Kingdom notice body:Read the latest war instructions. everyone:True
```

Both the staff member and bot need **Mention Everyone** in the destination for role/everyone pings. All other text has mentions suppressed. Creating an event requires Manage Server; membership, access and mention permissions are checked again before delivery. Turning off everyone policy or removing the creator's authority prevents that scheduled ping. The public `/event` command still permits ordinary members to list visible upcoming events; create/cancel/roster/status remain staff actions.

DKP uses your stored 2777 formula:

```text
DKP = T5 deaths × 7 + T4 deaths × 5 + T5 kills × 5 + T4 kills × 3
```

Use `/dkp` with your verified troop counts. It is a calculator, not an automatic game-data collector.

## 5. Put it beside Morphic on Oracle

**Already running Guildwarden?** Follow [UPDATE-ORACLE.md](UPDATE-ORACLE.md) for the code-only update. Preserve the current Oracle `.env` and complete `data/` directory; a PC copy may be out of date.

Use a new folder such as `~/guildwarden`. Keep Morphic in its existing folder. Upload/extract this package and create this bot's `.env` there.

Check the VM's Node version with `node --version`. If you already use nvm, `nvm install 24` and `nvm use 24` select a compatible runtime for this bot. Keep Morphic's existing PM2 process and Node executable in place. If Node needs installing, use the instructions from [Node.js](https://nodejs.org/en/download).

From the new folder, after configuring `.env`:

```bash
npm ci
npm run deploy
npm run invite
npm run check
npm test
```

Use your existing PM2 installation. If PM2 is unavailable in this Node environment, install it with `npm install --global pm2`. Start only the new app, passing the currently selected Node 24 executable:

```bash
pm2 start ecosystem.config.cjs --only guildwarden --interpreter "$(command -v node)"
pm2 save
pm2 list
pm2 logs guildwarden --lines 50
```

If PM2 startup persistence is not already configured, run `pm2 startup` and execute the exact command PM2 prints. Then run `pm2 save`. Use the same Ubuntu user you use for the existing PM2 processes. Do not run `pm2 delete all` or a blanket restart to install this bot.

To restart this bot after editing files or its `.env`:

```bash
pm2 restart guildwarden
```

The config uses a single process and a 350 MB restart threshold. Its actual resource use depends on server size and traffic. Keep **one running instance** of this bot/database; this package is not a sharded or horizontally distributed service. It makes outbound Discord connections; no web server or inbound application port is needed.

## 6. Add other servers

Run `/invite` or `npm run invite` and give the resulting link to the other server's manager. After they install it, they run `/setup` in their server. They get their own settings, welcome/log channels, staff permissions, tickets, self-roles, warning/case numbers, events and KvK sheets. Running this bot in several servers does not give other managers access to Kingdom 2777's records.

## Command reference

| Command | Required permission / access |
| --- | --- |
| `/setup`, `/settings`, `/announce`, `/selfrole`, `/notice`, `/welcome`, `/kvk` | Manage Server |
| `/id` and its page buttons | Members who can view the chosen KvK's linked stats channel; cards post there as normal channel messages; page controls belong to the requester |
| `/warn`, `/warnings`, `/removewarn`, `/cases`, `/timeout`, `/untimeout` | Moderate Members; target actions also enforce hierarchy |
| `/kick` | Kick Members and hierarchy |
| `/ban`, `/unban` | Ban Members; banning current members enforces hierarchy |
| `/clear` | Manage Messages, including in the current channel |
| `/slowmode`, `/lock`, `/unlock` | Manage Channels, including in the current channel |
| `/ticket panel` | Manage Server |
| `/ticket close`, `/ticket transcript` | Ticket opener, ticket support role, or Manage Channels |
| `/ticket reopen`, `/ticket delete` | Ticket support role or Manage Channels; delete requires a closed ticket and `confirm:true` |
| `/event create`, `/event cancel`, `/event roster`, `/event status` | Manage Server |
| `/event list`, RSVP buttons | Server members with access to that event channel |
| `/help`, `/ping`, `/invite`, `/dkp` | Server members |

`/lock` changes only the @everyone send/thread-creation overrides and saves the previous values for `/unlock`. Explicit role/member allows, existing thread overrides, and administrator access can still permit messages; it is not an emergency server-wide freeze.

## Persistence and delivery details

- Database: `data/guardian.sqlite` with SQLite WAL files. Run `npm run backup` for a consistent live snapshot in `backups/`; do not copy only the main database while the bot is running. Backups include private moderation/ticket metadata, scheduled message text, server settings and imported KvK rows. Keep the whole `data/` directory, including welcome assets, during code updates.
- To restore: stop **only** `guildwarden`, preserve the current entire data folder elsewhere, place the chosen backup at `data/guardian.sqlite` in a clean data folder, then start the bot. Keep other bots running.
- SQLite persists warnings, cases, settings, tickets, RSVP choices, reminders, saved event/notice text, KvK channel links, imported governor stats and private upload metadata. The original KvK Excel file and its download URL are not saved by the bot. Ordinary chat messages are not archived in SQLite. Cached message edits/deletions can be forwarded to the configured staff log channel. Ticket transcript exports fetch up to the most recent 500 messages; deleted messages and older uncached edits cannot be recovered.
- KvK uploads are validated before a single transaction replaces the chosen KvK's rows. Bad uploads keep the previous revision. Refreshing a KvK replaces its entire table; upload metadata is not a historical stat snapshot. `/id` posts a normal stats card only in that KvK's linked channel, even when selected from another channel. Cards include every imported column across pages and never include source attachment details. See [KVK-STATS.md](KVK-STATS.md) for limits and access rules.
- Reminder checks run every 15 seconds. Reminders can be late during outages. Reminders over 15 minutes late are marked `missed`; pre-event reminders are skipped once the event starts. Future reminders survive restarts.
- Delivery is best effort. Each reminder is claimed before the API send. Failed or uncertain attempts are recorded and not automatically retried, to avoid repeated mass mentions. A crash during a send becomes `unknown` after restart. Check `/event status`; send a manual `/announce` if needed. Cancellation stops pending reminders; an already in-flight send may still finish.
- Removing the bot from a server retains that server's private database records for reinstall/backup. There is no automatic data-retention purge. The optional web dashboard in `dashboard/` + `api/` runs next to the bot; the bot token stays on the server and is never sent to the browser.

## Validation

Run `npm run check` and `npm test` without a bot token. The tests use an actual SQLite database and simulated Discord interactions, including a 10000-notice queue, bulk input validation, text preservation, scheduled delivery and a real XLSX workbook in both supported layouts. They cover tenant separation, persistence/restart behavior, moderation authorization, role safety, ticket/upload privacy, native channel selection, KvK refresh rollback, extra-column pagination, achievement boundaries, mass-mention policy, cancellation, RSVP boundaries and reminder deduplication/failures.

After updating, try one real workbook and Governor ID in Discord, plus a near-future silent event before relying on a live war notice. This new version has been tested offline; it has not been applied to your running Oracle process from this workspace.

Official references used for implementation: [discord.js API](https://discord.js.org/docs/packages/discord.js/14.27.0), [Discord application commands and permissions](https://docs.discord.com/developers/interactions/application-commands), and [Node SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html).
