import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import { env } from './env.js';
import { clip, noMentions, plain, safeLog } from './util.js';

export function embed(store,guildId,title,description) {
  return new EmbedBuilder().setColor(0x3c80f6).setTitle(clip(title,256))
    .setDescription(clip(description||'—',4096))
    .setFooter({text:store.settings(guildId).brand||env.name}).setTimestamp();
}

export async function log(store,guild,title,description) {
  const id=store.settings(guild.id).logChannel;
  if (!id) return;
  try {
    const channel=await guild.channels.fetch(id);
    if (!channel?.isTextBased() || !channel.isSendable()) return;
    await channel.send({embeds:[embed(store,guild.id,title,description)],allowedMentions:noMentions});
  } catch(error) { safeLog('Staff log unavailable',error); }
}

export function eventButtons(id,disabled=false) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`event:${id}:going`).setLabel('Going').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`event:${id}:declined`).setLabel('Can’t make it').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`event:${id}:clear`).setLabel('Clear RSVP').setStyle(ButtonStyle.Secondary).setDisabled(disabled)
  )];
}

export function eventEmbed(store,row,reminder=null) {
  const time=Math.floor(row.start/1000);
  const label=reminder===null?'Event scheduled':reminder===0?'Starting now':`${reminder}-minute reminder`;
  const utc=new Date(row.start).toISOString().replace('T',' ').slice(0,16);
  return embed(store,row.guild,`${label} · ${plain(row.title)}`,
    `${row.details?plain(row.details)+'\n\n':''}**UTC:** ${utc}\n**Your time:** <t:${time}:F>\n**Countdown:** <t:${time}:R>\n\nEvent ID: \`${row.id}\``);
}

export function scheduledEventEmbed(store,row) {
  // Keep the complete saved body in the description: no prefixes or metadata can truncate it.
  return embed(store,row.guild,row.title,row.details);
}

export const invitePermissions = new PermissionsBitField([
  P.ViewChannel,P.SendMessages,P.EmbedLinks,P.AttachFiles,P.ReadMessageHistory,
  P.ManageMessages,P.ManageChannels,P.ManageRoles,P.ModerateMembers,
  P.KickMembers,P.BanMembers,P.MentionEveryone,P.ChangeNickname
]);

export function inviteUrl(clientId) {
  const url=new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id',clientId);
  url.searchParams.set('scope','bot applications.commands');
  url.searchParams.set('permissions',invitePermissions.bitfield.toString());
  url.searchParams.set('integration_type','0');
  return url.toString();
}
