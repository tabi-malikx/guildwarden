import { ActionRowBuilder,ButtonBuilder,ButtonStyle,EmbedBuilder,PermissionFlagsBits as P } from 'discord.js';
import { UserError,noMentions,plain } from './util.js';

function counts(store,row){const map=new Map(store.pollCounts(row.id).map(x=>[x.choice,x.count]));return row.options.map((label,index)=>({label,count:map.get(index)||0,index}));}
function payload(store,row){
  const rows=counts(store,row),total=rows.reduce((n,x)=>n+x.count,0),closed=row.status!=='open'||row.ends<=Date.now();
  const description=rows.map(x=>`**${x.index+1}. ${plain(x.label)}** — ${x.count} vote${x.count===1?'':'s'}${total?` · ${Math.round(x.count/total*100)}%`:''}`).join('\n');
  const embed=new EmbedBuilder().setColor(closed?0x777777:0x3c80f6).setTitle(plain(row.title)).setDescription(`**${plain(row.question)}**\n\n${description}\n\n${closed?'🔒 Voting closed':'🗳️ Click one choice below to vote'}\nPoll ID: \`${row.id}\` · ${row.anonymous?'Anonymous':'Public'} · <t:${Math.floor(row.ends/1000)}:R>`).setFooter({text:`${total} total vote${total===1?'':'s'} · ${store.settings(row.guild).brand||'Guildwarden'}`});
  const components=[];
  for(let start=0;start<row.options.length;start+=5){
    const buttons=row.options.slice(start,start+5).map((label,j)=>new ButtonBuilder().setCustomId(`poll:${row.id}:${start+j}`).setLabel(label.slice(0,80)).setStyle(ButtonStyle.Primary).setDisabled(closed));
    components.push(new ActionRowBuilder().addComponents(buttons));
  }
  return {embeds:[embed],components,allowedMentions:noMentions};
}
export async function voteCommand(i,store){
  const action=i.options.getSubcommand();
  if(action==='create'){
    const title=i.options.getString('title',true).trim(),question=i.options.getString('question',true).trim();
    const options=[1,2,3,4,5].map(n=>i.options.getString(`option${n}`)?.trim()).filter(Boolean);
    if(!title||!question||options.length<2)throw new UserError('A poll needs a title, question, and at least two choices.');
    if(new Set(options.map(x=>x.toLowerCase())).size!==options.length)throw new UserError('Each poll choice must be unique.');
    const target=i.options.getChannel('channel')||i.channel;
    if(!target?.isTextBased()||!target.isSendable()||target.guildId!==i.guildId)throw new UserError('Choose a text channel in this server.');
    const member=await i.guild.members.fetch({user:i.user.id,force:true}),me=await i.guild.members.fetchMe();
    if(!target.permissionsFor(member)?.has(P.ViewChannel)||!target.permissionsFor(member)?.has(P.SendMessages)||!target.permissionsFor(me)?.has([P.ViewChannel,P.SendMessages,P.EmbedLinks]))throw new UserError('You and Guildwarden need permission to view and post embeds in that channel.');
    const duration=i.options.getInteger('duration')??1440,role=i.options.getRole('required_role');
    if(role&&(role.guild.id!==i.guildId||role.managed))throw new UserError('Choose a normal role from this server.');
    const row=store.createPoll(i.guildId,target.id,i.user.id,title,question,options,i.options.getBoolean('anonymous')===true,role?.id||null,Date.now()+duration*60000);
    const message=await target.send(payload(store,row));store.pollMessage(i.guildId,row.id,message.id);
    return i.editReply(`Poll **${plain(title)}** created in <#${target.id}>. Poll ID: \`${row.id}\`. Members can change their vote until it closes.`);
  }
  const id=i.options.getString('poll_id',true).toLowerCase(),row=store.poll(i.guildId,id);
  if(!row)throw new UserError('That poll was not found in this server.');
  if(action==='close'){
    if(row.creator!==i.user.id&&!i.memberPermissions?.has(P.ManageGuild))throw new UserError('Only the poll creator or a server manager can close this poll.');
    if(!store.closePoll(i.guildId,id))throw new UserError('This poll is already closed.');
    const channel=await i.guild.channels.fetch(row.channel).catch(()=>null),message=await channel?.messages?.fetch(row.message).catch(()=>null);
    if(message)await message.edit(payload(store,{...row,status:'closed'}));
    return i.editReply(`Poll \`${id}\` is closed.`);
  }
  const results=counts(store,row),total=results.reduce((n,x)=>n+x.count,0);
  const details=results.map(x=>`${x.index+1}. **${plain(x.label)}** — ${x.count} (${total?Math.round(x.count/total*100):0}%)`).join('\n');
  let voters='';
  if(!row.anonymous&&i.memberPermissions?.has(P.ManageGuild))voters='\n\nVoters: '+results.map(x=>`${plain(x.label)}: ${store.pollVoters(id,x.index).map(u=>`<@${u}>`).join(', ')||'—'}`).join('\n');
  return i.editReply(`**${plain(row.title)}**\n${details}\n\nTotal: ${total} · ${row.status==='open'&&row.ends>Date.now()?'Open':'Closed'}${voters}`);
}
export async function pollButton(i,store,id,choice){
  const row=store.poll(i.guildId,id);
  if(!row)throw new UserError('This poll is unavailable in this server.');
  const member=await i.guild.members.fetch({user:i.user.id,force:true});
  const channel=await i.guild.channels.fetch(row.channel).catch(()=>null);
  if(!channel?.permissionsFor(member)?.has(P.ViewChannel))throw new UserError('You cannot access this poll channel.');
  if(row.required_role&&!member.roles.cache.has(row.required_role))throw new UserError('You need the required kingdom/server role to vote.');
  if(!store.votePoll(i.guildId,id,i.user.id,Number(choice)))throw new UserError('This poll is closed or the selected choice is invalid.');
  const message=await channel.messages.fetch(row.message).catch(()=>null);
  if(message)await message.edit(payload(store,row));
  return i.editReply(`Your vote for **${plain(row.options[Number(choice)])}** has been saved. You can change it while voting remains open.`);
}
