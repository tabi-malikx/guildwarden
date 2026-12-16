import { REST, Routes } from 'discord.js';
import { env,requireCredentials } from './src/env.js';
import { commands } from './src/catalog.js';
import { safeLog } from './src/util.js';

try {
  requireCredentials();
  const rest=new REST({version:'10'}).setToken(env.token);
  if (process.argv.includes('--guild')) {
    if (!/^\d{17,20}$/.test(env.testGuildId||'')) throw new Error('Set TEST_GUILD_ID for --guild.');
    // Context fields apply only to globally-scoped commands.
    const body=commands.map(({contexts,integration_types,...command})=>command);
    await rest.put(Routes.applicationGuildCommands(env.clientId,env.testGuildId),{body});
    console.log(`Registered ${body.length} commands in your test server.`);
  } else if(process.argv.includes('--clear-guild')) {
    if (!/^\d{17,20}$/.test(env.testGuildId||'')) throw new Error('Set TEST_GUILD_ID first.');
    await rest.put(Routes.applicationGuildCommands(env.clientId,env.testGuildId),{body:[]});
    console.log('Removed duplicate test-server commands; global commands are unchanged.');
  } else {
    await rest.put(Routes.applicationCommands(env.clientId),{body:commands});
    console.log(`Registered ${commands.length} global commands for all installed servers.`);
  }
} catch(error) {
  if(error?.message?.startsWith('Set ')) console.error(error.message);
  else safeLog('Command registration failed',error);
  process.exitCode=1;
}
