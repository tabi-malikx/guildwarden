import { PermissionFlagsBits as P } from 'discord.js';
import { actor,staffChannel,botPermissions } from './guards.js';
import { embed,log } from './messages.js';
import { operationLocks } from './panels.js';
import { governorId,kvkName } from './kvk-format.js';
import { importKvkWorkbook } from './kvk-import.js';
import { kvkCardPages } from './kvk-cards.js';
import { clip,noMentions,plain,UserError,withLock } from './util.js';

export async function privateSetupChannel(i,channelId=i.channelId) {
  const result=await staffChannel(i,channelId);
  const everyone=i.guild.roles?.everyone||i.guildId;
  const publicPermissions=result.channel.permissionsFor(everyone);
  if(!publicPermissions||publicPermissions.has(P.ViewChannel))throw new UserError('Use a staff-only bot setup channel for Excel uploads. Remove View Channel from @everyone there first.');
  return result.channel;
}
async function visible(i,kvk) {
  if(!kvk)throw new UserError('No KvK is linked here. An admin can upload a sheet with /kvk upload and select this channel.');
  const member=await i.guild.members.fetch({user:i.user.id,force:true});
  const channel=await i.guild.channels.fetch(kvk.channel,{force:true}).catch(()=>null);
  if(!channel||channel.guildId!==i.guildId||!channel.permissionsFor(member)?.has(P.ViewChannel))throw new UserError('You do not have access to that KvK stats channel.');
  return {...kvk,destination:channel};
}
function currentKvk(store,guild,checked) {
  const current=store.kvk(guild,checked.id);
  if(!current||current.channel!==checked.channel)throw new UserError('The KvK channel changed during this lookup. Run the command again.');
  return current;
}
function named(i,store) {
  const name=i.options.getString('name');
  return name?store.kvkByName(i.guildId,name):store.kvkByChannel(i.guildId,i.channelId);
}
function metadata(kvk) {
  return `**${plain(kvk.name)}**${kvk.archived?' · Archived':''}\nChannel: <#${kvk.channel}>\nGovernors: ${kvk.row_count.toLocaleString('en-US')}\nUpdated: <t:${Math.floor(kvk.updated/1000)}:F> · Revision ${kvk.revision}`;
}
export async function governorCommand(i,store) {
  const id=governorId(i.options.getString('governor_id',true));
  const name=i.options.getString('kvk');
  const checked=await visible(i,name?store.kvkByName(i.guildId,name):store.kvkByChannel(i.guildId,i.channelId));
  await botPermissions(i.guild,[P.ViewChannel,P.SendMessages,P.EmbedLinks],checked.destination);
  const current=currentKvk(store,i.guildId,checked),record=store.kvkPlayer(i.guildId,current.id,id);
  if(!record)throw new UserError(`Governor ${id} is not in this KvK's uploaded sheet. Ask staff to check the ID or upload an updated file.`);
  // Post only to the linked KvK channel, even when selected from another channel.
  const message=await checked.destination.send(kvkCardPages(store,i.guildId,current,record,i.user.id)[0]);
  return i.editReply({content:`Stats posted in <#${current.channel}>: ${message.url}`,allowedMentions:noMentions});
}
export async function kvkPage(i,store) {
  const [,id,governor,revision,page,owner]=i.customId.split(':');
  if(owner!==i.user.id)throw new UserError('Only the person who requested these stats can change their page. Run /id for your own card.');
  if(!/^\d+$/.test(page||''))throw new UserError('That stats page is unavailable.');
  await i.deferUpdate();
  const checked=await visible(i,store.kvk(i.guildId,id)),kvk=currentKvk(store,i.guildId,checked);
  if(i.channelId!==kvk.channel)throw new UserError('This KvK moved to another stats channel. Run /id again in its linked channel.');
  if(String(kvk.revision)!==revision)throw new UserError('The stats were updated. Run /id again for the latest sheet.');
  const record=store.kvkPlayer(i.guildId,id,governor);
  if(!record)throw new UserError('That governor is no longer in this uploaded sheet. Run /id again.');
  const pages=kvkCardPages(store,i.guildId,kvk,record,i.user.id),payload=pages[Number(page)];
  if(!payload)throw new UserError('That stats page is unavailable.');
  return i.editReply(payload);
}
export async function kvkAutocomplete(i,store) {
  if(!i.inCachedGuild())return i.respond([]);
  try {
    if(i.commandName==='kvk'&&!i.memberPermissions?.has(P.ManageGuild))return i.respond([]);
    const member=await i.guild.members.fetch({user:i.user.id,force:true});
    const needle=String(i.options.getFocused()||'').toLowerCase();
    const choices=store.kvks(i.guildId).filter(kvk=>kvk.name.toLowerCase().includes(needle)&&i.guild.channels.cache.get(kvk.channel)?.permissionsFor(member)?.has(P.ViewChannel))
      .slice(0,25).map(kvk=>({name:clip(`${kvk.name}${kvk.archived?' (archived)':''}`,100),value:kvk.name}));
    return await i.respond(choices);
  }catch{return i.respond([]).catch(()=>{});}
}
export async function kvkCommand(i,store,{importWorkbook=importKvkWorkbook}={}) {
  const action=i.options.getSubcommand();
  if(action==='list') {
    const member=await i.guild.members.fetch({user:i.user.id,force:true});
    const rows=store.kvks(i.guildId).filter(kvk=>i.guild.channels.cache.get(kvk.channel)?.permissionsFor(member)?.has(P.ViewChannel));
    const page=i.options.getInteger('page')||1,text=rows.slice((page-1)*10,page*10).map(metadata).join('\n\n');
    return i.editReply({embeds:[embed(store,i.guildId,`KvK sheets · Page ${page}`,text||'No KvK stats channels you can view on this page.')],allowedMentions:noMentions});
  }
  if(action==='info') {
    const checked=await visible(i,named(i,store)),kvk=currentKvk(store,i.guildId,checked);
    return i.editReply({embeds:[embed(store,i.guildId,'KvK stats',`${metadata(kvk)}\n\nUse /id with your Governor ID. The Excel source is kept in the staff setup channel.`)],allowedMentions:noMentions});
  }
  await actor(i,P.ManageGuild);
  return withLock(operationLocks,`kvk:${i.guildId}`,async()=>{
    if(action==='upload') {
      const name=kvkName(i.options.getString('name',true)).name,chosen=i.options.getChannel('channel',true);
      const setup=store.settings(i.guildId).botSetupChannel;
      if(setup&&setup!==i.channelId)throw new UserError(`Upload spreadsheets in the configured staff setup channel <#${setup}>.`);
      await privateSetupChannel(i);
      if(chosen.id===i.channelId)throw new UserError('Select a separate KvK stats channel. Keep the Excel upload in this private setup channel.');
      await staffChannel(i,chosen.id);
      const attachment=i.options.getAttachment('file',true),sheet=i.options.getString('sheet')||undefined;
      const snapshot=await importWorkbook(attachment,sheet);
      // Parsing can take several seconds. Recheck authority and both channels before replacing data.
      await actor(i,P.ManageGuild);await privateSetupChannel(i);await staffChannel(i,chosen.id);
      if(store.settings(i.guildId).botSetupChannel&&store.settings(i.guildId).botSetupChannel!==i.channelId)throw new UserError('The setup channel changed during this upload. Run the command again.');
      const kvk=store.importKvk(i.guildId,{name,channel:chosen.id,source:i.channelId,snapshot,filename:clip(attachment.name,200),actor:i.user.id});
      // Do not post source names, links or import notifications to any public channel or staff log.
      return i.editReply({content:`✅ ${plain(kvk.name)} saved: ${kvk.row_count.toLocaleString('en-US')} governors · revision ${kvk.revision}. Members can use /id in <#${kvk.channel}>. The Excel file stays in this private setup channel.`,allowedMentions:noMentions});
    }
    const kvk=named(i,store);
    if(!kvk)throw new UserError('That KvK does not exist in this server.');
    if(action==='history') {
      const rows=store.kvkHistory(i.guildId,kvk.id);
      return i.editReply({embeds:[embed(store,i.guildId,`${plain(kvk.name)} · Upload history`,rows.map(row=>`Revision ${row.revision} · ${row.row_count} governors · <t:${Math.floor(row.created/1000)}:f>\n${plain(row.filename)} · sheet ${plain(row.sheet)} · <@${row.actor}>`).join('\n\n'))],allowedMentions:noMentions});
    }
    if(action==='rename') {
      const updated=store.renameKvk(i.guildId,kvk.id,i.options.getString('new_name',true));
      return i.editReply({content:`KvK renamed to ${plain(updated.name)}. Its data and channel link are saved.`,allowedMentions:noMentions});
    }
    if(action==='move') {
      const chosen=i.options.getChannel('channel',true);
      if(chosen.id===kvk.source_channel)throw new UserError('Choose a separate stats channel, not the private source upload channel.');
      await staffChannel(i,chosen.id);
      const updated=store.moveKvk(i.guildId,kvk.id,chosen.id);
      return i.editReply({content:`${plain(updated.name)} is now linked to <#${updated.channel}>.`,allowedMentions:noMentions});
    }
    if(action==='archive') {
      const updated=store.archiveKvk(i.guildId,kvk.id,i.options.getBoolean('archived',true));
      return i.editReply({content:`${plain(updated.name)} is ${updated.archived?'archived (stats remain readable; uploads are locked)':'active again'}.`,allowedMentions:noMentions});
    }
    if(action==='remove') {
      if(i.options.getBoolean('confirm')!==true)throw new UserError('Use confirm:true to permanently remove this KvK’s saved stats. Archive it to keep the records.');
      store.removeKvk(i.guildId,kvk.id);
      await log(store,i.guild,'KvK stats removed',`${plain(kvk.name)} · by <@${i.user.id}>`);
      return i.editReply({content:`Saved stats and the channel link for ${plain(kvk.name)} were removed. The source attachment remains in its original staff channel.`,allowedMentions:noMentions});
    }
    throw new UserError('Unknown KvK action.');
  });
}
