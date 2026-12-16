import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection,PermissionsBitField,PermissionFlagsBits as P,ChannelType } from 'discord.js';
import { Store } from '../src/db.js';
import { handleCommand } from '../src/handlers.js';
import { deliverDue } from '../src/scheduler.js';
import { parseNoticeFile,normalizeNotice } from '../src/notice-format.js';
import { embed } from '../src/messages.js';

const G='10000000000000001',H='10000000000000002',U='30000000000000001';
const all=new PermissionsBitField(P.Administrator);

function fixture(store,guildId=G,permissions=all) {
  const messages=[],replies=[],channels=new Collection();
  const role={id:'40000000000000001',managed:false,name:'Interest',permissions:new PermissionsBitField(P.ViewChannel)};
  const me={id:'50000000000000001',permissions:all,roles:{highest:{comparePositionTo:()=>1}},nickname:null};
  me.setNickname=async name=>{me.nickname=name;return me;};
  const member={id:U,permissions,permissionsIn:()=>all};
  const guild={id:guildId,members:{me,fetch:async()=>member,fetchMe:async()=>me},roles:{fetch:async()=>role},channels:{cache:channels,fetch:async id=>channels.get(id)||null}};
  for(let n=0;n<6;n++) {
    const id=`2000000000000000${n+1}`;
    channels.set(id,{id,guildId,type:ChannelType.GuildText,
      permissionsFor:subject=>subject===role?role.permissions:all,isTextBased:()=>true,isSendable:()=>true,
      send:async data=>{messages.push({channel:id,data});return{id:`posted-${messages.length}`,url:`https://discord.com/channels/${guildId}/${id}/posted`};}
    });
  }
  const ids=[...channels.keys()];
  const i={guildId,guild,user:{id:U},channelId:ids[0],client:{user:{id:me.id}},editReply:async value=>replies.push(value)};
  function options(subcommand,values={}) {
    i.options={getSubcommand:()=>subcommand,getString:key=>values[key]??null,getChannel:key=>typeof values[key]==='string'?channels.get(values[key])||null:values[key]??null,getRole:key=>values[key]??null,getBoolean:key=>values[key]??null,getInteger:key=>values[key]??null,getUser:()=>null};
  }
  async function run(command,subcommand,values={}){i.commandName=command;options(subcommand,values);return handleCommand(i,store);}
  return {i,ids,guild,channels,member,me,role,messages,replies,run};
}

test('admins choose all channel destinations inside one server and settings stay isolated',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    const names=['announcements','timeline','welcome','staff_logs','ticket_panel','self_roles'];
    await f.run('setup','channels',Object.fromEntries(names.map((name,n)=>[name,f.ids[n]])));
    const settings=s.settings(G);
    assert.deepEqual([settings.announcementChannel,settings.timelineChannel,settings.welcomeChannel,settings.logChannel,settings.ticketPanelChannel,settings.selfRolePanelChannel],f.ids);
    for(const key of ['announcementChannel','timelineChannel','welcomeChannel','logChannel','ticketPanelChannel','selfRolePanelChannel'])assert.equal(s.settings(H)[key],null);
    await f.run('settings',null);
    const description=f.replies.at(-1).embeds[0].data.description;
    for(const id of f.ids)assert.ok(description.includes(id));
  }finally{s.close();}
});

test('ordinary members and moderators cannot change channels even if commands are visible',async()=>{
  const s=new Store(':memory:');
  try {
    for(const permission of [new PermissionsBitField(),new PermissionsBitField([P.ModerateMembers,P.ManageChannels])]) {
      const f=fixture(s,G,permission);
      await assert.rejects(()=>f.run('setup','channels',{announcements:f.ids[0]}),/required Discord permission/);
      assert.equal(s.settings(G).announcementChannel,null);
    }
    const f=fixture(s,G,new PermissionsBitField(P.ManageGuild));
    await f.run('setup','channels',{announcements:f.ids[0]});
    assert.equal(s.settings(G).announcementChannel,f.ids[0]);
  }finally{s.close();}
});

