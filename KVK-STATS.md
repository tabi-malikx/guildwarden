# KvK Excel stats — private upload, easy channel selection

## 1. Choose a private upload channel

Create a staff-only text channel such as **#bot-setup**. In its permissions, deny **View Channel** for **@everyone**, then allow your staff and the bot to view it. Check that ordinary member roles and individual overrides do not grant access. Give staff **Attach Files** and **Use Application Commands**; the bot needs View Channel, Send Messages and Embed Links.

Save it once using Discord's channel dropdown:

```text
/setup channels bot_setup:#bot-setup
```

Only members with **Administrator or Manage Server** can configure channels, upload sheets or manage KvKs. Settings and records belong to that server only. The bot checks that @everyone cannot view the upload channel; you control access granted to other roles and members.

## 2. Upload Excel and select its KvK channel

Inside **#bot-setup**, type **`/kvk upload`**. Discord shows these fields:

| Field | What to do |
| --- | --- |
| `name` | Enter a clear KvK name, for example **KvK 5 — Wind** |
| `file` | Attach your `.xlsx` workbook |
| `channel` | **Choose the matching stats channel from Discord's dropdown**, for example **#kvk-5-stats** |
| `sheet` | Optional exact worksheet tab name, needed when several tabs contain governor tables |

You do not need to find or paste channel IDs. Choose a separate text or announcement channel for each KvK. The bot checks access to both channels before saving the import.

The result is a private confirmation with the governor count and linked channel. The bot does **not** repost the workbook or its link, filename or upload-channel ID to the stats channel. It stores the imported rows and private upload metadata, not a copy of the original Excel file or its download URL. Discord controls retention of the original attachment; members who cannot access the upload channel do not receive it through the bot.

For another KvK, upload its workbook with a different name and select another channel. Up to **50 KvKs per server**, **20,000 governors per KvK** and **100,000 governor records across that server's KvKs** are supported, subject to the workbook limits below.

## 3. Members look up a Governor ID

In the linked stats channel:

```text
/id governor_id:12345678
```

The channel determines which KvK to use. The optional `kvk` field lets members select another KvK from autocomplete, provided they can view its linked stats channel. The bot posts the stats embed as a **normal message in that KvK's linked channel**, visible to everyone who can access it. It sends the requester a short private confirmation with the message link. Selecting another KvK posts in that KvK's own channel, rather than copying its stats into the invoking channel. Anyone who can access a KvK channel can look up any Governor ID included in its sheet.

The embed includes the governor's name/ID, KP and dead progress, DKP, power, kills, healed, acclaim, performance tag and all other imported columns. **More stats / Previous** buttons handle extra columns or long notes. The requester controls the pages; everyone in that channel can see the selected page. Cards use the server's saved brand name and show the last upload time and revision. Source file details are never included in member cards. The bot needs View Channel, Send Messages and Embed Links in the linked stats channel. Lookup errors and staff setup/upload replies remain private.

### Fun achievement titles

Titles are based on **actual KP ÷ that governor's own KP requirement**, rather than raw KP alone:

| KP requirement achieved | Title |
| --- | --- |
| Below 100% | ⚔️ On the Grind |
| 100% to below 150% | 🎯 Target Smashed |
| 150% to below 200% | 🔥 Big Killer |
| 200% to below 300% | 🐋 Whale Mode |
| 300% or more | ☠️ Kingdom Menace |

Dead progress is scored separately: **Target Reached** at 100%, **Frontline Hero** at 150% and **Kingdom Shield** at 200%. Both KP and dead targets must be reached for the overall completion message. A missing, zero, negative or unusable requirement does not count as an achievement. The spreadsheet's own **Performance Tag** remains visible independently of the fun title.

## 4. Supported spreadsheet layouts

Both supplied layouts work, including:

| Meaning | Accepted examples |
| --- | --- |
| Governor | Governor ID / Gov ID; Governor Name / Name |
| Power | Power / Current Power; Start Power; Power Diff / Power Change |
| KP target | KP Requirements / Kill Points Required |
| KP | KP / Kill Points / KP (T4+T5) |
| Kills | T4 / T4 Kills; T5 / T5 Kills |
| Dead target | Dead Requirements / Dead Required |
| Dead | Total Dead / Dead |
| Completion | KP Reached / Reached KP; Dead Reached / Reached Dead |
| Other stats | DKP, Healed, Acclaim, Trade Ratio, Performance Tag |
| Additional columns | Kept with their original headings and displayed in the card pages |

