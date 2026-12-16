import { PermissionFlagsBits as P } from 'discord.js';
import { assertPing,sendChannel } from './guards.js';
import { eventButtons,eventEmbed,scheduledEventEmbed,log } from './messages.js';
import { safeLog } from './util.js';
import { deliverNotices } from './notice-delivery.js';

export async function deliverDue(client,store,now=Date.now()) {
  for(const row of store.due(now)) {
    if(row.due<now-15*60000||(row.minutes>0&&row.start<=now)) { store.finishReminder(row.id,row.minutes,'missed'); continue; }
    // Claim is persisted BEFORE contacting Discord. An uncertain send is never retried.
    if(!store.claim(row.guild,row.id,row.minutes)) continue;
    let guild;
    try {
      guild=await client.guilds.fetch(row.guild);
      const channel=await sendChannel(guild,row.channel);
      const member=await guild.members.fetch({user:row.actor,force:true}).catch(()=>null);
      if(!member?.permissions.has(P.ManageGuild)) {
        store.finishReminder(row.id,row.minutes,'blocked');
        await log(store,guild,'Event reminder blocked',`Event ${row.id}: its creator is no longer an authorized server manager.`);
        continue;
      }
      const config=store.settings(row.guild);
      // Recheck mention policy, membership, and channel access at actual send time.
      if(!channel.permissionsFor(member)?.has([P.ViewChannel,P.SendMessages])) throw new Error('CreatorChannelAccessRevoked');
      const ping=assertPing(config,row.ping,member.permissionsIn(channel),channel.permissionsFor(guild.members.me));
      if(store.event(row.guild,row.id)?.status!=='active') {
        store.finishReminder(row.id,row.minutes,'cancelled'); continue;
      }
      const scheduled=row.delivery==='scheduled';
      const message=await channel.send({...ping,embeds:[scheduled?scheduledEventEmbed(store,row):eventEmbed(store,row,row.minutes)],components:scheduled?[]:eventButtons(row.id,row.start<=now),
        // Stable nonce also protects against duplicate API requests during short retries.
        nonce:`${row.id}-${row.minutes}`,enforceNonce:true});
      if(scheduled)store.eventMessage(row.guild,row.id,message.id);
      store.finishReminder(row.id,row.minutes,'sent');
    } catch(error) {
      // HTTP/network failures can be ambiguous: record for staff, do not risk a repeated ping.
      store.finishReminder(row.id,row.minutes,'failed');
      safeLog('Event reminder failed',error);
      if(guild) await log(store,guild,'Event reminder failed',`Event ${row.id}, ${row.minutes} minutes before start. Check channel and mention permissions; /event status shows the result.`);
    }
  }
}

export function startScheduler(client,store) {
  store.recoverReminders(Date.now());
  store.recoverNoticeJobs();
  function worker(name,action,interval) {
    let running=null;
    const tick=()=>{
      if(running)return running;
      running=action(client,store).catch(error=>safeLog(name,error)).finally(()=>{running=null;});
      return running;
    };
    const timer=setInterval(tick,interval);timer.unref();void tick();
    return async()=>{clearInterval(timer);if(running)await running;};
  }
  const stopEvents=worker('Event scheduler',deliverDue,1000);
  const stopNotices=worker('Notice scheduler',deliverNotices,5000);
  return async()=>{await Promise.all([stopEvents(),stopNotices()]);};
}
