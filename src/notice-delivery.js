import { PermissionFlagsBits as P } from 'discord.js';
import { assertPing,sendChannel } from './guards.js';
import { embed,log } from './messages.js';
import { noMentions,plain,safeLog,UserError } from './util.js';
import { noticeNonce,splitNoticeBody } from './notice-format.js';

export async function deliverNotices(client,store,now=Date.now(),limit=50) {
  for(const row of store.dueNotices(now,limit)) {
    if(!store.claimNotice(row.guild,row.id,row.revision,row.minutes))continue;
    const messages=[];
    let guild;
    try {
      let config=store.settings(row.guild);
      if(config.noticePaused){store.releaseNotice(row.guild,row.id,row.revision,row.minutes);continue;}
      if(row.due<now-config.noticeGrace*60000||(row.minutes>0&&row.start<=now)) {
        store.finishNotice(row.guild,row.id,row.revision,row.minutes,'missed',[],'Outside delivery grace or reminder time has passed');continue;
      }
      guild=await client.guilds.fetch(row.guild);
      const channel=await sendChannel(guild,row.channel);
      const member=await guild.members.fetch({user:row.actor,force:true}).catch(()=>null);
      if(!member?.permissions.has(P.ManageGuild)||!channel.permissionsFor(member)?.has([P.ViewChannel,P.SendMessages])) throw new UserError('Creator permission or channel access was removed');
      config=store.settings(row.guild);
      if(row.ping==='role') {
        if(!row.ping_role||config.alertRole!==row.ping_role||!await guild.roles.fetch(row.ping_role).catch(()=>null))throw new UserError('Configured alert role changed or was removed');
      }
      const ping=assertPing(config,row.ping,member.permissionsIn(channel),channel.permissionsFor(guild.members.me));
      const parts=row.minutes===0?splitNoticeBody(row.body):[
        `**${row.minutes} minute${row.minutes===1?'':'s'} until this notice**\nScheduled for <t:${Math.floor(row.start/1000)}:F> · <t:${Math.floor(row.start/1000)}:R>\n\nThe full written notice will be posted at the scheduled time.`
      ];
      for(let part=0;part<parts.length;part++) {
        const current=store.notice(row.guild,row.id);
        const paused=store.settings(row.guild).noticePaused;
        if(current?.status!=='active'||current.revision!==row.revision||paused) {
          if(paused&&!messages.length&&current?.status==='active')store.releaseNotice(row.guild,row.id,row.revision,row.minutes);
          else store.finishNotice(row.guild,row.id,row.revision,row.minutes,messages.length?'partial':'cancelled',messages,'Cancelled or paused before all parts were sent');
          break;
        }
        const title=row.minutes===0?row.title:`Reminder · ${row.title}`;
        const message=await channel.send({
          ...(part===0?ping:{content:'',allowedMentions:noMentions}),
          embeds:[embed(store,row.guild,`${title}${parts.length>1?` (${part+1}/${parts.length})`:''}`,parts[part])],
          nonce:noticeNonce(row.id,row.revision,row.minutes,part),enforceNonce:true
        });
        messages.push(message.id);
        store.recordNoticeParts(row.guild,row.id,row.revision,row.minutes,messages);
      }
      if(messages.length===parts.length)store.finishNotice(row.guild,row.id,row.revision,row.minutes,'sent',messages);
    }catch(error){
      const known=error instanceof UserError;
      const reason=known?error.message:String(error.code||error.name||'DeliveryError');
      store.finishNotice(row.guild,row.id,row.revision,row.minutes,messages.length?'partial':known?'blocked':'failed',messages,reason);
      safeLog('Scheduled notice delivery',error);
      if(guild)await log(store,guild,'Scheduled notice could not finish',`Notice \`${row.id}\` · ${row.minutes===0?'main message':`${row.minutes} min reminder`}\n${plain(reason)}\nCheck /notice view before manually scheduling a replacement.`);
    }
  }
}
