// Guildwarden dashboard API v2 — Node built-ins only (bot modules reused for KvK/notice parsing).
// Secrets are loaded from .env files at runtime and are never logged or returned.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const VERSION = '2.0.0';

// ---------- config ----------
function parseEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const apiEnv = parseEnvFile(join(here, '.env'));
const botDir = resolve(process.env.BOT_DIR || apiEnv.BOT_DIR || join(here, '..', 'guildwarden'));
const botEnv = parseEnvFile(join(botDir, '.env')); // fallback for DISCORD_TOKEN / CLIENT_ID only
const cfg = (key, fallback = '') => process.env[key] || apiEnv[key] || fallback;
const config = {
  port: Number(cfg('PORT', '8787')),
  host: cfg('HOST', '127.0.0.1'),
  publicApiUrl: cfg('PUBLIC_API_URL', 'https://guildwarden-api.duckdns.org').replace(/\/$/, ''),
  dashboardUrl: cfg('DASHBOARD_URL', 'https://guildwarden.netlify.app/dashboard'),
  corsOrigins: cfg('CORS_ORIGINS', 'https://guildwarden.netlify.app,http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map((s) => s.trim()).filter(Boolean),
  sessionSecret: cfg('SESSION_SECRET'),
  cookieSecure: cfg('COOKIE_SECURE', '1') === '1',
  cookieSameSite: cfg('COOKIE_SAMESITE', 'Lax'),
  clientId: cfg('CLIENT_ID') || botEnv.CLIENT_ID || '',
  clientSecret: cfg('DISCORD_CLIENT_SECRET'),
  botToken: cfg('DISCORD_TOKEN') || botEnv.DISCORD_TOKEN || '',
  botDbPath: resolve(cfg('BOT_DB_PATH', join(botDir, 'data', 'guardian.sqlite'))),
  apiDbPath: resolve(cfg('API_DB_PATH', join(here, 'data', 'api.sqlite'))),
};
if (!config.sessionSecret || config.sessionSecret.length < 32) {
  console.error('SESSION_SECRET missing/too short in guildwarden-api/.env — refusing to start.');
  process.exit(1);
}
const redirectUri = `${config.publicApiUrl}/auth/callback`;

// ---------- databases ----------
// Bot DB: same SQLite file the bot uses (settings + selfroles). WAL + busy_timeout
// so API writes coexist with the running bot. No schema migration of the bot DB.
mkdirSync(dirname(config.apiDbPath), { recursive: true, mode: 0o700 });
const botDb = new DatabaseSync(config.botDbPath);
botDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
const apiDb = new DatabaseSync(config.apiDbPath);
apiDb.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS sessions(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT, avatar TEXT,
    access_token TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS audit_log(
    id INTEGER PRIMARY KEY, guild TEXT NOT NULL, actor TEXT, username TEXT,
    action TEXT NOT NULL, detail TEXT, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS audit_guild ON audit_log(guild,created DESC);
  CREATE TABLE IF NOT EXISTS announcements(
    id TEXT PRIMARY KEY, guild TEXT NOT NULL, channel TEXT NOT NULL, message TEXT NOT NULL,
    title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', color INTEGER NOT NULL DEFAULT 3942390,
    ping TEXT NOT NULL DEFAULT 'none', actor TEXT, created INTEGER NOT NULL,
    updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS announcements_guild ON announcements(guild,created DESC);`);
// Idempotent bot-DB migrations (same DDL as bot src/db.js; safe on every start).
botDb.exec(`
  CREATE TABLE IF NOT EXISTS settings(guild TEXT PRIMARY KEY, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS cases(guild TEXT NOT NULL,number INTEGER NOT NULL,target TEXT NOT NULL,actor TEXT NOT NULL,
    action TEXT NOT NULL,reason TEXT NOT NULL,created INTEGER NOT NULL,revoked INTEGER,revoked_by TEXT,PRIMARY KEY(guild,number));
  CREATE TABLE IF NOT EXISTS selfroles(guild TEXT NOT NULL,role TEXT NOT NULL,label TEXT NOT NULL,PRIMARY KEY(guild,role));
  CREATE TABLE IF NOT EXISTS tickets(channel TEXT PRIMARY KEY,guild TEXT NOT NULL,opener TEXT NOT NULL,support TEXT,
    status TEXT NOT NULL DEFAULT 'open',created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,guild TEXT NOT NULL,channel TEXT NOT NULL,title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',start INTEGER NOT NULL,ping TEXT NOT NULL DEFAULT 'none',actor TEXT,
    status TEXT NOT NULL DEFAULT 'active',message TEXT,delivery TEXT NOT NULL DEFAULT 'reminders');
  CREATE TABLE IF NOT EXISTS reminders(event TEXT NOT NULL,minutes INTEGER NOT NULL,due INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending',PRIMARY KEY(event,minutes));
  CREATE TABLE IF NOT EXISTS rsvps(event TEXT NOT NULL,user TEXT NOT NULL,choice TEXT NOT NULL,PRIMARY KEY(event,user));
  CREATE TABLE IF NOT EXISTS locks(guild TEXT NOT NULL,channel TEXT NOT NULL,previous TEXT NOT NULL,PRIMARY KEY(guild,channel));
  CREATE TABLE IF NOT EXISTS notices(id TEXT PRIMARY KEY,guild TEXT NOT NULL,channel TEXT NOT NULL,actor TEXT,
    title TEXT NOT NULL,body TEXT NOT NULL,start INTEGER NOT NULL,ping TEXT NOT NULL DEFAULT 'none',ping_role TEXT,
    offsets TEXT NOT NULL DEFAULT '[]',fingerprint TEXT,batch TEXT,revision INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active',created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS notice_jobs(notice TEXT NOT NULL,guild TEXT NOT NULL,revision INTEGER NOT NULL,
    minutes INTEGER NOT NULL,due INTEGER NOT NULL,channel TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',
    messages TEXT,error TEXT,sent INTEGER,PRIMARY KEY(notice,revision,minutes));
  CREATE TABLE IF NOT EXISTS kvks(guild TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,name_key TEXT NOT NULL,
    channel TEXT NOT NULL,source_channel TEXT NOT NULL,columns_json TEXT NOT NULL DEFAULT '[]',
    row_count INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,archived INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(guild,id));
  CREATE TABLE IF NOT EXISTS kvk_players(guild TEXT NOT NULL,kvk TEXT NOT NULL,governor TEXT NOT NULL,
    values_json TEXT NOT NULL,PRIMARY KEY(guild,kvk,governor));
  CREATE TABLE IF NOT EXISTS kvk_imports(number INTEGER PRIMARY KEY,guild TEXT NOT NULL,kvk TEXT NOT NULL,
    revision INTEGER NOT NULL,actor TEXT,filename TEXT,sheet TEXT,row_count INTEGER NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS polls(id TEXT PRIMARY KEY,guild TEXT NOT NULL,channel TEXT NOT NULL,message TEXT,
    creator TEXT NOT NULL,title TEXT NOT NULL,question TEXT NOT NULL,options_json TEXT NOT NULL,
    anonymous INTEGER NOT NULL DEFAULT 0,required_role TEXT,created INTEGER NOT NULL,ends INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open');
  CREATE TABLE IF NOT EXISTS poll_votes(poll TEXT NOT NULL,user TEXT NOT NULL,choice INTEGER NOT NULL,
    created INTEGER NOT NULL,PRIMARY KEY(poll,user));
  CREATE TABLE IF NOT EXISTS published_panels(id TEXT PRIMARY KEY,guild TEXT NOT NULL,kind TEXT NOT NULL,
    channel TEXT NOT NULL,message TEXT NOT NULL,title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',
    color INTEGER NOT NULL DEFAULT 3942390,single_choice INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(guild,channel,message));
  CREATE TABLE IF NOT EXISTS panel_roles(panel TEXT NOT NULL,role TEXT NOT NULL,label TEXT NOT NULL,emoji TEXT,
    style INTEGER NOT NULL DEFAULT 2,position INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(panel,role));
  CREATE TABLE IF NOT EXISTS member_events(id INTEGER PRIMARY KEY,guild TEXT NOT NULL,user TEXT NOT NULL,
    kind TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS member_events_server ON member_events(guild,created DESC);
  CREATE TABLE IF NOT EXISTS bot_presence(id INTEGER PRIMARY KEY CHECK(id=1),status TEXT NOT NULL DEFAULT 'online',
    activity_type INTEGER NOT NULL DEFAULT 3,activity_name TEXT NOT NULL DEFAULT 'Guildwarden · /help',
    updated INTEGER NOT NULL DEFAULT 0);`);
if (!botDb.prepare('PRAGMA table_info(selfroles)').all().some((c) => c.name === 'choice_group'))
  botDb.exec('ALTER TABLE selfroles ADD COLUMN choice_group TEXT');

// Settings shape/defaults copied from bot src/db.js — keep in sync.
const SETTINGS_DEFAULTS = {
  brand: null, welcomeChannel: null, welcomeTitle: 'Welcome!', welcomeText: 'Welcome {user} to {server}!',
  autoRole: null, logChannel: null, ticketCategory: null, supportRole: null,
  announcementChannel: null, timelineChannel: null, ticketPanelChannel: null, selfRolePanelChannel: null, botSetupChannel: null,
  ticketPanelTitle: 'Support', ticketPanelText: 'Need help? Open a private ticket to speak with the support team.',
  alertChannel: null, alertRole: null, allowEveryone: false,
  antiSpam: false, antiInvites: false, spamLimit: 6, spamWindow: 8,
  noticeReminders: '30;5', noticeGrace: 15, noticePaused: false,
  welcomePreset: 'community', welcomeFooter: '{server} • Glad you’re here', welcomeColor: 0x3c80f6,
  welcomeBannerFile: null, welcomeBannerURL: null, welcomeLinks: {}, welcomeShowLinks: true, welcomeMention: false,
};
const ID_FIELDS = new Set(['welcomeChannel', 'autoRole', 'logChannel', 'ticketCategory', 'supportRole',
  'announcementChannel', 'timelineChannel', 'ticketPanelChannel', 'selfRolePanelChannel', 'botSetupChannel',
  'alertChannel', 'alertRole']);
const BOOL_FIELDS = new Set(['allowEveryone', 'antiSpam', 'antiInvites', 'noticePaused', 'welcomeShowLinks', 'welcomeMention']);
const STRING_LIMITS = { brand: 32, welcomeTitle: 150, welcomeText: 3000, ticketPanelTitle: 150, ticketPanelText: 2000,
  noticeReminders: 100, welcomePreset: 20, welcomeFooter: 200, welcomeBannerFile: 300, welcomeBannerURL: 1000 };
const INT_RANGES = { spamLimit: [4, 20], spamWindow: [3, 30], noticeGrace: [1, 1440], welcomeColor: [0, 0xffffff] };

function readSettings(guildId) {
  const row = botDb.prepare('SELECT json FROM settings WHERE guild=?').get(guildId);
  let saved = {};
  try { saved = JSON.parse(row?.json || '{}'); } catch { saved = {}; }
  const merged = { ...SETTINGS_DEFAULTS, ...saved };
  if (!Object.hasOwn(saved, 'announcementChannel')) merged.announcementChannel = saved.alertChannel || null;
  if (!Object.hasOwn(saved, 'timelineChannel')) merged.timelineChannel = saved.alertChannel || null;
  return { saved, merged };
}
function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw httpError(400, 'BAD_BODY', 'Settings must be a JSON object.');
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(SETTINGS_DEFAULTS, key)) throw httpError(400, 'UNKNOWN_FIELD', `Unknown settings field: ${key}`);
    if (ID_FIELDS.has(key)) {
      if (value !== null && !/^\d{17,20}$/.test(String(value))) throw httpError(400, 'BAD_FIELD', `${key} must be a Discord ID or null.`);
      clean[key] = value === null ? null : String(value);
    } else if (BOOL_FIELDS.has(key)) {
      if (typeof value !== 'boolean') throw httpError(400, 'BAD_FIELD', `${key} must be true or false.`);
      clean[key] = value;
    } else if (key in INT_RANGES) {
      const [lo, hi] = INT_RANGES[key];
      if (!Number.isInteger(value) || value < lo || value > hi) throw httpError(400, 'BAD_FIELD', `${key} must be an integer ${lo}-${hi}.`);
      clean[key] = value;
    } else if (key === 'welcomeLinks') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw httpError(400, 'BAD_FIELD', 'welcomeLinks must be an object.');
      clean[key] = {};
      for (const [k, v] of Object.entries(value)) {
        if (!['rules', 'introductions', 'chat'].includes(k) || !isSnowflake(v))
          throw httpError(400, 'BAD_FIELD', 'welcomeLinks keys must be rules/introductions/chat with channel IDs.');
        clean[key][k] = v;
      }
    } else { // string fields
      const limit = STRING_LIMITS[key] ?? 500;
      if (value !== null && (typeof value !== 'string' || value.length > limit))
        throw httpError(400, 'BAD_FIELD', `${key} must be a string up to ${limit} chars or null.`);
      if (key === 'welcomePreset' && value !== null && !['community', 'kingdom'].includes(value))
        throw httpError(400, 'BAD_FIELD', 'welcomePreset must be community or kingdom.');
      if (key === 'welcomeBannerURL' && value !== null && !/^https:\/\/[^\s]+$/.test(value))
        throw httpError(400, 'BAD_FIELD', 'welcomeBannerURL must be an HTTPS image URL.');
      if (key === 'noticeReminders' && value !== null) parseOffsets(value);
      clean[key] = value;
    }
  }
  return clean;
}

// ---------- helpers ----------
function httpError(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const MANAGE_GUILD = 0x20n, ADMINISTRATOR = 0x8n;
// Dangerous permission bits — mirrors bot src/guards.js `dangerous` list.
const DANGEROUS = [0x8n, 0x20n, 0x10000000n, 0x10n, 0x20000000n, 0x2n, 0x4n, 0x10000000000n, 0x2000n,
  0x20000n, 0x400000000n, 0x800000000n, 0x8000000000n, 0x80n, 0x800000n, 0x1000000n, 0x4000000n,
  0x100000000n, 0x200000000n, 0x1000000000n, 0x80000n];
const hasDangerous = (perms) => { const p = BigInt(perms || '0'); return DANGEROUS.some((bit) => (p & bit) === bit); };
const canManage = (g) => g.owner === true || (BigInt(g.permissions || '0') & (MANAGE_GUILD | ADMINISTRATOR)) !== 0n;
const isSnowflake = (v) => typeof v === 'string' && /^\d{17,20}$/.test(v);

function sign(value) { return createHmac('sha256', config.sessionSecret).update(value).digest('base64url'); }
function signedCookieValue(value) { return `${value}.${sign(value)}`; }
function verifySigned(raw) {
  if (!raw) return null;
  const i = raw.lastIndexOf('.');
  if (i < 1) return null;
  const value = raw.slice(0, i), mac = Buffer.from(raw.slice(i + 1));
  const expected = Buffer.from(sign(value));
  return mac.length === expected.length && timingSafeEqual(mac, expected) ? value : null;
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function cookieHeader(name, value, maxAgeSec) {
  const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', `SameSite=${config.cookieSameSite}`, `Max-Age=${maxAgeSec}`];
  if (config.cookieSecure) bits.push('Secure');
  return bits.join('; ');
}

// ---------- Discord API ----------
const DISCORD = 'https://discord.com/api/v10';
async function discord(path, { token, bot = false, method = 'GET', body, form, formData, auditReason } = {}) {
  const headers = { Authorization: `${bot ? 'Bot' : 'Bearer'} ${token}` };
  if (auditReason) headers['X-Audit-Log-Reason'] = encodeURIComponent(String(auditReason).slice(0, 512));
  let payload;
  if (formData) { payload = formData; }
  else if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(`${DISCORD}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(10000) });
  } catch { throw httpError(502, 'DISCORD_UNREACHABLE', 'Could not reach Discord. Try again shortly.'); }
  if (res.status === 429) throw httpError(429, 'DISCORD_RATE_LIMIT', 'Discord rate limit hit. Wait a moment and retry.');
  if (!res.ok) throw httpError(res.status === 401 || res.status === 403 ? 403 : 502, 'DISCORD_ERROR',
    `Discord rejected the request (HTTP ${res.status}). Check bot permissions and role order.`);
  return res.status === 204 ? null : res.json();
}
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await fn();
  cache.set(key, { value, until: Date.now() + ttlMs });
  return value;
}
const botGuilds = () => cached('botGuilds', 60000, () => discord('/users/@me/guilds', { token: config.botToken, bot: true }));
const botUser = () => cached('botUser', 3600000, () => discord('/users/@me', { token: config.botToken, bot: true }));
const userGuilds = (session) => cached(`userGuilds:${session.id}`, 60000,
  () => discord('/users/@me/guilds', { token: session.access_token }));

// ---------- sessions ----------
function getSession(req) {
  const id = verifySigned(parseCookies(req).gw_session);
  if (!id) return null;
  const row = apiDb.prepare('SELECT * FROM sessions WHERE id=? AND expires>?').get(id, Date.now());
  return row || null;
}
function requireSession(req) {
  const session = getSession(req);
  if (!session) throw httpError(401, 'UNAUTHENTICATED', 'Log in with Discord first.');
  return session;
}
async function requireGuildAccess(req, guildId) {
  const session = requireSession(req);
  if (!isSnowflake(guildId)) throw httpError(400, 'BAD_GUILD', 'Invalid server ID.');
  const [mine, bots] = await Promise.all([userGuilds(session), botGuilds()]);
  const guild = mine.find((g) => g.id === guildId);
  if (!guild || !canManage(guild)) throw httpError(403, 'NO_MANAGE_PERMISSION', 'You need Manage Server permission in that server.');
  if (!bots.some((g) => g.id === guildId)) throw httpError(403, 'BOT_NOT_IN_GUILD', 'Guildwarden is not in that server.');
  return { session, guild };
}
function requireBotConfigured() {
  if (!config.botToken || !config.clientId) throw httpError(503, 'NOT_CONFIGURED', 'Bot credentials are not configured on the API server yet.');
}

// ---------- validation for publish endpoints ----------
function cleanText(value, field, max, required = true) {
  if (value === undefined || value === null || value === '') {
    if (required) throw httpError(400, 'BAD_FIELD', `${field} is required.`);
    return '';
  }
  if (typeof value !== 'string' || value.length > max) throw httpError(400, 'BAD_FIELD', `${field} must be text up to ${max} chars.`);
  return value;
}
function cleanColor(value) {
  if (value === undefined || value === null) return 0x3c80f6;
  if (typeof value === 'string') {
    const m = value.match(/^#?([0-9a-fA-F]{6})$/);
    if (!m) throw httpError(400, 'BAD_FIELD', 'color must be #RRGGBB or an integer.');
    return parseInt(m[1], 16);
  }
  if (!Number.isInteger(value) || value < 0 || value > 0xffffff) throw httpError(400, 'BAD_FIELD', 'color must be #RRGGBB or an integer.');
  return value;
}
function cleanEmoji(value) {
  if (!value) return undefined;
  if (typeof value === 'string') {
    const custom = value.match(/^<(a?):([A-Za-z0-9_]{2,32}):(\d{17,20})>$/);
    if (custom) return { id: custom[3], name: custom[2], animated: custom[1] === 'a' };
    if (value.length > 16) throw httpError(400, 'BAD_FIELD', 'emoji is too long.');
    return { name: value };
  }
  throw httpError(400, 'BAD_FIELD', 'emoji must be a unicode emoji or <:name:id>.');
}
const BUTTON_STYLES = { primary: 1, secondary: 2, success: 3, danger: 4 };
async function guildChannelsAndRoles(guildId) {
  const [channels, roles, me] = await Promise.all([
    discord(`/guilds/${guildId}/channels`, { token: config.botToken, bot: true }),
    discord(`/guilds/${guildId}/roles`, { token: config.botToken, bot: true }),
    botUser().then((u) => discord(`/guilds/${guildId}/members/${u.id}`, { token: config.botToken, bot: true })),
  ]);
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const botHighest = Math.max(0, ...(me.roles || []).map((id) => roleById.get(id)?.position ?? 0));
  return { channels, roles, roleById, botHighest };
}
function assertPostableChannel(channels, channelId) {
  if (!isSnowflake(channelId)) throw httpError(400, 'BAD_FIELD', 'channelId must be a Discord channel ID.');
  const channel = channels.find((c) => c.id === channelId);
  if (!channel || ![0, 5].includes(channel.type)) // text / announcement, same as bot sendChannel
    throw httpError(400, 'BAD_CHANNEL', 'Choose a text or announcement channel in this server.');
  return channel;
}
function assertSafeSelfRole(role, guildId, botHighest, supportRole) {
  if (!role) throw httpError(400, 'BAD_ROLE', 'One of the chosen roles does not exist in this server.');
  if (role.id === guildId) throw httpError(400, 'UNSAFE_ROLE', '@everyone cannot be a self-role.');
  if (supportRole && role.id === supportRole) throw httpError(400, 'UNSAFE_ROLE', 'The support team role cannot be self-assigned.');
  if (role.managed) throw httpError(400, 'UNSAFE_ROLE', `Role "${role.name}" is managed by an integration and cannot be self-assigned.`);
  if (hasDangerous(role.permissions)) throw httpError(400, 'UNSAFE_ROLE', `Role "${role.name}" has staff/moderation permissions and cannot be self-assigned.`);
  if (role.position >= botHighest) throw httpError(400, 'ROLE_ABOVE_BOT', `Move the Guildwarden role above "${role.name}" in Server Settings > Roles first.`);
}
const noMentions = { parse: [] };


// ---------- dashboard expansion helpers (v1.1) ----------
const MENTION_EVERYONE = 0x20000n, CHANGE_NICKNAME = 0x4000000n;
function parseOffsets(value = '30;5') {
  if (Array.isArray(value)) value = value.join(';');
  if (typeof value !== 'string') throw httpError(400, 'BAD_FIELD', 'Reminders must be minutes such as 60;15;5, or none.');
  if (value.trim().toLowerCase() === 'none' || value.trim() === '') return [];
  const tokens = value.trim().split(/[;,]/).map((t) => t.trim());
  if (tokens.length > 10 || tokens.some((t) => !/^\d+$/.test(t) || Number(t) < 1 || Number(t) > 10080))
    throw httpError(400, 'BAD_FIELD', 'Use up to 10 reminder offsets in minutes (1-10080), such as 60;15;5, or none.');
  return [...new Set(tokens.map(Number))].sort((a, b) => b - a);
}
function cleanStart(value) {
  const start = typeof value === 'number' ? value : Date.parse(value || '');
  if (!Number.isFinite(start) || start < Date.now() + 60000 || start > Date.now() + 366 * 86400000)
    throw httpError(400, 'BAD_FIELD', 'Choose a time at least 1 minute and at most 1 year from now.');
  return Math.floor(start);
}
function cleanPing(value) {
  const ping = value || 'none';
  if (!['none', 'role', 'everyone'].includes(ping)) throw httpError(400, 'BAD_FIELD', 'ping must be none, role or everyone.');
  return ping;
}
// Effective bot permissions in a channel (base roles + overwrites), mirroring Discord.
function botChannelPerms(guildId, channels, roles, botMember, channelId) {
  const roleById = new Map(roles.map((r) => [r.id, r]));
  let perms = BigInt(roleById.get(guildId)?.permissions || '0');
  for (const id of botMember.roles || []) perms |= BigInt(roleById.get(id)?.permissions || '0');
  if ((perms & ADMINISTRATOR) === ADMINISTRATOR) return (1n << 62n) - 1n;
  const channel = channels.find((c) => c.id === channelId);
  const overwrites = channel?.permission_overwrites || [];
  const apply = (ow) => { if (ow) perms = (perms & ~BigInt(ow.deny || '0')) | BigInt(ow.allow || '0'); };
  apply(overwrites.find((o) => o.id === guildId));
  let allow = 0n, deny = 0n;
  for (const ow of overwrites) if ((botMember.roles || []).includes(ow.id)) { allow |= BigInt(ow.allow || '0'); deny |= BigInt(ow.deny || '0'); }
  perms = (perms & ~deny) | allow;
  apply(overwrites.find((o) => o.id === botMember.user.id));
  return perms;
}
async function guildContext(guildId) {
  const [channels, roles, bot] = await Promise.all([
    discord(`/guilds/${guildId}/channels`, { token: config.botToken, bot: true }),
    discord(`/guilds/${guildId}/roles`, { token: config.botToken, bot: true }),
    botUser(),
  ]);
  const botMember = await discord(`/guilds/${guildId}/members/${bot.id}`, { token: config.botToken, bot: true });
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const botHighest = Math.max(0, ...(botMember.roles || []).map((id) => roleById.get(id)?.position ?? 0));
  return { channels, roles, roleById, bot, botMember, botHighest };
}
// Mirror bot guards.assertPing: both user and bot need Mention Everyone for any ping.
function pingPayload(settings, choice, userGuild, botPerms) {
  if (choice === 'none') return { content: undefined, allowed_mentions: { parse: [] } };
  const userPerms = BigInt(userGuild?.permissions || '0');
  const userCan = userGuild?.owner === true || (userPerms & (MENTION_EVERYONE | ADMINISTRATOR)) !== 0n;
  if (!userCan || (botPerms & MENTION_EVERYONE) !== MENTION_EVERYONE)
    throw httpError(403, 'PING_PERMISSION', 'Both you and the bot need Mention Everyone permission in that channel to send a ping.');
  if (choice === 'everyone') {
    if (!settings.allowEveryone) throw httpError(403, 'EVERYONE_DISABLED', 'Turn on "Allow @everyone pings" in Automod/Alerts settings first.');
    return { content: '@everyone', allowed_mentions: { parse: ['everyone'] } };
  }
  if (!settings.alertRole) throw httpError(400, 'NO_ALERT_ROLE', 'Set an alert subscribers role in Channels & Roles first.');
  return { content: `<@&${settings.alertRole}>`, allowed_mentions: { parse: [], roles: [settings.alertRole] } };
}
function tx(fn) {
  botDb.exec('BEGIN IMMEDIATE');
  try { const r = fn(); botDb.exec('COMMIT'); return r; }
  catch (e) { botDb.exec('ROLLBACK'); throw e; }
}
const noticeFingerprint = (row) => createHash('sha256')
  .update(JSON.stringify([row.channel, row.title, row.body, row.start, row.ping, row.pingRole || null, row.offsets])).digest('hex');
function noticeRowFromBody(guildId, body, settings) {
  const channel = body?.channelId || (body?.destination === 'timeline' ? settings.timelineChannel : settings.announcementChannel);
  if (!isSnowflake(channel || '')) throw httpError(400, 'BAD_CHANNEL', 'Choose a channel (or set announcements/timeline channel in setup first).');
  return {
    channel, title: cleanText(body?.title, 'title', 150), body: cleanText(body?.body, 'body', 12000),
    start: cleanStart(body?.start), ping: cleanPing(body?.ping),
    pingRole: cleanPing(body?.ping) === 'role' ? settings.alertRole : null,
    offsets: parseOffsets(body?.reminders ?? settings.noticeReminders ?? '30;5'),
  };
}
function insertNoticeJobs(guildId, id, revision, row) {
  const now = Date.now();
  const jobs = [...row.offsets, 0].map((minutes) => ({ minutes, due: row.start - minutes * 60000 })).filter((j) => j.due > now);
  if (!jobs.some((j) => j.minutes === 0)) throw httpError(400, 'BAD_FIELD', 'Choose a future notice time.');
  for (const job of jobs)
    botDb.prepare('INSERT INTO notice_jobs(notice,guild,revision,minutes,due,channel) VALUES(?,?,?,?,?,?)')
      .run(id, guildId, revision, job.minutes, job.due, row.channel);
}
const kvkNameClean = (value) => {
  const name = String(value ?? '').normalize('NFKC').trim();
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw httpError(400, 'BAD_FIELD', 'Choose a KvK name of 1-80 characters.');
  return { name, key: name.toLowerCase() };
};
const governorIdClean = (value) => {
  const id = String(value ?? '').trim().replace(/^(\d+)\.0+$/, '$1');
  if (!/^\d{1,24}$/.test(id)) throw httpError(400, 'BAD_FIELD', 'Governor ID must be 1-24 digits.');
  return id;
};


// ---------- v2 helpers: audit, permissions, panels, uploads ----------
const PERM = { Kick: 0x2n, Ban: 0x4n, Admin: 0x8n, ManageChannels: 0x10n, ManageGuild: 0x20n,
  AddReactions: 0x40n, ViewChannel: 0x400n, SendMessages: 0x800n, ManageMessages: 0x2000n,
  EmbedLinks: 0x4000n, AttachFiles: 0x8000n, ReadHistory: 0x10000n, MentionEveryone: 0x20000n,
  ChangeNickname: 0x4000000n, ManageRoles: 0x10000000n, ModerateMembers: 0x10000000000n };
const ALL_PERMS = (1n << 62n) - 1n;
function audit(guildId, session, action, detail = '') {
  try {
    apiDb.prepare('INSERT INTO audit_log(guild,actor,username,action,detail,created) VALUES(?,?,?,?,?,?)')
      .run(guildId, session?.user_id || null, session?.username || null, action, String(detail).slice(0, 500), Date.now());
  } catch { /* audit must never break the action */ }
}
const guildInfo = (guildId) => cached(`guildInfo:${guildId}`, 60000,
  () => discord(`/guilds/${guildId}?with_counts=true`, { token: config.botToken, bot: true }));
function memberGuildPerms(guildId, roles, member, ownerId) {
  if (member?.user?.id === ownerId) return ALL_PERMS;
  const roleById = new Map(roles.map((r) => [r.id, r]));
  let perms = BigInt(roleById.get(guildId)?.permissions || '0');
  for (const id of member?.roles || []) perms |= BigInt(roleById.get(id)?.permissions || '0');
  if ((perms & PERM.Admin) === PERM.Admin) return ALL_PERMS;
  return perms;
}
function memberChannelPerms(guildId, channels, roles, member, channelId, ownerId) {
  let perms = memberGuildPerms(guildId, roles, member, ownerId);
  if (perms === ALL_PERMS) return perms;
  const channel = channels.find((c) => c.id === channelId);
  const overwrites = channel?.permission_overwrites || [];
  const apply = (ow) => { if (ow) perms = (perms & ~BigInt(ow.deny || '0')) | BigInt(ow.allow || '0'); };
  apply(overwrites.find((o) => o.id === guildId));
  let allow = 0n, deny = 0n;
  for (const ow of overwrites) if ((member?.roles || []).includes(ow.id)) { allow |= BigInt(ow.allow || '0'); deny |= BigInt(ow.deny || '0'); }
  perms = (perms & ~deny) | allow;
  apply(overwrites.find((o) => o.id === member?.user?.id));
  return perms;
}
const highestPos = (roles, member) => {
  const roleById = new Map(roles.map((r) => [r.id, r]));
  return Math.max(0, ...(member?.roles || []).map((id) => roleById.get(id)?.position ?? 0));
};
async function actorContext(guildId, session) {
  const [ctx, info, actorMember] = await Promise.all([
    guildContext(guildId), guildInfo(guildId),
    discord(`/guilds/${guildId}/members/${session.user_id}`, { token: config.botToken, bot: true }),
  ]);
  return { ...ctx, info, ownerId: info.owner_id, actorMember,
    actorPerms: memberGuildPerms(guildId, ctx.roles, actorMember, info.owner_id),
    botPerms: memberGuildPerms(guildId, ctx.roles, ctx.botMember, info.owner_id),
    actorHighest: highestPos(ctx.roles, actorMember) };
}
function requirePerm(perms, bit, label) {
  if ((perms & bit) !== bit) throw httpError(403, 'MISSING_PERMISSION', `You need the ${label} permission for this action.`);
}
function requireBotPerm(perms, bit, label) {
  if ((perms & bit) !== bit) throw httpError(403, 'BOT_MISSING_PERMISSION', `Guildwarden needs the ${label} permission for this action. Check its role.`);
}
async function staffLog(guildId, title, description) {
  const channelId = readSettings(guildId).merged.logChannel;
  if (!channelId) return;
  try {
    await discord(`/channels/${channelId}/messages`, { token: config.botToken, bot: true, method: 'POST',
      body: { embeds: [{ title: title.slice(0, 256), description: String(description).slice(0, 3900), color: 0x3c80f6,
        footer: { text: readSettings(guildId).merged.brand || 'Guildwarden' }, timestamp: new Date().toISOString() }],
        allowed_mentions: noMentions } });
  } catch { /* staff log is best-effort, mirroring bot messages.log */ }
}
function addCase(guildId, target, actor, action, reason) {
  return tx(() => {
    const n = botDb.prepare('SELECT COALESCE(MAX(number),0)+1 n FROM cases WHERE guild=?').get(guildId).n;
    botDb.prepare('INSERT INTO cases(guild,number,target,actor,action,reason,created) VALUES(?,?,?,?,?,?,?)')
      .run(guildId, n, target, actor, action, reason, Date.now());
    return n;
  });
}
function decodeUpload(body, { maxBytes, extensions }) {
  const filename = cleanText(body?.filename, 'filename', 200);
  if (!extensions.some((ext) => filename.toLowerCase().endsWith(ext)))
    throw httpError(400, 'BAD_FILE', `Upload a ${extensions.join(' or ')} file.`);
  if (typeof body?.dataBase64 !== 'string' || !body.dataBase64)
    throw httpError(400, 'BAD_FILE', 'No file data received. Choose the file again.');
  const bytes = Buffer.from(body.dataBase64, 'base64');
  if (!bytes.length || bytes.length > maxBytes)
    throw httpError(400, 'BAD_FILE', `File must be 1 byte to ${Math.round(maxBytes / 1048576)} MB.`);
  return { filename, bytes };
}
function imageKind(bytes) {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { ext: 'png', mime: 'image/png' };
  if (bytes.length > 3 && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return { ext: 'jpg', mime: 'image/jpeg' };
  if (bytes.length > 6 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return { ext: 'gif', mime: 'image/gif' };
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP')
    return { ext: 'webp', mime: 'image/webp' };
  return null;
}
async function importBotModule(name) {
  try {
    return await import(pathToFileURL(join(botDir, 'src', name)).href);
  } catch {
    throw httpError(503, 'BOT_MODULE_UNAVAILABLE', `The bot module ${name} could not be loaded on the server. Check the bot install.`);
  }
}
function recordPanelApi(guildId, { id, kind, channel, message, title, description = '', color = 0x3c80f6, singleChoice = false, choices = [] }) {
  const now = Date.now();
  const panelId = id || randomBytes(6).toString('hex');
  tx(() => {
    botDb.prepare(`INSERT INTO published_panels(id,guild,kind,channel,message,title,description,color,single_choice,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild,channel,message) DO UPDATE SET kind=excluded.kind,title=excluded.title,
      description=excluded.description,color=excluded.color,single_choice=excluded.single_choice,updated=excluded.updated`)
      .run(panelId, guildId, kind, channel, message, title, description, color, singleChoice ? 1 : 0, now, now);
    const row = botDb.prepare('SELECT id FROM published_panels WHERE guild=? AND channel=? AND message=?').get(guildId, channel, message);
    botDb.prepare('DELETE FROM panel_roles WHERE panel=?').run(row.id);
    const ins = botDb.prepare('INSERT INTO panel_roles(panel,role,label,emoji,style,position) VALUES(?,?,?,?,?,?)');
    choices.forEach((c, n) => ins.run(row.id, c.roleId, c.label, typeof c.emoji === 'string' ? c.emoji : null,
      typeof c.style === 'string' ? BUTTON_STYLES[c.style] : (c.style || 2), n));
  });
  const row = botDb.prepare('SELECT id FROM published_panels WHERE guild=? AND channel=? AND message=?').get(guildId, channel, message);
  return row.id;
}
function panelWithChoices(guildId, id) {
  const row = botDb.prepare('SELECT * FROM published_panels WHERE guild=? AND id=?').get(guildId, id);
  if (!row) return null;
  return { ...row, singleChoice: !!row.single_choice,
    choices: botDb.prepare('SELECT role AS roleId,label,emoji,style,position FROM panel_roles WHERE panel=? ORDER BY position').all(id) };
}
function selfRoleComponents(choices) {
  const rows = [];
  for (let n = 0; n < choices.length; n += 5) {
    rows.push({ type: 1, components: choices.slice(n, n + 5).map((c) => ({
      type: 2, custom_id: `role:${c.roleId}`, label: String(c.label).slice(0, 80),
      style: typeof c.style === 'string' ? BUTTON_STYLES[c.style] : (c.style || 2),
      ...(c.emoji ? { emoji: cleanEmoji(c.emoji) } : {}),
    })) });
  }
  return rows;
}
function validateChoices(choices) {
  if (!Array.isArray(choices) || choices.length < 1 || choices.length > 25)
    throw httpError(400, 'BAD_FIELD', 'choices must contain 1-25 role buttons.');
  const seen = new Set();
  for (const c of choices) {
    if (!isSnowflake(c?.roleId)) throw httpError(400, 'BAD_FIELD', 'Each choice needs a valid roleId.');
    if (seen.has(c.roleId)) throw httpError(400, 'BAD_FIELD', 'Each role can appear only once per panel.');
    seen.add(c.roleId);
    cleanText(c.label, 'label', 80);
    if (c.style !== undefined && !(c.style in BUTTON_STYLES) && ![1, 2, 3, 4].includes(c.style))
      throw httpError(400, 'BAD_FIELD', 'style must be primary, secondary, success or danger.');
    cleanEmoji(c.emoji);
  }
  return seen;
}

function writeSettings(guildId, patch) {
  const { saved } = readSettings(guildId);
  const value = { ...saved, ...patch };
  if (JSON.stringify(value).length > 32768) throw httpError(413, 'TOO_LARGE', 'Settings are too large.');
  botDb.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET json=excluded.json')
    .run(guildId, JSON.stringify(value));
  return readSettings(guildId).merged;
}

// ---------- routes ----------
async function route(req, res, url, body) {
  const path = url.pathname;
  const guildMatch = path.match(/^\/guilds\/(\d{17,20})(\/[A-Za-z0-9/-]+)?$/);

  if (req.method === 'GET' && path === '/health')
    return send(res, 200, { ok: true, service: 'guildwarden-api', version: VERSION });

  if (req.method === 'GET' && path === '/auth/login') {
    requireBotConfigured();
    if (!config.clientSecret) throw httpError(503, 'NOT_CONFIGURED', 'DISCORD_CLIENT_SECRET is not set on the API server yet.');
    const state = randomBytes(24).toString('base64url');
    const params = new URLSearchParams({
      client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code',
      scope: 'identify guilds', state, prompt: 'consent',
    });
    res.writeHead(302, { Location: `https://discord.com/oauth2/authorize?${params}`,
      'Set-Cookie': cookieHeader('gw_oauth_state', signedCookieValue(state), 600) });
    return res.end();
  }

  if (req.method === 'GET' && path === '/auth/callback') {
    requireBotConfigured();
    if (!config.clientSecret) throw httpError(503, 'NOT_CONFIGURED', 'DISCORD_CLIENT_SECRET is not set on the API server yet.');
    const code = url.searchParams.get('code'), state = url.searchParams.get('state');
    const expected = verifySigned(parseCookies(req).gw_oauth_state);
    if (!code || !state || !expected || state !== expected)
      throw httpError(400, 'BAD_STATE', 'Login session expired or was tampered with. Start login again.');
    const tokenRes = await fetch(`${DISCORD}/oauth2/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret,
        grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (!tokenRes?.ok) throw httpError(502, 'OAUTH_FAILED', 'Discord login failed. Try again.');
    const token = await tokenRes.json();
    const user = await discord('/users/@me', { token: token.access_token });
    const id = randomBytes(32).toString('base64url');
    const expires = Date.now() + Math.min(token.expires_in || 604800, 604800) * 1000;
    apiDb.prepare('INSERT INTO sessions(id,user_id,username,avatar,access_token,expires,created) VALUES(?,?,?,?,?,?,?)')
      .run(id, user.id, user.username, user.avatar || null, token.access_token, expires, Date.now());
    res.writeHead(302, { Location: config.dashboardUrl, 'Set-Cookie': [
      cookieHeader('gw_session', signedCookieValue(id), Math.floor((expires - Date.now()) / 1000)),
      cookieHeader('gw_oauth_state', '', 0)] });
    return res.end();
  }

  if (req.method === 'POST' && path === '/auth/logout') {
    const session = getSession(req);
    if (session) { apiDb.prepare('DELETE FROM sessions WHERE id=?').run(session.id); cache.delete(`userGuilds:${session.id}`); }
    res.setHeader('Set-Cookie', cookieHeader('gw_session', '', 0));
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && path === '/auth/me') {
    const s = requireSession(req);
    return send(res, 200, { id: s.user_id, username: s.username,
      avatarUrl: s.avatar ? `https://cdn.discordapp.com/avatars/${s.user_id}/${s.avatar}.png` : null });
  }

  if (req.method === 'GET' && path === '/guilds') {
    requireBotConfigured();
    const session = requireSession(req);
    const [mine, bots] = await Promise.all([userGuilds(session), botGuilds()]);
    const botIds = new Set(bots.map((g) => g.id));
    return send(res, 200, { guilds: mine.filter((g) => canManage(g) && botIds.has(g.id)).map((g) => ({
      id: g.id, name: g.name, owner: g.owner === true,
      iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png` : null })) });
  }

  if (guildMatch) {
    requireBotConfigured();
    const guildId = guildMatch[1], sub = guildMatch[2] || '';
    const { session, guild: userGuild } = await requireGuildAccess(req, guildId); // re-checked on every guild route

    if (req.method === 'GET' && sub === '/settings')
      return send(res, 200, { guildId, settings: readSettings(guildId).merged });

    if (req.method === 'PUT' && sub === '/settings') {
      const patch = validateSettingsPatch(body);
      const { saved } = readSettings(guildId);
      // Merge over the raw saved JSON so fields this API doesn't know survive.
      const value = { ...saved, ...patch };
      if (JSON.stringify(value).length > 32768) throw httpError(413, 'TOO_LARGE', 'Settings are too large.');
      botDb.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET json=excluded.json')
        .run(guildId, JSON.stringify(value));
      audit(guildId, session, 'settings.update', Object.keys(patch).join(','));
      return send(res, 200, { guildId, settings: readSettings(guildId).merged });
    }

    if (req.method === 'GET' && sub === '/channels') {
      const { channels } = await guildChannelsAndRoles(guildId);
      return send(res, 200, { channels: channels
        .map((c) => ({ id: c.id, name: c.name, type: c.type, position: c.position ?? 0, parentId: c.parent_id || null }))
        .sort((a, b) => a.position - b.position) });
    }

    if (req.method === 'GET' && sub === '/roles') {
      const { roles, botHighest } = await guildChannelsAndRoles(guildId);
      const supportRole = readSettings(guildId).merged.supportRole;
      return send(res, 200, { roles: roles.map((r) => ({
        id: r.id, name: r.name, color: r.color, position: r.position, managed: !!r.managed,
        permissions: String(r.permissions),
        selfAssignable: r.id !== guildId && !r.managed && !hasDangerous(r.permissions)
          && r.position < botHighest && r.id !== supportRole,
      })).sort((a, b) => b.position - a.position) });
    }

    if (req.method === 'POST' && sub === '/selfroles/publish') {
      const singleChoice = body?.singleChoice === true;
      const title = cleanText(body?.title, 'title', 256);
      const description = cleanText(body?.description, 'description', 4000, false);
      const color = cleanColor(body?.color);
      const choices = body?.choices;
      if (!Array.isArray(choices) || choices.length < 1 || choices.length > 25)
        throw httpError(400, 'BAD_FIELD', 'choices must contain 1-25 role buttons.');
      const seen = new Set();
      for (const c of choices) {
        if (!isSnowflake(c?.roleId)) throw httpError(400, 'BAD_FIELD', 'Each choice needs a valid roleId.');
        if (seen.has(c.roleId)) throw httpError(400, 'BAD_FIELD', 'Each role can appear only once per panel.');
        seen.add(c.roleId);
        cleanText(c.label, 'label', 80);
        if (c.style !== undefined && !(c.style in BUTTON_STYLES) && ![1, 2, 3, 4].includes(c.style))
          throw httpError(400, 'BAD_FIELD', 'style must be primary, secondary, success or danger.');
        cleanEmoji(c.emoji);
      }
      const { channels, roleById, botHighest } = await guildChannelsAndRoles(guildId);
      assertPostableChannel(channels, body.channelId);
      const supportRole = readSettings(guildId).merged.supportRole;
      for (const c of choices) assertSafeSelfRole(roleById.get(c.roleId), guildId, botHighest, supportRole);
      // Bot allows max 25 self-roles per server total (src/panels.js).
      const existing = botDb.prepare('SELECT role FROM selfroles WHERE guild=?').all(guildId).map((r) => r.role);
      const total = new Set([...existing, ...seen]).size;
      if (total > 25) throw httpError(400, 'TOO_MANY_ROLES',
        `This server already has ${existing.length} self-roles; the bot allows 25 total. Remove some first.`);
      const rows = [];
      for (let n = 0; n < choices.length; n += 5) {
        rows.push({ type: 1, components: choices.slice(n, n + 5).map((c) => ({
          type: 2, custom_id: `role:${c.roleId}`, label: c.label.slice(0, 80),
          style: typeof c.style === 'string' ? BUTTON_STYLES[c.style] : (c.style || 2),
          ...(c.emoji ? { emoji: cleanEmoji(c.emoji) } : {}),
        })) });
      }
      const message = await discord(`/channels/${body.channelId}/messages`, {
        token: config.botToken, bot: true, method: 'POST',
        body: { embeds: [{ title, description: description || undefined, color }],
          components: rows, allowed_mentions: noMentions },
      });
      // Persist in the bot's own table so its role: button handler toggles these.
      // Single-choice: roles share a choice_group; the bot removes siblings on click.
      const panelId = recordPanelApi(guildId, { kind: 'selfrole', channel: body.channelId, message: message.id,
        title, description, color, singleChoice, choices });
      const upsert = botDb.prepare(`INSERT INTO selfroles(guild,role,label,choice_group) VALUES(?,?,?,?)
        ON CONFLICT(guild,role) DO UPDATE SET label=excluded.label,choice_group=excluded.choice_group`);
      tx(() => { for (const c of choices) upsert.run(guildId, c.roleId, c.label.slice(0, 80), singleChoice ? `panel:${panelId}` : null); });
      audit(guildId, session, 'selfrole.publish', `${title} (${choices.length} roles${singleChoice ? ', single-choice' : ''})`);
      return send(res, 201, { ok: true, messageId: message.id, channelId: body.channelId, roles: choices.length, panelId, singleChoice });
    }

    if (req.method === 'POST' && sub === '/announce') {
      const title = cleanText(body?.title, 'title', 150);
      const description = cleanText(body?.description, 'description', 3500, false);
      const color = cleanColor(body?.color);
      const ping = cleanPing(body?.ping);
      const settings = readSettings(guildId).merged;
      const channelId = body?.channelId || settings.announcementChannel;
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, channelId);
      const mention = pingPayload(settings, ping, userGuild, botChannelPerms(guildId, ctx.channels, ctx.roles, ctx.botMember, channelId));
      const message = await discord(`/channels/${channelId}/messages`, {
        token: config.botToken, bot: true, method: 'POST',
        body: { ...(mention.content ? { content: mention.content } : {}),
          embeds: [{ title, description: description || undefined, color,
            footer: { text: settings.brand || 'Guildwarden' }, timestamp: new Date().toISOString() }],
          allowed_mentions: mention.allowed_mentions },
      });
      const announcementId = randomBytes(6).toString('hex');
      apiDb.prepare(`INSERT INTO announcements(id,guild,channel,message,title,description,color,ping,actor,created,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(announcementId, guildId, channelId, message.id, title, description,
        color, ping, session.user_id, Date.now(), Date.now());
      audit(guildId, session, 'announcement.send', title);
      return send(res, 201, { ok: true, messageId: message.id, channelId, ping, announcementId });
    }

    // ----- overview + bot identity -----
    if (req.method === 'GET' && sub === '/overview') {
      const ctx = await guildContext(guildId);
      const count = (sql) => botDb.prepare(sql).get(guildId).n;
      return send(res, 200, {
        guildId, botUsername: ctx.bot.username, botNickname: ctx.botMember.nick || null,
        brand: readSettings(guildId).merged.brand,
        counts: {
          selfRoles: count('SELECT COUNT(*) n FROM selfroles WHERE guild=?'),
          noticesQueued: count(`SELECT COUNT(*) n FROM notices n JOIN notice_jobs j ON j.notice=n.id AND j.revision=n.revision AND j.minutes=0 WHERE n.guild=? AND n.status='active' AND j.state IN ('pending','sending')`),
          events: botDb.prepare("SELECT COUNT(*) n FROM events WHERE guild=? AND status='active' AND start>?").get(guildId, Date.now()).n,
          kvks: count('SELECT COUNT(*) n FROM kvks WHERE guild=?'),
          cases: count('SELECT COUNT(*) n FROM cases WHERE guild=?'),
          openTickets: count("SELECT COUNT(*) n FROM tickets WHERE guild=? AND status='open'"),
          locks: count('SELECT COUNT(*) n FROM locks WHERE guild=?'),
        },
      });
    }
    if (req.method === 'POST' && sub === '/bot-name') {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (name.length > 32) throw httpError(400, 'BAD_FIELD', 'Bot name must be 1-32 characters (empty resets it).');
      await discord(`/guilds/${guildId}/members/@me`, { token: config.botToken, bot: true, method: 'PATCH',
        body: { nick: name || null } });
      const { saved } = readSettings(guildId);
      botDb.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET json=excluded.json')
        .run(guildId, JSON.stringify({ ...saved, brand: name || null }));
      audit(guildId, session, 'bot.rename', name || '(reset)');
      return send(res, 200, { ok: true, botNickname: name || null, brand: name || null });
    }
    if (req.method === 'GET' && sub === '/invite-url') {
      // Permission set mirrors bot src/messages.js invitePermissions.
      const perms = [0x400n,0x800n,0x4000n,0x8000n,0x10000n,0x2000n,0x10n,0x10000000n,0x10000000000n,0x2n,0x4n,0x20000n,0x4000000n]
        .reduce((a, b) => a | b, 0n);
      return send(res, 200, { url: `https://discord.com/oauth2/authorize?client_id=${config.clientId}&scope=bot+applications.commands&permissions=${perms}&integration_type=0` });
    }
    if (req.method === 'POST' && sub === '/reset') {
      const groups = { welcome: ['welcomeChannel','welcomeTitle','welcomeText','autoRole','welcomePreset','welcomeFooter','welcomeColor','welcomeBannerFile','welcomeBannerURL','welcomeLinks','welcomeShowLinks','welcomeMention'],
        logs: ['logChannel'], tickets: ['ticketCategory','supportRole','ticketPanelChannel','ticketPanelTitle','ticketPanelText'],
        alerts: ['alertChannel','alertRole','allowEveryone'], announcements: ['announcementChannel'], timeline: ['timelineChannel'],
        bot_setup: ['botSetupChannel'], automod: ['antiSpam','antiInvites','spamLimit','spamWindow'] };
      const keys = groups[body?.feature];
      if (!keys) throw httpError(400, 'BAD_FIELD', `feature must be one of: ${Object.keys(groups).join(', ')}`);
      const patch = Object.fromEntries(keys.map((k) => [k, SETTINGS_DEFAULTS[k]]));
      const { saved } = readSettings(guildId);
      botDb.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET json=excluded.json')
        .run(guildId, JSON.stringify({ ...saved, ...patch }));
      audit(guildId, session, 'settings.reset', body.feature);
      return send(res, 200, { ok: true, feature: body.feature, settings: readSettings(guildId).merged });
    }

    // ----- self-roles list/add/remove -----
    if (req.method === 'GET' && sub === '/selfroles') {
      const rows = botDb.prepare('SELECT role,label,choice_group FROM selfroles WHERE guild=? ORDER BY label').all(guildId);
      return send(res, 200, { selfRoles: rows.map((r) => ({ roleId: r.role, label: r.label, choiceGroup: r.choice_group })) });
    }
    if (req.method === 'POST' && sub === '/selfroles') {
      const label = cleanText(body?.label, 'label', 60);
      if (!isSnowflake(body?.roleId || '')) throw httpError(400, 'BAD_FIELD', 'roleId is required.');
      const ctx = await guildContext(guildId);
      assertSafeSelfRole(ctx.roleById.get(body.roleId), guildId, ctx.botHighest, readSettings(guildId).merged.supportRole);
      const existing = botDb.prepare('SELECT role FROM selfroles WHERE guild=?').all(guildId);
      if (existing.length >= 25 && !existing.some((r) => r.role === body.roleId))
        throw httpError(400, 'TOO_MANY_ROLES', 'This server already has the maximum 25 self-roles.');
      botDb.prepare('INSERT INTO selfroles(guild,role,label) VALUES(?,?,?) ON CONFLICT(guild,role) DO UPDATE SET label=excluded.label')
        .run(guildId, body.roleId, label);
      audit(guildId, session, 'selfrole.add', label);
      return send(res, 201, { ok: true, roleId: body.roleId, label });
    }
    const selfRoleDel = sub.match(/^\/selfroles\/(\d{17,20})$/);
    if (req.method === 'DELETE' && selfRoleDel) {
      const changed = botDb.prepare('DELETE FROM selfroles WHERE guild=? AND role=?').run(guildId, selfRoleDel[1]).changes;
      if (changed) audit(guildId, session, 'selfrole.remove', selfRoleDel[1]);
      return send(res, 200, { ok: true, removed: changed > 0 });
    }

    // ----- scheduled notices -----
    if (req.method === 'GET' && sub === '/notices') {
      const status = url.searchParams.get('status') || 'all';
      const filters = { queued: "AND j.state IN ('pending','sending')", sent: "AND j.state='sent'",
        failed: "AND j.state IN ('failed','blocked','unknown','missed','partial')", cancelled: "AND j.state='cancelled'", all: '' };
      if (!(status in filters)) throw httpError(400, 'BAD_FIELD', 'status must be queued, sent, failed, cancelled or all.');
      const rows = botDb.prepare(`SELECT n.id,n.channel,n.title,n.body,n.start,n.ping,n.ping_role,n.offsets,n.batch,n.revision,n.status,j.state
        FROM notices n JOIN notice_jobs j ON j.notice=n.id AND j.revision=n.revision AND j.minutes=0
        WHERE n.guild=? ${filters[status]} ORDER BY n.start DESC LIMIT 100`).all(guildId);
      return send(res, 200, { paused: !!readSettings(guildId).merged.noticePaused,
        notices: rows.map((r) => ({ ...r, pingRole: r.ping_role, offsets: JSON.parse(r.offsets || '[]') })) });
    }
    if (req.method === 'POST' && sub === '/notices') {
      const settings = readSettings(guildId).merged;
      const row = noticeRowFromBody(guildId, body, settings);
      const repeatFreq = body?.repeat?.freq || 'none';
      const repeatCount = body?.repeat?.occurrences ?? 1;
      if (!['none', 'daily', 'weekly'].includes(repeatFreq) || !Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 52)
        throw httpError(400, 'BAD_FIELD', 'repeat must be daily/weekly with 1-52 occurrences.');
      if (repeatFreq !== 'none' && row.start + (repeatCount - 1) * (repeatFreq === 'daily' ? 86400000 : 604800000) > Date.now() + 366 * 86400000)
        throw httpError(400, 'BAD_FIELD', 'The last repeat must be within 1 year.');
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, row.channel);
      pingPayload(settings, row.ping, userGuild, botChannelPerms(guildId, ctx.channels, ctx.roles, ctx.botMember, row.channel));
      const batch = randomBytes(4).toString('hex');
      const ids = tx(() => {
        const queued = botDb.prepare(`SELECT COUNT(*) n FROM notices n JOIN notice_jobs j ON j.notice=n.id AND j.revision=n.revision AND j.minutes=0
          WHERE n.guild=? AND n.status='active' AND j.state IN ('pending','sending')`).get(guildId).n;
        if (queued + repeatCount > 10000) throw httpError(400, 'TOO_MANY', 'This server can hold up to 10,000 queued notices.');
        const step = repeatFreq === 'daily' ? 86400000 : repeatFreq === 'weekly' ? 604800000 : 0;
        const out = [];
        for (let n = 0; n < repeatCount; n++) {
          const item = { ...row, start: row.start + n * step };
          const fingerprint = noticeFingerprint(item);
          if (botDb.prepare("SELECT 1 FROM notices WHERE guild=? AND fingerprint=? AND status='active'").get(guildId, fingerprint))
            throw httpError(409, 'DUPLICATE', 'That exact notice is already queued at one of those times. Nothing was queued.');
          const nid = randomBytes(6).toString('hex');
          botDb.prepare('INSERT INTO notices(id,guild,channel,actor,title,body,start,ping,ping_role,offsets,fingerprint,batch,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(nid, guildId, item.channel, session.user_id, item.title, item.body, item.start, item.ping, item.pingRole, JSON.stringify(item.offsets), fingerprint, batch, Date.now());
          insertNoticeJobs(guildId, nid, 1, item);
          out.push(nid);
        }
        return out;
      });
      audit(guildId, session, 'notice.create', `${row.title}${repeatCount > 1 ? ` x${repeatCount} ${repeatFreq}` : ''}`);
      return send(res, 201, { ok: true, id: ids[0], ids, start: row.start, occurrences: ids.length });
    }
    const noticeMatch = sub.match(/^\/notices\/([a-f0-9]{12})(\/cancel)?$/);
    if (noticeMatch && req.method === 'PUT' && !noticeMatch[2]) {
      const settings = readSettings(guildId).merged;
      const row = noticeRowFromBody(guildId, body, settings);
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, row.channel);
      pingPayload(settings, row.ping, userGuild, botChannelPerms(guildId, ctx.channels, ctx.roles, ctx.botMember, row.channel));
      const revision = tx(() => {
        const current = botDb.prepare('SELECT * FROM notices WHERE guild=? AND id=?').get(guildId, noticeMatch[1]);
        if (!current) throw httpError(404, 'NOT_FOUND', 'Notice not found.');
        if (body?.revision !== undefined && body.revision !== current.revision)
          throw httpError(409, 'CHANGED', 'This notice changed while you were editing it. Refresh and try again.');
        if (current.status !== 'active') throw httpError(400, 'NOT_ACTIVE', 'Only an active queued notice can be edited.');
        const main = botDb.prepare('SELECT state FROM notice_jobs WHERE guild=? AND notice=? AND revision=? AND minutes=0').get(guildId, current.id, current.revision);
        const sending = botDb.prepare("SELECT 1 FROM notice_jobs WHERE guild=? AND notice=? AND state='sending'").get(guildId, current.id);
        if (sending || main?.state !== 'pending') throw httpError(400, 'NOT_EDITABLE', 'Only a queued notice that is not currently sending can be edited.');
        const fingerprint = noticeFingerprint(row);
        if (botDb.prepare("SELECT 1 FROM notices WHERE guild=? AND fingerprint=? AND status='active' AND id<>?").get(guildId, fingerprint, current.id))
          throw httpError(409, 'DUPLICATE', 'That edit would duplicate another scheduled notice.');
        botDb.prepare("UPDATE notice_jobs SET state='cancelled' WHERE guild=? AND notice=? AND state='pending'").run(guildId, current.id);
        const rev = current.revision + 1;
        botDb.prepare('UPDATE notices SET channel=?,actor=?,title=?,body=?,start=?,ping=?,ping_role=?,offsets=?,fingerprint=?,revision=? WHERE guild=? AND id=?')
          .run(row.channel, session.user_id, row.title, row.body, row.start, row.ping, row.pingRole, JSON.stringify(row.offsets), fingerprint, rev, guildId, current.id);
        insertNoticeJobs(guildId, current.id, rev, row);
        return rev;
      });
      audit(guildId, session, 'notice.edit', noticeMatch[1]);
      return send(res, 200, { ok: true, id: noticeMatch[1], revision });
    }
    if (noticeMatch && (req.method === 'DELETE' || (req.method === 'POST' && noticeMatch[2]))) {
      const changed = tx(() => {
        const c = botDb.prepare(`UPDATE notices SET status='cancelled' WHERE guild=? AND id=? AND status='active'
          AND EXISTS(SELECT 1 FROM notice_jobs j WHERE j.notice=notices.id AND j.revision=notices.revision AND j.minutes=0 AND j.state IN ('pending','sending'))`)
          .run(guildId, noticeMatch[1]).changes;
        if (c) botDb.prepare("UPDATE notice_jobs SET state='cancelled' WHERE guild=? AND notice=? AND state='pending'").run(guildId, noticeMatch[1]);
        return c;
      });
      if (!changed) throw httpError(404, 'NOT_FOUND', 'No queued notice with that ID to cancel.');
      audit(guildId, session, 'notice.cancel', noticeMatch[1]);
      return send(res, 200, { ok: true, cancelled: true });
    }

    // ----- events -----
    if (req.method === 'GET' && sub === '/events') {
      const rows = botDb.prepare(`SELECT e.id,e.channel,e.title,e.details,e.start,e.ping,e.status,e.delivery,
        (SELECT COUNT(*) FROM rsvps r WHERE r.event=e.id AND r.choice='going') going,
        (SELECT COUNT(*) FROM rsvps r WHERE r.event=e.id AND r.choice='declined') declined
        FROM events e WHERE e.guild=? AND e.status='active' AND e.start>? ORDER BY e.start LIMIT 50`).all(guildId, Date.now());
      return send(res, 200, { events: rows });
    }
    if (req.method === 'POST' && sub === '/events') {
      const settings = readSettings(guildId).merged;
      const title = cleanText(body?.title, 'title', 150);
      const details = cleanText(body?.details, 'details', 4000);
      const start = cleanStart(body?.start);
      const ping = cleanPing(body?.ping);
      const channelId = body?.channelId || settings.timelineChannel;
      if (!isSnowflake(channelId || '')) throw httpError(400, 'BAD_CHANNEL', 'Choose a channel (or set the timeline channel in setup first).');
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, channelId);
      pingPayload(settings, ping, userGuild, botChannelPerms(guildId, ctx.channels, ctx.roles, ctx.botMember, channelId));
      const id = tx(() => {
        const n = botDb.prepare("SELECT COUNT(*) n FROM events WHERE guild=? AND status='active' AND start>?").get(guildId, Date.now()).n;
        if (n >= 50) throw httpError(400, 'TOO_MANY', 'This server already has 50 upcoming events.');
        const eid = randomBytes(6).toString('hex');
        // delivery='scheduled' + single 0-minute reminder = bot sends the message at start (event-service.js).
        botDb.prepare('INSERT INTO events(id,guild,channel,title,details,start,ping,actor,delivery) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(eid, guildId, channelId, title, details, start, ping, session.user_id, 'scheduled');
        botDb.prepare('INSERT INTO reminders(event,minutes,due) VALUES(?,0,?)').run(eid, start);
        return eid;
      });
      audit(guildId, session, 'event.create', title);
      return send(res, 201, { ok: true, id, start });
    }
    const eventMatch = sub.match(/^\/events\/([a-f0-9]{12})\/(cancel|roster)$/);
    if (eventMatch && req.method === 'POST' && eventMatch[2] === 'cancel') {
      const changed = tx(() => {
        const c = botDb.prepare("UPDATE events SET status='cancelled' WHERE guild=? AND id=? AND status='active'").run(guildId, eventMatch[1]).changes;
        if (c) botDb.prepare("UPDATE reminders SET state='cancelled' WHERE event=? AND state='pending'").run(eventMatch[1]);
        return c;
      });
      if (!changed) throw httpError(404, 'NOT_FOUND', 'No active event with that ID.');
      audit(guildId, session, 'event.cancel', eventMatch[1]);
      return send(res, 200, { ok: true, cancelled: true });
    }
    if (eventMatch && req.method === 'GET' && eventMatch[2] === 'roster') {
      const rows = botDb.prepare(`SELECT r.user,r.choice FROM rsvps r JOIN events e ON e.id=r.event
        WHERE e.guild=? AND e.id=? ORDER BY r.choice,r.user LIMIT 200`).all(guildId, eventMatch[1]);
      return send(res, 200, { roster: rows });
    }

    // ----- tickets -----
    if (req.method === 'GET' && sub === '/tickets') {
      const rows = botDb.prepare('SELECT channel,opener,support,status,created FROM tickets WHERE guild=? ORDER BY created DESC LIMIT 50').all(guildId);
      return send(res, 200, { tickets: rows });
    }
    if (req.method === 'POST' && sub === '/tickets/panel') {
      const settings = readSettings(guildId).merged;
      if (!settings.ticketCategory || !settings.supportRole)
        throw httpError(400, 'NOT_CONFIGURED', 'Set ticket category + support role in Tickets settings first.');
      const channelId = body?.channelId || settings.ticketPanelChannel;
      if (!isSnowflake(channelId || '')) throw httpError(400, 'BAD_CHANNEL', 'Choose a channel for the ticket panel.');
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, channelId);
      const message = await discord(`/channels/${channelId}/messages`, {
        token: config.botToken, bot: true, method: 'POST',
        body: { embeds: [{ title: settings.ticketPanelTitle || 'Support', description: settings.ticketPanelText || undefined,
            color: 0x3c80f6, footer: { text: settings.brand || 'Guildwarden' }, timestamp: new Date().toISOString() }],
          components: [{ type: 1, components: [{ type: 2, custom_id: 'ticket:open', label: 'Open a ticket', style: 1 }] }],
          allowed_mentions: noMentions },
      });
      recordPanelApi(guildId, { kind: 'ticket', channel: channelId, message: message.id,
        title: settings.ticketPanelTitle || 'Support', description: settings.ticketPanelText || '', color: 0x3c80f6 });
      audit(guildId, session, 'ticket.panel', channelId);
      if (channelId !== settings.ticketPanelChannel) {
        const { saved } = readSettings(guildId);
        botDb.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET json=excluded.json')
          .run(guildId, JSON.stringify({ ...saved, ticketPanelChannel: channelId }));
      }
      return send(res, 201, { ok: true, messageId: message.id, channelId });
    }

    // ----- moderation read-only + locks -----
    if (req.method === 'GET' && sub === '/cases') {
      const target = url.searchParams.get('user');
      const rows = target && isSnowflake(target)
        ? botDb.prepare('SELECT number,target,actor,action,reason,created,revoked,revoked_by FROM cases WHERE guild=? AND target=? ORDER BY number DESC LIMIT 50').all(guildId, target)
        : botDb.prepare('SELECT number,target,actor,action,reason,created,revoked,revoked_by FROM cases WHERE guild=? ORDER BY number DESC LIMIT 50').all(guildId);
      return send(res, 200, { cases: rows });
    }
    if (req.method === 'GET' && sub === '/locks') {
      const rows = botDb.prepare('SELECT channel FROM locks WHERE guild=?').all(guildId);
      return send(res, 200, { locks: rows.map((r) => ({ channelId: r.channel })) });
    }

    // ----- KvK -----
    if (req.method === 'GET' && sub === '/kvks') {
      const rows = botDb.prepare(`SELECT id,name,channel,source_channel,row_count,revision,archived,created,updated
        FROM kvks WHERE guild=? ORDER BY archived,name_key`).all(guildId);
      return send(res, 200, { kvks: rows.map((r) => ({ ...r, archived: !!r.archived })) });
    }
    if (req.method === 'GET' && sub === '/kvk-lookup') {
      const governor = governorIdClean(url.searchParams.get('governor'));
      const kvkId = url.searchParams.get('kvk');
      const rows = kvkId
        ? botDb.prepare(`SELECT k.id,k.name,k.columns_json,p.values_json FROM kvk_players p JOIN kvks k ON k.guild=p.guild AND k.id=p.kvk
            WHERE p.guild=? AND p.kvk=? AND p.governor=?`).all(guildId, kvkId, governor)
        : botDb.prepare(`SELECT k.id,k.name,k.columns_json,p.values_json FROM kvk_players p JOIN kvks k ON k.guild=p.guild AND k.id=p.kvk
            WHERE p.guild=? AND p.governor=? ORDER BY k.updated DESC`).all(guildId, governor);
      return send(res, 200, { governor, results: rows.map((r) => {
        const columns = JSON.parse(r.columns_json || '[]'), values = JSON.parse(r.values_json || '[]');
        return { kvkId: r.id, kvkName: r.name,
          fields: columns.map((c, i) => ({ label: c.label, value: Array.isArray(values) ? (values[i] ?? '') : (values[c.key] ?? '') }))
            .filter((f) => String(f.value) !== '') };
      }) });
    }
    const kvkMatch = sub.match(/^\/kvks\/([a-f0-9]{12})(\/rename|\/archive|\/move|\/history)?$/);
    if (kvkMatch && req.method === 'GET' && kvkMatch[2] === '/history') {
      const rows = botDb.prepare('SELECT revision,actor,filename,sheet,row_count,created FROM kvk_imports WHERE guild=? AND kvk=? ORDER BY number DESC LIMIT 10')
        .all(guildId, kvkMatch[1]);
      return send(res, 200, { history: rows });
    }
    if (kvkMatch && req.method === 'POST' && kvkMatch[2] === '/rename') {
      const named = kvkNameClean(body?.name);
      const taken = botDb.prepare('SELECT id FROM kvks WHERE guild=? AND name_key=?').get(guildId, named.key);
      if (taken && taken.id !== kvkMatch[1]) throw httpError(409, 'DUPLICATE', 'Another KvK in this server already uses that name.');
      const changed = botDb.prepare('UPDATE kvks SET name=?,name_key=? WHERE guild=? AND id=?').run(named.name, named.key, guildId, kvkMatch[1]).changes;
      if (!changed) throw httpError(404, 'NOT_FOUND', 'KvK not found.');
      audit(guildId, session, 'kvk.rename', named.name);
      return send(res, 200, { ok: true, name: named.name });
    }
    if (kvkMatch && req.method === 'POST' && kvkMatch[2] === '/archive') {
      if (typeof body?.archived !== 'boolean') throw httpError(400, 'BAD_FIELD', 'archived must be true or false.');
      const changed = botDb.prepare('UPDATE kvks SET archived=? WHERE guild=? AND id=?').run(body.archived ? 1 : 0, guildId, kvkMatch[1]).changes;
      if (!changed) throw httpError(404, 'NOT_FOUND', 'KvK not found.');
      audit(guildId, session, 'kvk.archive', `${kvkMatch[1]} ${body.archived}`);
      return send(res, 200, { ok: true, archived: body.archived });
    }
    if (kvkMatch && req.method === 'POST' && kvkMatch[2] === '/move') {
      if (!isSnowflake(body?.channelId || '')) throw httpError(400, 'BAD_CHANNEL', 'Choose the new stats channel.');
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, body.channelId);
      const taken = botDb.prepare('SELECT id FROM kvks WHERE guild=? AND channel=?').get(guildId, body.channelId);
      if (taken && taken.id !== kvkMatch[1]) throw httpError(409, 'DUPLICATE', 'That channel is already linked to another KvK.');
      const changed = botDb.prepare('UPDATE kvks SET channel=? WHERE guild=? AND id=?').run(body.channelId, guildId, kvkMatch[1]).changes;
      if (!changed) throw httpError(404, 'NOT_FOUND', 'KvK not found.');
      audit(guildId, session, 'kvk.move', body.channelId);
      return send(res, 200, { ok: true, channelId: body.channelId });
    }
    if (kvkMatch && req.method === 'DELETE' && !kvkMatch[2]) {
      if (body?.confirm !== true) throw httpError(400, 'CONFIRM', 'Send {confirm:true} to permanently remove this KvK.');
      const changed = tx(() => {
        botDb.prepare('DELETE FROM kvk_players WHERE guild=? AND kvk=?').run(guildId, kvkMatch[1]);
        botDb.prepare('DELETE FROM kvk_imports WHERE guild=? AND kvk=?').run(guildId, kvkMatch[1]);
        return botDb.prepare('DELETE FROM kvks WHERE guild=? AND id=?').run(guildId, kvkMatch[1]).changes;
      });
      if (!changed) throw httpError(404, 'NOT_FOUND', 'KvK not found.');
      audit(guildId, session, 'kvk.remove', kvkMatch[1]);
      return send(res, 200, { ok: true, removed: true });
    }

    // ----- v2: moderation actions (bot-equivalent guards) -----
    if (sub === '/moderation' && req.method === 'POST') {
      const action = body?.action;
      const ACTIONS = ['warn', 'removewarn', 'kick', 'ban', 'unban', 'timeout', 'untimeout', 'clear', 'slowmode', 'lock', 'unlock'];
      if (!ACTIONS.includes(action)) throw httpError(400, 'BAD_FIELD', `action must be one of: ${ACTIONS.join(', ')}.`);
      const reason = cleanText(body?.reason, 'reason', 500);
      const actx = await actorContext(guildId, session);
      const auditReason = `${session.user_id}: ${reason}`.slice(0, 512);
      const channelAction = ['clear', 'slowmode', 'lock', 'unlock'].includes(action);
      if (channelAction) {
        const channelId = body?.channelId;
        if (!isSnowflake(channelId)) throw httpError(400, 'BAD_FIELD', 'channelId is required.');
        const channel = actx.channels.find((c) => c.id === channelId);
        if (!channel || channel.type !== 0) throw httpError(400, 'BAD_FIELD', 'Choose a text channel in this server.');
        const actorChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.actorMember, channelId, actx.ownerId);
        const botChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.botMember, channelId, actx.ownerId);
        if (action === 'clear') {
          requirePerm(actx.actorPerms, PERM.ManageMessages, 'Manage Messages');
          requirePerm(actorChan, PERM.ViewChannel | PERM.ManageMessages, 'View Channel + Manage Messages in that channel');
          requireBotPerm(botChan, PERM.ViewChannel | PERM.ManageMessages | PERM.ReadHistory, 'View Channel + Manage Messages + Read Message History in that channel');
          const amount = body?.amount;
          if (!Number.isInteger(amount) || amount < 1 || amount > 100)
            throw httpError(400, 'BAD_FIELD', 'amount must be 1-100 messages.');
          const messages = await discord(`/channels/${channelId}/messages?limit=${amount}`, { token: config.botToken, bot: true });
          const cutoff = Date.now() - 14 * 24 * 3600 * 1000;
          const ids = messages.filter((m) => Date.parse(m.timestamp) > cutoff).map((m) => m.id);
          if (!ids.length) throw httpError(400, 'NOTHING_TO_CLEAR', 'No messages younger than 14 days to delete in that channel.');
          if (ids.length === 1) await discord(`/channels/${channelId}/messages/${ids[0]}`, { token: config.botToken, bot: true, method: 'DELETE' });
          else await discord(`/channels/${channelId}/messages/bulk-delete`, { token: config.botToken, bot: true, method: 'POST', body: { messages: ids } });
          await staffLog(guildId, 'Messages cleared', `<@${session.user_id}> cleared ${ids.length} messages in <#${channelId}>.\nReason: ${reason}`);
          audit(guildId, session, 'moderation.clear', `${ids.length} messages in ${channelId}: ${reason}`);
          return send(res, 200, { ok: true, action, deleted: ids.length });
        }
        requirePerm(actx.actorPerms, PERM.ManageChannels, 'Manage Channels');
        requirePerm(actorChan, PERM.ViewChannel | PERM.ManageChannels, 'View Channel + Manage Channels in that channel');
        if (action === 'slowmode') {
          requireBotPerm(botChan, PERM.ViewChannel | PERM.ManageChannels, 'View Channel + Manage Channels in that channel');
          const seconds = body?.seconds;
          if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21600)
            throw httpError(400, 'BAD_FIELD', 'seconds must be 0-21600.');
          await discord(`/channels/${channelId}`, { token: config.botToken, bot: true, method: 'PATCH',
            body: { rate_limit_per_user: seconds }, auditReason });
          await staffLog(guildId, 'Slowmode changed', `<@${session.user_id}> set slowmode in <#${channelId}> to ${seconds}s.\nReason: ${reason}`);
          audit(guildId, session, 'moderation.slowmode', `${channelId} ${seconds}s: ${reason}`);
          return send(res, 200, { ok: true, action, seconds });
        }
        // lock / unlock
        requireBotPerm(botChan, PERM.ViewChannel | PERM.ManageChannels | PERM.ManageRoles, 'View Channel + Manage Channels + Manage Roles in that channel');
        const LOCK_BITS = { SendMessages: PERM.SendMessages, SendMessagesInThreads: 0x4000000000n,
          CreatePublicThreads: 0x800000000n, CreatePrivateThreads: 0x1000000000n };
        const everyone = (channel.permission_overwrites || []).find((o) => o.id === guildId);
        if (action === 'lock') {
          if (botDb.prepare('SELECT 1 FROM locks WHERE guild=? AND channel=?').get(guildId, channelId))
            throw httpError(409, 'ALREADY_LOCKED', 'That channel is already locked by Guildwarden.');
          const previous = {};
          for (const [name, bit] of Object.entries(LOCK_BITS)) {
            if (everyone && (BigInt(everyone.allow || '0') & bit) === bit) previous[name] = true;
            else if (everyone && (BigInt(everyone.deny || '0') & bit) === bit) previous[name] = false;
            else previous[name] = null;
          }
          let allow = BigInt(everyone?.allow || '0'), deny = BigInt(everyone?.deny || '0');
          for (const bit of Object.values(LOCK_BITS)) { allow &= ~bit; deny |= bit; }
          botDb.prepare('INSERT INTO locks(guild,channel,previous) VALUES(?,?,?)').run(guildId, channelId, JSON.stringify(previous));
          try {
            await discord(`/channels/${channelId}/permissions/${guildId}`, { token: config.botToken, bot: true, method: 'PUT',
              body: { type: 0, allow: allow.toString(), deny: deny.toString() }, auditReason: reason.slice(0, 512) });
          } catch (err) {
            botDb.prepare('DELETE FROM locks WHERE guild=? AND channel=?').run(guildId, channelId);
            throw err;
          }
          await staffLog(guildId, 'Channel locked', `<@${session.user_id}> locked <#${channelId}> for @everyone.\nReason: ${reason}`);
          audit(guildId, session, 'moderation.lock', `${channelId}: ${reason}`);
          return send(res, 200, { ok: true, action });
        }
        const lockRow = botDb.prepare('SELECT previous FROM locks WHERE guild=? AND channel=?').get(guildId, channelId);
        if (!lockRow) throw httpError(409, 'NOT_LOCKED', 'That channel has no saved Guildwarden lock to restore.');
        const previous = JSON.parse(lockRow.previous);
        let allow = BigInt(everyone?.allow || '0'), deny = BigInt(everyone?.deny || '0');
        for (const [name, bit] of Object.entries(LOCK_BITS)) {
          allow &= ~bit; deny &= ~bit;
          if (previous[name] === true) allow |= bit;
          if (previous[name] === false) deny |= bit;
        }
        await discord(`/channels/${channelId}/permissions/${guildId}`, { token: config.botToken, bot: true, method: 'PUT',
          body: { type: 0, allow: allow.toString(), deny: deny.toString() }, auditReason: reason.slice(0, 512) });
        botDb.prepare('DELETE FROM locks WHERE guild=? AND channel=?').run(guildId, channelId);
        await staffLog(guildId, 'Channel unlocked', `<@${session.user_id}> unlocked <#${channelId}>.\nReason: ${reason}`);
        audit(guildId, session, 'moderation.unlock', `${channelId}: ${reason}`);
        return send(res, 200, { ok: true, action });
      }
      if (action === 'removewarn') {
        requirePerm(actx.actorPerms, PERM.ModerateMembers, 'Moderate Members');
        requireBotPerm(actx.botPerms, PERM.ModerateMembers, 'Moderate Members');
        const caseNumber = body?.caseNumber;
        if (!Number.isInteger(caseNumber) || caseNumber < 1) throw httpError(400, 'BAD_FIELD', 'caseNumber must be the warning case number.');
        const row = botDb.prepare("SELECT * FROM cases WHERE guild=? AND number=? AND action='warn' AND revoked IS NULL").get(guildId, caseNumber);
        if (!row) throw httpError(404, 'NOT_FOUND', 'No active warning with that case number.');
        tx(() => {
          botDb.prepare('UPDATE cases SET revoked=?,revoked_by=? WHERE guild=? AND number=?')
            .run(Date.now(), session.user_id, guildId, caseNumber);
        });
        const n = addCase(guildId, session.user_id, session.user_id, 'warning-revoked', `Warning #${caseNumber}: ${reason}`);
        await staffLog(guildId, 'Warning revoked', `<@${session.user_id}> revoked warning #${caseNumber} for <@${row.target}>.\nReason: ${reason}`);
        audit(guildId, session, 'moderation.removewarn', `case ${caseNumber}: ${reason}`);
        return send(res, 200, { ok: true, action, caseNumber: n });
      }
      if (action === 'unban') {
        requirePerm(actx.actorPerms, PERM.Ban, 'Ban Members');
        requireBotPerm(actx.botPerms, PERM.Ban, 'Ban Members');
        const targetId = body?.targetId;
        if (!isSnowflake(targetId)) throw httpError(400, 'BAD_FIELD', 'targetId must be the banned user ID.');
        const ban = await discord(`/guilds/${guildId}/bans/${targetId}`, { token: config.botToken, bot: true }).catch(() => null);
        if (!ban) throw httpError(404, 'NOT_BANNED', 'That user is not banned in this server.');
        await discord(`/guilds/${guildId}/bans/${targetId}`, { token: config.botToken, bot: true, method: 'DELETE', auditReason });
        const n = addCase(guildId, targetId, session.user_id, 'unban', reason);
        await staffLog(guildId, 'Member unbanned', `<@${session.user_id}> unbanned <@${targetId}> (case #${n}).\nReason: ${reason}`);
        audit(guildId, session, 'moderation.unban', `${targetId}: ${reason}`);
        return send(res, 200, { ok: true, action, caseNumber: n });
      }
      // member-target actions
      const needed = { warn: PERM.ModerateMembers, timeout: PERM.ModerateMembers, untimeout: PERM.ModerateMembers,
        kick: PERM.Kick, ban: PERM.Ban }[action];
      const neededLabel = { warn: 'Moderate Members', timeout: 'Moderate Members', untimeout: 'Moderate Members',
        kick: 'Kick Members', ban: 'Ban Members' }[action];
      requirePerm(actx.actorPerms, needed, neededLabel);
      requireBotPerm(actx.botPerms, needed, neededLabel);
      const targetId = body?.targetId;
      if (!isSnowflake(targetId)) throw httpError(400, 'BAD_FIELD', 'targetId must be a Discord user ID (use member search).');
      if (targetId === session.user_id) throw httpError(400, 'BAD_TARGET', 'You cannot moderate yourself.');
      if (targetId === actx.bot.id) throw httpError(400, 'BAD_TARGET', 'You cannot moderate Guildwarden.');
      if (targetId === actx.ownerId) throw httpError(400, 'BAD_TARGET', 'You cannot moderate the server owner.');
      const target = await discord(`/guilds/${guildId}/members/${targetId}`, { token: config.botToken, bot: true })
        .catch(() => { throw httpError(404, 'NOT_MEMBER', 'That user is not a current member of this server.'); });
      const targetHighest = highestPos(actx.roles, target);
      if (session.user_id !== actx.ownerId && actx.actorHighest <= targetHighest)
        throw httpError(403, 'HIERARCHY', 'That member has an equal or higher role than you, so you cannot moderate them.');
      if (actx.botHighest <= targetHighest)
        throw httpError(403, 'HIERARCHY', 'That member has an equal or higher role than Guildwarden. Move the bot role higher first.');
      if (action === 'kick') {
        await discord(`/guilds/${guildId}/members/${targetId}`, { token: config.botToken, bot: true, method: 'DELETE', auditReason });
      } else if (action === 'ban') {
        await discord(`/guilds/${guildId}/bans/${targetId}`, { token: config.botToken, bot: true, method: 'PUT',
          body: { delete_message_seconds: 0 }, auditReason });
      } else if (action === 'timeout') {
        const minutes = body?.minutes;
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 40320)
          throw httpError(400, 'BAD_FIELD', 'minutes must be 1 to 40320 (28 days).');
        await discord(`/guilds/${guildId}/members/${targetId}`, { token: config.botToken, bot: true, method: 'PATCH',
          body: { communication_disabled_until: new Date(Date.now() + minutes * 60000).toISOString() }, auditReason });
      } else if (action === 'untimeout') {
        await discord(`/guilds/${guildId}/members/${targetId}`, { token: config.botToken, bot: true, method: 'PATCH',
          body: { communication_disabled_until: null }, auditReason });
      }
      const n = addCase(guildId, targetId, session.user_id, action, reason);
      await staffLog(guildId, `Case #${n} · ${action}`, `<@${session.user_id}> ${action} <@${targetId}>.\nReason: ${reason}`);
      audit(guildId, session, `moderation.${action}`, `${targetId} case ${n}: ${reason}`);
      return send(res, 200, { ok: true, action, caseNumber: n });
    }

    // ----- v2: members search/list -----
    if (sub === '/members' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      const after = url.searchParams.get('after') || '';
      let members;
      if (/^\d{17,20}$/.test(q)) {
        const one = await discord(`/guilds/${guildId}/members/${q}`, { token: config.botToken, bot: true }).catch(() => null);
        members = one ? [one] : [];
      } else if (q) {
        if (q.length > 100) throw httpError(400, 'BAD_FIELD', 'Search text is too long.');
        members = await discord(`/guilds/${guildId}/members/search?query=${encodeURIComponent(q)}&limit=100`,
          { token: config.botToken, bot: true }).catch(() => []);
      } else {
        members = await discord(`/guilds/${guildId}/members?limit=100${isSnowflake(after) ? `&after=${after}` : ''}`,
          { token: config.botToken, bot: true });
      }
      const { roles } = await guildContext(guildId);
      const roleById = new Map(roles.map((r) => [r.id, r]));
      return send(res, 200, { members: members.map((m) => ({
        id: m.user.id, username: m.user.username, displayName: m.nick || m.user.global_name || m.user.username,
        bot: !!m.user.bot, joinedAt: m.joined_at ? Date.parse(m.joined_at) : null,
        avatarUrl: m.user.avatar ? `https://cdn.discordapp.com/avatars/${m.user.id}/${m.user.avatar}.png?size=64` : null,
        roles: (m.roles || []).map((id) => ({ id, name: roleById.get(id)?.name || id })),
        highest: Math.max(0, ...(m.roles || []).map((id) => roleById.get(id)?.position ?? 0)),
        timeoutUntil: m.communication_disabled_until ? Date.parse(m.communication_disabled_until) : null,
      })), hasMore: !q && members.length === 100 });
    }

    // ----- v2: ticket actions + transcript -----
    const ticketActionMatch = sub.match(/^\/tickets\/(\d{17,20})\/(action|transcript)$/);
    if (ticketActionMatch) {
      const channelId = ticketActionMatch[1];
      const row = botDb.prepare('SELECT * FROM tickets WHERE guild=? AND channel=?').get(guildId, channelId);
      if (!row || row.status === 'deleted') throw httpError(404, 'NOT_FOUND', 'Ticket not found in this server.');
      const actx = await actorContext(guildId, session);
      const isStaff = (actx.actorPerms & PERM.ManageChannels) === PERM.ManageChannels
        || (row.support && actx.actorMember.roles.includes(row.support));
      const isOpener = session.user_id === row.opener;
      const actorChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.actorMember, channelId, actx.ownerId);
      if (!isStaff && !isOpener) throw httpError(403, 'NOT_TICKET_STAFF', 'Only ticket staff or the ticket opener can do this.');
      if ((actorChan & (PERM.ViewChannel | PERM.ReadHistory)) !== (PERM.ViewChannel | PERM.ReadHistory))
        throw httpError(403, 'NO_CHANNEL_ACCESS', 'You need View Channel + Read Message History in that ticket channel.');
      const botChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.botMember, channelId, actx.ownerId);
      if (ticketActionMatch[2] === 'transcript' && req.method === 'GET') {
        requireBotPerm(botChan, PERM.ViewChannel | PERM.ReadHistory, 'View Channel + Read Message History in the ticket');
        const all = [];
        let before = '';
        while (all.length < 500) {
          const batch = await discord(`/channels/${channelId}/messages?limit=100${before ? `&before=${before}` : ''}`,
            { token: config.botToken, bot: true });
          if (!batch.length) break;
          all.push(...batch);
          before = batch[batch.length - 1].id;
          if (batch.length < 100) break;
        }
        const messages = all.slice(0, 500).reverse();
        const lines = [`Ticket ${channelId} · server ${guildId}`,
          `Exported ${messages.length} messages (most recent 500 maximum). Deleted messages are unavailable. Attachment URLs may expire.`, ''];
        for (const m of messages) {
          lines.push(`[${m.timestamp}] ${m.author.username} (${m.author.id})`);
          if (m.content) lines.push(m.content);
          for (const e of m.embeds || []) { if (e.title) lines.push(`[Embed] ${e.title}`); if (e.description) lines.push(e.description); }
          for (const a of m.attachments || []) lines.push(`[Attachment: ${a.filename}] ${a.url}`);
          lines.push('');
        }
        const text = lines.join('\n');
        if (Buffer.byteLength(text) > 8000000) throw httpError(413, 'TOO_LARGE', 'Transcript is larger than 8 MB.');
        audit(guildId, session, 'ticket.transcript', channelId);
        return send(res, 200, { filename: `ticket-${channelId}.txt`, text, messages: messages.length });
      }
      if (ticketActionMatch[2] === 'action' && req.method === 'POST') {
        const action = body?.action;
        if (!['close', 'reopen', 'delete'].includes(action)) throw httpError(400, 'BAD_FIELD', 'action must be close, reopen or delete.');
        if (action !== 'close' && !isStaff) throw httpError(403, 'STAFF_ONLY', 'Only ticket staff can reopen or delete tickets.');
        requireBotPerm(botChan, PERM.ManageChannels | PERM.ManageRoles, 'Manage Channels + Manage Roles in the ticket');
        if (action === 'delete') {
          if (body?.confirm !== true) throw httpError(400, 'CONFIRM', 'Confirm ticket deletion first.');
          if (row.status !== 'closed') throw httpError(409, 'NOT_CLOSED', 'Close the ticket before deleting it.');
          await discord(`/channels/${channelId}`, { token: config.botToken, bot: true, method: 'DELETE' });
          botDb.prepare("UPDATE tickets SET status='deleted' WHERE channel=?").run(channelId);
          await staffLog(guildId, 'Ticket deleted', `<@${session.user_id}> deleted ticket <#${channelId}> (opener <@${row.opener}>).`);
          audit(guildId, session, 'ticket.delete', channelId);
          return send(res, 200, { ok: true, status: 'deleted' });
        }
        if (action === 'close' && row.status !== 'open') throw httpError(409, 'NOT_OPEN', 'That ticket is not open.');
        if (action === 'reopen') {
          if (row.status !== 'closed') throw httpError(409, 'NOT_CLOSED', 'That ticket is not closed.');
          const other = botDb.prepare("SELECT channel FROM tickets WHERE guild=? AND opener=? AND status='open'").get(guildId, row.opener);
          if (other) throw httpError(409, 'ALREADY_OPEN', 'The opener already has another open ticket.');
        }
        const channel = actx.channels.find((c) => c.id === channelId);
        const ow = (channel?.permission_overwrites || []).find((o) => o.id === row.opener && o.type === 1);
        let allow = BigInt(ow?.allow || '0'), deny = BigInt(ow?.deny || '0');
        if (action === 'close') { allow &= ~(PERM.SendMessages | PERM.AddReactions); deny |= PERM.SendMessages | PERM.AddReactions; }
        else { deny &= ~(PERM.SendMessages | PERM.AddReactions); allow |= PERM.SendMessages; }
        await discord(`/channels/${channelId}/permissions/${row.opener}`, { token: config.botToken, bot: true, method: 'PUT',
          body: { type: 1, allow: allow.toString(), deny: deny.toString() } });
        const status = action === 'close' ? 'closed' : 'open';
        botDb.prepare('UPDATE tickets SET status=? WHERE channel=?').run(status, channelId);
        await staffLog(guildId, `Ticket ${status}`, `<@${session.user_id}> ${action === 'close' ? 'closed' : 'reopened'} ticket <#${channelId}> (opener <@${row.opener}>).`);
        audit(guildId, session, `ticket.${action}`, channelId);
        return send(res, 200, { ok: true, status });
      }
    }

    // ----- v2: KvK Excel upload (bot worker + import rules) -----
    if (sub === '/kvks/upload' && req.method === 'POST') {
      const { name, key: nameKey } = kvkNameClean(body?.name);
      const channelId = body?.channelId;
      if (!isSnowflake(channelId)) throw httpError(400, 'BAD_FIELD', 'Choose the stats channel for this KvK.');
      const { filename, bytes } = decodeUpload(body, { maxBytes: 5 * 1024 * 1024, extensions: ['.xlsx'] });
      const settings = readSettings(guildId).merged;
      if (settings.botSetupChannel && channelId === settings.botSetupChannel)
        throw httpError(400, 'BAD_CHANNEL', 'The stats channel must be different from the bot-setup channel.');
      const actx = await actorContext(guildId, session);
      const channel = actx.channels.find((c) => c.id === channelId);
      if (!channel || ![0, 5].includes(channel.type)) throw httpError(400, 'BAD_CHANNEL', 'Choose a text channel in this server.');
      const actorChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.actorMember, channelId, actx.ownerId);
      const botChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.botMember, channelId, actx.ownerId);
      requirePerm(actorChan, PERM.ViewChannel | PERM.SendMessages, 'View Channel + Send Messages in the stats channel');
      requireBotPerm(botChan, PERM.ViewChannel | PERM.SendMessages | PERM.EmbedLinks, 'View Channel + Send Messages + Embed Links in the stats channel');
      const sheet = body?.sheet ? cleanText(body.sheet, 'sheet', 100) : null;
      const { Worker } = await import('node:worker_threads');
      const parsed = await new Promise((resolve, reject) => {
        const worker = new Worker(join(botDir, 'src', 'kvk-worker.js'), {
          workerData: { bytes: new Uint8Array(bytes), sheet },
          resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
        });
        const timer = setTimeout(() => { worker.terminate(); reject(httpError(400, 'PARSE_TIMEOUT', 'That Excel file took too long to read. Check the sheet and try again.')); }, 30000);
        worker.once('message', (msg) => { clearTimeout(timer); worker.terminate(); resolve(msg); });
        worker.once('error', () => { clearTimeout(timer); reject(httpError(400, 'PARSE_FAILED', 'That Excel file could not be read. Make sure it is a real .xlsx KvK sheet.')); });
      });
      if (!parsed?.ok) throw httpError(400, 'PARSE_FAILED', parsed?.error || 'That Excel file could not be read.');
      const snapshot = parsed.data;
      if (!snapshot?.players?.length) throw httpError(400, 'PARSE_FAILED', 'The workbook has no usable governor rows.');
      const sourceChannel = settings.botSetupChannel || 'dashboard';
      const result = tx(() => {
        const byName = botDb.prepare('SELECT * FROM kvks WHERE guild=? AND name_key=?').get(guildId, nameKey);
        const byChannel = botDb.prepare('SELECT * FROM kvks WHERE guild=? AND channel=?').get(guildId, channelId);
        if (byChannel && byChannel.name_key !== nameKey)
          throw httpError(409, 'KVK_CONFLICT', `This channel is already linked to ${byChannel.name}. Use its existing name to refresh it, or choose another channel.`);
        if (byName && byName.channel !== channelId)
          throw httpError(409, 'KVK_CONFLICT', 'That KvK already has another channel. Use Move channel first, then upload.');
        const existing = byChannel || byName;
        if (existing?.archived) throw httpError(409, 'KVK_ARCHIVED', 'That KvK is archived. Unarchive it before uploading new stats.');
        const seasons = botDb.prepare('SELECT COUNT(*) n FROM kvks WHERE guild=?').get(guildId).n;
        if (!existing && seasons >= 50) throw httpError(409, 'KVK_LIMIT', 'This server already has 50 saved KvKs. Remove an old one first.');
        const totalRows = botDb.prepare('SELECT COALESCE(SUM(row_count),0) n FROM kvks WHERE guild=?').get(guildId).n
          - (existing?.row_count || 0) + snapshot.players.length;
        if (totalRows > 100000) throw httpError(409, 'KVK_LIMIT', 'Saved KvK stats would exceed 100,000 governors total.');
        const now = Date.now();
        let id = existing?.id;
        const revision = (existing?.revision || 0) + 1;
        if (existing) {
          botDb.prepare('UPDATE kvks SET name=?,name_key=?,channel=?,source_channel=?,columns_json=?,row_count=?,revision=?,updated=? WHERE guild=? AND id=?')
            .run(name, nameKey, channelId, sourceChannel, JSON.stringify(snapshot.columns), snapshot.players.length, revision, now, guildId, id);
          botDb.prepare('DELETE FROM kvk_players WHERE guild=? AND kvk=?').run(guildId, id);
        } else {
          id = randomBytes(6).toString('hex');
          botDb.prepare('INSERT INTO kvks(guild,id,name,name_key,channel,source_channel,columns_json,row_count,revision,archived,created,updated) VALUES(?,?,?,?,?,?,?,?,?,0,?,?)')
            .run(guildId, id, name, nameKey, channelId, sourceChannel, JSON.stringify(snapshot.columns), snapshot.players.length, revision, now, now);
        }
        const ins = botDb.prepare('INSERT INTO kvk_players(guild,kvk,governor,values_json) VALUES(?,?,?,?)');
        for (const player of snapshot.players) ins.run(guildId, id, String(player.id), JSON.stringify(player.values));
        botDb.prepare('INSERT INTO kvk_imports(guild,kvk,revision,actor,filename,sheet,row_count,created) VALUES(?,?,?,?,?,?,?,?)')
          .run(guildId, id, revision, session.user_id, filename.slice(0, 200), snapshot.sheet || sheet, snapshot.players.length, now);
        botDb.prepare(`DELETE FROM kvk_imports WHERE guild=? AND kvk=? AND number NOT IN
          (SELECT number FROM kvk_imports WHERE guild=? AND kvk=? ORDER BY number DESC LIMIT 20)`).run(guildId, id, guildId, id);
        return { id, revision };
      });
      audit(guildId, session, 'kvk.upload', `${name} rev ${result.revision} ${snapshot.players.length} rows`);
      return send(res, 200, { ok: true, id: result.id, name, channel: channelId,
        rows: snapshot.players.length, revision: result.revision, sheet: snapshot.sheet || sheet });
    }

    // ----- v2: notice bulk upload (preview + commit), clone -----
    if (sub === '/notices/bulk' && req.method === 'POST') {
      const { filename, bytes } = decodeUpload(body, { maxBytes: 5 * 1024 * 1024, extensions: ['.csv', '.json', '.txt'] });
      const settings = readSettings(guildId).merged;
      const mod = await importBotModule('notice-format.js');
      let rows;
      try { rows = mod.parseNoticeFile(bytes.toString('utf8'), filename); }
      catch (err) { throw httpError(400, 'BAD_FILE', err.message); }
      const fallback = {
        title: body?.title || undefined, body: body?.body || undefined,
        channel_id: isSnowflake(body?.channelId || '') ? body.channelId : undefined,
        ping: body?.ping || undefined, reminders: body?.reminders || undefined,
        channels: { announcements: settings.announcementChannel || undefined, timeline: settings.timelineChannel || undefined },
      };
      const actx = await actorContext(guildId, session);
      const errors = [], normalized = [], seen = new Set();
      rows.forEach((row, n) => {
        try {
          const item = mod.normalizeNotice(row, fallback);
          item.pingRole = item.ping === 'role' ? settings.alertRole : null;
          if (item.ping === 'role' && !settings.alertRole) throw new Error('Set an alert subscribers role first (Channels & Roles).');
          const channel = actx.channels.find((c) => c.id === item.channel);
          if (!channel || ![0, 5].includes(channel.type)) throw new Error('Channel is not a text channel in this server.');
          const actorChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.actorMember, item.channel, actx.ownerId);
          const botChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.botMember, item.channel, actx.ownerId);
          if ((actorChan & (PERM.ViewChannel | PERM.SendMessages)) !== (PERM.ViewChannel | PERM.SendMessages))
            throw new Error('You need View + Send in that channel.');
          if ((botChan & (PERM.ViewChannel | PERM.SendMessages | PERM.EmbedLinks)) !== (PERM.ViewChannel | PERM.SendMessages | PERM.EmbedLinks))
            throw new Error('Guildwarden needs View + Send + Embed Links in that channel.');
          if (item.ping !== 'none') pingPayload(settings, item.ping, userGuild, botChan);
          const fp = noticeFingerprint(item);
          if (seen.has(fp)) throw new Error('Duplicate of another row in this upload.');
          seen.add(fp);
          normalized.push(item);
        } catch (err) { if (errors.length < 10) errors.push({ row: n + 1, error: err.message }); }
      });
      if (body?.previewOnly === true || errors.length) {
        return send(res, 200, { ok: !errors.length, preview: true, count: normalized.length, errors,
          sample: normalized.slice(0, 5).map((n) => ({ title: n.title, start: n.start, channel: n.channel, ping: n.ping })) });
      }
      const batch = randomBytes(6).toString('hex');
      const ids = tx(() => {
        const queued = botDb.prepare("SELECT COUNT(*) n FROM notices WHERE guild=? AND status='active'").get(guildId).n;
        if (queued + normalized.length > 10000) throw httpError(409, 'NOTICE_LIMIT', 'This server can queue at most 10,000 notices.');
        return normalized.map((item) => {
          const id = randomBytes(6).toString('hex');
          try {
            botDb.prepare(`INSERT INTO notices(id,guild,channel,actor,title,body,start,ping,ping_role,offsets,fingerprint,batch,revision,status,created)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,'active',?)`)
              .run(id, guildId, item.channel, session.user_id, item.title, item.body, item.start, item.ping,
                item.pingRole, JSON.stringify(item.offsets), noticeFingerprint(item), batch, Date.now());
          } catch {
            throw httpError(409, 'DUPLICATE_NOTICE', `A notice like "${item.title}" at that time is already scheduled. Nothing was queued.`);
          }
          insertNoticeJobs(guildId, id, 1, item);
          return id;
        });
      });
      audit(guildId, session, 'notice.bulk', `${ids.length} notices from ${filename}`);
      return send(res, 201, { ok: true, queued: ids.length, batch, ids });
    }
    const noticeCloneMatch = sub.match(/^\/notices\/([A-Za-z0-9_-]+)\/clone$/);
    if (noticeCloneMatch && req.method === 'POST') {
      const row = botDb.prepare('SELECT * FROM notices WHERE guild=? AND id=?').get(guildId, noticeCloneMatch[1]);
      if (!row) throw httpError(404, 'NOT_FOUND', 'Notice not found.');
      const item = { channel: row.channel, title: row.title, body: row.body, start: cleanStart(body?.start),
        ping: row.ping, pingRole: row.ping_role, offsets: JSON.parse(row.offsets) };
      const id = randomBytes(6).toString('hex');
      tx(() => {
        try {
          botDb.prepare(`INSERT INTO notices(id,guild,channel,actor,title,body,start,ping,ping_role,offsets,fingerprint,batch,revision,status,created)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,1,'active',?)`)
            .run(id, guildId, item.channel, session.user_id, item.title, item.body, item.start, item.ping,
              item.pingRole, JSON.stringify(item.offsets), noticeFingerprint(item), Date.now());
        } catch { throw httpError(409, 'DUPLICATE_NOTICE', 'An identical notice is already scheduled at that time.'); }
        insertNoticeJobs(guildId, id, 1, item);
      });
      audit(guildId, session, 'notice.clone', `${row.id} -> ${id}`);
      return send(res, 201, { ok: true, id, start: item.start });
    }
    const eventCloneMatch = sub.match(/^\/events\/([A-Za-z0-9_-]+)\/clone$/);
    if (eventCloneMatch && req.method === 'POST') {
      const row = botDb.prepare('SELECT * FROM events WHERE guild=? AND id=?').get(guildId, eventCloneMatch[1]);
      if (!row) throw httpError(404, 'NOT_FOUND', 'Event not found.');
      const start = cleanStart(body?.start);
      const id = randomBytes(6).toString('hex');
      tx(() => {
        botDb.prepare(`INSERT INTO events(id,guild,channel,title,details,start,ping,actor,status,message,delivery)
          VALUES(?,?,?,?,?,?,?,?,'active',NULL,'scheduled')`)
          .run(id, guildId, row.channel, row.title, row.details, start, row.ping, session.user_id);
        botDb.prepare('INSERT INTO reminders(event,minutes,due) VALUES(?,0,?)').run(id, start);
      });
      audit(guildId, session, 'event.clone', `${row.id} -> ${id}`);
      return send(res, 201, { ok: true, id, start });
    }

    // ----- v2: announcement history edit/delete -----
    if (sub === '/announcements' && req.method === 'GET') {
      const rows = apiDb.prepare('SELECT * FROM announcements WHERE guild=? ORDER BY created DESC LIMIT 50').all(guildId);
      return send(res, 200, { announcements: rows.map((r) => ({ id: r.id, channel: r.channel, message: r.message,
        title: r.title, description: r.description, color: r.color, ping: r.ping, actor: r.actor,
        created: r.created, updated: r.updated, deleted: !!r.deleted })) });
    }
    const announcementMatch = sub.match(/^\/announcements\/([A-Za-z0-9_-]+)$/);
    if (announcementMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
      const row = apiDb.prepare('SELECT * FROM announcements WHERE guild=? AND id=?').get(guildId, announcementMatch[1]);
      if (!row || row.deleted) throw httpError(404, 'NOT_FOUND', 'Announcement not found (only dashboard-sent announcements are recorded).');
      if (req.method === 'DELETE') {
        if (body?.confirm !== true) throw httpError(400, 'CONFIRM', 'Confirm deleting that announcement message.');
        await discord(`/channels/${row.channel}/messages/${row.message}`, { token: config.botToken, bot: true, method: 'DELETE' })
          .catch(() => { throw httpError(404, 'MESSAGE_GONE', 'That message no longer exists in Discord.'); });
        apiDb.prepare('UPDATE announcements SET deleted=1,updated=? WHERE id=?').run(Date.now(), row.id);
        audit(guildId, session, 'announcement.delete', row.title);
        return send(res, 200, { ok: true });
      }
      const title = cleanText(body?.title, 'title', 150);
      const description = cleanText(body?.description, 'description', 3500, false);
      const color = cleanColor(body?.color ?? row.color);
      await discord(`/channels/${row.channel}/messages/${row.message}`, { token: config.botToken, bot: true, method: 'PATCH',
        body: { embeds: [{ title, description: description || undefined, color,
          footer: { text: readSettings(guildId).merged.brand || 'Guildwarden' }, timestamp: new Date(row.created).toISOString() }],
          allowed_mentions: noMentions } })
        .catch(() => { throw httpError(404, 'MESSAGE_GONE', 'That message no longer exists in Discord.'); });
      apiDb.prepare('UPDATE announcements SET title=?,description=?,color=?,updated=? WHERE id=?')
        .run(title, description, color, Date.now(), row.id);
      audit(guildId, session, 'announcement.edit', title);
      return send(res, 200, { ok: true });
    }

    // ----- v2: published panels list/edit/delete/track -----
    if (sub === '/panels' && req.method === 'GET') {
      const kind = url.searchParams.get('kind');
      const rows = kind
        ? botDb.prepare('SELECT id FROM published_panels WHERE guild=? AND kind=? ORDER BY updated DESC LIMIT 50').all(guildId, kind)
        : botDb.prepare('SELECT id FROM published_panels WHERE guild=? ORDER BY updated DESC LIMIT 50').all(guildId);
      return send(res, 200, { panels: rows.map((r) => panelWithChoices(guildId, r.id)) });
    }
    if (sub === '/panels/track' && req.method === 'POST') {
      const kind = body?.kind;
      if (!['selfrole', 'ticket'].includes(kind)) throw httpError(400, 'BAD_FIELD', 'kind must be selfrole or ticket.');
      if (!isSnowflake(body?.channelId) || !isSnowflake(body?.messageId))
        throw httpError(400, 'BAD_FIELD', 'channelId and messageId are required.');
      const ctx = await guildContext(guildId);
      assertPostableChannel(ctx.channels, body.channelId);
      const message = await discord(`/channels/${body.channelId}/messages/${body.messageId}`, { token: config.botToken, bot: true })
        .catch(() => { throw httpError(404, 'MESSAGE_GONE', 'That message was not found in that channel.'); });
      if (message.author?.id !== ctx.bot.id) throw httpError(400, 'NOT_BOT_MESSAGE', 'That message was not sent by Guildwarden, so it cannot be edited as a panel.');
      const embed = message.embeds?.[0] || {};
      const choices = [];
      if (kind === 'selfrole') {
        for (const row of message.components || []) for (const btn of row.components || []) {
          const m = String(btn.custom_id || '').match(/^role:(\d{17,20})$/);
          if (m) choices.push({ roleId: m[1], label: btn.label || 'Role', style: btn.style || 2,
            emoji: btn.emoji?.id ? `<${btn.emoji.animated ? 'a' : ''}:${btn.emoji.name}:${btn.emoji.id}>` : (btn.emoji?.name || null) });
        }
        if (!choices.length) throw httpError(400, 'NO_BUTTONS', 'That message has no Guildwarden role buttons.');
      }
      const id = recordPanelApi(guildId, { kind, channel: body.channelId, message: body.messageId,
        title: embed.title || (kind === 'ticket' ? 'Support' : 'Choose your roles'),
        description: embed.description || '', color: embed.color || 0x3c80f6, choices });
      audit(guildId, session, 'panel.track', `${kind} ${body.messageId}`);
      return send(res, 201, { ok: true, panel: panelWithChoices(guildId, id) });
    }
    const panelMatch = sub.match(/^\/panels\/([A-Za-z0-9_-]+)$/);
    if (panelMatch && (req.method === 'PUT' || req.method === 'DELETE')) {
      const panel = panelWithChoices(guildId, panelMatch[1]);
      if (!panel) throw httpError(404, 'NOT_FOUND', 'Published panel not found. Publish it from the dashboard, or track an existing bot message first.');
      if (req.method === 'DELETE') {
        if (body?.deleteMessage === true) {
          if (body?.confirm !== true) throw httpError(400, 'CONFIRM', 'Confirm deleting the panel message from Discord.');
          await discord(`/channels/${panel.channel}/messages/${panel.message}`, { token: config.botToken, bot: true, method: 'DELETE' }).catch(() => {});
        }
        botDb.prepare('DELETE FROM published_panels WHERE guild=? AND id=?').run(guildId, panel.id);
        audit(guildId, session, 'panel.delete', `${panel.kind} ${panel.title}`);
        return send(res, 200, { ok: true });
      }
      const title = cleanText(body?.title, 'title', 256);
      const description = cleanText(body?.description, 'description', 2000, false);
      const color = cleanColor(body?.color ?? panel.color);
      const ctx = await guildContext(guildId);
      let components, choices = panel.choices, singleChoice = panel.singleChoice;
      if (panel.kind === 'selfrole') {
        choices = body?.choices;
        validateChoices(choices);
        singleChoice = body?.singleChoice === true;
        const settings = readSettings(guildId).merged;
        for (const c of choices) assertSafeSelfRole(ctx.roleById.get(c.roleId), guildId, ctx.botHighest, settings.supportRole);
        const existing = botDb.prepare('SELECT COUNT(*) n FROM selfroles WHERE guild=?').get(guildId).n;
        const savedIds = new Set(botDb.prepare('SELECT role FROM selfroles WHERE guild=?').all(guildId).map((r) => r.role));
        const added = choices.filter((c) => !savedIds.has(c.roleId)).length;
        if (existing + added > 25) throw httpError(409, 'SELFROLE_LIMIT', 'Bot limit is 25 self-roles per server total.');
        components = selfRoleComponents(choices);
      } else {
        components = [{ type: 1, components: [{ type: 2, custom_id: 'ticket:open', label: 'Open a ticket', style: 1 }] }];
      }
      await discord(`/channels/${panel.channel}/messages/${panel.message}`, { token: config.botToken, bot: true, method: 'PATCH',
        body: { embeds: [{ title, description: description || undefined, color,
          footer: { text: readSettings(guildId).merged.brand || 'Guildwarden' } }], components, allowed_mentions: noMentions } })
        .catch(() => { throw httpError(404, 'MESSAGE_GONE', 'That panel message no longer exists in Discord. Publish a new panel.'); });
      if (panel.kind === 'selfrole') {
        tx(() => {
          const up = botDb.prepare(`INSERT INTO selfroles(guild,role,label,choice_group) VALUES(?,?,?,?)
            ON CONFLICT(guild,role) DO UPDATE SET label=excluded.label,choice_group=excluded.choice_group`);
          for (const c of choices) up.run(guildId, c.roleId, String(c.label).slice(0, 60), singleChoice ? `panel:${panel.id}` : null);
        });
      }
      recordPanelApi(guildId, { id: panel.id, kind: panel.kind, channel: panel.channel, message: panel.message,
        title, description, color, singleChoice, choices });
      audit(guildId, session, 'panel.edit', `${panel.kind} ${title}`);
      return send(res, 200, { ok: true, panel: panelWithChoices(guildId, panel.id) });
    }

    // ----- v2: welcome banner upload + test welcome -----
    if (sub === '/welcome/banner' && req.method === 'POST') {
      const { bytes } = decodeUpload(body, { maxBytes: 5 * 1024 * 1024, extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp'] });
      const kind = imageKind(bytes);
      if (!kind) throw httpError(400, 'BAD_IMAGE', 'Upload a real PNG, JPG, GIF or WebP image.');
      const dir = join(botDir, 'data', 'welcome-assets', guildId);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const filename = `${randomBytes(8).toString('hex')}.${kind.ext}`;
      await writeFile(join(dir, filename), bytes, { mode: 0o600 });
      const old = readSettings(guildId).merged.welcomeBannerFile;
      writeSettings(guildId, { welcomeBannerFile: filename, welcomeBannerURL: null });
      if (old && /^[A-Za-z0-9_-]+\.(png|jpg|gif|webp)$/.test(old)) await unlink(join(dir, old)).catch(() => {});
      audit(guildId, session, 'welcome.banner-upload', filename);
      return send(res, 200, { ok: true, welcomeBannerFile: filename });
    }
    if (sub === '/welcome/test' && req.method === 'POST') {
      const settings = readSettings(guildId).merged;
      const channelId = isSnowflake(body?.channelId || '') ? body.channelId : settings.welcomeChannel;
      if (!channelId) throw httpError(400, 'NO_CHANNEL', 'Save a welcome channel first, then send a test.');
      const actx = await actorContext(guildId, session);
      assertPostableChannel(actx.channels, channelId);
      const actorChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.actorMember, channelId, actx.ownerId);
      const botChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.botMember, channelId, actx.ownerId);
      requirePerm(actorChan, PERM.ViewChannel | PERM.SendMessages, 'View Channel + Send Messages in the welcome channel');
      requireBotPerm(botChan, PERM.ViewChannel | PERM.SendMessages | PERM.EmbedLinks, 'View Channel + Send Messages + Embed Links in the welcome channel');
      const render = (text) => String(text || '').replaceAll('{user}', `<@${session.user_id}>`)
        .replaceAll('{username}', session.username).replaceAll('{server}', actx.info.name)
        .replaceAll('{count}', String(actx.info.approximate_member_count || ''))
        .replaceAll('{brand}', settings.brand || 'Guildwarden').replaceAll('\\n', '\n');
      const embed = { author: { name: actx.info.name,
          ...(actx.info.icon ? { icon_url: `https://cdn.discordapp.com/icons/${guildId}/${actx.info.icon}.png?size=128` } : {}) },
        title: render(settings.welcomeTitle).slice(0, 256),
        description: render(settings.welcomeText).slice(0, 3900),
        color: settings.welcomeColor || 0x3c80f6,
        thumbnail: session.avatar ? { url: `https://cdn.discordapp.com/avatars/${session.user_id}/${session.avatar}.png?size=256` } : undefined,
        fields: [{ name: 'New member', value: `<@${session.user_id}>`, inline: true },
          { name: 'Members', value: String(actx.info.approximate_member_count || '—'), inline: true }],
        footer: { text: render(settings.welcomeFooter).slice(0, 256) || settings.brand || 'Guildwarden' },
        timestamp: new Date().toISOString() };
      const payload = { content: `🧪 **TEST welcome** — this is how a new member welcome looks. 👋 Welcome <@${session.user_id}>!`,
        embeds: [embed], allowed_mentions: { parse: [], users: [session.user_id] } };
      let message;
      const bannerFile = settings.welcomeBannerFile;
      if (bannerFile && /^[A-Za-z0-9_-]+\.(png|jpg|gif|webp)$/.test(bannerFile)) {
        try {
          const bytes = await readFile(join(botDir, 'data', 'welcome-assets', guildId, bannerFile));
          embed.image = { url: `attachment://${bannerFile}` };
          const form = new FormData();
          form.append('payload_json', JSON.stringify(payload));
          form.append('files[0]', new Blob([bytes]), bannerFile);
          message = await discord(`/channels/${channelId}/messages`, { token: config.botToken, bot: true, method: 'POST', formData: form });
        } catch { message = null; }
      }
      if (!message) {
        if (settings.welcomeBannerURL) embed.image = { url: settings.welcomeBannerURL };
        else delete embed.image;
        message = await discord(`/channels/${channelId}/messages`, { token: config.botToken, bot: true, method: 'POST', body: payload });
      }
      audit(guildId, session, 'welcome.test', channelId);
      return send(res, 200, { ok: true, messageId: message.id, channelId });
    }

    // ----- v2: bot profile (global, owner only) + server profile -----
    if (sub === '/bot-profile' && req.method === 'GET') {
      const presence = botDb.prepare('SELECT * FROM bot_presence WHERE id=1').get() || null;
      const bot = await botUser();
      return send(res, 200, { username: bot.username,
        avatarUrl: bot.avatar ? `https://cdn.discordapp.com/avatars/${bot.id}/${bot.avatar}.png?size=256` : null,
        presence: presence ? { status: presence.status, activityType: presence.activity_type, activityName: presence.activity_name } : null,
        owner: userGuild.owner === true });
    }
    if (sub === '/bot-profile' && req.method === 'POST') {
      if (userGuild.owner !== true)
        throw httpError(403, 'OWNER_ONLY', 'Bot avatar/status is global for every server, so only the server owner can change it here.');
      if (body?.confirm !== true) throw httpError(400, 'CONFIRM', 'Confirm this changes the bot in ALL servers.');
      if (body?.avatarBase64) {
        const { bytes } = decodeUpload({ filename: body.filename || 'avatar.png', dataBase64: body.avatarBase64 },
          { maxBytes: 8 * 1024 * 1024, extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp'] });
        const kind = imageKind(bytes);
        if (!kind) throw httpError(400, 'BAD_IMAGE', 'Upload a real PNG, JPG, GIF or WebP image.');
        await discord('/users/@me', { token: config.botToken, bot: true, method: 'PATCH',
          body: { avatar: `data:${kind.mime};base64,${bytes.toString('base64')}` } });
        cache.delete('botUser');
        audit(guildId, session, 'bot.avatar', 'global avatar changed');
      }
      if (body?.status || body?.activityName !== undefined) {
        const status = body?.status || 'online';
        if (!['online', 'idle', 'dnd', 'invisible'].includes(status)) throw httpError(400, 'BAD_FIELD', 'status must be online, idle, dnd or invisible.');
        const activityType = [0, 1, 2, 3, 5].includes(body?.activityType) ? body.activityType : 3;
        const activityName = cleanText(body?.activityName ?? 'Guildwarden · /help', 'activityName', 128, false);
        botDb.prepare(`INSERT INTO bot_presence(id,status,activity_type,activity_name,updated) VALUES(1,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET status=excluded.status,activity_type=excluded.activity_type,
          activity_name=excluded.activity_name,updated=excluded.updated`).run(status, activityType, activityName, Date.now());
        audit(guildId, session, 'bot.presence', `${status} ${activityName}`);
      }
      return send(res, 200, { ok: true, note: 'Status/activity applies within about 30 seconds (bot checks saved presence).' });
    }
    if (sub === '/server-profile' && req.method === 'POST') {
      const actx = await actorContext(guildId, session);
      requireBotPerm(actx.botPerms, PERM.ManageGuild, 'Manage Server');
      const patch = {};
      for (const field of ['icon', 'banner']) {
        if (body?.[`${field}Base64`]) {
          const { bytes } = decodeUpload({ filename: body[`${field}Filename`] || `${field}.png`, dataBase64: body[`${field}Base64`] },
            { maxBytes: 8 * 1024 * 1024, extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp'] });
          const kind = imageKind(bytes);
          if (!kind) throw httpError(400, 'BAD_IMAGE', `Upload a real PNG, JPG, GIF or WebP ${field}.`);
          patch[field] = `data:${kind.mime};base64,${bytes.toString('base64')}`;
        }
      }
      if (body?.name) patch.name = cleanText(body.name, 'name', 100);
      if (!Object.keys(patch).length) throw httpError(400, 'BAD_FIELD', 'Choose an icon, banner or new server name.');
      try {
        await discord(`/guilds/${guildId}`, { token: config.botToken, bot: true, method: 'PATCH', body: patch });
      } catch {
        throw httpError(400, 'DISCORD_REJECTED', 'Discord rejected that change. Banners need the server Banner feature/boost level; icons must be under 8 MB.');
      }
      cache.delete(`guildInfo:${guildId}`);
      audit(guildId, session, 'server.profile', Object.keys(patch).join(','));
      return send(res, 200, { ok: true, changed: Object.keys(patch) });
    }

    // ----- v2: role create/edit + channel create -----
    if (sub === '/roles' && req.method === 'POST') {
      const actx = await actorContext(guildId, session);
      requirePerm(actx.actorPerms, PERM.ManageRoles, 'Manage Roles');
      requireBotPerm(actx.botPerms, PERM.ManageRoles, 'Manage Roles');
      const name = cleanText(body?.name, 'name', 100);
      const SAFE = { ViewChannel: PERM.ViewChannel, SendMessages: PERM.SendMessages, ReadHistory: PERM.ReadHistory,
        EmbedLinks: PERM.EmbedLinks, AttachFiles: PERM.AttachFiles, AddReactions: PERM.AddReactions,
        Connect: 0x100000n, Speak: 0x200000n, Stream: 0x200n, UseApplicationCommands: 0x80000000n,
        ChangeNickname: PERM.ChangeNickname, SendMessagesInThreads: 0x4000000000n };
      let permissions = 0n;
      for (const key of body?.permissions || []) {
        if (!(key in SAFE)) throw httpError(400, 'UNSAFE_PERMISSION', `Permission "${key}" is a staff/dangerous permission and cannot be granted from the dashboard. Use Discord Server Settings if you really mean it.`);
        permissions |= SAFE[key];
      }
      const role = await discord(`/guilds/${guildId}/roles`, { token: config.botToken, bot: true, method: 'POST',
        body: { name, color: cleanColor(body?.color ?? 0), hoist: body?.hoist === true,
          mentionable: body?.mentionable === true, permissions: permissions.toString() } });
      audit(guildId, session, 'role.create', name);
      return send(res, 201, { ok: true, role: { id: role.id, name: role.name } });
    }
    const roleEditMatch = sub.match(/^\/roles\/(\d{17,20})$/);
    if (roleEditMatch && req.method === 'PATCH') {
      const actx = await actorContext(guildId, session);
      requirePerm(actx.actorPerms, PERM.ManageRoles, 'Manage Roles');
      requireBotPerm(actx.botPerms, PERM.ManageRoles, 'Manage Roles');
      const role = actx.roleById.get(roleEditMatch[1]);
      if (!role) throw httpError(404, 'NOT_FOUND', 'Role not found.');
      if (role.id === guildId) throw httpError(400, 'BAD_ROLE', '@everyone cannot be edited here.');
      if (role.managed) throw httpError(400, 'BAD_ROLE', 'Integration-managed roles cannot be edited.');
      if (session.user_id !== actx.ownerId && role.position >= actx.actorHighest)
        throw httpError(403, 'HIERARCHY', 'That role is equal or higher than your highest role.');
      if (role.position >= actx.botHighest)
        throw httpError(403, 'HIERARCHY', 'That role is equal or higher than Guildwarden. Move the bot role higher first.');
      const patch = {};
      if (body?.name !== undefined) patch.name = cleanText(body.name, 'name', 100);
      if (body?.color !== undefined) patch.color = cleanColor(body.color);
      if (body?.hoist !== undefined) patch.hoist = body.hoist === true;
      if (body?.mentionable !== undefined) patch.mentionable = body.mentionable === true;
      if (!Object.keys(patch).length) throw httpError(400, 'BAD_FIELD', 'Nothing to change.');
      await discord(`/guilds/${guildId}/roles/${role.id}`, { token: config.botToken, bot: true, method: 'PATCH', body: patch });
      audit(guildId, session, 'role.edit', `${role.name} ${Object.keys(patch).join(',')}`);
      return send(res, 200, { ok: true });
    }
    if (sub === '/channels' && req.method === 'POST') {
      const actx = await actorContext(guildId, session);
      requirePerm(actx.actorPerms, PERM.ManageChannels, 'Manage Channels');
      requireBotPerm(actx.botPerms, PERM.ManageChannels, 'Manage Channels');
      const TYPES = { text: 0, voice: 2, category: 4, announcement: 5, forum: 15 };
      if (!(body?.type in TYPES)) throw httpError(400, 'BAD_FIELD', 'type must be text, voice, category, announcement or forum.');
      const name = cleanText(body?.name, 'name', 100);
      const payload = { name, type: TYPES[body.type] };
      if (body?.parentId) {
        const parent = actx.channels.find((c) => c.id === body.parentId && c.type === 4);
        if (!parent) throw httpError(400, 'BAD_CHANNEL', 'Choose a category in this server.');
        payload.parent_id = body.parentId;
      }
      if (body?.topic) payload.topic = cleanText(body.topic, 'topic', 1024);
      const channel = await discord(`/guilds/${guildId}/channels`, { token: config.botToken, bot: true, method: 'POST', body: payload });
      audit(guildId, session, 'channel.create', `${body.type} ${name}`);
      return send(res, 201, { ok: true, channel: { id: channel.id, name: channel.name, type: channel.type } });
    }

    // ----- v2: polls (live bot /vote) -----
    if (sub === '/polls' && req.method === 'GET') {
      const rows = botDb.prepare('SELECT * FROM polls WHERE guild=? ORDER BY created DESC LIMIT 50').all(guildId);
      return send(res, 200, { polls: rows.map((r) => {
        const counts = new Map(botDb.prepare('SELECT choice,COUNT(*) n FROM poll_votes WHERE poll=? GROUP BY choice').all(r.id).map((x) => [x.choice, x.n]));
        const options = JSON.parse(r.options_json).map((label, i) => ({ label, votes: counts.get(i) || 0 }));
        return { id: r.id, channel: r.channel, message: r.message, creator: r.creator, title: r.title,
          question: r.question, options, total: options.reduce((n, o) => n + o.votes, 0),
          anonymous: !!r.anonymous, requiredRole: r.required_role, created: r.created, ends: r.ends,
          status: r.status === 'open' && r.ends > Date.now() ? 'open' : 'closed' };
      }) });
    }
    if (sub === '/polls' && req.method === 'POST') {
      const title = cleanText(body?.title, 'title', 150);
      const question = cleanText(body?.question, 'question', 500);
      const options = (body?.options || []).map((o) => String(o || '').trim()).filter(Boolean);
      if (options.length < 2 || options.length > 5) throw httpError(400, 'BAD_FIELD', 'A poll needs 2-5 choices.');
      if (options.some((o) => o.length > 80)) throw httpError(400, 'BAD_FIELD', 'Each choice must be 80 characters or less.');
      if (new Set(options.map((o) => o.toLowerCase())).size !== options.length)
        throw httpError(400, 'BAD_FIELD', 'Each poll choice must be unique.');
      const minutes = body?.minutes ?? 1440;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080)
        throw httpError(400, 'BAD_FIELD', 'minutes must be 1 to 10080 (7 days).');
      const actx = await actorContext(guildId, session);
      const channelId = body?.channelId;
      assertPostableChannel(actx.channels, channelId);
      const actorChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.actorMember, channelId, actx.ownerId);
      const botChan = memberChannelPerms(guildId, actx.channels, actx.roles, actx.botMember, channelId, actx.ownerId);
      requirePerm(actorChan, PERM.ViewChannel | PERM.SendMessages, 'View Channel + Send Messages in that channel');
      requireBotPerm(botChan, PERM.ViewChannel | PERM.SendMessages | PERM.EmbedLinks, 'View Channel + Send Messages + Embed Links in that channel');
      const requiredRole = isSnowflake(body?.requiredRole || '') ? body.requiredRole : null;
      if (requiredRole && !actx.roleById.get(requiredRole)) throw httpError(400, 'BAD_ROLE', 'Choose a role in this server.');
      const id = randomBytes(4).toString('hex');
      const ends = Date.now() + minutes * 60000;
      botDb.prepare(`INSERT INTO polls(id,guild,channel,creator,title,question,options_json,anonymous,required_role,created,ends,status)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'open')`)
        .run(id, guildId, channelId, session.user_id, title, question, JSON.stringify(options),
          body?.anonymous === true ? 1 : 0, requiredRole, Date.now(), ends);
      try {
        const message = await discord(`/channels/${channelId}/messages`, { token: config.botToken, bot: true, method: 'POST',
          body: { embeds: [{ color: 0x3c80f6, title, description: `**${question}**\n\n${options.map((o, i) => `**${i + 1}. ${o}** — 0 votes`).join('\n')}\n\n🗳️ Click one choice below to vote\nPoll ID: \`${id}\` · ${body?.anonymous ? 'Anonymous' : 'Public'} · <t:${Math.floor(ends / 1000)}:R>`,
            footer: { text: `0 total votes · ${readSettings(guildId).merged.brand || 'Guildwarden'}` } }],
            components: [{ type: 1, components: options.map((o, i) => ({ type: 2, custom_id: `poll:${id}:${i}`, label: o.slice(0, 80), style: 1 })) }],
            allowed_mentions: noMentions } });
        botDb.prepare('UPDATE polls SET message=? WHERE guild=? AND id=?').run(message.id, guildId, id);
      } catch (err) {
        botDb.prepare('DELETE FROM polls WHERE guild=? AND id=?').run(guildId, id);
        throw err;
      }
      audit(guildId, session, 'poll.create', title);
      return send(res, 201, { ok: true, id, ends });
    }
    const pollCloseMatch = sub.match(/^\/polls\/([A-Za-z0-9_-]+)\/close$/);
    if (pollCloseMatch && req.method === 'POST') {
      const row = botDb.prepare('SELECT * FROM polls WHERE guild=? AND id=?').get(guildId, pollCloseMatch[1]);
      if (!row) throw httpError(404, 'NOT_FOUND', 'Poll not found.');
      if (row.creator !== session.user_id && userGuild.owner !== true)
        throw httpError(403, 'CREATOR_ONLY', 'Only the poll creator or the server owner can close it here. Server managers can use /vote close in Discord.');
      const changed = botDb.prepare("UPDATE polls SET status='closed' WHERE guild=? AND id=? AND status='open'").run(guildId, row.id).changes;
      if (!changed) throw httpError(409, 'ALREADY_CLOSED', 'This poll is already closed.');
      if (row.message) {
        const counts = new Map(botDb.prepare('SELECT choice,COUNT(*) n FROM poll_votes WHERE poll=? GROUP BY choice').all(row.id).map((x) => [x.choice, x.n]));
        const options = JSON.parse(row.options_json);
        const total = options.reduce((n, _, i) => n + (counts.get(i) || 0), 0);
        await discord(`/channels/${row.channel}/messages/${row.message}`, { token: config.botToken, bot: true, method: 'PATCH',
          body: { embeds: [{ color: 0x777777, title: row.title,
            description: `**${row.question}**\n\n${options.map((o, i) => `**${i + 1}. ${o}** — ${counts.get(i) || 0} votes${total ? ` · ${Math.round((counts.get(i) || 0) / total * 100)}%` : ''}`).join('\n')}\n\n🔒 Voting closed\nPoll ID: \`${row.id}\``,
            footer: { text: `${total} total votes · ${readSettings(guildId).merged.brand || 'Guildwarden'}` } }],
            components: [{ type: 1, components: options.map((o, i) => ({ type: 2, custom_id: `poll:${row.id}:${i}`, label: o.slice(0, 80), style: 1, disabled: true })) }],
            allowed_mentions: noMentions } }).catch(() => {});
      }
      audit(guildId, session, 'poll.close', row.title);
      return send(res, 200, { ok: true });
    }

    // ----- v2: analytics, backup/restore, audit -----
    if (sub === '/analytics' && req.method === 'GET') {
      const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
      const since = Date.now() - days * 86400000;
      const series = (db, sql) => {
        const map = new Map(db.prepare(sql).all(guildId, since).map((r) => [r.day, r.n]));
        return Array.from({ length: days }, (_, i) => {
          const day = new Date(Date.now() - (days - 1 - i) * 86400000).toISOString().slice(0, 10);
          return { day, count: map.get(day) || 0 };
        });
      };
      const byDay = (table, col, extra = '') =>
        `SELECT strftime('%Y-%m-%d', ${col}/1000, 'unixepoch') day, COUNT(*) n FROM ${table} WHERE guild=? AND ${col}>=? ${extra} GROUP BY day`;
      const info = await guildInfo(guildId).catch(() => null);
      const recording = botDb.prepare('SELECT MIN(created) first FROM member_events WHERE guild=?').get(guildId).first;
      return send(res, 200, { days, memberCount: info?.approximate_member_count ?? null,
        memberRecordingSince: recording || null,
        joins: series(botDb, byDay('member_events', 'created', "AND kind='join'")),
        leaves: series(botDb, byDay('member_events', 'created', "AND kind='leave'")),
        cases: series(botDb, byDay('cases', 'created')),
        tickets: series(botDb, byDay('tickets', 'created')),
        noticesSent: series(botDb, `SELECT strftime('%Y-%m-%d', sent/1000, 'unixepoch') day, COUNT(*) n FROM notice_jobs WHERE guild=? AND sent>=? AND state='sent' GROUP BY day`),
        events: series(botDb, byDay('events', 'start')),
        kvkUploads: series(botDb, byDay('kvk_imports', 'created')),
        announcements: series(apiDb, byDay('announcements', 'created')),
        dashboardActions: series(apiDb, byDay('audit_log', 'created')),
        totals: {
          cases: botDb.prepare('SELECT COUNT(*) n FROM cases WHERE guild=?').get(guildId).n,
          tickets: botDb.prepare('SELECT COUNT(*) n FROM tickets WHERE guild=?').get(guildId).n,
          kvks: botDb.prepare('SELECT COUNT(*) n FROM kvks WHERE guild=?').get(guildId).n,
          governors: botDb.prepare('SELECT COALESCE(SUM(row_count),0) n FROM kvks WHERE guild=?').get(guildId).n,
          selfRoles: botDb.prepare('SELECT COUNT(*) n FROM selfroles WHERE guild=?').get(guildId).n,
          polls: botDb.prepare('SELECT COUNT(*) n FROM polls WHERE guild=?').get(guildId).n,
        } });
    }
    if (sub === '/backup' && req.method === 'GET') {
      return send(res, 200, { version: 2, exportedAt: new Date().toISOString(), guildId,
        settings: readSettings(guildId).merged,
        selfRoles: botDb.prepare('SELECT role,label,choice_group FROM selfroles WHERE guild=? ORDER BY label').all(guildId) });
    }
    if (sub === '/backup/restore' && req.method === 'POST') {
      if (body?.confirm !== true) throw httpError(400, 'CONFIRM', 'Confirm restoring settings from that backup.');
      const backup = body?.backup;
      if (!backup || typeof backup !== 'object' || typeof backup.settings !== 'object')
        throw httpError(400, 'BAD_BACKUP', 'That file is not a Guildwarden settings backup.');
      const patch = {};
      for (const [key, value] of Object.entries(backup.settings)) if (key in SETTINGS_DEFAULTS) patch[key] = value;
      const clean = validateSettingsPatch(patch);
      writeSettings(guildId, clean);
      let rolesRestored = 0;
      if (body?.restoreSelfRoles === true && Array.isArray(backup.selfRoles)) {
        const ctx = await guildContext(guildId);
        const settings = readSettings(guildId).merged;
        const valid = backup.selfRoles.filter((r) => isSnowflake(r?.role || '') && typeof r?.label === 'string' && r.label.length <= 60
          && ctx.roleById.get(r.role) && !hasDangerous(ctx.roleById.get(r.role).permissions)
          && ctx.roleById.get(r.role).position < ctx.botHighest && r.role !== settings.supportRole).slice(0, 25);
        tx(() => {
          botDb.prepare('DELETE FROM selfroles WHERE guild=?').run(guildId);
          const ins = botDb.prepare('INSERT INTO selfroles(guild,role,label,choice_group) VALUES(?,?,?,?)');
          for (const r of valid) ins.run(guildId, r.role, r.label, typeof r.choice_group === 'string' ? r.choice_group : null);
        });
        rolesRestored = valid.length;
      }
      audit(guildId, session, 'backup.restore', `${Object.keys(clean).length} settings, ${rolesRestored} self-roles`);
      return send(res, 200, { ok: true, settings: readSettings(guildId).merged, rolesRestored });
    }
    if (sub === '/audit' && req.method === 'GET') {
      const rows = apiDb.prepare('SELECT * FROM audit_log WHERE guild=? ORDER BY created DESC LIMIT 100').all(guildId);
      return send(res, 200, { entries: rows.map((r) => ({ id: r.id, actor: r.actor, username: r.username,
        action: r.action, detail: r.detail, created: r.created })) });
    }

  }
  throw httpError(404, 'NOT_FOUND', 'Unknown endpoint.');
}

// ---------- HTTP plumbing ----------
function send(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}
const rateBuckets = new Map();
function rateLimited(ip) {
  const now = Date.now(), windowMs = 60000, limit = 120;
  const bucket = rateBuckets.get(ip) || { start: now, count: 0 };
  if (now - bucket.start > windowMs) { bucket.start = now; bucket.count = 0; }
  bucket.count += 1;
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 10000) rateBuckets.clear();
  return bucket.count > limit;
}
function readBody(req, limit = 65536) {
  return new Promise((resolveBody, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(httpError(413, 'TOO_LARGE', `Request body too large (max ${Math.round(limit / 1024)} KB).`)); req.destroy(); }
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolveBody({});
      try { resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(httpError(400, 'BAD_JSON', 'Request body must be valid JSON.')); }
    });
    req.on('error', () => reject(httpError(400, 'BAD_BODY', 'Could not read request body.')));
  });
}