Capitalization, spaces and punctuation in known headings are flexible. Keep one header row and one row per Governor ID. Put the header within the first 50 rows. Empty rows and clear Total/Grand Total rows are ignored; remove other notes beneath the table. Duplicate governor IDs, ambiguous duplicate metric headings and invalid rows reject the whole upload so the previous data stays intact.

**Workbook requirements:** `.xlsx` up to **5 MB**, at most 12 tabs, 80 columns, 2,000 characters per cell and 25 MB when uncompressed. Imported values are also limited to 16 KB per governor and 16 MB per sheet. Very large or complicated workbooks may need unused tabs, pictures or formatting removed. One Excel file is processed at a time across the bot.

Keep Governor IDs as **Text** in Excel, especially if they contain leading zeros or are long. Excel can round long numeric IDs before the bot receives them. Numbers with commas and K/M/B suffixes are understood for progress calculations.

**Formulas:** recalculate and save in Excel/LibreOffice before uploading. The bot reads saved formula results; it does not run formulas, macros or external data refreshes. Formula errors must be corrected before import.

KP and dead progress bars are calculated from the actual and required values. Uploaded completion columns are still shown. The bot uses the sheet's DKP. If DKP is absent, it can calculate the 2777 formula only when separate T4/T5 kill **and death** counts are present, and labels that result as calculated. It does not guess the troop tiers from Total Dead or invent missing KP/Trade Ratio values. Power Change can be calculated when both start and current power exist and that column is absent.

### Included sample

`examples/kvk-example.xlsx` has **fake example players** in two tabs: **Standard** and **Alternate**, matching the two layouts you supplied, with an extra Alliance column. Use `sheet:Standard` or `sheet:Alternate` when trying this sample. Use your own real workbook for the live KvK.

## 5. Refresh and manage KvKs

| Command | Effect |
| --- | --- |
| `/kvk upload` with the same name and channel | Replaces that KvK's complete governor table after validation; other KvKs are unchanged |
| `/kvk list` | Shows this server's linked KvKs and last update times |
| `/kvk info name:...` | Shows the chosen KvK's channel, revision and count |
| `/kvk history name:...` | Private staff view of the latest 10 upload metadata entries; not old stat snapshots |
| `/kvk rename name:... new_name:...` | Changes the name while keeping its data and channel |
| `/kvk move name:... channel:...` | Selects a replacement stats channel |
| `/kvk archive name:... archived:True` | Keeps stats readable and locks new uploads for that KvK |
| `/kvk archive name:... archived:False` | Allows uploads again |
| `/kvk remove name:... confirm:True` | Permanently deletes only that KvK's imported records and link |

A refresh is a full replacement: governors omitted from the new file disappear from that KvK's current lookup. Invalid uploads leave the saved revision unchanged. Cards opened before a refresh ask members to run `/id` again. Renaming and moving keep the existing data. Moving a KvK disables page updates on its old-channel cards; new lookups post in the new channel. Previously posted messages stay where they were posted. A channel can link to only one KvK at a time. Removing a KvK does not delete the source Discord attachment.

`/setup reset feature:bot_setup` clears the preferred upload channel without deleting KvKs. Uploads still require a staff-only channel. `/settings` shows the saved private setup channel.

## Announcement @everyone switch

Enable everyone pings once for that server if desired:

```text
/setup alerts everyone:True
/announce title:Kingdom notice body:<your message> everyone:True
```

Choose **False** or omit the option for a silent announcement. Both the sender and bot must have **Mention Everyone** in the destination. The previous `ping:role` option still works for subscribers; use one clear mention choice in each command.

## Install this update

For your existing Oracle bot, follow **UPDATE-ORACLE.md**. Keep the running bot's `.env` and complete `data` folder. This update adds database tables automatically and requires `npm ci` plus `npm run deploy` for the new commands.
