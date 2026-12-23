import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits as P, AttachmentBuilder } from 'discord.js';
import { actor,botPermissions,safeRole,staffChannel } from './guards.js';
import { embed,log } from './messages.js';
import { clip,noMentions,UserError,withLock } from './util.js';

export const operationLocks=new Set();
const view=[P.ViewChannel,P.SendMessages,P.ReadMessageHistory,P.AttachFiles,P.EmbedLinks];
export const ticketButtons=()=>[new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('ticket:close').setLabel('Close ticket').setStyle(ButtonStyle.Danger),
  new ButtonBuilder().setCustomId('ticket:transcript').setLabel('Download transcript').setStyle(ButtonStyle.Secondary)
)];

async function accessTicket(i,store,staffOnly=false) {
  const ticket=store.ticket(i.guildId,i.channelId);
  if (!ticket || ticket.status==='deleted') throw new UserError('This is not an active ticket channel for this bot.');
  const member=await i.guild.members.fetch({user:i.user.id,force:true});
  const staff=member.permissions.has(P.ManageChannels)||member.roles.cache.has(ticket.support);
  if (!(staff||(!staffOnly&&ticket.opener===i.user.id))) throw new UserError('Only the ticket opener or its support team can do that.');
  if(!i.channel.permissionsFor(member)?.has([P.ViewChannel,P.ReadMessageHistory])) throw new UserError('You do not have access to this ticket.');
  return ticket;
}

async function openTicket(i,store) {
  return withLock(operationLocks,`open:${i.guildId}:${i.user.id}`,async()=>{
    const existing=store.openTicket(i.guildId,i.user.id);
    if(existing) {
      const old=await i.guild.channels.fetch(existing.channel).catch(()=>null);
      if(old) return i.editReply(`You already have an open ticket: <#${old.id}>.`);
      store.ticketStatus(i.guildId,existing.channel,'deleted');
    }
    const config=store.settings(i.guildId);
    if(!config.ticketCategory||!config.supportRole) throw new UserError('An administrator needs to run /setup tickets first.');
    const [category,support]=await Promise.all([
      i.guild.channels.fetch(config.ticketCategory).catch(()=>null),i.guild.roles.fetch(config.supportRole).catch(()=>null)
    ]);
    if(category?.type!==ChannelType.GuildCategory||!support||support.id===i.guildId) throw new UserError('The ticket category or support role is missing. Ask an administrator to update /setup tickets.');
    const me=await botPermissions(i.guild,[P.ManageChannels,P.ManageRoles,P.ViewChannel],category);
    // Explicit overwrites keep unrelated category roles out of the new ticket.
    const channel=await i.guild.channels.create({
      name:`ticket-${i.user.id.slice(-8)}`,type:ChannelType.GuildText,parent:category.id,
      topic:`Private support ticket · opener ${i.user.id}`,
      permissionOverwrites:[
        {id:i.guildId,deny:[P.ViewChannel]},
        {id:me.id,allow:[...view,P.ManageChannels,P.ManageRoles,P.ManageMessages]},
        {id:i.user.id,allow:view},
        {id:support.id,allow:view}
      ],reason:`Ticket requested by ${i.user.id}`
    });
    try { store.addTicket(i.guildId,channel.id,i.user.id,support.id); }
    catch(error) { await channel.delete('Ticket persistence failed').catch(()=>{}); throw error; }
    try {
      await channel.send({embeds:[embed(store,i.guildId,'Support ticket',`Opened by <@${i.user.id}>. Describe what you need help with.\n\nOnly you, the configured support role, the bot, and server administrators can access this channel.`)],components:ticketButtons(),allowedMentions:noMentions});
    } catch(error) {
      await channel.delete('Ticket greeting failed').catch(()=>{});
      store.ticketStatus(i.guildId,channel.id,'deleted');
      throw error;
    }
    await log(store,i.guild,'Ticket opened',`<#${channel.id}> · opener <@${i.user.id}>`);
    return i.editReply(`Your private ticket is ready: <#${channel.id}>.`);
  });
}

