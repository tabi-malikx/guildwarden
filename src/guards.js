import { PermissionFlagsBits as P, ChannelType } from 'discord.js';
import { UserError } from './util.js';

export const dangerous = [P.Administrator,P.ManageGuild,P.ManageRoles,P.ManageChannels,P.ManageWebhooks,
  P.KickMembers,P.BanMembers,P.ModerateMembers,P.ManageMessages,P.MentionEveryone,P.ManageThreads,
  P.ManageEvents,P.ManageNicknames,P.ViewAuditLog,P.MuteMembers,P.DeafenMembers,P.MoveMembers,
  P.ManageGuildExpressions,P.PinMessages,P.BypassSlowmode,P.ViewGuildInsights,P.ViewCreatorMonetizationAnalytics];

export async function actor(interaction, permission) {
  const member = await interaction.guild.members.fetch({user:interaction.user.id,force:true});
  if (!member.permissions.has(permission)) throw new UserError('You do not have the required Discord permission for this action.');
  return member;
}

export async function botPermissions(guild, permissions, channel = null) {
  const me = await guild.members.fetchMe();
  const actual = channel ? channel.permissionsFor(me) : me.permissions;
  if (!actual?.has(permissions)) throw new UserError('The bot is missing a required permission here. Check its role and channel overrides.');
  return me;
}

export async function targetMember(i, user, permission, action) {
  const member = await actor(i,permission);
  const target = await i.guild.members.fetch({user:user.id,force:true}).catch(() => null);
  if (!target) throw new UserError('That user is not a current member of this server.');
  if ([i.user.id,i.client.user.id,i.guild.ownerId].includes(user.id)) throw new UserError('You cannot use this moderation action on yourself, the bot, or the server owner.');
  if (i.user.id !== i.guild.ownerId && member.roles.highest.comparePositionTo(target.roles.highest) <= 0) throw new UserError('Your highest role must be above the member’s highest role.');
  const me=await botPermissions(i.guild,permission);
  if (me.roles.highest.comparePositionTo(target.roles.highest) <= 0) throw new UserError('Move the bot’s role above the member’s highest role.');
  if (action==='kick' && !target.kickable) throw new UserError('Discord does not allow the bot to kick that member.');
  if (action==='ban' && !target.bannable) throw new UserError('Discord does not allow the bot to ban that member.');
  if (action==='timeout' && !target.moderatable) throw new UserError('Discord does not allow the bot to time out that member.');
  return target;
}

export function isSafeRole(role,guild,me) {
  if (!role || role.id===guild.id || role.managed || me.roles.highest.comparePositionTo(role)<=0) return false;
  if (dangerous.some(bit => role.permissions.has(bit,false))) return false;
  // Also reject moderation powers granted by channel-specific role overrides.
  return !guild.channels.cache.some(channel => {
    const permissions = channel.permissionsFor(role);
    return permissions && dangerous.some(bit => permissions.has(bit,false));
  });
}

export async function safeRole(guild,roleId,config={}) {
  if(roleId===config.supportRole) throw new UserError('The support team role cannot be self-assigned or used as an auto-role.');
  const [role,me] = await Promise.all([guild.roles.fetch(roleId),guild.members.fetchMe()]);
  if (!isSafeRole(role,guild,me)) throw new UserError('Choose a normal member/interest role with no staff powers, below the bot role.');
  if (!me.permissions.has(P.ManageRoles)) throw new UserError('Give the bot Manage Roles permission.');
  return role;
}

export async function sendChannel(guild,id,extra = []) {
  const channel = await guild.channels.fetch(id).catch(() => null);
  if (!channel || channel.guildId!==guild.id || ![ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(channel.type)) throw new UserError('Choose a text or announcement channel in this server.');
  await botPermissions(guild,[P.ViewChannel,P.SendMessages,P.EmbedLinks,...extra],channel);
  return channel;
}

export async function staffChannel(i,id) {
  const member=await actor(i,P.ManageGuild);
  const channel=await sendChannel(i.guild,id);
  if(!channel.permissionsFor(member)?.has([P.ViewChannel,P.SendMessages])) throw new UserError('You must be able to view and send messages in the destination channel.');
  return {channel,member};
}

export function assertPing(settings, choice, memberPermissions, botChannelPermissions) {
  if (choice==='none') return {content:'',allowedMentions:{parse:[]}};
  if (!memberPermissions.has(P.MentionEveryone) || !botChannelPermissions.has(P.MentionEveryone)) throw new UserError('Both you and the bot need Mention Everyone permission to send an alert ping.');
  if (choice==='everyone') {
    if (!settings.allowEveryone) throw new UserError('Enable @everyone alerts explicitly with /setup alerts first.');
    return {content:'@everyone',allowedMentions:{parse:['everyone']}};
  }
  if (choice==='role' && settings.alertRole) return {content:`<@&${settings.alertRole}>`,allowedMentions:{parse:[],roles:[settings.alertRole]}};
  throw new UserError('Configure an alert role with /setup alerts first.');
}
