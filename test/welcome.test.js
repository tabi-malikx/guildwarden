import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection,PermissionsBitField,PermissionFlagsBits as P,ChannelType } from 'discord.js';
import { Store } from '../src/db.js';
import { handleCommand } from '../src/handlers.js';
import { welcomePresets,welcomePayload,renderWelcome,welcomeColor,welcomeImageURL,saveWelcomeBanner,removeWelcomeBanner } from '../src/welcome.js';

const G='10000000000000001',H='10000000000000002',U='30000000000000001',C='20000000000000001';
const all=new PermissionsBitField(P.Administrator);
function member(guildId=G) {
  const guild={id:guildId,name:'Kingdom 2777',memberCount:2777,iconURL:()=> 'https://cdn.discordapp.com/icons/server/icon.png'};
  return {id:U,guild,displayName:'Fluffy',user:{id:U,username:'Fluffy'},displayAvatarURL:()=> 'https://cdn.discordapp.com/avatars/user/avatar.png'};
}

test('the kingdom preset renders a large personalized embed with avatar, counts, footer, and local links',()=>{
  const s=new Store(':memory:');
  try {
    s.configure(G,{...welcomePresets.kingdom,brand:'2777 Guardian',announcementChannel:C,timelineChannel:'20000000000000002',ticketPanelChannel:'20000000000000003',selfRolePanelChannel:'20000000000000004',welcomeLinks:{rules:'20000000000000005',introductions:'20000000000000006'}});
    const payload=welcomePayload(s,member()),card=payload.embeds[0].toJSON();
    assert.equal(card.title,'👑 Welcome to Kingdom 2777!');
    assert.match(card.description,new RegExp(`<@${U}>`));
    assert.match(card.description,/welcome to the family/);
    assert.equal(card.color,0xd6ad55);
    assert.match(card.thumbnail.url,/avatar.png/);
    assert.equal(card.author.name,'Kingdom 2777');
    assert.equal(card.footer.text,'Kingdom 2777 • Together we rise');
    assert.ok(card.fields.some(f=>f.value.includes('2,777')));
    assert.ok(card.fields.some(f=>f.value.includes('KvK timeline')));
    assert.equal(payload.components[0].components.length,5);
    assert.ok(payload.components[0].components.every(button=>button.data.url.startsWith(`https://discord.com/channels/${G}/`)));
    assert.deepEqual(payload.allowedMentions,{parse:[],users:[U],roles:[],repliedUser:false});
  }finally{s.close();}
});

test('private preview suppresses mentions and community welcomes omit kingdom-specific timeline links',()=>{
  const s=new Store(':memory:');
  try {
    s.configure(G,{...welcomePresets.community,timelineChannel:C,welcomeMention:true});
    const payload=welcomePayload(s,member(),{preview:true});
    assert.match(payload.content,/Private welcome preview/);
    assert.deepEqual(payload.allowedMentions.users,[]);
    assert.ok(!JSON.stringify(payload.embeds[0].toJSON()).includes('KvK timeline'));
    s.configure(G,{welcomeShowLinks:false,announcementChannel:C});
    assert.deepEqual(welcomePayload(s,member()).components,[]);
  }finally{s.close();}
});

test('welcome configuration stays independent for every server',()=>{
  const s=new Store(':memory:');
  try {
    s.configure(G,{...welcomePresets.kingdom,welcomeFooter:'2777 forever',welcomeBannerURL:'https://example.com/2777.png'});
    const other=member(H);other.guild.name='Another community';
    const a=welcomePayload(s,member()).embeds[0].toJSON(),b=welcomePayload(s,other).embeds[0].toJSON();
    assert.equal(a.footer.text,'2777 forever');
    assert.equal(b.image,undefined);assert.notEqual(b.footer.text,a.footer.text);
    assert.equal(s.settings(H).welcomePreset,'community');
  }finally{s.close();}
});

test('placeholder substitution does not recursively expand names or permit extra mention pings',()=>{
  const m=member();m.guild.name='Server {user}';m.displayName='@everyone';
  const value=renderWelcome('{server} | {user} | {username} | {count}',m,{brand:'My brand'});
  assert.equal(value,`Server {user} | <@${U}> | @\u200beveryone | 2777`);
  const s=new Store(':memory:');
  try {
    s.configure(G,{welcomeText:'@everyone <@99999999999999999> {user}',welcomeMention:true});
    assert.deepEqual(welcomePayload(s,m).allowedMentions.users,[U]);
    assert.deepEqual(welcomePayload(s,m).allowedMentions.parse,[]);
  }finally{s.close();}
});

test('large welcome text is bounded by Discord embed limits and invalid style inputs are rejected',()=>{
  const s=new Store(':memory:');
  try {
    s.configure(G,{welcomeTitle:'x'.repeat(500),welcomeText:'y'.repeat(10000),welcomeFooter:'z'.repeat(500)});
    const card=welcomePayload(s,member()).embeds[0].toJSON();
    assert.equal(card.title.length,256);assert.equal(card.description.length,3900);assert.equal(card.footer.text.length,200);
    const length=card.title.length+card.description.length+card.footer.text.length+card.author.name.length+card.fields.reduce((n,f)=>n+f.name.length+f.value.length,0);
    assert.ok(length<6000);
    assert.equal(welcomeColor('#D6AD55'),0xd6ad55);
    for(const color of ['blue','#zzzzzz','#123','0000000'])assert.throws(()=>welcomeColor(color));
    for(const url of ['http://example.com/x.png','file:///etc/passwd','https://user:password@example.com/x.png'])assert.throws(()=>welcomeImageURL(url));
  }finally{s.close();}
});

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=','base64');
const image={name:'banner.png',size:png.length,url:'https://cdn.discordapp.com/attachments/server/image/banner.png'};

