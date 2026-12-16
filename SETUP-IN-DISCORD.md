# Let each server choose its own setup

Guildwarden is a universal bot. Each server chooses its own channels, roles, panel destinations, welcome content, and mention policy **inside Discord**. No server or channel IDs need to be sent to the developer or added to source code.

Each kingdom can choose a server-specific bot nickname and embed name:

```text
/setup brand name:2777 Guardian
```

Another server can set a different name using the same command. Names are 1–32 characters. The bot needs **Change Nickname** permission in that server; new generated invite links include it. Only members with Administrator or Manage Server may run this command. A successful change updates that server's bot nickname and embed footer name. Its Discord account name and application identity remain Guildwarden across servers.

Only members with **Administrator or Manage Server** may change these settings. Permission checks run when commands execute as well as in the default command visibility, so exposing a command through Discord integrations does not let an ordinary member bypass this check. The bot also checks that the chosen channel belongs to the current server and that both it and the configuring member can access the destination.

## 1. Choose channel destinations

Type `/setup channels` and select your channels from Discord's built-in channel pickers. You can choose all of them together or update one at a time:

```text
/setup channels announcements:#announcements timeline:#kvk-timeline welcome:#welcome staff_logs:#staff-logs ticket_panel:#open-a-ticket self_roles:#choose-roles
```

| Setting | Used for |
| --- | --- |
| `announcements` | `/announce` and scheduled written notices by default |
| `timeline` | KvK events, their RSVP panels/reminders, and notices with `destination:timeline` |
| `welcome` | Automatic welcome messages for new members |
| `staff_logs` | Join/leave, moderation, ticket, and message-edit/deletion logs; choose a private staff channel |
| `ticket_panel` | The default place for the public “Open a ticket” panel |
| `self_roles` | The default place for role-selection panels |
| `bot_setup` | Staff-only channel for private KvK Excel uploads; deny @everyone View Channel |

A server can use the same channel for more than one purpose, or a different channel for each. Keep the private Excel upload channel separate from the KvK stats channels selected on `/kvk upload`. A server without RoK features can leave the timeline unset. Setting a panel destination saves it; publish the panel using the corresponding command below.

## 2. Choose welcome content and an optional member role

For the rich welcome preset, banner uploads, channel buttons, and private preview, see [WELCOME-SETUP.md](WELCOME-SETUP.md). Start with `/setup welcome preset:kingdom` (or `community`) and `/welcome preview`.

```text
/setup welcome title:Welcome! text:Welcome {user} to {server}! role:@Community enabled:true
```

The welcome channel can be selected in this command as `channel`, or it can use the channel chosen in step 1. The title and text are chosen by that server. Available text placeholders are `{user}`, `{server}`, and `{count}`. The optional auto-role must be a normal member/interest role below the bot with no staff powers.

## 3. Choose ticket category, support role, and panel content

```text
/setup tickets category:PRIVATE TICKETS support:@Support title:Contact support text:Open a private ticket to speak with our team.
/ticket panel
```

Select the category and support role from Discord's pickers. Use a dedicated ticket category. The panel posts in the saved `ticket_panel` channel. An administrator may provide `channel` on `/ticket panel` to choose a new location; that successful choice becomes this server's panel default.

The optional `panel` field in `/setup tickets` also selects the panel channel. Changing a default does not delete older posted panels. Old panels still use the server's current ticket configuration.

## 4. Choose self-roles and publish their panel

```text
/selfrole add role:@KvK Alerts label:KvK Alerts
/selfrole add role:@Ark Team label:Ark of Osiris
/selfrole panel
```

Use any appropriate member/interest roles for that server. The panel posts in the saved `self_roles` channel. Providing `channel` on `/selfrole panel` saves a new panel default after a successful post. Staff powers and the configured ticket-support role cannot be self-assigned.

## 5. Choose the ping policy

```text
/setup alerts role:@KvK Alerts everyone:false
```

Role selection and everyone-ping policy are local to the current server. Use `everyone:True` on `/announce` for an everyone mention, or `everyone:False` for a silent announcement. The existing `ping:role` / `ping:everyone` options remain available; choose one clear mention choice. Both the sender and bot must have Mention Everyone permission for those pings. Administrators can enable everyone pings with `/setup alerts everyone:True`. Scheduled messages use the planner's Yes/No choice or their advanced ping option.

## 6. Schedule mail and timeline messages

Run `/event create` or `/notice schedule`: **headline and body → date → time → ping Yes/No → save**. Every minute 00–59 is directly available. The server's saved channel is used automatically; the invoking channel is used if no default exists. The final Yes/No choice saves the message. New event messages are posted at the chosen time, with no initial announcement or early reminders. Notices retain their configured reminder defaults. See [EVENT-PLANNER.md](EVENT-PLANNER.md).

```text
/notice schedule title:Kingdom announcement body:<your written message> utc:2026-11-01 01:57
/notice schedule title:Pass 7 body:<your written message> utc:2026-11-02 01:57 destination:timeline
/notice upload file:<times.csv> title:Ruins body:<your written message> destination:timeline reminders:30;5
```

The first command uses the saved announcements channel. The next two use the saved timeline channel. Each upload row can also contain `destination` set to `announcements` or `timeline`, so one schedule file can be reused in different servers without copying their channel IDs.

For advanced overrides, `channel` is still available on slash commands, and `channel_id` is optional in a full CSV/JSON file. A row's explicit channel ID takes priority, followed by its own destination label, then the command channel/destination. Every resolved destination is validated against the current server.

Changing channel defaults applies to newly created notices/events. Existing queued items retain the validated channel they were saved with; use `/notice edit destination:timeline` or `channel` to move a queued written notice. Existing posted messages remain where they were sent.

## 7. Private KvK Excel stats

Run `/setup channels bot_setup:#bot-setup` to select your staff-only upload channel. In that channel, run `/kvk upload`, enter the KvK name, attach the `.xlsx`, and **select its stats channel from the required channel dropdown**. Each KvK uses its own channel. Members run `/id governor_id:<their ID>` there to post a normal stats embed with progress and fun titles, visible to everyone in that channel. The source workbook stays private. The bot needs View Channel, Send Messages and Embed Links in the stats channel.

Reuploading with the same KvK name and channel refreshes that table. Other KvKs remain separate. Staff can rename, move, archive or remove a KvK with `/kvk`. Read [KVK-STATS.md](KVK-STATS.md) for workbook headings, the sample file and all controls.

## Review and disable features

Use `/settings` for this server's private configuration overview. Use `/setup reset feature:announcements`, `timeline`, `bot_setup`, `welcome`, `logs`, `tickets`, `alerts`, or `automod` to reset the corresponding setting. Resetting alerts resets its mention policy; announcement/timeline channels have their own reset choices. Resetting `bot_setup` keeps imported KvKs. Disabling a default does not cancel already queued notices; use `/notice cancel`, `/notice cancel-batch`, or `/notice pause` for that.

The same bot can be installed in other servers via `/invite`. Their managers repeat this setup in their own server. Settings, queues, warnings, ticket records, KvK sheets and staff access remain separate.