test('a channel from a different server rejects the full setup without partial writes',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    const foreign={...f.channels.get(f.ids[1]),id:'29999999999999999',guildId:H};
    f.channels.set(foreign.id,foreign);
    await assert.rejects(()=>f.run('setup','channels',{announcements:f.ids[0],timeline:foreign}),/in this server/);
    assert.equal(s.settings(G).announcementChannel,null);
    assert.equal(s.settings(G).timelineChannel,null);
    assert.equal(f.messages.length,0);
  }finally{s.close();}
});

test('announcements and KvK events use their separate configured channels',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    await f.run('setup','channels',{announcements:f.ids[0],timeline:f.ids[1]});
    await f.run('announce',null,{title:'General announcement',body:'My message'});
    const date=new Date(Date.now()+86400000).toISOString().slice(0,16).replace('T',' ');
    await f.run('event','create',{title:'Pass 7',details:'Follow rally leaders.',utc:date});
    assert.deepEqual(f.messages.map(message=>message.channel),[f.ids[0]]);
    const event=s.events(G)[0];
    assert.equal(event.channel,f.ids[1]);assert.equal(event.delivery,'scheduled');
    await deliverDue({guilds:{fetch:async()=>f.guild}},s,event.start);
    assert.deepEqual(f.messages.map(message=>message.channel),[f.ids[0],f.ids[1]]);
    assert.equal(s.events(G)[0].channel,f.ids[1]);
  }finally{s.close();}
});

test('written notice routing uses server choices without requiring any channel IDs from users',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    await f.run('setup','channels',{announcements:f.ids[0],timeline:f.ids[1]});
    const date=new Date(Date.now()+86400000).toISOString().slice(0,16).replace('T',' ');
    await f.run('notice','schedule',{title:'Announcement',body:'First full notice',utc:date,reminders:'none'});
    await f.run('notice','schedule',{title:'Timeline',body:'Second full notice',utc:date,destination:'timeline',reminders:'none'});
    const rows=s.noticeList(G,'queued').rows;
    assert.equal(rows.find(row=>row.title==='Announcement').channel,f.ids[0]);
    assert.equal(rows.find(row=>row.title==='Timeline').channel,f.ids[1]);
    assert.equal(f.messages.length,0);
    const announcement=rows.find(row=>row.title==='Announcement');
    await f.run('notice','edit',{id:announcement.id,destination:'timeline'});
    assert.equal(s.notice(G,announcement.id).channel,f.ids[1]);
  }finally{s.close();}
});

test('bulk rows can name announcements or timeline and resolve differently in each server',()=>{
  const now=Date.parse('2026-10-22T00:00:00Z');
  const rows=parseNoticeFile('utc,title,body,destination\n2026-11-01 01:57,Mail,Written mail,announcements\n2026-11-02 01:57,Pass 7,Written timeline,timeline\n','universal.csv');
  const a={channels:{announcements:'20000000000000001',timeline:'20000000000000002'}};
  const b={channels:{announcements:'60000000000000001',timeline:'60000000000000002'}};
  assert.deepEqual(rows.map(row=>normalizeNotice(row,a,now).channel),Object.values(a.channels));
  assert.deepEqual(rows.map(row=>normalizeNotice(row,b,now).channel),Object.values(b.channels));
  assert.throws(()=>normalizeNotice(rows[1],{channels:{announcements:a.channels.announcements}},now),/setup channels/);
  assert.throws(()=>normalizeNotice({...rows[0],destination:'unknown'},a,now),/Destination/);
});

