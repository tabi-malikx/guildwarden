# A warm welcome for your server

The welcome now follows Morphic's larger embed style: server name/icon at the top, a personal greeting, member avatar, member count, useful channel links, link buttons, a footer, timestamp, and an optional wide banner image. Each server chooses its own text, colors, links, and image.

## Update your running Windows copy

1. Press **Ctrl+C** in the terminal running Guildwarden.
2. Extract the updated ZIP. Copy the contents of its `guildwarden` folder into your existing `C:\MY Dataa\Startup\guildwarden` folder, choosing Replace for matching code files. Keep your existing `.env` and `data` folder; neither is included in the update ZIP.
3. Open PowerShell in that folder and run:

```powershell
cd "C:\MY Dataa\Startup\guildwarden"
npm.cmd run deploy
npm.cmd start
```

The new commands need `npm.cmd run deploy` once. The existing dependencies are sufficient for this update.

## Apply the kingdom style and preview privately

In Discord, as a member with Administrator or Manage Server:

```text
/setup welcome preset:kingdom
/welcome preview
```

`preview` uses your profile/avatar and the current member count. It is a private response; it does not send a welcome into a public channel or assign you a role. You can prepare the style before choosing a welcome channel. If welcomes are already enabled, saving a new style affects future joins.

The preset provides this title:

> 👑 Welcome to {server}!

And this greeting, personalized for each new member:

> Hey {user}, welcome to the family! 💛
>
> Every great kingdom is built by the people who stand together. Whether you’re a seasoned fighter, a growing governor, or a friend joining the journey, we’re happy to have you beside us.
>
> Meet your kingdom, share a little about yourself, and settle in. Through the quiet days and the biggest KvK battles, let’s support each other and make memories worth keeping. ⚔️
>
> **One kingdom. One team. Stronger together.**

The footer is `{server} • Together we rise`, with a warm gold accent. The `community` preset offers a friendly version for general servers.

## Add the useful links

Choose actual channels from Discord's pickers:

```text
/setup welcome-links rules:#rules introductions:#introduce-yourself chat:#general
/welcome preview
```

The embed also uses this server's announcement, ticket-panel, and self-role-panel channels from `/setup channels`. The kingdom preset includes its KvK timeline channel. Configure those if you want them shown. Links are omitted when the matching destination has not been set. Read-only rules channels can be selected as long as you and the bot can view them.

Use `/setup welcome-links clear:true` to clear the rules/introductions/chat shortcuts. Use `/setup welcome show_links:false` to hide the navigation fields and buttons altogether.

## Add a banner

Run `/setup welcome`, choose its **banner** attachment option, and upload your PNG/JPG/WebP/GIF image. A wide landscape banner fits this layout well. The maximum upload is 5 MB.

```text
/setup welcome banner:<upload your banner here>
/welcome preview
```

Uploaded banner bytes are saved under `data/welcome-assets/<server ID>/` and attached to each welcome. The bot does not depend on the original Discord attachment URL continuing to work. Replacing a banner removes that server's previous stored banner after the settings update succeeds.

You can use a stable public HTTPS image address instead:

```text
/setup welcome banner_url:https://your-image-host.example/banner.png
```

The address must serve an image. Avoid a temporary signed attachment link when using this option; uploading the image through the `banner` option is more reliable. Remove the image with `/setup welcome clear_banner:true`.

## Personalize the wording and color

```text
/setup welcome title:👑 Welcome to {server}! color:#D6AD55 footer:{server} • Together we rise
/setup welcome text:<your full written welcome>
```

Available placeholders in the title, description, and footer:

| Placeholder | Replacement |
| --- | --- |
| `{user}` | New member's Discord mention |
| `{username}` | New member's display name |
| `{server}` | This server's name |
| `{count}` | Current server member count |
| `{brand}` | This server's configured bot brand |

Use actual line breaks or literal `\n` in the description. Text supports Discord Markdown. The `text` option allows up to 3000 characters; rendering is kept within Discord embed limits. Selecting a preset reapplies that preset's title, greeting, footer, color, and member-ping choice; provide custom options in the same command or afterward to override them. It preserves your banner and selected channels.

Use `ping_member:true` to notify the new member, or `ping_member:false` to render the mention without a notification. Everyone/role mentions in custom text are suppressed. Private previews never send mention notifications.

## Enable automatic welcomes when ready

```text
/setup welcome channel:#welcome enabled:true role:@Community
```

Choose your actual welcome channel and optional safe member role. Omit `role` if you do not need auto-assignment. Disable the feature with `/setup welcome enabled:false`; select the channel and optional role again when re-enabling it.

## Moving the configured bot to Oracle

After testing locally, stop the local bot with Ctrl+C and copy your **entire `data` folder** to the new bot's data location on Oracle. It contains the saved welcome, server settings, scheduled notices, and any uploaded welcome banners. Copying after the process stops preserves a consistent database. Then run the Oracle copy using the same bot token. Keep the data folder private and retain a backup before moving it.

This release was tested offline. Use the private Discord preview and a controlled join test to verify the final appearance and permissions in your actual server before the Oracle move.