test('uploaded banner bytes are persisted and reattached locally without depending on an expiring CDN URL',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'welcome-assets-')),s=new Store(':memory:');
  try {
    const file=await saveWelcomeBanner(G,image,{dataDir:dir,fetchFile:async()=>new Response(png)});
    assert.ok(existsSync(join(dir,'welcome-assets',G,file)));
    s.configure(G,{welcomeBannerFile:file});
    const payload=welcomePayload(s,member(),{dataDir:dir});
    assert.equal(payload.files.length,1);
    assert.equal(payload.embeds[0].toJSON().image.url,'attachment://welcome-banner.png');
    s.configure(H,{welcomeBannerFile:file});
    assert.equal(welcomePayload(s,member(H),{dataDir:dir}).files.length,0);
    await removeWelcomeBanner(G,file,dir);
    assert.equal(existsSync(join(dir,'welcome-assets',G,file)),false);
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

test('banner uploads reject external fetches, oversized files, invalid image content, and unsafe paths',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'welcome-invalid-')),s=new Store(':memory:');let called=false;
  try {
    const fetchFile=async()=>{called=true;return new Response(png);};
    await assert.rejects(()=>saveWelcomeBanner(G,{...image,url:'https://example.com/image.png'},{dataDir:dir,fetchFile}));
    assert.equal(called,false);
    await assert.rejects(()=>saveWelcomeBanner(G,{...image,size:6*1024*1024},{dataDir:dir,fetchFile}));
    await assert.rejects(()=>saveWelcomeBanner(G,image,{dataDir:dir,fetchFile:async()=>new Response('<svg>not a supported image</svg>')}));
    s.configure(G,{welcomeBannerFile:'../../secret.png'});
    assert.equal(welcomePayload(s,member(),{dataDir:dir}).files.length,0);
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
});

function fixture(s,permissions=all) {
  const m=member(),sent=[],replies=[],channels=new Collection();
  m.permissions=permissions;
  const me={permissions:all};
  m.guild.members={fetch:async()=>m,fetchMe:async()=>me};
  const channel={id:C,guildId:G,type:ChannelType.GuildText,permissionsFor:()=>all,send:async payload=>sent.push(payload)};
  channels.set(C,channel);m.guild.channels={cache:channels,fetch:async id=>channels.get(id)||null};
  const i={guild:m.guild,guildId:G,user:{id:U},editReply:async value=>replies.push(value)};
  async function run(command,action,values={}) {
    i.commandName=command;
    i.options={getSubcommand:()=>action,getString:key=>values[key]??null,getBoolean:key=>values[key]??null,getRole:()=>null,getChannel:key=>values[key]?channels.get(values[key])||null:null,getAttachment:key=>values[key]??null};
    return handleCommand(i,s);
  }
  return {m,channel,channels,replies,sent,run};
}

test('an admin can prepare and privately preview the style while automatic welcomes are still off',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    await f.run('setup','welcome',{preset:'kingdom'});
    assert.equal(s.settings(G).welcomeChannel,null);
    assert.equal(s.settings(G).welcomePreset,'kingdom');
    await f.run('welcome','preview');
    assert.equal(f.sent.length,0);
    assert.match(f.replies.at(-1).embeds[0].data.title,/Kingdom 2777/);
    assert.deepEqual(f.replies.at(-1).allowedMentions.users,[]);
    await f.run('setup','welcome',{channel:C,enabled:true});
    assert.equal(s.settings(G).welcomeChannel,C);
    assert.match(s.settings(G).welcomeText,/welcome to the family/);
  }finally{s.close();}
});

test('unprivileged members cannot change or preview the welcome settings',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s,new PermissionsBitField());
    await assert.rejects(()=>f.run('setup','welcome',{preset:'kingdom'}));
    await assert.rejects(()=>f.run('welcome','preview'));
    assert.equal(s.settings(G).welcomePreset,'community');assert.equal(f.sent.length,0);
  }finally{s.close();}
});

test('welcome navigation cannot point to a foreign server and validation does not partially change the style',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    f.channels.set('20000000000000002',{...f.channel,id:'20000000000000002',guildId:H});
    await assert.rejects(()=>f.run('setup','welcome-links',{rules:'20000000000000002'}));
    assert.deepEqual(s.settings(G).welcomeLinks,{});
    await assert.rejects(()=>f.run('setup','welcome',{preset:'kingdom',color:'bad'}));
    assert.equal(s.settings(G).welcomePreset,'community');
    await f.run('setup','welcome-links',{rules:C});assert.equal(s.settings(G).welcomeLinks.rules,C);
    await f.run('setup','welcome-links',{clear:true});assert.deepEqual(s.settings(G).welcomeLinks,{});
  }finally{s.close();}
});

test('banner actions are explicit and enabling welcomes requires a channel',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    await assert.rejects(()=>f.run('setup','welcome',{enabled:true}),/Choose a welcome channel/);
    await assert.rejects(()=>f.run('setup','welcome',{banner_url:'https://example.com/banner.png',clear_banner:true}));
    await f.run('setup','welcome',{banner_url:'https://example.com/banner.png'});
    assert.equal(s.settings(G).welcomeBannerURL,'https://example.com/banner.png');
    await f.run('setup','welcome',{clear_banner:true});assert.equal(s.settings(G).welcomeBannerURL,null);
  }finally{s.close();}
});
