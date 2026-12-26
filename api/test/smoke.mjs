// Smoke test against temp DBs — never touches production data.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'gw-api-'));
const botDbPath = join(tmp, 'guardian.sqlite');
const seed = new DatabaseSync(botDbPath);
seed.exec(`CREATE TABLE settings(guild TEXT PRIMARY KEY, json TEXT NOT NULL);
  CREATE TABLE selfroles(guild TEXT NOT NULL, role TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(guild,role));
  INSERT INTO settings VALUES('111111111111111111','{"welcomeTitle":"Hi","futureField":true}');`);
seed.close();

async function run(env, checks) {
  const child = spawn(process.execPath, [join(here, '..', 'server.js')], {
    env: { ...process.env, PORT: '18787', HOST: '127.0.0.1', BOT_DB_PATH: botDbPath,
      API_DB_PATH: join(tmp, 'api.sqlite'), SESSION_SECRET: 'test-secret-test-secret-test-secret-1234',
      COOKIE_SECURE: '0', BOT_DIR: tmp, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  try {
    for (let i = 0; i < 50 && !log.includes('listening'); i++) await new Promise((r) => setTimeout(r, 100));
    assert(log.includes('listening'), `server did not start: ${log}`);
    await checks();
    assert(!log.includes('test-secret'), 'secret leaked into logs');
  } finally { child.kill(); }
}

await run({}, async () => {
  const health = await fetch('http://127.0.0.1:18787/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  assert.equal((await fetch('http://127.0.0.1:18787/guilds')).status, 503); // bot creds unset in temp env
  assert.equal((await fetch('http://127.0.0.1:18787/auth/me')).status, 401);
  assert.equal((await fetch('http://127.0.0.1:18787/nope')).status, 404);
  const login = await fetch('http://127.0.0.1:18787/auth/login', { redirect: 'manual' });
  assert.equal(login.status, 503); // no client secret yet -> clear config error, no crash
});

await run({ CLIENT_ID: '123456789012345678', DISCORD_TOKEN: 'fake', DISCORD_CLIENT_SECRET: 'fake-secret' }, async () => {
  assert.equal((await fetch('http://127.0.0.1:18787/guilds')).status, 401); // unauthenticated
  const login = await fetch('http://127.0.0.1:18787/auth/login', { redirect: 'manual' });
  assert.equal(login.status, 302);
  const loc = new URL(login.headers.get('location'));
  assert.equal(loc.host, 'discord.com');
  assert.equal(loc.searchParams.get('scope'), 'identify guilds');
  assert.equal(loc.searchParams.get('redirect_uri'), 'https://guildwarden-api.duckdns.org/auth/callback');
  assert(login.headers.get('set-cookie')?.includes('gw_oauth_state='));
  const badCallback = await fetch('http://127.0.0.1:18787/auth/callback?code=x&state=y');
  assert.equal(badCallback.status, 400); // state CSRF check
  for (const [method, path] of [['GET','/guilds/111111111111111111/overview'],['POST','/guilds/111111111111111111/bot-name'],
    ['GET','/guilds/111111111111111111/notices'],['POST','/guilds/111111111111111111/notices'],
    ['GET','/guilds/111111111111111111/events'],['GET','/guilds/111111111111111111/kvks'],
    ['GET','/guilds/111111111111111111/cases'],['GET','/guilds/111111111111111111/tickets'],
    ['DELETE','/guilds/111111111111111111/selfroles/222222222222222222'],
    ['POST','/guilds/111111111111111111/moderation'],['GET','/guilds/111111111111111111/members'],
    ['POST','/guilds/111111111111111111/kvks/upload'],['POST','/guilds/111111111111111111/notices/bulk'],
    ['POST','/guilds/111111111111111111/welcome/banner'],['POST','/guilds/111111111111111111/welcome/test'],
    ['GET','/guilds/111111111111111111/panels'],['GET','/guilds/111111111111111111/announcements'],
    ['GET','/guilds/111111111111111111/analytics'],['GET','/guilds/111111111111111111/backup'],
    ['GET','/guilds/111111111111111111/audit'],['GET','/guilds/111111111111111111/polls'],
    ['POST','/guilds/111111111111111111/polls'],['GET','/guilds/111111111111111111/bot-profile'],
    ['POST','/guilds/111111111111111111/bot-profile'],['POST','/guilds/111111111111111111/server-profile'],
    ['POST','/guilds/111111111111111111/roles'],['POST','/guilds/111111111111111111/channels'],
    ['GET','/guilds/111111111111111111/tickets/222222222222222222/transcript']]) {
    const r = await fetch('http://127.0.0.1:18787' + path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    assert.equal(r.status, 401, `${method} ${path} should be 401 unauthenticated, got ${r.status}`);
  }
  const cors = await fetch('http://127.0.0.1:18787/health', { headers: { Origin: 'https://evil.example' } });
  assert.equal(cors.headers.get('access-control-allow-origin'), null);
});
console.log('smoke OK');
