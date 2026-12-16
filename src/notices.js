import { AttachmentBuilder,PermissionFlagsBits as P } from 'discord.js';
import { actor,staffChannel,assertPing } from './guards.js';
import { embed,log } from './messages.js';
import { clip,noMentions,plain,UserError } from './util.js';
import { downloadNoticeFile,parseNoticeFile,normalizeNotice,parseOffsets,noticeFingerprint,MAX_NOTICES } from './notice-format.js';

const utc=ms=>new Date(ms).toISOString().slice(0,16).replace('T',' ');
const textFile=(name,text)=>new AttachmentBuilder(Buffer.from(text,'utf8'),{name});

async function validateRows(i,store,rows,fallback) {
  const config=store.settings(i.guildId),checked=[],errors=[],destinations=new Map(),fingerprints=new Set();
  const now=Date.now();
  for(let index=0;index<rows.length;index++) {
    try {
      const row=normalizeNotice(rows[index],fallback,now);
      row.pingRole=row.ping==='role'?config.alertRole:null;
      if(!destinations.has(row.channel)) {
        if(destinations.size>=50)throw new UserError('Use no more than 50 distinct destination channels in one upload.');
        destinations.set(row.channel,await staffChannel(i,row.channel));
      }
      const {channel,member}=destinations.get(row.channel);
      assertPing(config,row.ping,member.permissionsIn(channel),channel.permissionsFor(i.guild.members.me));
      const fingerprint=noticeFingerprint(row);
      if(fingerprints.has(fingerprint))throw new UserError('This row repeats an earlier notice in the same upload.');
      fingerprints.add(fingerprint);checked.push(row);
    }catch(error){
      if(!(error instanceof UserError))throw error;
      errors.push(`Row ${index+1}: ${error.message}`);
      if(errors.length>=10)break;
    }
  }
  if(errors.length)throw new UserError(clip(`Nothing was queued. Fix these rows and upload again:\n${errors.join('\n')}`,1900));
  return checked;
}

function fallbackOptions(i,config) {
  return {
    title:i.options.getString('title')??undefined,body:i.options.getString('body')??undefined,
    channel_id:i.options.getChannel('channel')?.id,
    destination:i.options.getString('destination')||'announcements',
    channels:{announcements:config.announcementChannel,timeline:config.timelineChannel},
    ping:i.options.getString('ping')||'none',
    reminders:i.options.getString('reminders')??config.noticeReminders
  };
}

