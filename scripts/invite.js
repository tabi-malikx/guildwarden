import { env } from '../src/env.js';
import { inviteUrl } from '../src/messages.js';
if (!/^\d{17,20}$/.test(env.clientId||'')) {
  console.error('Set CLIENT_ID in your local .env first.'); process.exitCode=1;
} else console.log(inviteUrl(env.clientId));
