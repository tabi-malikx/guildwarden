import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection,PermissionsBitField,PermissionFlagsBits as P,ChannelType } from 'discord.js';
import { Store } from '../src/db.js';
import { deliverDue } from '../src/scheduler.js';
import { ticketAction } from '../src/panels.js';
import { handleCommand,handleButton } from '../src/handlers.js';

const all=new PermissionsBitField(P.Administrator);
function eventFixture() {
  const store=new Store(':memory:');
  const sends=[];
  const member={permissions:all,permissionsIn:()=>all};
  const bot={permissions:all};
  const channel={id:'channel',guildId:'a',type:ChannelType.GuildText,permissionsFor:()=>all,send:async message=>{sends.push(message);return{id:'message'};}};
  const guild={id:'a',members:{me:bot,fetch:async()=>member,fetchMe:async()=>bot},channels:{fetch:async()=>channel}};
  const client={guilds:{fetch:async()=>guild}};
  return {store,sends,member,bot,channel,guild,client};
}

test('scheduled reminders send once with explicit ping policy and stable deduplication nonce',async()=>{
  const f=eventFixture();
  try {
    f.store.configure('a',{allowEveryone:true});
    const e=f.store.createEvent('a','channel','Pass 7','Instructions',6000000,'everyone','mod',0);
    await deliverDue(f.client,f.store,4200000);
    await deliverDue(f.client,f.store,4200000);
    assert.equal(f.sends.length,1);
    assert.equal(f.sends[0].content,'@everyone');
    assert.deepEqual(f.sends[0].allowedMentions,{parse:['everyone']});
    assert.equal(f.sends[0].nonce,`${e.id}-30`);
    assert.equal(f.sends[0].enforceNonce,true);
    assert.equal(f.store.reminderStatus('a',e.id)[0].state,'sent');
  }finally{f.store.close();}
});

test('a reminder is blocked if its creator loses server management permission',async()=>{
  const f=eventFixture();
  try {
    const e=f.store.createEvent('a','channel','Ruins','',6000000,'none','mod',0);
    f.member.permissions=new PermissionsBitField();
    await deliverDue(f.client,f.store,4200000);
    assert.equal(f.sends.length,0);
    assert.equal(f.store.reminderStatus('a',e.id)[0].state,'blocked');
  }finally{f.store.close();}
});

test('revoking everyone policy before a reminder prevents the mass ping',async()=>{
  const f=eventFixture();
  try {
    const e=f.store.createEvent('a','channel','Ark','',6000000,'everyone','mod',0);
    await deliverDue(f.client,f.store,4200000);
    assert.equal(f.sends.length,0);
    assert.equal(f.store.reminderStatus('a',e.id)[0].state,'failed');
  }finally{f.store.close();}
});

test('ambiguous Discord send failures are recorded and not automatically repeated',async()=>{
  const f=eventFixture();let attempts=0;
  try {
    f.channel.send=async()=>{attempts++;throw new Error('Simulated connection failure');};
    const e=f.store.createEvent('a','channel','Ruins','',6000000,'none','mod',0);
    await deliverDue(f.client,f.store,4200000);
    await deliverDue(f.client,f.store,4200000);
    assert.equal(attempts,1);
    assert.equal(f.store.reminderStatus('a',e.id)[0].state,'failed');
  }finally{f.store.close();}
});

test('late pre-event reminders are skipped once the event has started',async()=>{
  const f=eventFixture();
  try {
    const e=f.store.createEvent('a','channel','Ruins','',6000000,'none','mod',0);
    await deliverDue(f.client,f.store,6000000);
    assert.equal(f.sends.length,1);
    assert.deepEqual(f.store.reminderStatus('a',e.id).map(r=>r.state),['missed','missed','sent']);
  }finally{f.store.close();}
});