export async function noticeCommand(i,store) {
  await actor(i,P.ManageGuild);
  const action=i.options.getSubcommand(),config=store.settings(i.guildId);
  if(action==='schedule'||action==='upload') {
    const fallback=fallbackOptions(i,config);
    let rows;
    if(action==='schedule') {
      const utc=i.options.getString('utc');
      if(!utc)throw new UserError('Run /notice schedule with no options to open the calendar and time planner.');
      rows=[{utc}];
    }
    else {
      const file=i.options.getAttachment('file',true);
      if(!/\.(csv|json|txt)$/i.test(file.name))throw new UserError('Upload a CSV, JSON, or TXT file. Excel can save your sheet as CSV UTF-8.');
      rows=parseNoticeFile(await downloadNoticeFile(file),file.name);
    }
    const normalized=await validateRows(i,store,rows,fallback);
    const {batch,ids}=store.queueNotices(i.guildId,i.user.id,normalized);
    await log(store,i.guild,'Written notices queued',`${ids.length} notices · batch \`${batch}\` · by <@${i.user.id}>`);
    return i.editReply(`${ids.length} notice${ids.length===1?'':'s'} saved. Batch: ${batch}${ids.length===1?` · Notice: ${ids[0]}`:''}.\nQueued in this server: ${store.noticeQueueCount(i.guildId)}/${MAX_NOTICES}.\nUse /notice list, /notice view, or /notice cancel-batch. ${config.noticePaused?'Delivery is currently PAUSED.':''}`);
  }
  if(action==='templates') {
    const base=Date.now()+86400000;
    return i.editReply({content:'Use UTC. Admins choose channels with /setup channels first. Use destination:announcements or destination:timeline; channel IDs are optional. Upload full notices or times only with shared title/body. Reminder values are minutes before each notice.',files:[
      textFile('notice-times.csv',`utc\n${utc(base)}\n${utc(base+3600000)}\n`),
      textFile('notice-times.txt',`${utc(base)}\n${utc(base+3600000)}\n`),
      textFile('notice-schedule.csv',`utc,title,body,destination,ping,reminders\n${utc(base)},Kingdom announcement,"Replace this with your whole written notice.",announcements,none,30;5\n${utc(base+3600000)},Ruins,"A different notice can go here.",timeline,none,15;5\n`)
    ],allowedMentions:noMentions});
  }
  if(action==='pause'||action==='resume') {
    store.configure(i.guildId,{noticePaused:action==='pause'});
    await log(store,i.guild,`Notice delivery ${action==='pause'?'paused':'resumed'}`,`By <@${i.user.id}>`);
    return i.editReply(action==='pause'?'Scheduled notice delivery paused for this server. The queue is saved. A message already being sent may still finish.':'Scheduled notice delivery resumed. Times older than the configured late-delivery grace will be marked missed.');
  }
  if(action==='defaults') {
    const patch={},reminders=i.options.getString('reminders'),grace=i.options.getInteger('late_grace');
    if(reminders!==null){const offsets=parseOffsets(reminders);patch.noticeReminders=offsets.length?offsets.join(';'):'none';}
    if(grace!==null)patch.noticeGrace=grace;
    const updated=store.configure(i.guildId,patch);
    return i.editReply(`Defaults: reminder minutes ${updated.noticeReminders}; late-delivery grace ${updated.noticeGrace} minutes. Defaults apply to new notices; existing reminder offsets are preserved.`);
  }
  if(action==='list'||action==='export') {
    const status=i.options.getString('status')||'queued',page=i.options.getInteger('page')||1;
    const limit=action==='export'?(i.options.getInteger('limit')||100):10;
    const {count,rows}=store.noticeList(i.guildId,status,limit,page);
    if(action==='export') {
      const result=rows.map(row=>({utc:utc(row.start),title:row.title,body:row.body,channel_id:row.channel,ping:row.ping,reminders:JSON.parse(row.offsets).length?JSON.parse(row.offsets):'none'}));
      const data=JSON.stringify(result,null,2);
      if(Buffer.byteLength(data)>8_000_000)throw new UserError('That export is too large. Choose a smaller limit, such as 25.');
      return i.editReply({content:`Exported ${rows.length} of ${count} ${status} notices. Page ${page}; IDs and delivery history are intentionally not imported.`,files:[textFile(`notices-${status}-${page}.json`,data)],allowedMentions:noMentions});
    }
    const stats=store.noticeStats(i.guildId);
    const text=rows.map(row=>`**${plain(clip(row.title,80))}** · <t:${Math.floor(row.start/1000)}:F>\n\`${row.id}\` · ${row.state} · <#${row.channel}> · batch \`${row.batch}\``).join('\n\n');
    return i.editReply({embeds:[embed(store,i.guildId,`Notice queue${config.noticePaused?' · PAUSED':''}`,`**${count} ${status} notices · page ${page}/${Math.max(1,Math.ceil(count/limit))}**\n${text||'No notices on this page.'}\n\nMain-message states: ${Object.entries(stats).map(([key,value])=>`${key}: ${value}`).join(' · ')||'empty'}`)],allowedMentions:noMentions});
  }
  if(action==='cancel-batch') {
    const batch=i.options.getString('batch',true);
    if(i.options.getBoolean('confirm')!==true)throw new UserError('Use confirm:true to cancel all notices from that batch.');
    const count=store.cancelNoticeBatch(i.guildId,batch);
    await log(store,i.guild,'Notice batch cancelled',`Batch \`${plain(batch)}\` · ${count} notices · by <@${i.user.id}>`);
    return i.editReply(`Cancelled ${count} notices from this server’s batch ${batch}. Pending reminders are cancelled; a message already being sent may still finish.`);
  }
  const id=i.options.getString('id',true),row=store.notice(i.guildId,id);
  if(!row)throw new UserError('That notice does not exist in this server.');
  if(action==='view') {
    const history=store.noticeHistory(i.guildId,id);
    const current=history.filter(job=>job.revision===row.revision);
    const status=current.map(job=>`${job.minutes===0?'Full notice':`${job.minutes} min before`}: ${job.state}${job.error?` (${job.error})`:''}`).join('\n');
    const messages=history.flatMap(job=>JSON.parse(job.messages).map(message=>`https://discord.com/channels/${i.guildId}/${job.channel}/${message}`)).slice(-8);
    return i.editReply({embeds:[embed(store,i.guildId,plain(row.title),`**UTC:** ${utc(row.start)} · <t:${Math.floor(row.start/1000)}:R>\n**Channel:** <#${row.channel}>\n**Notice:** \`${row.id}\` · revision ${row.revision}\n**Batch:** \`${row.batch}\` · ${row.status}\n**Ping:** ${row.ping}\n\n${status}\n\n**Your message:**\n${clip(row.body,2100)}`)],files:[textFile(`notice-${row.id}.txt`,row.body)],content:messages.length?messages.join('\n'):undefined,allowedMentions:noMentions});
  }
  if(action==='cancel') {
    if(!store.cancelNotice(i.guildId,id))throw new UserError('This notice is already cancelled or its main send has finished.');
    await log(store,i.guild,'Notice cancelled',`Notice \`${id}\` · by <@${i.user.id}>`);
    return i.editReply('Notice and pending reminders cancelled. Messages already sent remain in Discord; an in-flight send may still finish.');
  }
  if(action==='edit') {
    const fallback={title:row.title,body:row.body,utc:utc(row.start),channel_id:row.channel,ping:row.ping,reminders:JSON.parse(row.offsets).length?JSON.parse(row.offsets):'none'};
    const changed={};
    fallback.channels={announcements:config.announcementChannel,timeline:config.timelineChannel};
    for(const key of ['title','body','utc','ping','reminders','destination']){const value=i.options.getString(key);if(value!==null)changed[key]=value;}
    const channel=i.options.getChannel('channel');if(channel)changed.channel_id=channel.id;
    if(!Object.keys(changed).length)throw new UserError('Provide at least one field to change.');
    const [updated]=await validateRows(i,store,[changed],fallback);
    const revision=store.editNotice(i.guildId,id,row.revision,i.user.id,updated);
    await log(store,i.guild,'Notice updated',`Notice \`${id}\` · revision ${revision} · by <@${i.user.id}>`);
    return i.editReply(`Notice updated to revision ${revision}. Old pending jobs are cancelled; future reminders use the updated schedule.`);
  }
  throw new UserError('Unknown notice action.');
}
