import { resolve } from 'node:path';

try { process.loadEnvFile(resolve('.env')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

export const env = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.CLIENT_ID,
  testGuildId: process.env.TEST_GUILD_ID,
  name: process.env.BOT_NAME || 'Guildwarden',
  dataDir: resolve(process.env.DATA_DIR || './data')
};

export function requireCredentials() {
  if (!env.token || env.token === 'replace_with_new_bot_token') {
    throw new Error('Set DISCORD_TOKEN in your local .env. Never paste the token into chat.');
  }
  if (!/^\d{17,20}$/.test(env.clientId || '')) throw new Error('Set CLIENT_ID to your new application ID.');
}
