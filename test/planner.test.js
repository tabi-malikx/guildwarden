import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType,MessageFlags,PermissionFlagsBits as P,PermissionsBitField } from 'discord.js';
import { calendarDays,calendarPNG,calendarSVG,monthBounds,monthNumber,selectedUTC } from '../src/calendar.js';
import { Store } from '../src/db.js';
import { dispatchInteraction } from '../src/interactions.js';
import { Planner,plannerEntry } from '../src/planner.js';
import { deliverDue } from '../src/scheduler.js';
import { UserError } from '../src/util.js';

const G='10000000000000001',H='10000000000000002',U='30000000000000001',C='20000000000000001',D='20000000000000002';
const all=new PermissionsBitField(P.Administrator),none=new PermissionsBitField();
function validPanel(payload) {
  for(const card of payload.embeds||[])card.toJSON();
  assert.ok((payload.components||[]).length<=5);
  for(const row of payload.components||[]) {
    const json=row.toJSON();assert.ok(json.components.length<=5);
    for(const item of json.components)if(item.options)assert.ok(item.options.length<=25);
  }
  if(payload.allowedMentions)assert.deepEqual(payload.allowedMentions.parse,[]);
}
function fixture(extra={}) {
  const store=new Store(':memory:'),sent=[],calls=[],channels=new Map();
  let clock=Math.floor(Date.now()/60000)*60000;
  const member={id:U,permissions:all,permissionsIn:()=>all},me={id:'50000000000000001',permissions:all};
  const guild={id:G,members:{me,fetch:async()=>member,fetchMe:async()=>me},channels:{cache:channels,fetch:async id=>channels.get(id)||null}};
  for(const id of [C,D])channels.set(id,{id,guildId:G,type:ChannelType.GuildText,permissionsFor:()=>all,
    send:async data=>{sent.push(data);return{id:`message-${sent.length}`};}});
  store.configure(G,{announcementChannel:C,timelineChannel:D});
  const planner=new Planner({clock:()=>clock,renderCalendar:()=>Buffer.from('test calendar'),...extra});
  function interaction(type,props={}) {
    const i={guildId:G,guild,channelId:C,user:{id:U},memberPermissions:all,deferred:false,replied:false,values:[],
      isChatInputCommand:()=>type==='command',isButton:()=>type==='button',isModalSubmit:()=>type==='modal',isMessageComponent:()=>['button','select'].includes(type),isFromMessage:()=>false,inCachedGuild:()=>true,
      deferReply:async payload=>{assert.equal(i.deferred||i.replied,false);assert.equal(payload.flags,MessageFlags.Ephemeral);i.deferred=true;calls.push(['deferReply',payload]);},
      deferUpdate:async()=>{assert.equal(i.deferred||i.replied,false);i.deferred=true;calls.push(['deferUpdate']);},
      showModal:async modal=>{assert.equal(i.deferred||i.replied,false);i.replied=true;i.modal=modal.toJSON();calls.push(['modal',i.modal]);},
      editReply:async payload=>{assert.equal(i.deferred||i.replied,true);if(typeof payload==='object')validPanel(payload);i.last=payload;calls.push(['editReply',payload]);},
      reply:async payload=>{assert.equal(i.deferred||i.replied,false);assert.equal(payload.flags,MessageFlags.Ephemeral);i.replied=true;i.last=payload;calls.push(['reply',payload]);},
      followUp:async payload=>{assert.equal(payload.flags,MessageFlags.Ephemeral);i.last=payload;calls.push(['followUp',payload]);},...props};
    return i;
  }
  const current=()=>[...planner.drafts.values()].at(-1);
  async function open(kind='event',values={}) {
    const i=interaction('command',{commandName:kind,options:{getSubcommand:()=>kind==='event'?'create':'schedule',getString:key=>values[key]??null,getChannel:key=>channels.get(values[key])||null}});
    await planner.handle(i,store);return i;
  }
  async function submit(fields={title:'Pass 7 opens',body:'Follow rally leaders.'},props={}) {
    const i=interaction('modal',{customId:planner.id(current(),'details'),fields:{getTextInputValue:key=>fields[key]},...props});
    await planner.handle(i,store);return i;
  }
  async function step(action,value,props={}) {
    const i=interaction(value===undefined?'button':'select',{customId:planner.id(current(),action),values:value===undefined?[]:[value],...props});
    await planner.handle(i,store);return i;
  }
  async function futureDate() {
    const target=new Date(clock+3*86400000);
    while(monthNumber(current().year,current().month)<monthNumber(target.getUTCFullYear(),target.getUTCMonth()))await step('next-month');
    await step(target.getUTCDate()<=16?'day-a':'day-b',String(target.getUTCDate()));
  }
  async function ready(kind='event',values={}) {
    await open(kind,{title:'Pass 7 opens',...(kind==='event'?{details:'Follow rally leaders.'}:{}),...values});
    if(current().stage==='details')await submit({title:current().title||'Pass 7 opens',body:current().body||'Follow rally leaders.'});
    await futureDate();await step('hour','1');await step('minute-40','57');return current();
  }
  return {store,planner,guild,member,me,channels,sent,calls,interaction,current,open,submit,step,ready,futureDate,now:()=>clock,advance:ms=>{clock+=ms;}};
}