function ticketFixture() {
  const store=new Store(':memory:'),replies=[];
  store.configure('a',{ticketCategory:'category',supportRole:'support'});
  let channelPayload;
  const member={permissions:new PermissionsBitField(),roles:{cache:new Collection()}};
  const channel={id:'ticket',guildId:'a',type:ChannelType.GuildText,send:async()=>{},delete:async()=>{},
    permissionsFor:()=>all,permissionOverwrites:{edit:async()=>{}},messages:{fetch:async()=>new Collection()}};
  const bot={id:'bot',permissions:all};
  const guild={id:'a',members:{fetchMe:async()=>bot,fetch:async()=>member},roles:{fetch:async()=>({id:'support'})},
    channels:{fetch:async id=>id==='category'?{id:'category',type:ChannelType.GuildCategory,permissionsFor:()=>all}:null,
      create:async payload=>{channelPayload=payload;return channel;}}};
  const i={guildId:'a',channelId:'ticket',user:{id:'user12345678'},guild,channel,editReply:async payload=>replies.push(payload),options:{getBoolean:()=>false}};
  return {store,i,member,channel,replies,payload:()=>channelPayload};
}

test('ticket creation uses explicit private overwrites and persists the opener',async()=>{
  const f=ticketFixture();
  try {
    await ticketAction(f.i,f.store,'open');
    const p=f.payload();
    assert.equal(p.parent,'category');
    assert.deepEqual(p.permissionOverwrites.map(o=>o.id),['a','bot','user12345678','support']);
    assert.deepEqual(p.permissionOverwrites[0].deny,[P.ViewChannel]);
    assert.equal(f.store.ticket('a','ticket').opener,'user12345678');
    assert.equal(f.store.ticket('b','ticket'),undefined);
  }finally{f.store.close();}
});

test('outsiders cannot close tickets or download their transcripts',async()=>{
  const f=ticketFixture();
  try {
    f.store.addTicket('a','ticket','someone-else','support');
    await assert.rejects(()=>ticketAction(f.i,f.store,'close'),/opener|support/);
    await assert.rejects(()=>ticketAction(f.i,f.store,'transcript'),/opener|support/);
    assert.equal(f.store.ticket('a','ticket').status,'open');
  }finally{f.store.close();}
});

test('ticket opener can close and export but cannot delete the channel',async()=>{
  const f=ticketFixture();
  try {
    f.store.addTicket('a','ticket',f.i.user.id,'support');
    await ticketAction(f.i,f.store,'close');
    assert.equal(f.store.ticket('a','ticket').status,'closed');
    await ticketAction(f.i,f.store,'transcript');
    assert.equal(f.replies.at(-1).files[0].name,'ticket-ticket.txt');
    await assert.rejects(()=>ticketAction(f.i,f.store,'delete'),/support/);
  }finally{f.store.close();}
});

test('staff cannot delete a closed ticket without the explicit confirm flag',async()=>{
  const f=ticketFixture();
  try {
    f.member.roles.cache.set('support',{});
    f.store.addTicket('a','ticket','someone-else','support');
    f.store.ticketStatus('a','ticket','closed');
    await assert.rejects(()=>ticketAction(f.i,f.store,'delete'),/confirm:true/);
  }finally{f.store.close();}
});

test('runtime command routing denies moderation and staff event actions to non-staff',async()=>{
  const f=ticketFixture();
  try {
    f.i.commandName='ban';
    await assert.rejects(()=>handleCommand(f.i,f.store),/required Discord permission/);
    f.i.commandName='event';f.i.options.getSubcommand=()=> 'create';
    await assert.rejects(()=>handleCommand(f.i,f.store),/required Discord permission/);
  }finally{f.store.close();}
});

test('event buttons cannot RSVP to another server’s event',async()=>{
  const f=ticketFixture();
  try {
    const e=f.store.createEvent('b','channel','Private event','',Date.now()+600000,'none','mod');
    f.i.customId=`event:${e.id}:going`;
    await assert.rejects(()=>handleButton(f.i,f.store),/unavailable in this server/);
    assert.equal(f.store.roster('b',e.id).length,0);
  }finally{f.store.close();}
});