test('welcome messages and ticket/role panels use server-selected settings',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    await f.run('setup','channels',{welcome:f.ids[2],ticket_panel:f.ids[4],self_roles:f.ids[5]});
    await f.run('setup','welcome',{title:'Welcome to our community',text:'Hello {user} in {server}!'});
    assert.equal(s.settings(G).welcomeTitle,'Welcome to our community');
    assert.equal(s.settings(G).welcomeText,'Hello {user} in {server}!');
    s.configure(G,{ticketCategory:'category',supportRole:'support',ticketPanelTitle:'Ask our staff',ticketPanelText:'Open a private conversation.'});
    await f.run('ticket','panel');
    assert.equal(f.messages.at(-1).channel,f.ids[4]);
    assert.equal(f.messages.at(-1).data.embeds[0].data.title,'Ask our staff');
    s.setRole(G,f.role.id,'Interest');
    await f.run('selfrole','panel');
    assert.equal(f.messages.at(-1).channel,f.ids[5]);
  }finally{s.close();}
});

test('removing a default channel is explicit and old single-channel settings still load',async()=>{
  const s=new Store(':memory:');
  try {
    s.db.prepare('INSERT INTO settings VALUES(?,?)').run(G,JSON.stringify({alertChannel:'20000000000000001'}));
    assert.equal(s.settings(G).announcementChannel,'20000000000000001');
    assert.equal(s.settings(G).timelineChannel,'20000000000000001');
    const f=fixture(s);
    await f.run('setup','reset',{feature:'announcements'});
    assert.equal(s.settings(G).announcementChannel,null);
    assert.equal(s.settings(G).timelineChannel,'20000000000000001');
    await assert.rejects(()=>f.run('announce',null,{title:'Mail',body:'Text'}),/setup channels announcements/);
    await f.run('setup','channels',{announcements:f.ids[1]});
    assert.equal(s.settings(G).announcementChannel,f.ids[1]);
    assert.equal(s.settings(G).timelineChannel,f.ids[0]);
  }finally{s.close();}
});

test('each kingdom can set a different bot nickname and embed name without affecting another server',async()=>{
  const s=new Store(':memory:');
  try {
    const a=fixture(s,G),b=fixture(s,H);
    await a.run('setup','brand',{name:'2777 Guardian'});
    await b.run('setup','brand',{name:'1352 Sentinel'});
    assert.equal(a.me.nickname,'2777 Guardian');
    assert.equal(b.me.nickname,'1352 Sentinel');
    assert.equal(s.settings(G).brand,'2777 Guardian');
    assert.equal(s.settings(H).brand,'1352 Sentinel');
    assert.equal(embed(s,G,'Test','Message').data.footer.text,'2777 Guardian');
    assert.equal(embed(s,H,'Test','Message').data.footer.text,'1352 Sentinel');
    await a.run('setup','brand',{name:'2777 War Council'});
    assert.equal(b.me.nickname,'1352 Sentinel');
    assert.equal(s.settings(H).brand,'1352 Sentinel');
  }finally{s.close();}
});

test('a missing nickname permission or Discord rejection leaves the saved brand unchanged',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);s.configure(G,{brand:'Original'});
    f.me.permissions=new PermissionsBitField(P.ViewChannel);
    await assert.rejects(()=>f.run('setup','brand',{name:'New brand'}),/Change Nickname/);
    assert.equal(f.me.nickname,null);assert.equal(s.settings(G).brand,'Original');
    f.me.permissions=all;
    f.me.setNickname=async()=>{const error=new Error('Denied');error.code=50013;throw error;};
    await assert.rejects(()=>f.run('setup','brand',{name:'New brand'}),/Discord denied/);
    assert.equal(s.settings(G).brand,'Original');
  }finally{s.close();}
});

test('non-admin members cannot rename the bot through setup',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s,G,new PermissionsBitField([P.ChangeNickname,P.ModerateMembers]));
    await assert.rejects(()=>f.run('setup','brand',{name:'Unauthorized'}),/required Discord permission/);
    assert.equal(f.me.nickname,null);assert.equal(s.settings(G).brand,null);
  }finally{s.close();}
});

test('invalid server nicknames do not change Discord or stored settings',async()=>{
  const s=new Store(':memory:');
  try {
    const f=fixture(s);
    for(const name of ['   ','x'.repeat(33)])await assert.rejects(()=>f.run('setup','brand',{name}),/1–32/);
    assert.equal(f.me.nickname,null);assert.equal(s.settings(G).brand,null);
  }finally{s.close();}
});
