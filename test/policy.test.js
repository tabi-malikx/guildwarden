import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection,PermissionsBitField,PermissionFlagsBits as P } from 'discord.js';
import { actor,targetMember,isSafeRole,safeRole,assertPing } from '../src/guards.js';
import { parseDuration,parseUTC,reminderTimes,calculateDKP,withLock } from '../src/util.js';
import { commands,commandPermission } from '../src/catalog.js';
import { SpamWindow } from '../src/automod.js';

test('UTC parsing rejects invalid dates and applies an explicit UTC offset',()=>{
  const now=Date.parse('2026-10-17T00:00:00Z');
  assert.equal(parseUTC('2026-10-18 01:57',now),Date.parse('2026-10-18T01:57:00Z'));
  for(const value of ['2026-02-30 10:00','2026-13-01 10:00','2026-10-18 24:00','18 Oct 2026','2026-10-17 00:00']) assert.throws(()=>parseUTC(value,now));
  assert.equal(parseDuration('10m'),600000);
  for(const value of ['0m','29d','5','-1h','0.5h'])assert.throws(()=>parseDuration(value));
  assert.deepEqual(reminderTimes(600000,0).map(r=>r.minutes),[5,0]);
  assert.equal(calculateDKP(1,1,1,1),20);
});

test('mass mentions require explicit server policy and BOTH actor and bot permissions',()=>{
  const yes=new PermissionsBitField(P.MentionEveryone),no=new PermissionsBitField();
  assert.deepEqual(assertPing({},'none',no,no).allowedMentions,{parse:[]});
  assert.throws(()=>assertPing({allowEveryone:false},'everyone',yes,yes));
  assert.throws(()=>assertPing({allowEveryone:true},'everyone',no,yes));
  assert.throws(()=>assertPing({allowEveryone:true},'everyone',yes,no));
  assert.deepEqual(assertPing({allowEveryone:true},'everyone',yes,yes).allowedMentions,{parse:['everyone']});
  assert.throws(()=>assertPing({},'role',yes,yes));
  assert.deepEqual(assertPing({alertRole:'r'},'role',yes,yes).allowedMentions,{parse:[],roles:['r']});
});

test('self-roles reject elevated powers, channel grants, managed roles and the support role',async()=>{
  const me={roles:{highest:{comparePositionTo:()=>1}}};
  const guild={id:'guild',channels:{cache:new Collection()}};
  const role={id:'role',managed:false,permissions:new PermissionsBitField(P.ViewChannel)};
  assert.equal(isSafeRole(role,guild,me),true);
  assert.equal(isSafeRole({...role,managed:true},guild,me),false);
  assert.equal(isSafeRole({...role,id:'guild'},guild,me),false);
  assert.equal(isSafeRole({...role,permissions:new PermissionsBitField(P.Administrator)},guild,me),false);
  assert.equal(isSafeRole({...role,permissions:new PermissionsBitField(P.ManageGuildExpressions)},guild,me),false);
  assert.equal(isSafeRole({...role,permissions:new PermissionsBitField(P.PinMessages)},guild,me),false);
  guild.channels.cache.set('c',{permissionsFor:()=>new PermissionsBitField(P.ManageMessages)});
  assert.equal(isSafeRole(role,guild,me),false);
  await assert.rejects(()=>safeRole(guild,'support',{supportRole:'support'}));
});

test('runtime permission checks fetch current membership instead of trusting command visibility',async()=>{
  let fetched=false;
  const i={user:{id:'mod'},guild:{members:{fetch:async options=>{fetched=options.force;return {permissions:new PermissionsBitField()};}}}};
  await assert.rejects(()=>actor(i,P.ManageGuild));assert.equal(fetched,true);
});

test('moderation checks the actor hierarchy even when the bot has authority',async()=>{
  const mod={permissions:new PermissionsBitField(P.KickMembers),roles:{highest:{comparePositionTo:()=>0}}};
  const target={roles:{highest:{}}};
  const i={user:{id:'mod'},client:{user:{id:'bot'}},guild:{ownerId:'owner',members:{fetch:async options=>options.user==='mod'?mod:target}}};
  await assert.rejects(()=>targetMember(i,{id:'victim'},P.KickMembers,'kick'),/highest role/);
  await assert.rejects(()=>targetMember(i,{id:'owner'},P.KickMembers,'kick'),/server owner/);
});

test('spam counters do not cross server boundaries',()=>{
  const s=new SpamWindow();
  assert.equal(s.hit('a','u',1,8000,3),false);
  assert.equal(s.hit('a','u',2,8000,3),false);
  assert.equal(s.hit('b','u',3,8000,3),false);
  assert.equal(s.hit('a','u',4,8000,3),true);
  assert.equal(s.hit('a','u',9000,8000,3),false);
});

test('command payloads follow Discord option limits, required ordering, and server-only contexts',()=>{
  assert.equal(new Set(commands.map(c=>c.name)).size,commands.length);
  function options(items) {
    assert.ok(items.length<=25);
    let optional=false;
    assert.equal(new Set(items.map(o=>o.name)).size,items.length);
    for(const option of items) {
      assert.match(option.name,/^[-_a-z0-9]{1,32}$/);
      assert.ok(option.description.length<=100);
      if(option.type===1){options(option.options);continue;}
      if(!option.required)optional=true;
      if(option.required)assert.equal(optional,false,`Required option after optional: ${option.name}`);
    }
  }
  for(const command of commands){assert.deepEqual(command.contexts,[0]);assert.deepEqual(command.integration_types,[0]);options(command.options);}
  for(const name of ['setup','settings','selfrole','announce'])assert.equal(commandPermission.get(name),P.ManageGuild);
  for(const name of ['warn','warnings','removewarn','cases','timeout','untimeout'])assert.equal(commandPermission.get(name),P.ModerateMembers);
});

test('in-flight locks reject duplicate operations and release after an error',async()=>{
  const locks=new Set();let finish;
  const first=withLock(locks,'key',()=>new Promise(resolve=>{finish=resolve;}));
  await assert.rejects(()=>withLock(locks,'key',async()=>{}));
  finish();await first;assert.equal(locks.size,0);
  await assert.rejects(()=>withLock(locks,'key',async()=>{throw new Error('fail');}));
  assert.equal(locks.size,0);
});