const server = createServer(async (req, res) => {
  const started = Date.now();
  // Security headers on every response.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  // CORS: explicit allowlist only, credentials allowed, never wildcard.
  const origin = req.headers.origin;
  if (origin && config.corsOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  try {
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      res.writeHead(204); return res.end();
    }
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (rateLimited(ip)) throw httpError(429, 'RATE_LIMITED', 'Too many requests. Slow down.');
    const url = new URL(req.url, 'http://localhost');
    const uploadPath = /\/(kvks\/upload|notices\/bulk|welcome\/banner|bot-profile|server-profile)$/.test(url.pathname);
    const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
      ? await readBody(req, uploadPath ? 12 * 1024 * 1024 : 65536) : {};
    await route(req, res, url, body);
    console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500 && !error.code) console.error('Unhandled error:', error.message);
    if (!res.headersSent) send(res, status, { error: { code: error.code || 'INTERNAL',
      message: status >= 500 && !error.code ? 'Internal server error.' : error.message } });
    console.log(`${req.method} ${String(req.url).split('?')[0]} ${status} ${Date.now() - started}ms`);
  }
});
server.listen(config.port, config.host, () => {
  console.log(`guildwarden-api v${VERSION} listening on ${config.host}:${config.port} ` +
    `(oauth ${config.clientSecret ? 'configured' : 'waiting for DISCORD_CLIENT_SECRET'})`);
});