test('calendar handles leap days, year transitions, and the scheduling horizon in UTC',()=>{
  const now=Date.parse('2028-02-28T23:30:00Z');
  assert.equal(calendarDays(2028,1,now).length,29);
  assert.equal(calendarDays(2027,1,now).length,28);
  const days=calendarDays(2028,1,now);
  assert.equal(days[26].enabled,false);assert.equal(days[27].enabled,true);assert.equal(days[28].iso,'2028-02-29');
  assert.match(days[28].label,/Tue.*29.*February/);
  assert.deepEqual(monthBounds(Date.parse('2026-12-31T12:00Z')),{min:monthNumber(2026,11),max:monthNumber(2028,0)});
  assert.equal(calendarDays(2029,2,now).some(day=>day.enabled),false);
  assert.equal(selectedUTC({date:'2028-02-29',hour:1,minute:57},now),Date.parse('2028-02-29T01:57Z'));
  for(const d of [{date:null,hour:1,minute:57},{date:'2028-02-30',hour:1,minute:57},{date:'2028-02-28',hour:23,minute:30},{date:'2029-03-01',hour:1,minute:57},{date:'2028-02-29',hour:24,minute:57}])assert.throws(()=>selectedUTC(d,now));
});

test('calendar produces a portable PNG and a six-row calendar without clipping the footer',()=>{
  const now=Date.parse('2026-08-01T00:00Z');
  const png=calendarPNG(2026,7,'2026-08-31',now);
  assert.equal(png.subarray(1,4).toString(),'PNG');
  assert.equal(png.readUInt32BE(16),840);assert.equal(png.readUInt32BE(20),570);
  const svg=calendarSVG(2026,7,'2026-08-31',now);
  assert.match(svg,/y="472"[^>]*>31<\/text>/);assert.match(svg,/y="530"/);
});

test('event setup asks for headline and body before date, time and the final yes/no choice',async()=>{
  const f=fixture();
  try {
    const i=f.interaction('command',{commandName:'event',options:{getSubcommand:()=> 'create',getString:()=>null,getChannel:()=>null}});
    await dispatchInteraction(i,f.store,{planner:f.planner});
    assert.equal(f.calls[0][0],'modal');assert.equal(i.deferred,false);
    assert.equal(f.current().stage,'details');
    assert.deepEqual(i.modal.components.map(label=>label.label),['Headline','Body of event']);
    assert.ok(i.modal.components.every(label=>label.component.required));
    await assert.rejects(()=>f.step('finish-none'),/Choose a date and time/);
    await f.submit();assert.equal(f.current().stage,'calendar');
    await f.futureDate();assert.equal(f.current().stage,'time');
    const time=f.planner.view(f.current(),f.store);
    assert.equal(time.components.length,5);
    assert.equal(time.components[0].toJSON().components[0].options.length,24);
    await f.step('hour','1');assert.equal(f.current().stage,'time');
    const ping=await f.step('minute-40','57');assert.equal(f.current().stage,'ping');
    const labels=ping.last.components[0].toJSON().components.map(item=>item.label);
    assert.deepEqual(labels,['Yes, ping everyone','No ping','← Time','Cancel']);
    assert.equal(f.sent.length,0);assert.equal(f.store.events(G).length,0);
    await f.step('finish-none');assert.equal(f.current().status,'done');assert.equal(f.sent.length,0);
    assert.equal(f.store.events(G).length,1);
  }finally{f.store.close();}
});