async function transcript(i,store) {
  await accessTicket(i,store);
  await botPermissions(i.guild,[P.ViewChannel,P.ReadMessageHistory],i.channel);
  const messages=[];
  let before;
  while(messages.length<500) {
    const batch=await i.channel.messages.fetch({limit:Math.min(100,500-messages.length),...(before?{before}:{})});
    if(!batch.size) break;
    messages.push(...batch.values());
    before=batch.last().id;
    if(batch.size<100) break;
  }
  messages.sort((a,b)=>a.createdTimestamp-b.createdTimestamp);
  const lines=messages.map(message=>{
    const attachments=[...message.attachments.values()].map(a=>`[Attachment: ${a.name}] ${a.url}`).join('\n');
    const embeds=message.embeds.map(e=>[e.title,e.description].filter(Boolean).join('\n')).filter(Boolean).join('\n');
    return `[${new Date(message.createdTimestamp).toISOString()}] ${message.author?.tag||'Unknown user'} (${message.author?.id||'unknown'})\n${message.content||''}${embeds?'\n'+embeds:''}${attachments?'\n'+attachments:''}`;
  });
  const header=`Ticket ${i.channelId} · server ${i.guildId}\nExported ${messages.length} messages (most recent 500 maximum). Deleted messages are unavailable. Attachment URLs may expire.\n\n`;
  const data=Buffer.from(header+lines.join('\n\n'),'utf8');
  if(data.length>8_000_000) throw new UserError('This transcript exceeds the 8 MB export limit. Ask staff to export a smaller history manually.');
  return i.editReply({content:'Private ticket transcript. Download it before deleting the channel.',files:[new AttachmentBuilder(data,{name:`ticket-${i.channelId}.txt`})],allowedMentions:noMentions});
}

