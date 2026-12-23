import { Client,Events,GatewayIntentBits,Partials,ActivityType,Options } from 'discord.js';
import { join } from 'node:path';
import { env,requireCredentials } from './src/env.js';
import { Store } from './src/db.js';
import { dispatchInteraction } from './src/interactions.js';
import { startScheduler } from './src/scheduler.js';
import { createAutoMod } from './src/automod.js';
import { embed,log } from './src/messages.js';
import { safeRole } from './src/guards.js';
import { welcomePayload } from './src/welcome.js';
import { clip,noMentions,plain,safeLog } from './src/util.js';

process.umask(0o077);
try {requireCredentials();}
catch(error){console.error(error.message);process.exit(1);}
const store=new Store(join(env.dataDir,'guardian.sqlite'));
const client=new Client({
  intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildMembers,GatewayIntentBits.GuildMessages,GatewayIntentBits.MessageContent,GatewayIntentBits.GuildModeration],
  partials:[Partials.Message,Partials.Channel],
  allowedMentions:noMentions,
  makeCache:Options.cacheWithLimits({...Options.DefaultMakeCacheSettings,MessageManager:100,PresenceManager:0}),
  sweepers:{...Options.DefaultSweeperSettings,messages:{interval:300,lifetime:1800}}
});
let stopScheduler=async()=>{},stopping=false;
const jobs=new Set();
function task(label,fn) {
  return(...args)=>{
    if(stopping) return;
    const pending=Promise.resolve().then(()=>fn(...args)).catch(error=>safeLog(label,error));
    jobs.add(pending);pending.finally(()=>jobs.delete(pending));
  };
}

let presenceUpdated=0;
function applyPresence(user){
  const saved=store.presence();
  if(saved&&saved.updated===presenceUpdated)return;
  presenceUpdated=saved?.updated||0;
  const status=['online','idle','dnd','invisible'].includes(saved?.status)?saved.status:'online';
  const type=[0,1,2,3,5].includes(saved?.activity_type)?saved.activity_type:ActivityType.Watching;
  const name=(saved?.activity_name||'Guildwarden · /help').slice(0,128);
  user.setPresence({activities:name?[{name,type}]:[],status});
}
client.once(Events.ClientReady,ready=>{
  console.log(`${env.name} ready as ${ready.user.tag} in ${ready.guilds.cache.size} servers.`);
  applyPresence(ready.user);
  const presenceTimer=setInterval(()=>{try{applyPresence(ready.user);}catch(error){safeLog('Presence',error);}},30000);
  presenceTimer.unref();
  stopScheduler=startScheduler(client,store);
});

client.on(Events.InteractionCreate,task('Interaction',i=>dispatchInteraction(i,store)));

client.on(Events.MessageCreate,task('AutoMod',createAutoMod(store)));
client.on(Events.GuildMemberAdd,task('Member join',async member=>{
  store.recordMemberEvent(member.guild.id,member.id,'join');
  const config=store.settings(member.guild.id);
  if(config.autoRole&&!member.user.bot) {
    try {const role=await safeRole(member.guild,config.autoRole,config);await member.roles.add(role,'Configured welcome auto-role');}
    catch(error){safeLog('Welcome auto-role',error);await log(store,member.guild,'Auto-role failed',`Check the configured role and bot role order. Member ${member.id}.`);}
  }
  if(config.welcomeChannel) {
    const channel=await member.guild.channels.fetch(config.welcomeChannel).catch(()=>null);
    if(channel?.isSendable()) {
      await channel.send(welcomePayload(store,member)).catch(error=>safeLog('Welcome message',error));
    }
  }
  await log(store,member.guild,member.user.bot?'Bot joined':'Member joined',`<@${member.id}> (${member.id})\nAccount created <t:${Math.floor(member.user.createdTimestamp/1000)}:R>.`);
}));
client.on(Events.GuildMemberRemove,task('Member leave',async member=>{
  store.recordMemberEvent(member.guild.id,member.id,'leave');
  await log(store,member.guild,member.user?.bot?'Bot left':'Member left',`${plain(member.user?.tag||member.id)} (${member.id})`);
}));

client.on(Events.GuildBanAdd,task('Ban log',ban=>log(store,ban.guild,'Ban observed',`${plain(ban.user.tag)} (${ban.user.id})\nReason: ${plain(clip(ban.reason||'Not provided',500))}`)));
client.on(Events.GuildBanRemove,task('Unban log',ban=>log(store,ban.guild,'Unban observed',`${plain(ban.user.tag)} (${ban.user.id})`)));
client.on(Events.MessageDelete,task('Deleted message log',async message=>{
  if(!message.guild||message.author?.bot||message.channelId===store.settings(message.guildId).logChannel) return;
  await log(store,message.guild,'Message deleted',`Channel <#${message.channelId}> · author ${message.author?`<@${message.author.id}>`:'not cached'}\n${plain(clip(message.content||'(Content was not cached.)',1000))}`);
}));
client.on(Events.MessageUpdate,task('Edited message log',async(before,after)=>{
  if(!after.guild||after.author?.bot||after.channelId===store.settings(after.guildId).logChannel||before.content===after.content) return;
  await log(store,after.guild,'Message edited',`[Jump to message](${after.url})\n**Before:** ${plain(clip(before.content||'(Not cached)',900))}\n**After:** ${plain(clip(after.content||'(Unavailable)',900))}`);
}));
client.on(Events.GuildCreate,guild=>console.log(`Installed in server ${guild.id}; configure with /setup.`));
client.on(Events.GuildDelete,guild=>console.log(`Removed from server ${guild.id}. Retained data stays in the private database backup.`));
client.on(Events.Error,error=>safeLog('Discord client',error));
client.on(Events.Warn,()=>console.warn('Discord client warning; check connection and intent configuration.'));

async function shutdown() {
  if(stopping) return;stopping=true;
  await stopScheduler();
  await client.destroy();
  await Promise.allSettled([...jobs]);
  store.close();
}
process.once('SIGINT',()=>{void shutdown().then(()=>process.exit(0));});
process.once('SIGTERM',()=>{void shutdown().then(()=>process.exit(0));});
try {await client.login(env.token);}
catch(error){safeLog('Login failed; check token and privileged intents',error);await shutdown();process.exitCode=1;}
