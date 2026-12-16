# Scheduled event messages

Run **`/event create` with no options**. A popup opens for your **headline** and **body of event**.

## Create an event

1. **Headline and body.** Write the headline, then the complete event message. Both are required. Press Submit.
2. **Select date.** Choose a day beneath the calendar. The time controls appear automatically.
3. **Select time.** Pick the UTC hour and a minute. All numbers from **00 to 59** are directly available, across three minute menus: **00–19**, **20–39**, **40–59**. Choose one minute from the appropriate menu. The ping question appears automatically.
4. **Ping everyone?** Press **Yes, ping everyone** or **No ping**. The message is saved for delivery at the selected time.

The server's saved timeline channel is used automatically. If no default channel has been set, the planner uses the channel where you ran the command. Its destination, headline and UTC/local time are shown with the final Yes/No choice. Only permitted text and announcement channels can be used. Set the server's destination once with `/setup channels timeline:#your-channel`, or supply the optional `channel` override when opening the planner.

You can optionally prefill the popup when opening the planner:

```text
/event create title:Pass 7 opens details:Follow rally leaders.
```

The popup always appears so you can enter or check both fields. It supports a headline of **1–150 characters** and a body of **1–4000 characters**. Month navigation, Back and Cancel remain available. No separate delivery or review screen is required.

**Saving does not post the event message.** The full headline and body are sent as an embed at the chosen future time. The everyone mention, if selected and permitted, is sent with that message. New event messages have no automatic early reminders. Cancel closes an unfinished draft without saving it; `/event cancel` cancels an already saved event.

Only the person who opened a planner can use it, and they must have Administrator or Manage Server permission. Authority, destination access and ping permissions are checked when saving and again when sending.

The calendar and controls are private to the person setting up the event. The saved event is listed by `/event list`; its message appears in the destination when due. Use `/event status` with its ID to check delivery.

## Schedule a written notice

Run **`/notice schedule`**. A popup collects the headline and written message first, followed by **date → time → ping Yes/No → save**. Optional `title` and `body` command fields prefill the popup.

The notice uses the server's announcements channel and saved reminder defaults automatically. A command's optional `destination:timeline`, `channel` and `reminders` overrides still work. If no default channel is set, the invoking channel is used. The Yes/No choice queues the complete message for future delivery; it is not posted immediately.

The popup accepts up to **4000 characters** of notice text. For a longer notice, use a bulk upload or the advanced typed UTC command, which accepts up to 6000 characters in `body`. Existing CSV/JSON/TXT uploads, queue limits, and delivery history work as before.

## Time and reminders

- All date and time selections use **UTC**, matching kingdom event times. The final ping question shows the selected UTC time alongside each viewer's local time.
- The hour dropdown includes **00–23**. The three minute dropdowns contain **every individual number 00–59**. There are no hidden common-minute pages or five-minute increments.
- Choose a time at least **1 minute** and at most **366 days** ahead. If a draft's time passes while you are editing, choose a later time before confirming.
- New `/event create` messages are sent once at the chosen time. Notices retain their separate reminder defaults, set once with `/notice defaults reminders:60;15;5` (or `none`). Events created before version 1.6.0 keep their previously saved reminder behavior; cancel and recreate one if you want the new scheduled-message behavior.
- Everyone pings follow this server's existing policy. If they are disabled, the Yes button is disabled and No still works. A manager can enable them once with `/setup alerts everyone:true`. Both the creator and bot still need Mention Everyone permission in the destination. The private success message never sends an actual ping.
- Drafts expire after **30 minutes**. Restarting the bot clears unconfirmed drafts; run the command again. Confirmed events and notices are stored in SQLite and survive restarts.
- Opening a new planner replaces your previous unconfirmed planner in the same server. Another staff member's draft is separate.
- Use `/event list` and `/event status` for saved events, or `/notice list` and `/notice view` for queued written notices.
- Keep the bot online at delivery time. The event worker checks once per second. Discord/network delays can affect the actual arrival time. After a short outage, delivery is allowed up to 15 minutes late; older messages are marked missed. Uncertain send failures are recorded and not automatically retried to avoid duplicate posts.

## Update your working Windows bot

1. In the bot's running terminal, press **Ctrl+C** to stop it.
2. Extract the new ZIP to a temporary location. Copy the **contents of its `guildwarden` folder** into `C:\MY Dataa\Startup\guildwarden`, replacing the code files. Include **assets** and **package-lock.json**. Keep your existing **`.env`** and entire **`data`** folder. Avoid creating a second nested `guildwarden\guildwarden` folder.
3. Open PowerShell and run:

```powershell
cd 'C:\MY Dataa\Startup\guildwarden'
npm.cmd ci
npm.cmd run deploy
npm.cmd start
```

If version 1.5.0's calendar already works on this computer, dependencies are unchanged, so you can skip `npm.cmd ci`. Node.js **24.17.0+ in the 24.x line** is required. The calendar font and its license are bundled in `assets`.

If you originally registered commands only in a test server, use `npm.cmd run deploy -- --guild` with the existing `TEST_GUILD_ID` instead of the global deployment command. If Discord still insists on a required `utc` field, refresh/reopen Discord after deploying the updated commands.

Then test **`/event create`** in Discord without adding any options. Move to Oracle after you are happy with the local setup. Keep only one running copy of this bot. Transfer the entire `data` directory, including welcome banners, when moving the configured bot.

## Advanced typed commands remain available

If you supply `utc`, the existing direct command is used. Provide its title and message/details as usual:

```text
/event create title:Pass 7 utc:2026-11-01 01:57 details:Follow rally leaders.
/notice schedule title:Pass 7 body:<your written notice> utc:2026-11-01 01:57
```

Replace these example dates with your real future time. Omitting `utc` opens the simple planner. It uses any optional title, message, channel and notice reminder overrides supplied. In the planner, the final Yes/No buttons determine the ping. The `ping:role` option remains available in advanced typed UTC commands and bulk notice uploads.