test('competing yes/no clicks save once and the full event text sends only when its exact UTC time is due',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{allowEveryone:true});
    const draft=await f.ready();
    assert.equal(draft.minute,57);assert.equal(draft.hour,1);
    assert.equal(f.store.events(G).length,0);assert.equal(f.sent.length,0);
    const attempts=await Promise.allSettled([f.planner.handle(f.interaction('button',{customId:f.planner.id(draft,'finish-none')}),f.store),f.planner.handle(f.interaction('button',{customId:f.planner.id(draft,'finish-everyone')}),f.store)]);
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(f.sent.length,0);assert.equal(f.store.events(G).length,1);
    const row=f.store.events(G)[0];assert.equal(row.channel,D);assert.equal(row.details,draft.body);
    assert.equal(new Date(row.start).toISOString().slice(11,16),'01:57');
    assert.equal(row.delivery,'scheduled');assert.equal(row.ping,'none');assert.deepEqual(f.store.reminderStatus(G,row.id).map(r=>r.minutes),[0]);
    const client={guilds:{fetch:async()=>f.guild}};
    await deliverDue(client,f.store,row.start-1);assert.equal(f.sent.length,0);
    await deliverDue(client,f.store,row.start);assert.equal(f.sent.length,1);
    const sent=f.sent[0];assert.equal(sent.embeds[0].data.title,draft.title);assert.equal(sent.embeds[0].data.description,draft.body);
    assert.equal(sent.components.length,0);assert.equal(sent.enforceNonce,true);assert.deepEqual(sent.allowedMentions.parse,[]);
    await deliverDue(client,f.store,row.start);assert.equal(f.sent.length,1);
    assert.equal(f.store.event(G,row.id).message,'message-1');
  }finally{f.store.close();}
});

test('written notices stay private until confirmation and are queued for later delivery',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{allowEveryone:true,noticeReminders:'60;15;5'});
    const draft=await f.ready('notice',{destination:'timeline',body:'Full written notice. '.repeat(190)});
    assert.equal(draft.channel,D);assert.equal(f.store.noticeQueueCount(G),0);assert.equal(f.sent.length,0);
    await f.step('finish-everyone');
    assert.equal(f.store.noticeQueueCount(G),1);assert.equal(f.store.noticeQueueCount(H),0);assert.equal(f.sent.length,0);
    const row=f.store.noticeList(G,'queued').rows[0];
    assert.equal(row.body,draft.body);assert.equal(row.body.length,3990);assert.equal(row.channel,D);assert.equal(new Date(row.start).getUTCMinutes(),57);assert.equal(row.ping,'everyone');
    assert.deepEqual(f.store.noticeHistory(G,row.id).map(j=>j.minutes),[60,15,5,0]);
    await assert.rejects(()=>f.step('finish-none'),/already submitted/);
  }finally{f.store.close();}
});

