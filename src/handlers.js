import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { actor,botPermissions,targetMember,safeRole,sendChannel,staffChannel,assertPing } from './guards.js';
import { commandPermission } from './catalog.js';
import { defaults } from './db.js';
import { embed,log,inviteUrl } from './messages.js';
import { ticketAction,selfroleCommand,roleButton,operationLocks } from './panels.js';
import { noticeCommand } from './notices.js';
import { governorCommand,kvkCommand,privateSetupChannel } from './kvk.js';
import { scheduleEvent } from './event-service.js';
import { welcomePresets,welcomeColor,welcomeImageURL,saveWelcomeBanner,removeWelcomeBanner,welcomePayload } from './welcome.js';
import { calculateDKP,clip,noMentions,parseDuration,parseUTC,plain,safeLog,UserError,withLock } from './util.js';
import { voteCommand,pollButton } from './polls.js';

async function setup(i,store) {
  const action=i.options.getSubcommand();
  const config=store.settings(i.guildId);
  let patch={};
  let uploadedBanner=null;
  if(action==='brand') {
    const name=i.options.getString('name',true).trim();
    if(!name||name.length>32)throw new UserError('Choose a server name of 1–32 characters.');
    return withLock(operationLocks,`brand:${i.guildId}`,async()=>{
      const me=await i.guild.members.fetchMe({force:true});
      if(!me.permissions.has(P.ChangeNickname))throw new UserError('Give the bot Change Nickname permission in this server, then run /setup brand again.');
      try{await me.setNickname(name,`Server branding requested by ${i.user.id}`);}
      catch(error){
        if(error.code===50013)throw new UserError('Discord denied the nickname change. Check the bot’s Change Nickname permission.');
        throw error;
      }
      store.configure(i.guildId,{brand:name});
      await log(store,i.guild,'Server bot name updated',`Name: ${plain(name)} · by <@${i.user.id}>`);
      return i.editReply({content:`Bot nickname and embed name set to “${plain(name)}” for this server.`,allowedMentions:noMentions});
    });
  }
  if(action==='channels') {
    const keys={announcements:'announcementChannel',timeline:'timelineChannel',welcome:'welcomeChannel',staff_logs:'logChannel',ticket_panel:'ticketPanelChannel',self_roles:'selfRolePanelChannel',bot_setup:'botSetupChannel'};
    for(const [option,key] of Object.entries(keys)) {
      const chosen=i.options.getChannel(option);
      if(chosen){const checked=option==='bot_setup'?await privateSetupChannel(i,chosen.id):(await staffChannel(i,chosen.id)).channel;patch[key]=checked.id;}
    }
    if(!Object.keys(patch).length)throw new UserError('Choose at least one channel. Discord will show channels from this server.');
  }
  if(action==='logs') {
    const {channel}=await staffChannel(i,i.options.getChannel('channel',true).id);
    patch.logChannel=channel.id;
  }
  if(action==='welcome') {
    const enabled=i.options.getBoolean('enabled');
    const channelId=i.options.getChannel('channel')?.id||config.welcomeChannel;
    if(enabled===true&&!channelId) throw new UserError('Choose a welcome channel before enabling automatic welcomes. You can still set a style and use /welcome preview first.');
    if(enabled!==false&&channelId){await staffChannel(i,channelId);patch.welcomeChannel=channelId;}
    if(enabled===false){patch.welcomeChannel=null;patch.autoRole=null;}
    const preset=i.options.getString('preset');
    if(preset){if(!welcomePresets[preset])throw new UserError('Choose the community or kingdom preset.');Object.assign(patch,welcomePresets[preset]);}
    const role=i.options.getRole('role');
    if(role&&enabled!==false) { await safeRole(i.guild,role.id,config); patch.autoRole=role.id; }
    const text=i.options.getString('text');
    if(text!==null) patch.welcomeText=text;
    const title=i.options.getString('title');
    if(title!==null)patch.welcomeTitle=title;
    const footer=i.options.getString('footer');if(footer!==null)patch.welcomeFooter=footer;
    const color=i.options.getString('color');if(color!==null)patch.welcomeColor=welcomeColor(color.trim());
    for(const [option,key] of [['show_links','welcomeShowLinks'],['ping_member','welcomeMention']]){const value=i.options.getBoolean(option);if(value!==null)patch[key]=value;}
    const banner=i.options.getAttachment?.('banner')??null,url=i.options.getString('banner_url'),clear=i.options.getBoolean('clear_banner')===true;
    if(Number(Boolean(banner))+Number(Boolean(url))+Number(clear)>1)throw new UserError('Choose one banner action: upload a banner, set banner_url, or clear_banner:true.');
    if(url){patch.welcomeBannerURL=welcomeImageURL(url);patch.welcomeBannerFile=null;}
    if(clear){patch.welcomeBannerURL=null;patch.welcomeBannerFile=null;}
    if(banner){uploadedBanner=await saveWelcomeBanner(i.guildId,banner);patch.welcomeBannerFile=uploadedBanner;patch.welcomeBannerURL=null;}
  }
  if(action==='welcome-links') {
    const links=i.options.getBoolean('clear')===true?{}:{...config.welcomeLinks};
    for(const name of ['rules','introductions','chat']) {
      const chosen=i.options.getChannel(name);if(!chosen)continue;
      const channel=await i.guild.channels.fetch(chosen.id).catch(()=>null);
      const member=await actor(i,P.ManageGuild);
      const me=await i.guild.members.fetchMe();
      if(!channel||channel.guildId!==i.guildId||![ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(channel.type)||!channel.permissionsFor(member)?.has(P.ViewChannel)||!channel.permissionsFor(me)?.has(P.ViewChannel))throw new UserError('Choose a text channel in this server that you and the bot can view.');
      links[name]=channel.id;
    }
    patch.welcomeLinks=links;
  }
  if(action==='tickets') {
    const category=i.options.getChannel('category',true);
    const support=i.options.getRole('support',true);
    if(category.guildId!==i.guildId||category.type!==ChannelType.GuildCategory||support.id===i.guildId||support.managed) throw new UserError('Choose a dedicated ticket category and a normal support team role.');
    if(config.autoRole===support.id||store.roles(i.guildId).some(r=>r.role===support.id)) throw new UserError('Choose a private support team role that is not an auto-role or a self-role.');
    await botPermissions(i.guild,[P.ManageChannels,P.ManageRoles,P.ViewChannel],category);
    patch={ticketCategory:category.id,supportRole:support.id};
    const panel=i.options.getChannel('panel');
    if(panel){await staffChannel(i,panel.id);patch.ticketPanelChannel=panel.id;}
    for(const [option,key] of [['title','ticketPanelTitle'],['text','ticketPanelText']]) {
      const value=i.options.getString(option);if(value!==null)patch[key]=value;
    }
  }
  if(action==='alerts') {
    const chosen=i.options.getChannel('channel');
    if(chosen) {
      const {channel}=await staffChannel(i,chosen.id);
      patch.announcementChannel=channel.id;
      if(!config.timelineChannel)patch.timelineChannel=channel.id;
    }
    const role=i.options.getRole('role');
    if(role&&(role.id===i.guildId||role.managed)) throw new UserError('Choose a normal alert subscribers role.');
    if(role) patch.alertRole=role.id;
    const everyone=i.options.getBoolean('everyone');
    if(everyone!==null) patch.allowEveryone=everyone;
  }
  if(action==='automod') {
    const spam=i.options.getBoolean('spam'), invites=i.options.getBoolean('invites');
    if(spam!==null) patch.antiSpam=spam;
    if(invites!==null) patch.antiInvites=invites;
    for(const [option,key] of [['limit','spamLimit'],['window','spamWindow']]) {
      const value=i.options.getInteger(option);
      if(value!==null) patch[key]=value;
    }
  }
  if(action==='reset') {
    const groups={welcome:['welcomeChannel','welcomeTitle','welcomeText','autoRole','welcomePreset','welcomeFooter','welcomeColor','welcomeBannerFile','welcomeBannerURL','welcomeLinks','welcomeShowLinks','welcomeMention'],logs:['logChannel'],tickets:['ticketCategory','supportRole','ticketPanelChannel','ticketPanelTitle','ticketPanelText'],alerts:['alertChannel','alertRole','allowEveryone'],announcements:['announcementChannel'],timeline:['timelineChannel'],bot_setup:['botSetupChannel'],automod:['antiSpam','antiInvites','spamLimit','spamWindow']};
    patch=Object.fromEntries(groups[i.options.getString('feature',true)].map(key=>[key,defaults[key]]));
  }
  try{store.configure(i.guildId,patch);}
  catch(error){if(uploadedBanner)await removeWelcomeBanner(i.guildId,uploadedBanner).catch(()=>{});throw error;}
  if(Object.hasOwn(patch,'welcomeBannerFile')&&config.welcomeBannerFile&&config.welcomeBannerFile!==patch.welcomeBannerFile)await removeWelcomeBanner(i.guildId,config.welcomeBannerFile).catch(error=>safeLog('Previous welcome banner cleanup',error));
  await log(store,i.guild,'Server settings updated',`Feature: ${action} · by <@${i.user.id}>`);
  if(action==='welcome'||action==='welcome-links')return i.editReply('Welcome settings saved. Use /welcome preview for a private preview of the full embed.');
  return i.editReply('Settings saved for this server. Use /settings to review them.');
}

function settingsText(config) {
  const chan=id=>id?`<#${id}>`:'Off';
  const role=id=>id?`<@&${id}>`:'None';
  return `**Brand:** ${plain(config.brand||'Guildwarden')}\n**Welcome:** ${chan(config.welcomeChannel)}\n**Auto-role:** ${role(config.autoRole)}\n**Staff logs:** ${chan(config.logChannel)}\n**Tickets:** ${chan(config.ticketCategory)} · support ${role(config.supportRole)}\n**Announcements:** ${chan(config.announcementChannel)}\n**KvK timeline:** ${chan(config.timelineChannel)}\n**Private bot setup:** ${chan(config.botSetupChannel)}\n**Ticket panel:** ${chan(config.ticketPanelChannel)}\n**Self-role panel:** ${chan(config.selfRolePanelChannel)}\n**Alert role:** ${role(config.alertRole)}\n**Everyone alerts:** ${config.allowEveryone?'Enabled':'Disabled'}\n**Spam protection:** ${config.antiSpam?'Enabled':'Disabled'} (${config.spamLimit} messages / ${config.spamWindow}s)\n**Discord invite filter:** ${config.antiInvites?'Enabled':'Disabled'}`;
}

async function record(i,store,target,action,reason) {
  const number=store.addCase(i.guildId,target,i.user.id,action,reason);
  await log(store,i.guild,`Case #${number} · ${action}`,`**Member:** <@${target}> (${target})\n**Staff:** <@${i.user.id}>\n**Reason:** ${plain(reason)}`);
  return number;
}

async function moderation(i,store) {
  const name=i.commandName;
  if(['warnings','cases'].includes(name)) {
    const user=i.options.getUser('user');
    const rows=store.cases(i.guildId,user?.id,name==='warnings');
    const text=rows.map(r=>`**#${r.number} · ${r.action}${r.revoked?' (revoked)':''}** · <@${r.target}>\n${plain(clip(r.reason,90))} · <t:${Math.floor(r.created/1000)}:d>`).join('\n\n');
    return i.editReply({embeds:[embed(store,i.guildId,`Latest ${name}`,clip(text||'No matching cases in this server.',3900))],allowedMentions:noMentions});
  }
  const reason=i.options.getString('reason',true);
  if(name==='removewarn') {
    const number=i.options.getInteger('case',true);
    if(!store.revokeWarning(i.guildId,number,i.user.id)) throw new UserError('That active warning does not exist in this server.');
    await record(i,store,i.user.id,'warning-revoked',`Warning #${number}: ${reason}`);
    return i.editReply(`Warning #${number} revoked. Its original record remains in the case history.`);
  }
  if(name==='unban') {
    await botPermissions(i.guild,P.BanMembers);
    const id=i.options.getString('user_id',true);
    if(!/^\d{17,20}$/.test(id)) throw new UserError('Use a valid Discord user ID.');
    const ban=await i.guild.bans.fetch(id).catch(()=>null);
    if(!ban) throw new UserError('That user is not banned in this server.');
    await i.guild.members.unban(id,clip(`${i.user.id}: ${reason}`,512));
    const n=await record(i,store,id,name,reason);
    return i.editReply(`User unbanned. Case #${n}.`);
  }
  const user=i.options.getUser('user',true);
  const permission=name==='kick'?P.KickMembers:name==='ban'?P.BanMembers:P.ModerateMembers;
  const action=['timeout','untimeout'].includes(name)?'timeout':name;
  const target=await targetMember(i,user,permission,action);
  const audit=clip(`${i.user.id}: ${reason}`,512);
  if(name==='kick') await target.kick(audit);
  if(name==='ban') await target.ban({deleteMessageSeconds:0,reason:audit});
  if(name==='timeout') await target.timeout(parseDuration(i.options.getString('duration',true)),audit);
  if(name==='untimeout') await target.timeout(null,audit);
  const n=await record(i,store,target.id,name,reason);
  return i.editReply(`${name==='warn'?'Warning recorded':`Action completed: ${name}`}. Case #${n}.`);
}

async function channelModeration(i,store) {
  const channel=i.channel;
  if(channel?.type!==ChannelType.GuildText) throw new UserError('Use this command in a normal server text channel.');
  const member=await i.guild.members.fetch({user:i.user.id,force:true});
  const permission=i.commandName==='clear'?P.ManageMessages:P.ManageChannels;
  if(!channel.permissionsFor(member)?.has([P.ViewChannel,permission])) throw new UserError('You are missing the required permission in this channel.');
  await botPermissions(i.guild,[P.ViewChannel,permission,...(i.commandName==='clear'?[P.ReadMessageHistory]:[])],channel);
  if(i.commandName==='clear') {
    const deleted=await channel.bulkDelete(i.options.getInteger('amount',true),true);
    await log(store,i.guild,'Messages cleared',`${deleted.size} messages in <#${channel.id}> · by <@${i.user.id}>`);
    return i.editReply(`Deleted ${deleted.size} messages. Messages older than 14 days are skipped.`);
  }
  if(i.commandName==='slowmode') {
    const seconds=i.options.getInteger('seconds',true);
    await channel.setRateLimitPerUser(seconds,`Changed by ${i.user.id}`);
    await log(store,i.guild,'Slowmode updated',`<#${channel.id}> · ${seconds} seconds · by <@${i.user.id}>`);
    return i.editReply(`Slowmode set to ${seconds} seconds.`);
  }
  await botPermissions(i.guild,P.ManageRoles,channel);
  return withLock(operationLocks,`lock:${i.guildId}:${channel.id}`,async()=>{
    const reason=i.options.getString('reason',true);
    const saved=store.lock(i.guildId,channel.id);
    if(i.commandName==='lock') {
      if(saved) throw new UserError('This channel is already locked by this bot.');
      const overwrite=channel.permissionOverwrites.cache.get(i.guildId);
      const previous=Object.fromEntries(['SendMessages','SendMessagesInThreads','CreatePublicThreads','CreatePrivateThreads'].map(key=>[key,overwrite?.allow.has(P[key])?true:overwrite?.deny.has(P[key])?false:null]));
      store.saveLock(i.guildId,channel.id,previous);
      try { await channel.permissionOverwrites.edit(i.guildId,{SendMessages:false,SendMessagesInThreads:false,CreatePublicThreads:false,CreatePrivateThreads:false},{reason}); }
      catch(error) { store.removeLock(i.guildId,channel.id); throw error; }
      await log(store,i.guild,'Channel locked',`<#${channel.id}> · by <@${i.user.id}> · ${plain(reason)}`);
      return i.editReply('Locked @everyone sends and thread creation. Explicit role/member allows and staff permissions can still grant access. Use /unlock to restore the saved values.');
    }
    if(!saved) throw new UserError('This bot has no saved lock for this channel.');
    await channel.permissionOverwrites.edit(i.guildId,saved,{reason});
    store.removeLock(i.guildId,channel.id);
    await log(store,i.guild,'Channel unlocked',`<#${channel.id}> · by <@${i.user.id}> · ${plain(reason)}`);
    return i.editReply('Restored the @everyone values saved before /lock.');
  });
}

async function announcement(i,store) {
  const config=store.settings(i.guildId);
  const id=i.options.getChannel('channel')?.id||config.announcementChannel;
  if(!id) throw new UserError('Choose a channel or configure /setup channels announcements.');
  const {channel,member}=await staffChannel(i,id);
  const everyone=i.options.getBoolean('everyone'),legacy=i.options.getString('ping')||'none';
  if(everyone!==null&&legacy!=='none'&&!(everyone===true&&legacy==='everyone'))throw new UserError('Choose either everyone:true/false or the ping option, so the announcement has one clear mention choice.');
  const choice=everyone===null?legacy:everyone?'everyone':'none';
  const ping=assertPing(config,choice,member.permissionsIn(channel),channel.permissionsFor(i.guild.members.me));
  const message=await channel.send({...ping,embeds:[embed(store,i.guildId,i.options.getString('title',true),i.options.getString('body',true))]});
  await log(store,i.guild,'Announcement posted',`[View announcement](${message.url}) · by <@${i.user.id}>`);
  return i.editReply(`Announcement posted: ${message.url}`);
}

async function events(i,store) {
  const action=i.options.getSubcommand();
  if(action==='list') {
    const member=await i.guild.members.fetch({user:i.user.id,force:true});
    const rows=store.events(i.guildId).filter(r=>i.guild.channels.cache.get(r.channel)?.permissionsFor(member)?.has(P.ViewChannel));
    return i.editReply({embeds:[embed(store,i.guildId,'Upcoming kingdom events',rows.map(r=>`**${plain(r.title)}** · <t:${Math.floor(r.start/1000)}:F>\nID: \`${r.id}\` · <#${r.channel}>`).join('\n\n')||'No upcoming events you can view.')],allowedMentions:noMentions});
  }
  await actor(i,P.ManageGuild);
  if(action==='create') {
    const title=i.options.getString('title'),utc=i.options.getString('utc');
    if(!title?.trim()||!utc)throw new UserError('Run /event create with no options for the guided planner, or provide both title and utc.');
    const channel=i.options.getChannel('channel')?.id||store.settings(i.guildId).timelineChannel;
    if(!channel)throw new UserError('Choose a channel or configure /setup channels timeline.');
    const row=await scheduleEvent(i,store,{title,details:i.options.getString('details')||'',start:parseUTC(utc),channel,ping:i.options.getString('ping')||'none'});
    return i.editReply(`Event ${row.id} saved. Your headline and body will be sent to <#${row.channel}> at <t:${Math.floor(row.start/1000)}:F>. Use /event status to check delivery.`);
  }
  const id=i.options.getString('id',true);
  const row=store.event(i.guildId,id);
  if(!row) throw new UserError('That event does not exist in this server.');
  if(action==='roster') {
    const rows=store.roster(i.guildId,id);
    const text=rows.map(r=>`${r.choice==='going'?'Going':'Declined'} · <@${r.user}>`).join('\n');
    return i.editReply({embeds:[embed(store,i.guildId,`RSVPs · ${plain(row.title)}`,clip(text||'No responses yet.',3900))],allowedMentions:noMentions});
  }
  if(action==='status') {
    const rows=store.reminderStatus(i.guildId,id);
    const state=row.delivery==='scheduled'&&row.status==='active'?(rows.find(r=>r.minutes===0)?.state||'unavailable'):row.status;
    return i.editReply(`Event ${id}: ${state}\n${rows.map(r=>`${r.minutes===0?(row.delivery==='scheduled'?'Scheduled message':'Start'):r.minutes+' min before'}: ${r.state}`).join('\n')}`);
  }
  if(!store.cancelEvent(i.guildId,id)) throw new UserError('That event is already cancelled.');
  const channel=await i.guild.channels.fetch(row.channel).catch(()=>null);
  const message=channel&&row.message?await channel.messages.fetch(row.message).catch(()=>null):null;
  if(message) await message.edit({embeds:[embed(store,i.guildId,`Cancelled · ${plain(row.title)}`,`Event \`${id}\` was cancelled by staff.`)],components:[],allowedMentions:noMentions}).catch(()=>{});
  await log(store,i.guild,'RoK event cancelled',`${plain(row.title)} · event \`${id}\` · by <@${i.user.id}>`);
  return i.editReply('Event cancelled. Pending reminders are cancelled; a reminder already being sent may still arrive.');
}

export async function handleCommand(i,store) {
  const permission=commandPermission.get(i.commandName);
  if(permission) await actor(i,permission);
  if(i.commandName==='notice') return noticeCommand(i,store);
  if(i.commandName==='kvk')return kvkCommand(i,store);
  if(i.commandName==='id')return governorCommand(i,store);
  if(i.commandName==='setup') return withLock(operationLocks,`setup:${i.guildId}`,()=>setup(i,store));
  if(i.commandName==='welcome') {
    const member=await i.guild.members.fetch({user:i.user.id,force:true});
    return i.editReply(welcomePayload(store,member,{preview:true}));
  }
  if(i.commandName==='settings') return i.editReply({embeds:[embed(store,i.guildId,'This server’s settings',settingsText(store.settings(i.guildId)))],allowedMentions:noMentions});
  if(['warn','warnings','removewarn','cases','kick','ban','unban','timeout','untimeout'].includes(i.commandName)) return moderation(i,store);
  if(['clear','slowmode','lock','unlock'].includes(i.commandName)) return channelModeration(i,store);
  if(i.commandName==='announce') return announcement(i,store);
  if(i.commandName==='ticket') return ticketAction(i,store,i.options.getSubcommand());
  if(i.commandName==='selfrole') return selfroleCommand(i,store);
  if(i.commandName==='event') return events(i,store);
  if(i.commandName==='vote') return voteCommand(i,store);
  if(i.commandName==='dkp') {
    const [a,b,c,d]=['t5_deaths','t4_deaths','t5_kills','t4_kills'].map(key=>i.options.getInteger(key,true));
    return i.editReply(`**DKP: ${calculateDKP(a,b,c,d).toLocaleString('en-US')}**\n2777 formula: T5 deaths × 7 + T4 deaths × 5 + T5 kills × 5 + T4 kills × 3.\nManual calculator; enter your own verified troop counts.`);
  }
  if(i.commandName==='ping') return i.editReply(`Online · gateway ${Math.round(i.client.ws.ping)} ms · process uptime ${Math.floor(process.uptime()/60)} minutes.`);
  if(i.commandName==='invite') return i.editReply(`Install this separate bot in another server:\n${inviteUrl(i.client.user.id)}\nA server manager completes the invite, then runs /setup there.`);
  if(i.commandName==='help') return i.editReply({embeds:[embed(store,i.guildId,'Guildwarden commands',
    '**Moderation**\n/warn · /warnings · /removewarn · /cases · /kick · /ban · /unban · /timeout · /untimeout · /clear · /slowmode · /lock · /unlock\n\n**Community**\n/ticket · /selfrole · /announce (optional everyone:True) · /welcome preview\n\n**Scheduled notices**\n/notice schedule · /notice upload · /notice list · /notice view · /notice edit · /notice cancel · /notice templates\n\n**KvK stats**\n/id governor_id:<your ID> in the linked stats channel\nStaff: /kvk upload (private Excel + channel picker) · /kvk list · /kvk info · /kvk history · /kvk rename · /kvk move · /kvk archive · /kvk remove\n\n**Rise of Kingdoms**\n/event create · /event list · /event cancel · /event roster · /event status · /dkp\n/vote create · /vote results · /vote close\n\n**Setup**\n/setup · /settings · /invite · /ping\n\nStaff commands require the corresponding Discord permissions. Each server’s settings and records are independent.')],allowedMentions:noMentions});
  throw new UserError('Unknown command. Run /help.');
}

export async function handleButton(i,store) {
  const [kind,id,choice]=i.customId.split(':');
  if(kind==='ticket'&&['open','close','transcript'].includes(id)) return ticketAction(i,store,id);
  if(kind==='poll'&&/^\d+$/.test(choice||'')) return pollButton(i,store,id,choice);
  if(kind==='role'&&/^\d{17,20}$/.test(id||'')) return roleButton(i,store,id);
  if(kind==='event'&&['going','declined','clear'].includes(choice)) {
    const row=store.event(i.guildId,id);
    if(!row) throw new UserError('This event is unavailable in this server.');
    const member=await i.guild.members.fetch({user:i.user.id,force:true});
    const channel=await i.guild.channels.fetch(row.channel).catch(()=>null);
    if(!channel?.permissionsFor(member)?.has(P.ViewChannel)) throw new UserError('You do not have access to this event channel.');
    if(!store.rsvp(i.guildId,id,i.user.id,choice)) throw new UserError('This event is cancelled or has already started.');
    return i.editReply(choice==='clear'?'Your RSVP was cleared.':`RSVP saved: ${choice==='going'?'Going':'Can’t make it'}.`);
  }
  throw new UserError('That button is no longer supported.');
}
