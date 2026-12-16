import { EmbedBuilder,ActionRowBuilder,ButtonBuilder,ButtonStyle,AttachmentBuilder,escapeMarkdown } from 'discord.js';
import { existsSync } from 'node:fs';
import { mkdir,writeFile,unlink } from 'node:fs/promises';
import { join,basename,extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from './env.js';
import { clip,plain,UserError } from './util.js';

export const welcomePresets={
  community:{
    welcomePreset:'community',welcomeTitle:'👋 Welcome to {server}!',welcomeColor:0x3c80f6,
    welcomeText:'Hey {user}, we’re so happy you’re here! 💙\n\nThis is a place to meet good people, share what you love, and feel at home. Whether you’re joining the conversation or just settling in, there’s a place for you here.\n\nTake a look around, introduce yourself when you’re ready, and make yourself comfortable. Your next good conversation might be one message away. ✨',
    welcomeFooter:'{server} • Glad you’re part of the community',welcomeMention:true
  },
  kingdom:{
    welcomePreset:'kingdom',welcomeTitle:'👑 Welcome to {server}!',welcomeColor:0xd6ad55,
    welcomeText:'Hey {user}, welcome to the family! 💛\n\nEvery great kingdom is built by the people who stand together. Whether you’re a seasoned fighter, a growing governor, or a friend joining the journey, we’re happy to have you beside us.\n\nMeet your kingdom, share a little about yourself, and settle in. Through the quiet days and the biggest KvK battles, let’s support each other and make memories worth keeping. ⚔️\n\n**One kingdom. One team. Stronger together.**',
    welcomeFooter:'{server} • Together we rise',welcomeMention:true
  }
};

export function welcomeColor(value) {
  if(!/^#?[a-f\d]{6}$/i.test(value))throw new UserError('Use a six-digit hex color, such as #D6AD55 or #3C80F6.');
  return Number.parseInt(value.replace('#',''),16);
}

export function welcomeImageURL(value) {
  let url;
  try{url=new URL(value);}catch{throw new UserError('Use a complete HTTPS image URL, or upload a PNG/JPG/WebP/GIF banner.');}
  if(url.protocol!=='https:'||url.username||url.password)throw new UserError('The banner URL must be an HTTPS image URL.');
  return url.toString();
}

function bannerPath(guildId,file,dataDir) {
  if(!/^\d{17,20}$/.test(guildId)||!file||basename(file)!==file||!/^[a-f\d-]+\.(png|jpg|webp|gif)$/.test(file))return null;
  return join(dataDir,'welcome-assets',guildId,file);
}

export async function saveWelcomeBanner(guildId,attachment,{dataDir=env.dataDir,fetchFile=fetch}={}) {
  const limit=5*1024*1024;
  if(!Number.isInteger(attachment?.size)||attachment.size<1||attachment.size>limit)throw new UserError('Upload a banner image of at most 5 MB.');
  let url;
  try{url=new URL(attachment.url);}catch{throw new UserError('Upload the banner directly as a Discord attachment.');}
  if(url.protocol!=='https:'||url.username||url.password||url.port||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)||!/^\/(?:ephemeral-)?attachments\//.test(url.pathname))throw new UserError('Upload the banner directly as a Discord attachment.');
  const response=await fetchFile(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok||!response.body)throw new UserError('Could not download that banner. Upload it again.');
  const chunks=[];let length=0;
  for await(const chunk of response.body){length+=chunk.byteLength;if(length>limit)throw new UserError('The banner exceeds 5 MB.');chunks.push(Buffer.from(chunk));}
  const bytes=Buffer.concat(chunks);
  let extension;
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))extension='png';
  else if(bytes.subarray(0,3).equals(Buffer.from([255,216,255])))extension='jpg';
  else if(['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))extension='gif';
  else if(bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP')extension='webp';
  else throw new UserError('The banner must be a PNG, JPG, WebP, or GIF image.');
  const file=`${randomUUID()}.${extension}`,path=bannerPath(guildId,file,dataDir);
  if(!path)throw new UserError('Invalid server context for a banner upload.');
  await mkdir(join(dataDir,'welcome-assets',guildId),{recursive:true,mode:0o700});
  await writeFile(path,bytes,{mode:0o600,flag:'wx'});
  return file;
}

export async function removeWelcomeBanner(guildId,file,dataDir=env.dataDir) {
  const path=bannerPath(guildId,file,dataDir);
  if(path)await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
}

export function renderWelcome(template,member,config,{markdown=false}={}) {
  const safe=value=>markdown?escapeMarkdown(plain(value)):plain(value);
  const values={user:`<@${member.id}>`,username:safe(member.displayName||member.user.username),
    server:safe(member.guild.name),count:String(member.guild.memberCount),brand:safe(config.brand||env.name)};
  return String(template).replace(/\\n/g,'\n').replace(/\{(user|username|server|count|brand)\}/g,(_,key)=>values[key]);
}

export function welcomePayload(store,member,{preview=false,dataDir=env.dataDir}={}) {
  const guild=member.guild,config=store.settings(guild.id);
  const icon=guild.iconURL?.({size:128})||undefined;
  const avatar=member.displayAvatarURL({extension:'png',size:256});
  const color=Number.isInteger(config.welcomeColor)?config.welcomeColor:0x3c80f6;
  const card=new EmbedBuilder().setColor(color)
    .setAuthor({name:clip(guild.name,256),...(icon?{iconURL:icon}:{})})
    .setTitle(clip(renderWelcome(config.welcomeTitle,member,config),256))
    .setDescription(clip(renderWelcome(config.welcomeText,member,config,{markdown:true}),3900))
    .setThumbnail(avatar)
    .addFields({name:'👤 New member',value:`<@${member.id}>`,inline:true},
      {name:'👥 Members',value:`You make us **${guild.memberCount.toLocaleString('en-US')}** strong!`,inline:true})
    .setFooter({text:clip(renderWelcome(config.welcomeFooter,member,config),200),...(icon?{iconURL:icon}:{})}).setTimestamp();
  const buttons=[];
  if(config.welcomeShowLinks) {
    const links=config.welcomeLinks||{};
    const gettingStarted=[['📖 Read the rules',links.rules],['🎭 Choose your roles',config.selfRolePanelChannel],['💬 Introduce yourself',links.introductions||links.chat]].filter(([,id])=>id);
    const updates=[['📣 Announcements',config.announcementChannel],...(config.welcomePreset==='kingdom'?[['🗓️ KvK timeline',config.timelineChannel]]:[])].filter(([,id])=>id);
    if(gettingStarted.length)card.addFields({name:'✨ Make yourself at home',value:gettingStarted.map(([label,id])=>`${label} → <#${id}>`).join('\n')});
    if(updates.length)card.addFields({name:'📍 Stay connected',value:updates.map(([label,id])=>`${label} → <#${id}>`).join('\n')});
    if(config.ticketPanelChannel)card.addFields({name:'🤝 We’re here to help',value:`Questions, introductions, or a little help finding your way? Our staff is a ticket away: <#${config.ticketPanelChannel}> 💛`});
    for(const [label,id] of [['Rules',links.rules],['Announcements',config.announcementChannel],...(config.welcomePreset==='kingdom'?[['KvK timeline',config.timelineChannel]]:[]),['Choose roles',config.selfRolePanelChannel],['Get help',config.ticketPanelChannel]]) {
      if(id&&buttons.length<5)buttons.push(new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${guild.id}/${id}`));
    }
  }
  const files=[];
  const path=bannerPath(guild.id,config.welcomeBannerFile,dataDir);
  if(path&&existsSync(path)) {
    const name=`welcome-banner${extname(path)}`;
    files.push(new AttachmentBuilder(path,{name}));card.setImage(`attachment://${name}`);
  }else if(config.welcomeBannerURL)card.setImage(config.welcomeBannerURL);
  return {content:`${preview?'**Private welcome preview**\n':''}👋 Welcome <@${member.id}>!`,embeds:[card],files,
    components:buttons.length?[new ActionRowBuilder().addComponents(buttons)]:[],
    allowedMentions:{parse:[],users:!preview&&config.welcomeMention?[member.id]:[],roles:[],repliedUser:false}};
}