test('drafts reject another owner/server, stale panels, expired sessions, and revoked permissions',async()=>{
  const f=fixture();
  try {
    await f.open();await f.submit();const id=f.planner.id(f.current(),'today');
    await assert.rejects(()=>f.planner.handle(f.interaction('button',{customId:id,user:{id:'someone-else'}}),f.store),/Only the person/);
    await assert.rejects(()=>f.planner.handle(f.interaction('button',{customId:id,guildId:H}),f.store),/same server/);
    await assert.rejects(()=>f.planner.handle(f.interaction('button',{customId:id,memberPermissions:none}),f.store),/Manage Server/);
    await f.step('today');
    await assert.rejects(()=>f.planner.handle(f.interaction('button',{customId:id}),f.store),/older version/);
    const latest=f.planner.id(f.current(),'hour');
    const restarted=new Planner();
    await assert.rejects(()=>restarted.handle(f.interaction('button',{customId:latest}),f.store),/expired or the bot restarted/);
    f.advance(30*60000);
    await assert.rejects(()=>f.planner.handle(f.interaction('button',{customId:latest}),f.store),/expired/);
    assert.equal(f.store.events(G).length,0);assert.equal(f.store.noticeQueueCount(G),0);
  }finally{f.store.close();}
});

test('confirmation rechecks current staff authority, destination membership, and mention policy',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{allowEveryone:true});
    const draft=await f.ready('notice');
    f.member.permissions=none;
    await assert.rejects(()=>f.step('finish-none'),/required Discord permission/);
    assert.equal(draft.status,'editing');assert.equal(f.store.noticeQueueCount(G),0);
    f.member.permissions=all;
    f.channels.get(C).guildId=H;
    await assert.rejects(()=>f.step('finish-none'),/in this server/);
    f.channels.get(C).guildId=G;
    f.store.configure(G,{allowEveryone:false});
    assert.equal(f.planner.view(draft,f.store).components[0].toJSON().components[0].disabled,true);
    await assert.rejects(()=>f.step('finish-everyone'),/Enable @everyone/);
    assert.equal(draft.status,'editing');assert.equal(f.sent.length,0);assert.equal(f.store.noticeQueueCount(G),0);
  }finally{f.store.close();}
});

test('past times stay editable and cancellation writes nothing',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{noticeReminders:'none'});
    await f.open('notice',{channel:D});await f.submit();await f.step('today');
    await f.step('hour','0');const invalid=await f.step('minute-0','0');
    assert.match(invalid.last.embeds[0].data.description,/at least 1 minute/);
    assert.equal(f.current().stage,'time');
    await f.step('back');await f.futureDate();await f.step('hour','1');await f.step('minute-40','57');await f.step('finish-none');
    const row=f.store.noticeList(G,'queued').rows[0];
    assert.deepEqual(f.store.noticeHistory(G,row.id).map(j=>j.minutes),[0]);assert.equal(row.channel,D);
    await f.open();await f.submit();await f.step('cancel');
    assert.equal(f.store.events(G).length,0);assert.equal(f.store.noticeQueueCount(G),1);assert.equal(f.sent.length,0);
  }finally{f.store.close();}
});

test('a publication failure cannot be resubmitted from the same panel',async()=>{
  let attempts=0;
  const f=fixture({scheduleEventFn:async()=>{attempts++;throw new UserError('Simulated failure');}});
  try {
    await f.ready();
    await assert.rejects(()=>f.step('finish-none'),/Simulated failure/);
    assert.equal(f.current().status,'failed');
    await assert.rejects(()=>f.step('finish-none'),/already submitted/);assert.equal(attempts,1);
  }finally{f.store.close();}
});

test('planner routing accepts selects and modal submissions and preserves legacy RSVP buttons',async()=>{
  const f=fixture();
  try {
    const started=await f.open('notice');
    assert.equal(started.deferred,false);assert.equal(started.modal.components.length,2);
    const modal=f.interaction('modal',{customId:f.planner.id(f.current(),'details'),fields:{getTextInputValue:key=>key==='title'?'Ark':'Bring your marches.'}});
    await dispatchInteraction(modal,f.store,{planner:f.planner});assert.equal(f.current().stage,'calendar');
    const available=calendarDays(f.current().year,f.current().month,f.now()).find(day=>day.enabled);
    const select=f.interaction('select',{customId:f.planner.id(f.current(),available.day<=16?'day-a':'day-b'),values:[String(available.day)]});
    await dispatchInteraction(select,f.store,{planner:f.planner});assert.equal(f.current().date,available.iso);
    const row=f.store.createEvent(G,D,'Existing event','',f.now()+86400000,'none',U);
    const button=f.interaction('button',{customId:`event:${row.id}:going`});
    await dispatchInteraction(button,f.store,{planner:f.planner});
    assert.match(button.last,/RSVP saved/);assert.equal(f.store.roster(G,row.id)[0].user,U);
    const manual=f.interaction('command',{commandName:'event',options:{getSubcommand:()=> 'create',getString:key=>key==='utc'?'2027-01-01 01:57':null}});
    assert.equal(plannerEntry(manual),null);
  }finally{f.store.close();}
});

