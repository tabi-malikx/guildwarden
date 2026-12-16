# Update your existing Oracle bot to 1.7.1

This guide updates **guildwarden** already running at `/home/ubuntu/guildwarden` under PM2. Version 1.7.1 makes `/id` post a normal stats message in the linked KvK channel, visible to everyone with access. Excel uploads and staff replies stay private. Existing uploaded KvKs and settings are retained.

**Keep Oracle's current `.env` and complete `data` folder.** They contain the live token, server settings, scheduled messages, SQLite database and welcome assets. Do not upload an old PC copy of either. The update ZIP contains code, docs and examples; it excludes `.env`, `data`, backups and `node_modules`.

## Updating from the PC folder

Use this route for `C:\MY Dataa\Startup\guildwarden`. Extract the new ZIP and merge the contents of its `guildwarden` folder into that existing PC folder, replacing code files. Keep the live Oracle `.env` and `data` unchanged.

First connect from PowerShell:

```powershell
ssh -i "$env:USERPROFILE\.ssh\your-key.key" ubuntu@YOUR_SERVER_IP
```

In Oracle, back up first:

```bash
cd ~/guildwarden
npm run backup
```

After the backup succeeds:

```bash
pm2 stop guildwarden
exit
```

Back in PC PowerShell, upload the updated code and assets:

```powershell
cd "C:\MY Dataa\Startup\guildwarden"
scp -r -i "$env:USERPROFILE\.ssh\your-key.key" .\src .\scripts .\assets .\examples .\test .\index.js .\deploy-commands.js .\package.json .\package-lock.json .\ecosystem.config.cjs ubuntu@YOUR_SERVER_IP:/home/ubuntu/guildwarden/
ssh -i "$env:USERPROFILE\.ssh\your-key.key" ubuntu@YOUR_SERVER_IP
```

Then inside Oracle, run each command successfully before the next:

```bash
cd ~/guildwarden
node -p "require('./package.json').version"
npm ci
npm run check
pm2 restart guildwarden
pm2 save
pm2 logs guildwarden --lines 30
```

The version must show **1.7.1**. This update keeps the same slash-command definitions. If `/kvk` and `/id` are already registered, the existing registrations work with it. For a first KvK upgrade from an older version, also run `npm run deploy`. After the ready message, press Ctrl+C to leave the log viewer. Existing KvK sheets do not need reuploading. Run `/id` again for a new card; older private replies remain private.

## Alternative: transfer the original ZIP

Download the updated `2777-guardian-discord-bot.zip` to your PC. In PowerShell, use your existing SSH key and the ZIP's actual location. This example assumes it is in Downloads:

```powershell
scp -i "$env:USERPROFILE\.ssh\your-key.key" "$env:USERPROFILE\Downloads\2777-guardian-discord-bot.zip" ubuntu@YOUR_SERVER_IP:~/guildwarden-update.zip
ssh -i "$env:USERPROFILE\.ssh\your-key.key" ubuntu@YOUR_SERVER_IP
```

Use your current Oracle IP or key path if they have changed. You can upload the ZIP as-is; no PC extraction is needed for these steps.

## 2. Back up the live database, then stop this bot

Inside the Oracle SSH session:

```bash
cd ~/guildwarden
node --version
npm run backup
pm2 stop guildwarden
```

Node must be **24.17.0 or newer within 24.x**. Stop here and resolve any backup error before replacing files. The backup command uses SQLite's backup API and saves a consistent snapshot in `backups/` while the bot is running. Your welcome assets remain in `data/`.

## 3. Replace code and install dependencies

The archive contains a `guildwarden/` root folder. Extract into your home directory so it updates that folder:

```bash
python3 -m zipfile -e ~/guildwarden-update.zip ~
cd ~/guildwarden
npm ci
npm run check
npm test
npm run deploy
```

Run each command successfully before continuing. `npm ci` installs the new Excel reader dependencies. `npm run deploy` registers **27 top-level commands**, including `/kvk` and `/id`, using your existing local credentials. Global commands may take time to appear in Discord; refresh Discord after deployment.

## 4. Start the bot again

```bash
pm2 restart guildwarden
pm2 save
pm2 list
pm2 logs guildwarden --lines 50
```

Wait for the ready message and check that **guildwarden** is online. The database adds the new KvK tables on startup. Press **Ctrl+C** to leave the log viewer; the PM2 bot keeps running. You can then close PowerShell. If a command fails, keep the bot stopped until the error is fixed; the existing live data is still in its original folder.

## 5. Configure in Discord

1. Make **#bot-setup** staff-only and allow the bot to use it.
2. Run `/setup channels bot_setup:#bot-setup` using the channel picker.
3. In that private channel, run `/kvk upload`: enter a KvK name, attach the `.xlsx` and **select its stats channel from the channel dropdown**.
4. In that stats channel, try `/id governor_id:<an ID from your workbook>`.

Repeat the upload with a different name and channel for the next KvK. See **KVK-STATS.md** for both supported layouts, the sample workbook, fun badges and refresh/archive controls.

For optional announcement pings: `/setup alerts everyone:True`, then choose `everyone:True` on `/announce` when needed.