export async function ticketAction(i,store,action) {
  if(action==='open') return openTicket(i,store);
  if(action==='panel') {
    await actor(i,P.ManageGuild);
    const config=store.settings(i.guildId);
    if(!config.ticketCategory||!config.supportRole) throw new UserError('Run /setup tickets first.');
    const chosen=i.options.getChannel('channel');
    const {channel}=await staffChannel(i,chosen?.id||config.ticketPanelChannel||i.channelId);
    const panelMessage=await channel.send({embeds:[embed(store,i.guildId,config.ticketPanelTitle,config.ticketPanelText)],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:open').setLabel('Open a ticket').setStyle(ButtonStyle.Primary))],allowedMentions:noMentions});
    store.recordPanel(i.guildId,{kind:'ticket',channel:channel.id,message:panelMessage.id,title:config.ticketPanelTitle,description:config.ticketPanelText||''});
    if(chosen)store.configure(i.guildId,{ticketPanelChannel:channel.id});
    return i.editReply('Ticket panel posted.');
  }
  if(action==='transcript') return transcript(i,store);
  return withLock(operationLocks,`ticket:${i.guildId}:${i.channelId}`,async()=>{
    const ticket=await accessTicket(i,store,action==='delete'||action==='reopen');
    await botPermissions(i.guild,[P.ManageChannels,P.ManageRoles],i.channel);
    if(action==='close') {
      if(ticket.status!=='open') throw new UserError('This ticket is already closed.');
      await i.channel.permissionOverwrites.edit(ticket.opener,{SendMessages:false,AddReactions:false});
      store.ticketStatus(i.guildId,i.channelId,'closed');
      await log(store,i.guild,'Ticket closed',`<#${i.channelId}> · by <@${i.user.id}>`);
      return i.editReply('Ticket closed. The opener can still read it. Staff can use /ticket reopen, /ticket transcript, or /ticket delete.');
    }
    if(action==='reopen') {
      if(ticket.status!=='closed') throw new UserError('Only a closed ticket can be reopened.');
      if(store.openTicket(i.guildId,ticket.opener)) throw new UserError('This member already has another open ticket.');
      await i.channel.permissionOverwrites.edit(ticket.opener,{SendMessages:true,AddReactions:null});
      store.ticketStatus(i.guildId,i.channelId,'open');
      await log(store,i.guild,'Ticket reopened',`<#${i.channelId}> · by <@${i.user.id}>`);
      return i.editReply('Ticket reopened.');
    }
    if(action==='delete') {
      if(ticket.status!=='closed') throw new UserError('Close the ticket first.');
      if(i.options.getBoolean('confirm')!==true) throw new UserError('Download /ticket transcript first if needed, then use /ticket delete confirm:true to permanently delete this channel.');
      await i.editReply('Deleting this closed ticket.');
      await i.channel.delete(`Closed ticket deleted by ${i.user.id}`);
      store.ticketStatus(i.guildId,i.channelId,'deleted');
      await log(store,i.guild,'Ticket deleted',`Channel ID ${i.channelId} · opener <@${ticket.opener}> · by <@${i.user.id}>`);
      return;
    }
    throw new UserError('Unknown ticket action.');
  });
}

export async function selfroleCommand(i,store) {
  await actor(i,P.ManageGuild);
  const action=i.options.getSubcommand();
  if(action==='add') {
    const role=i.options.getRole('role',true);
    await safeRole(i.guild,role.id,store.settings(i.guildId));
    if(store.roles(i.guildId).length>=25&&!store.roles(i.guildId).some(r=>r.role===role.id)) throw new UserError('This server already has the maximum 25 self-roles.');
    store.setRole(i.guildId,role.id,i.options.getString('label',true));
    return i.editReply('Role added. Post a new /selfrole panel to show the updated buttons.');
  }
  if(action==='remove') {
    store.removeRole(i.guildId,i.options.getRole('role',true).id);
    return i.editReply('Role removed from the allowed list. Old buttons for it stop working immediately.');
  }
  const roles=store.roles(i.guildId);
  if(action==='list') return i.editReply({content:roles.map(r=>`<@&${r.role}> — ${r.label}`).join('\n')||'No self-roles configured.',allowedMentions:noMentions});
  if(!roles.length) throw new UserError('Add a safe role with /selfrole add first.');
  for(const row of roles) await safeRole(i.guild,row.role,store.settings(i.guildId));
  const rows=[];
  for(let n=0;n<roles.length;n+=5) rows.push(new ActionRowBuilder().addComponents(roles.slice(n,n+5).map(r=>new ButtonBuilder().setCustomId(`role:${r.role}`).setLabel(clip(r.label,60)).setStyle(ButtonStyle.Secondary))));
  const chosen=i.options.getChannel('channel');
  const {channel}=await staffChannel(i,chosen?.id||store.settings(i.guildId).selfRolePanelChannel||i.channelId);
  const panelMessage=await channel.send({embeds:[embed(store,i.guildId,'Choose your roles','Press a button to add or remove a role. You can change your choices any time.')],components:rows,allowedMentions:noMentions});
  store.recordPanel(i.guildId,{kind:'selfrole',channel:channel.id,message:panelMessage.id,title:'Choose your roles',
    description:'Press a button to add or remove a role. You can change your choices any time.',
    choices:roles.map(r=>({roleId:r.role,label:clip(r.label,60),style:2}))});
  if(chosen)store.configure(i.guildId,{selfRolePanelChannel:channel.id});
  return i.editReply('Self-role panel posted.');
}

export async function roleButton(i,store,roleId) {
  const row=store.roleRow(i.guildId,roleId);
  const group=row?.choice_group||null;
  // Lock per choice group so two fast clicks in one single-choice panel cannot race.
  return withLock(operationLocks,`role:${i.guildId}:${i.user.id}:${group||roleId}`,async()=>{
    const current=store.roleRow(i.guildId,roleId);
    if(!current) throw new UserError('This role is no longer available.');
    const role=await safeRole(i.guild,roleId,store.settings(i.guildId));
    const member=await i.guild.members.fetch({user:i.user.id,force:true});
    const has=member.roles.cache.has(role.id);
    if(has) {
      await member.roles.remove(role,'Self-role button');
      return i.editReply(`Removed role: ${role.name}.`);
    }
    await member.roles.add(role,'Self-role button');
    let removed=[];
    if(current.choice_group) {
      const siblings=store.groupRoles(i.guildId,current.choice_group)
        .map(r=>r.role).filter(id=>id!==roleId&&member.roles.cache.has(id));
      if(siblings.length) {
        await member.roles.remove(siblings,'Single-choice self-role panel');
        removed=siblings.map(id=>i.guild.roles.cache.get(id)?.name).filter(Boolean);
      }
    }
    return i.editReply(`Added role: ${role.name}.${removed.length?` Removed: ${removed.join(', ')}.` : ''}`);
  });
}