test('all 60 minute numbers are directly visible and either hour/minute selection order works',async()=>{
  const f=fixture();
  try {
    await f.open();await f.submit();await f.futureDate();
    const view=f.planner.view(f.current(),f.store);
    const minutes=view.components.slice(1,4).flatMap(row=>row.toJSON().components[0].options.map(option=>Number(option.value)));
    assert.deepEqual(minutes,Array.from({length:60},(_,n)=>n));
    await f.step('minute-20','21');assert.equal(f.current().stage,'time');
    await f.step('hour','1');assert.equal(f.current().stage,'ping');assert.equal(f.current().minute,21);
    await f.step('back');assert.equal(f.current().stage,'time');
    assert.equal(f.current().hour,null);assert.equal(f.current().minute,null);
  }finally{f.store.close();}
});

test('an unconfigured server uses the invoking channel and staff can still supply a title and details',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{timelineChannel:null,announcementChannel:null});
    const d=await f.ready('event',{title:'Ruins',details:'Stage at the marker.'});
    assert.equal(d.channel,C);assert.equal(d.title,'Ruins');assert.equal(d.body,'Stage at the marker.');
    assert.equal(f.calls.some(call=>call[0]==='modal'),true);
    await f.step('finish-none');
    const event=f.store.events(G)[0];assert.equal(event.channel,C);assert.equal(event.title,'Ruins');assert.equal(event.details,d.body);
  }finally{f.store.close();}
});

test('a 4000-character event body is kept intact and the everyone choice pings only at delivery',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{allowEveryone:true});
    const body='🚩 @everyone\n'.padEnd(3999,'x')+'!';
    const d=await f.ready('event',{title:'Pass 8 headline',details:body});
    await f.step('finish-everyone');assert.equal(f.sent.length,0);
    const row=f.store.events(G)[0];
    const client={guilds:{fetch:async()=>f.guild}};
    await deliverDue(client,f.store,row.start);
    assert.equal(f.sent.length,1);assert.equal(f.sent[0].content,'@everyone');
    assert.deepEqual(f.sent[0].allowedMentions,{parse:['everyone']});
    assert.equal(f.sent[0].embeds[0].data.description,body);assert.equal(body.length,4000);
    assert.equal(f.sent[0].embeds[0].data.title,d.title);
    await deliverDue(client,f.store,row.start+1000);assert.equal(f.sent.length,1);
  }finally{f.store.close();}
});

test('empty event headlines or bodies keep the form unsaved and a cancelled queued event never posts',async()=>{
  const f=fixture();
  try {
    await f.open();
    for(const fields of [{title:'',body:'Instructions'},{title:'Pass 7',body:'   '}])await assert.rejects(()=>f.submit(fields),/headline and body/);
    assert.equal(f.current().stage,'details');assert.equal(f.store.events(G).length,0);
    await f.submit();await f.futureDate();await f.step('hour','1');await f.step('minute-0','3');await f.step('finish-none');
    const row=f.store.events(G)[0];assert.equal(new Date(row.start).getUTCMinutes(),3);
    f.store.cancelEvent(G,row.id);
    await deliverDue({guilds:{fetch:async()=>f.guild}},f.store,row.start);
    assert.equal(f.sent.length,0);assert.equal(f.store.reminderStatus(G,row.id)[0].state,'cancelled');
  }finally{f.store.close();}
});
