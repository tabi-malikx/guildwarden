# Guildwarden API v2.0

Dashboard backend for Guildwarden. Runs on the Oracle VM next to the bot
(PM2 process `guildwarden-api`, bound to `127.0.0.1:8787`; Caddy adds public
HTTPS once Oracle security-list ports 80/443 are open).

```
Dashboard (Netlify) ──HTTPS──> Caddy ──> guildwarden-api :8787 ──> guardian.sqlite (shared with bot)
                                              └── Discord API (OAuth user token + bot token)
Guildwarden bot (PM2) ────────────────────────> guardian.sqlite
```

Node built-ins only, no dependencies. Secrets live in `.env` files on the VM
and are never logged or returned. `CLIENT_ID`/`DISCORD_TOKEN` are read from
`~/guildwarden/.env`; the API's own `.env` holds `DISCORD_CLIENT_SECRET`,
`SESSION_SECRET`, CORS origins and cookie flags.

## Endpoints

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health` | – | `{ok, service, version}` |
| GET | `/auth/login` | – | Redirects to Discord OAuth (`identify guilds`, state CSRF). 503 until client secret is set. |
| GET | `/auth/callback` | – | Creates session, redirects to dashboard. |
| POST | `/auth/logout` | cookie | Deletes session. |
| GET | `/auth/me` | cookie | `{id, username, avatarUrl}` |
| GET | `/guilds` | cookie | Servers where user has Manage Server **and** bot is present. |
| GET/PUT | `/guilds/:id/settings` | cookie + Manage Server | Bot settings JSON (same shape/defaults as bot `src/db.js`); unknown fields rejected, unknown saved fields preserved. |
| GET | `/guilds/:id/channels` | cookie + Manage Server | Channel list via bot token. |
| GET | `/guilds/:id/roles` | cookie + Manage Server | Roles with `selfAssignable` safety flag. |
| POST | `/guilds/:id/selfroles/publish` | cookie + Manage Server | `{channelId,title,description,color,choices:[{label,emoji?,style,roleId}]}` max 25 buttons. Posts embed+buttons (`role:<id>` custom IDs, bot-compatible) and upserts bot `selfroles` table. Blocks @everyone, managed, staff-permission, support and above-bot roles. |
| POST | `/guilds/:id/announce` | cookie + Manage Server | `{channelId,title,description,color,ping}` embed; ping `none`/`role` (alertRole)/`everyone` (needs allowEveryone + Mention Everyone for user and bot, mirroring bot `assertPing`). |
| GET | `/guilds/:id/overview` | cookie + Manage Server | Bot username/nickname, brand, counts (self-roles, queued notices, events, KvKs, cases, open tickets, locks). |
| POST | `/guilds/:id/bot-name` | cookie + Manage Server | `{name}` 1-32 chars (empty resets): PATCH bot guild nickname + saves `brand`. |
| GET | `/guilds/:id/invite-url` | cookie + Manage Server | Bot invite URL with bot permission set. |
| POST | `/guilds/:id/reset` | cookie + Manage Server | `{feature}` resets that feature's settings to bot defaults (same groups as `/setup reset`). |
| GET/POST | `/guilds/:id/selfroles` | cookie + Manage Server | List saved self-roles / add one `{roleId,label}` (safe-role guards, 25 cap). |
| DELETE | `/guilds/:id/selfroles/:roleId` | cookie + Manage Server | Remove saved self-role; old buttons stop working. |
| GET/POST | `/guilds/:id/notices` | cookie + Manage Server | List (`?status=queued/sent/failed/cancelled/all`) / schedule `{title,body,start,channelId?,destination?,ping,reminders}` in exact bot notices+notice_jobs shape (fingerprint, offsets, revision). |
| PUT/DELETE | `/guilds/:id/notices/:id` | cookie + Manage Server | Edit queued notice (revision-checked) / cancel notice + pending reminders. Pause/resume via settings `noticePaused`. |
| GET/POST | `/guilds/:id/events` | cookie + Manage Server | List upcoming / schedule `{title,details,start,channelId?,ping}` as bot `delivery='scheduled'` event. |
| POST/GET | `/guilds/:id/events/:id/cancel` · `/roster` | cookie + Manage Server | Cancel event + reminders / RSVP roster. |
| GET | `/guilds/:id/tickets` | cookie + Manage Server | Ticket list (channel, opener, status, created). |
| POST | `/guilds/:id/tickets/panel` | cookie + Manage Server | Publish ticket panel embed + `ticket:open` button (bot-compatible). |
| GET | `/guilds/:id/cases` · `/locks` | cookie + Manage Server | Moderation cases (optional `?user=`) and locked channels, read-only. Kick/ban/timeout/clear/slowmode/lock stay Discord-only. |
| GET | `/guilds/:id/kvks` | cookie + Manage Server | KvK list (name, channel, rows, revision, archived, updated). |
| GET | `/guilds/:id/kvk-lookup?governor=&kvk=` | cookie + Manage Server | Governor lookup across saved KvKs (columns/values). |
| POST | `/guilds/:id/kvks/:id/rename` · `/archive` · `/move` | cookie + Manage Server | Rename / archive-unarchive / move stats channel (bot DB rules mirrored). |
| GET/DELETE | `/guilds/:id/kvks/:id/history` · `/kvks/:id` | cookie + Manage Server | Upload history / permanently remove (`{confirm:true}`). |
| POST | `/guilds/:id/kvks/upload` | cookie + Manage Server | `{name,channelId,sheet?,filename,dataBase64}` .xlsx max 5 MB. Reuses bot `kvk-worker.js` (archive/row/column limits, 30 s timeout, memory caps) + bot import rules (name/channel conflicts, archived lock, 50 KvKs, 100k governors). File is never stored. |
| POST | `/guilds/:id/moderation` | cookie + Manage Server + per-action permission | `{action,reason,targetId?,channelId?,minutes?,amount?,seconds?,caseNumber?}` warn/removewarn/kick/ban/unban/timeout/untimeout/clear/slowmode/lock/unlock. Mirrors bot guards: actor permission per action, actor+bot role hierarchy, no self/owner/bot target, cases table + staff log. Clear = text channel, 1-100, <14 days. Lock saves @everyone overwrite tri-state like bot. |
| GET | `/guilds/:id/members?q=&after=` | cookie + Manage Server | Member search by name/ID or paginated list (100/page): roles, joined, timeout state. |
| POST/GET | `/guilds/:id/tickets/:channel/action` · `/transcript` | cookie + Manage Server + ticket staff/opener | Close/reopen/delete mirroring bot `panels.js` (staff = Manage Channels or snapshot support role; opener close/transcript; delete closed+confirm). Transcript = most recent 500 messages, bot text format, 8 MB cap, generated on demand. |
| POST | `/guilds/:id/notices/bulk` | cookie + Manage Server | `{filename,dataBase64,title?,body?,channelId?,ping?,reminders?,previewOnly}` CSV/JSON/TXT max 5 MB/1000 rows via bot `notice-format.js`. Preview returns count + up to 10 row errors; commit is all-or-nothing. |
| POST | `/guilds/:id/notices` (repeat) | cookie + Manage Server | `repeat:{freq:daily/weekly,occurrences:1-52}` pre-creates separate notice rows in one batch — each editable/cancellable, scheduler unchanged, no duplicates. |
| POST | `/guilds/:id/notices/:id/clone` · `/events/:id/clone` | cookie + Manage Server | Clone to a new UTC start. Event clone does not copy RSVPs/message. |
| GET/PUT/DELETE | `/guilds/:id/announcements[/:id]` | cookie + Manage Server | History of dashboard-sent announcements; edit embed in place (no re-ping) / delete message. |
| GET/PUT/DELETE | `/guilds/:id/panels[/:id]`, POST `/panels/track` | cookie + Manage Server | Published self-role/ticket panels tracked in bot DB `published_panels`+`panel_roles`; edit embed/buttons in place; track pre-existing bot panel messages by channel+message ID (author must be the bot). |
| POST | `/guilds/:id/selfroles/publish` (singleChoice) | cookie + Manage Server | `singleChoice:true` sets `selfroles.choice_group=panel:<id>`; bot click handler removes sibling roles. Last publish wins if a role is reused across panels. 25 self-roles/server cap unchanged. |
| POST | `/guilds/:id/welcome/banner` · `/welcome/test` | cookie + Manage Server | Banner image upload (magic-byte checked PNG/JPG/GIF/WebP, 5 MB) to bot `data/welcome-assets/<guild>/` 0600, URL option kept. Test welcome posts clearly marked TEST embed with saved settings/banner to welcome channel. |
| GET/POST | `/guilds/:id/bot-profile` | cookie + Manage Server; POST owner-only + confirm | Global bot avatar (REST) + status/activity saved to `bot_presence`; bot applies presence within ~30 s. Affects ALL servers. |
| POST | `/guilds/:id/server-profile` | cookie + Manage Server + bot Manage Server | Server icon/banner/name. Banner may need boost feature. |
| POST/PATCH | `/guilds/:id/roles[/:id]` | cookie + Manage Server + Manage Roles (actor+bot) | Create with safe permissions only (dangerous/staff bits rejected); edit name/color/hoist/mentionable below actor+bot hierarchy, no @everyone/managed. |
| POST | `/guilds/:id/channels` | cookie + Manage Server + Manage Channels (actor+bot) | Create text/announcement/voice/category/forum with optional category/topic. |
| GET/POST | `/guilds/:id/polls`, POST `/polls/:id/close` | cookie + Manage Server | Live bot `/vote` polls: create 2-5 choices, results, close (creator/owner here; managers can `/vote close`). Buttons use bot `poll:<id>:<choice>` IDs. |
| GET | `/guilds/:id/analytics?days=7/30/90` | cookie + Manage Server | Daily UTC series: joins/leaves (recorded by bot from v2 deploy; no fabricated history), cases, tickets, notices sent, events, KvK uploads, announcements, dashboard actions + totals. |
| GET/POST | `/guilds/:id/backup` · `/backup/restore` | cookie + Manage Server | Settings JSON export (+ saved self-roles); restore validates, confirm required, optional safe self-role replace. No tokens/KvK player data. |
| GET | `/guilds/:id/audit` | cookie + Manage Server | Dashboard audit log (API DB `audit_log`): who/when/what for mutating dashboard actions. |

Every `/guilds/:id/*` request re-checks Manage Server + bot membership.
Rate limit 120 req/min/IP, 64 KB JSON cap (12 MB on upload endpoints, files
themselves capped at 5-8 MB and never kept), CORS allowlist with credentials.
File uploads travel as base64 JSON from the dashboard; the API validates
extension, size and magic bytes / bot parsers before use.

Bot v1.7.2+ supports single-choice panels (`selfroles.choice_group`), panel
tracking, join/leave analytics recording and saved presence. Bot still caps
self-roles at 25 per server total; the API enforces the same cap. A role
reused in several panels belongs to the last published panel's choice group.

## One-time setup (owner, on the VM)

1. Discord Developer Portal → Guildwarden app → OAuth2:
   - Add redirect URI: `https://guildwarden-api.duckdns.org/auth/callback`
   - Copy the **Client Secret** (reset it there if unknown).
2. SSH into the VM and put it in the API env (never paste it in chat):
   ```
   nano ~/guildwarden-api/.env   # set DISCORD_CLIENT_SECRET=...
   chmod 600 ~/guildwarden-api/.env
   ```
3. Restart the API: `pm2 restart guildwarden-api`
4. When Oracle ports 80/443 are open and DuckDNS points at the VM, install
   Caddy and use:
   ```
   guildwarden-api.duckdns.org {
       reverse_proxy 127.0.0.1:8787
   }
   ```
   Caddy obtains the Let's Encrypt certificate automatically.
5. Update `CORS_ORIGINS`/`DASHBOARD_URL` in `.env` if the Netlify site name
   differs, then `pm2 restart guildwarden-api`.

## Operations

```
pm2 status
pm2 logs guildwarden-api --lines 50
pm2 restart guildwarden-api
curl http://127.0.0.1:8787/health
```

Sessions, audit log and announcement history are stored in
`~/guildwarden-api/data/api.sqlite` (separate from the bot DB). The API runs
idempotent `CREATE TABLE IF NOT EXISTS` migrations for bot tables it uses
(including `published_panels`, `panel_roles`, `member_events`, `bot_presence`,
`polls` and `selfroles.choice_group`) with the same DDL as bot `src/db.js`, and
writes bot row shapes so the running bot scheduler/handlers pick dashboard
changes up. Single-choice clicks, join/leave recording and presence need the
updated bot process; everything else works without a bot restart.
