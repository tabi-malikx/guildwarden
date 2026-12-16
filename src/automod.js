import { PermissionFlagsBits as P } from 'discord.js';
import { log } from './messages.js';
import { safeLog,withLock } from './util.js';

export class SpamWindow {
  constructor(){this.entries=new Map();}
  hit(guild,user,now,windowMs,limit) {
    const key=`${guild}:${user}`;
    const recent=(this.entries.get(key)||[]).filter(time=>time>now-windowMs);
    recent.push(now);
    this.entries.set(key,recent.slice(-limit));
    return recent.length>=limit;
  }
  sweep(now){for(const [key,times] of this.entries)if(times.at(-1)<now-60000)this.entries.delete(key);}
}

export function createAutoMod(store) {
  const window=new SpamWindow(),busy=new Set(),cooldowns=new Map();
  let swept=0;
  return async function moderate(message) {
    if(!message.guild||message.author.bot||message.webhookId||!message.member) return;
    const config=store.settings(message.guildId);
    if(!config.antiSpam&&!config.antiInvites) return;
    if(message.member.permissions.has(P.ManageMessages)||message.member.permissions.has(P.ManageGuild)) return;
    const now=Date.now(),key=`${message.guildId}:${message.author.id}`;
    if(now-swept>60000) {
      window.sweep(now);
      for(const [id,expires] of cooldowns)if(expires<now)cooldowns.delete(id);
      swept=now;
    }
    const invite=config.antiInvites&&/(?:discord\.gg|discord(?:app)?\.com\/invite)\/[a-z0-9-]+/i.test(message.content);
    const spam=config.antiSpam&&window.hit(message.guildId,message.author.id,now,config.spamWindow*1000,config.spamLimit);
    if(!invite&&!spam) return;
    // Delete every violating message; serialize only the timeout/case/log action.
    if(message.deletable) await message.delete().catch(error=>safeLog('AutoMod deletion',error));
    if(busy.has(key)||(cooldowns.get(key)||0)>now) return;
    return withLock(busy,key,async()=>{
      cooldowns.set(key,now+60000);
      let timedOut=false;
      if(spam&&message.member.moderatable) {
        try { await message.member.timeout(60000,'Automatic spam protection'); timedOut=true; }
        catch(error){safeLog('AutoMod timeout',error);}
      }
      const reason=spam?`Message burst (${config.spamLimit} / ${config.spamWindow}s)${timedOut?'; 60-second timeout':''}`:'Discord invite link filter';
      const number=store.addCase(message.guildId,message.author.id,message.client.user.id,timedOut?'auto-timeout':'automod',reason);
      await log(store,message.guild,`AutoMod · case #${number}`,`<@${message.author.id}> in <#${message.channelId}>\n${reason}`);
    });
  };
}
