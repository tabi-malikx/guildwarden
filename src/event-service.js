import { PermissionFlagsBits as P } from 'discord.js';
import { actor,staffChannel,assertPing } from './guards.js';
import { log } from './messages.js';
import { operationLocks } from './panels.js';
import { plain,UserError,withLock } from './util.js';

export async function scheduleEvent(i,store,values) {
  await actor(i,P.ManageGuild);
  return withLock(operationLocks,`event-create:${i.guildId}`,async()=>{
    if(store.events(i.guildId).length>=50)throw new UserError('This server already has 50 upcoming events.');
    const {channel,member}=await staffChannel(i,values.channel);
    const config=store.settings(i.guildId);
    assertPing(config,values.ping,member.permissionsIn(channel),channel.permissionsFor(i.guild.members.me));
    if(typeof values.title!=='string'||!values.title.trim()||values.title.length>150||typeof values.details!=='string'||!values.details.trim()||values.details.length>4000)throw new UserError('Provide a headline and body (up to 4000 characters).');
    if(!Number.isFinite(values.start)||values.start<=Date.now())throw new UserError('Choose a future time for your event message.');
    const row=store.createEvent(i.guildId,channel.id,values.title,values.details,values.start,values.ping,i.user.id,Date.now(),[],'scheduled');
    await log(store,i.guild,'Event message scheduled',`${plain(row.title)} · event \`${row.id}\` · by <@${i.user.id}> · <t:${Math.floor(row.start/1000)}:F>`);
    return row;
  });
}
