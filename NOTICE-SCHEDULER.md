# Your written notices, delivered on schedule

You write the complete notice. Guildwarden saves it and posts it to a chosen **Discord channel** at the UTC time you provide. Optional built-in reminders run before the full notice. Sending to the Rise of Kingdoms in-game mailbox is not part of this Discord scheduler.

**Easy setup:** run `/notice schedule`. Write your headline and message, then **select date → select time → ping everyone Yes/No → save**. All 60 minute values are directly available. The destination and reminder defaults are used automatically. Optional `title` and `body` fields prefill the message popup. See [EVENT-PLANNER.md](EVENT-PLANNER.md). Typed UTC options below remain available, and bulk uploads work as before.

## Capacity

- Up to **10000 queued notices per server**.
- Up to **1000 rows per upload**; upload more batches when needed.
- CSV, JSON, or TXT attachments up to 5 MB.
- Up to 12000 characters per message through a file; slash-command text inputs allow 6000. Longer notices are split across Discord messages without dropping text. Only the first part uses the selected alert ping.
- Up to 10 reminders per notice, between 1 minute and 7 days before its send time.
- Times must be future UTC dates, at least 1 minute and at most 1 year away when scheduled. Uploads use complete dates, not a daily recurring rule.

Each server's queue is independent. All `/notice` commands require Manage Server, and destination access/mention permissions are checked when creating the schedule and again before delivery. No message is posted publicly during upload; the upload response is private.

## Server-selected destinations

An administrator first runs `/setup channels announcements:#announcements timeline:#kvk-timeline` using Discord channel pickers. Written notices default to announcements; add `destination:timeline` for the KvK timeline. No channel IDs are required. See [SETUP-IN-DISCORD.md](SETUP-IN-DISCORD.md) for welcome, logs, tickets, roles, and permissions.

## One written notice at one time

```text
/notice schedule title:Pass 7 opens body:<your whole written notice> utc:2026-11-01 01:57 channel:#kingdom-alerts ping:role reminders:60;15;5
```

Replace the illustrative date with your actual UTC time. `ping` defaults to `none`. Use `role` for the role configured in `/setup alerts`, or `everyone` after explicitly enabling everyone alerts there. Each reminder and the main notice use that selected ping. Mentions typed inside your message body are not activated automatically.

Configure new-notice defaults:

```text
/notice defaults reminders:30;5 late_grace:15
```

Use `reminders:none` when you only want the full message at the supplied time. Reminder messages give the title and a countdown; the complete written notice is posted at the scheduled time. Reminder times that already passed when you upload are skipped.

## One written notice reused across many times

Upload a CSV with a single `utc` column, or a TXT file with one UTC time per line:

```csv
utc
2026-11-01 01:57
2026-11-02 13:57
2026-11-04 01:57
```

Then:

```text
/notice upload file:<times.csv> title:Kingdom reminder body:<your whole written notice> channel:#kingdom-alerts ping:role reminders:30;5
```

Each time becomes an independent queued notice with its own reminders. The bot returns a batch ID so you can manage the whole upload together.

## Different written messages for different times

Create an Excel sheet with these headers, then save as **CSV UTF-8**, or edit a CSV/JSON directly:

| Column | Meaning |
| --- | --- |
| `utc` | Required: `YYYY-MM-DD HH:mm`, UTC |
| `title` | Notice title; falls back to the command's title |
| `body` | Your whole written message; falls back to the command's body |
| `destination` | Optional `announcements` or `timeline`, resolved using this server’s saved channels |
| `channel_id` | Optional explicit Discord channel override; usually leave this column out |
| `ping` | `none`, `role`, or `everyone`; falls back to the command value |
| `reminders` | Minute offsets such as `60;15;5`, or `none`; falls back to the command/server default |

CSV fields containing commas, quotes, or multiple lines must be quoted. Excel handles that when saving CSV. Newlines and Unicode in the body are preserved. JSON channel IDs must be **quoted strings** so large Discord IDs stay exact. An upload may use at most 50 different destination channels.

Example:

```csv
utc,title,body,destination,ping,reminders
2026-11-01 01:57,Kingdom announcement,"Your full written notice here.",announcements,role,60;15;5
2026-11-02 13:57,Ruins,"Your different ruins message here.",timeline,none,15;5
```

Choose `destination:announcements` or `destination:timeline` on `/notice upload`. An explicit `channel` remains available as an optional override. Blank cells inherit the corresponding command/default value. Use the literal `none` to disable reminders for a particular row.

If a row is invalid or duplicates another active notice, the entire upload is rejected. Nothing from that upload is partially saved. The bot reports up to 10 row errors for correction. Uploading the same schedule twice cannot queue duplicate active notices.

Get ready-made files with `/notice templates`, or use the `examples` folder in this package.

## Manage the saved queue

```text
/notice list
/notice list page:2
/notice list status:sent
/notice list status:failed
/notice view id:<notice ID>
/notice edit id:<notice ID> utc:<new UTC time>
/notice edit id:<notice ID> body:<replacement whole message>
/notice cancel id:<notice ID>
/notice cancel-batch batch:<upload batch ID> confirm:true
/notice pause
/notice resume
/notice export status:queued page:1 limit:100
```

`view` includes your full message as a private TXT attachment plus its reminder/main-message delivery states and available sent-message links. `export` produces reusable JSON; use pages for a large queue. Exporting does not cancel or change schedules.

Editing cancels the old pending jobs and creates a new revision. The main send must still be queued and not in progress. Future reminder offsets are recalculated using the revised schedule; reminders already sent remain in history. A message can only be edited while its target time is still at least 1 minute away.

Pause saves the queue and stops new notice sends in that server. Resume processes eligible due notices. Cancelling a batch targets that server's unfinished notices from that upload; it does not delete messages already posted. A send already in flight can still finish. Event RSVP reminders under `/event` are a separate feature and are not paused by `/notice pause`.

## Timing and restarts

The queue is stored in SQLite on disk. Future schedules survive bot/VM restarts. Keep the bot running continuously on Oracle for delivery; the laptop can be off. The new scheduler checks every 5 seconds. Actual posting can be delayed by a disconnected bot, VM clock drift, Discord availability, or Discord rate limits. Many messages due at exactly the same instant are sent in order rather than guaranteed to appear in the same second.

The configurable `late_grace` is how many minutes late a full notice may be delivered; it defaults to 15 minutes. Older notices are marked `missed` instead of sending stale instructions. Pre-notice reminders are skipped once the main notice time has arrived. A pause does not reset the dates or late grace.

Each delivery is claimed before sending. Failed or uncertain sends are recorded without automatic retries to avoid repeated mass mentions. After a crash during sending, the job is marked `unknown`; successful earlier parts of a long message remain recorded. A partial failure is marked `partial`. Check `/notice view` and the target channel before manually scheduling a replacement.

This version supports one running bot process with its local database. It has been tested offline; the new Discord application and Oracle deployment are still pending. After updating your files, run `npm ci`, `npm run deploy`, and restart this bot's PM2 process to expose `/notice`.
