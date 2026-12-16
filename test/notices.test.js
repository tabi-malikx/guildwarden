import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection,PermissionsBitField,PermissionFlagsBits as P,ChannelType } from 'discord.js';
import { Store } from '../src/db.js';
import { parseOffsets,parseNoticeFile,normalizeNotice,downloadNoticeFile,splitNoticeBody,MAX_NOTICES,MAX_UPLOAD_BYTES } from '../src/notice-format.js';
import { deliverNotices } from '../src/notice-delivery.js';
import { noticeCommand } from '../src/notices.js';

const G='10000000000000001',H='10000000000000002',C='20000000000000001',U='30000000000000001';
const NOW=Date.parse('2026-10-22T00:00:00Z');
const all=new PermissionsBitField(P.Administrator);
const row=(overrides={})=>({title:'Pass 7',body:'Full written notice\n@everyone, keep this exact text.',start:NOW+3600000,channel:C,ping:'none',offsets:[],...overrides});

function fixture() {
  const store=new Store(':memory:'),sends=[],replies=[];
  const bot={permissions:all};
  const member={permissions:all,permissionsIn:()=>all};
  const channel={id:C,guildId:G,type:ChannelType.GuildText,permissionsFor:()=>all,send:async data=>{sends.push(data);return {id:`message-${sends.length}`};}};
  const guild={id:G,members:{me:bot,fetchMe:async()=>bot,fetch:async()=>member},roles:{fetch:async()=>({id:'alert'})},channels:{fetch:async()=>channel}};
  const client={guilds:{fetch:async()=>guild}};
  const i={guildId:G,guild,user:{id:U},editReply:async value=>replies.push(value),options:{}};
  return {store,sends,replies,member,channel,guild,client,i};
}

test('CSV preserves complete multiline messages, commas, quotes, and UTF-8',()=>{
  const csv='\uFEFFutc,title,body,channel_id,ping,reminders\r\n2026-10-23 01:57,Pass 7,"Line one, قائد\nHe said ""go"".",'+C+',none,60;15;5\r\n';
  const [data]=parseNoticeFile(csv,'schedule.csv');
  const normalized=normalizeNotice(data,{},NOW);
  assert.equal(normalized.body,'Line one, قائد\nHe said "go".');
  assert.deepEqual(normalized.offsets,[60,15,5]);
  assert.equal(normalized.start,Date.parse('2026-10-23T01:57:00Z'));
});

test('a file of times reuses the leader’s provided title, body, and destination',()=>{
  const rows=parseNoticeFile('2026-10-23 01:57\n2026-10-24 01:57\n','times.txt');
  const defaults={title:'War notice',body:'My own full message.',channel_id:C,reminders:'none'};
  const normalized=rows.map(r=>normalizeNotice(r,defaults,NOW));
  assert.equal(normalized.length,2);
  assert.equal(normalized[1].body,defaults.body);
  assert.deepEqual(normalized[0].offsets,[]);
});

test('bad upload formats, duplicate headers, unknown keys, and oversized batches are rejected',()=>{
  assert.throws(()=>parseNoticeFile('utc,utc\nx,x','bad.csv'));
  assert.throws(()=>parseNoticeFile('utc,password\nx,x','bad.csv'));
  assert.throws(()=>parseNoticeFile('{}','bad.json'));
  assert.throws(()=>parseNoticeFile(JSON.stringify(Array.from({length:1001},()=>({utc:'2026-10-23 01:57'}))),'many.json'));
  assert.throws(()=>normalizeNotice({utc:'2026-02-30 01:00'},{title:'Title',body:'Body',channel_id:C},NOW));
  assert.throws(()=>normalizeNotice({utc:'2026-10-23 01:57',channel_id:20000000000000001},{title:'Title',body:'Body'},NOW));
  assert.throws(()=>normalizeNotice(JSON.parse('{"__proto__":{}}'),{},NOW));
  assert.throws(()=>normalizeNotice({utc:'2026-10-23 01:57'},{title:'Title',body:'a'.repeat(12001),channel_id:C},NOW));
  assert.deepEqual(parseOffsets('60;5;60,15'),[60,15,5]);
  for(const value of ['0','-5','NaN','5;','10081'])assert.throws(()=>parseOffsets(value));
});

test('uploads are fetched only from Discord attachment hosts and enforce actual byte limits',async()=>{
  let calls=0;
  const fakeFetch=async()=>{calls++;return new Response('utc\n2026-10-23 01:57\n');};
  const file={name:'times.csv',size:10,url:'https://cdn.discordapp.com/attachments/server/file/times.csv'};
  assert.match(await downloadNoticeFile(file,fakeFetch),/^utc/);
  for(const url of ['http://cdn.discordapp.com/attachments/a','https://example.com/attachments/a','https://cdn.discordapp.com.evil/attachments/a','https://cdn.discordapp.com/not-attachments/a'])await assert.rejects(()=>downloadNoticeFile({...file,url},fakeFetch));
  assert.equal(calls,1);
  await assert.rejects(()=>downloadNoticeFile(file,async()=>new Response(new Uint8Array(MAX_UPLOAD_BYTES+1))),/exceeds/);
});

test('queue handles 10000 notices per server and rejects excess without partial writes',()=>{
  const s=new Store(':memory:');
  try {
    const rows=Array.from({length:MAX_NOTICES},(_,index)=>row({title:`Notice ${index}`,start:NOW+60000+index*60000,offsets:[30,5]}));
    s.queueNotices(G,U,rows,NOW);
    assert.equal(s.noticeQueueCount(G),10000);
    assert.equal(s.noticeList(G,'queued',10,1000).rows.length,10);
    assert.throws(()=>s.queueNotices(G,U,[row({title:'Too many'})],NOW),/10000|10,000/);
    assert.equal(s.noticeQueueCount(G),10000);
    s.queueNotices(H,U,[row()],NOW);
    assert.equal(s.noticeQueueCount(H),1);
  }finally{s.close();}
});

test('duplicate import rolls back the entire batch and does not duplicate messages',()=>{
  const s=new Store(':memory:');
  try {
    s.queueNotices(G,U,[row()],NOW);
    assert.throws(()=>s.queueNotices(G,U,[row({title:'New row'}),row()],NOW),/duplicate/);
    assert.equal(s.noticeQueueCount(G),1);
    assert.equal(s.noticeList(G,'all').rows[0].title,'Pass 7');
  }finally{s.close();}
});

test('notice records, jobs, and known partial sends survive a database reopen',()=>{
  const dir=mkdtempSync(join(tmpdir(),'notice-test-')),path=join(dir,'state.sqlite');
  try {
    let s=new Store(path);
    s.configure(G,{brand:'My kingdom'});
    const {ids:[id]}=s.queueNotices(G,U,[row()],NOW);
    assert.equal(s.claimNotice(G,id,1,0),true);
    s.recordNoticeParts(G,id,1,0,['message-part-1']);s.close();
    s=new Store(path);s.recoverNoticeJobs();
    assert.equal(s.settings(G).brand,'My kingdom');
    const [job]=s.noticeHistory(G,id);
    assert.equal(job.state,'unknown');assert.deepEqual(JSON.parse(job.messages),['message-part-1']);
    assert.equal(s.claimNotice(G,id,1,0),false);s.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('all queue reads, edits, cancellations, and claims respect server boundaries',()=>{
  const s=new Store(':memory:');
  try {
    const {batch,ids:[id]}=s.queueNotices(G,U,[row()],NOW);
    assert.equal(s.notice(H,id),undefined);
    assert.deepEqual(s.noticeHistory(H,id),[]);
    assert.equal(s.cancelNotice(H,id),0);
    assert.equal(s.cancelNoticeBatch(H,batch),0);
    assert.equal(s.claimNotice(H,id,1,0),false);
    assert.throws(()=>s.editNotice(H,id,1,U,row(),NOW));
    assert.equal(s.noticeList(H,'all').count,0);
    assert.equal(s.noticeQueueCount(G),1);
  }finally{s.close();}
});

test('edits retire old jobs and stale revisions cannot claim or overwrite the new schedule',()=>{
  const s=new Store(':memory:');
  try {
    const {ids:[id]}=s.queueNotices(G,U,[row({offsets:[30]})],NOW);
    s.editNotice(G,id,1,U,row({body:'Updated',start:NOW+7200000,offsets:[15]}),NOW);
    assert.equal(s.claimNotice(G,id,1,0),false);
    assert.throws(()=>s.editNotice(G,id,1,U,row(),NOW),/changed/);
    assert.equal(s.notice(G,id).body,'Updated');
    assert.ok(s.noticeHistory(G,id).filter(j=>j.revision===1).every(j=>j.state==='cancelled'));
    assert.equal(s.claimNotice(G,id,2,0),true);
    assert.throws(()=>s.editNotice(G,id,2,U,row(),NOW),/currently sending/);
  }finally{s.close();}
});

test('written notices send automatically once, preserving all text without accidental mentions',async()=>{
  const f=fixture();
  try {
    const body='a'.repeat(3899)+'🌙'+('Here is the rest.\n@everyone '.repeat(200));
    const {ids:[id]}=f.store.queueNotices(G,U,[row({body})],NOW);
    await deliverNotices(f.client,f.store,NOW+3600000);
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.ok(f.sends.length>1);
    assert.equal(f.sends.map(m=>m.embeds[0].data.description).join(''),body);
    assert.ok(f.sends.every(m=>m.embeds[0].data.description.length<=3900));
    assert.ok(f.sends.every(m=>m.allowedMentions.parse.length===0));
    assert.equal(new Set(f.sends.map(m=>m.nonce)).size,f.sends.length);
    assert.equal(f.store.noticeHistory(G,id)[0].state,'sent');
    assert.equal(f.store.noticeQueueCount(G),0);
    assert.deepEqual(splitNoticeBody(body).join(''),body);
  }finally{f.store.close();}
});

test('reminders precede the full notice and the main notice keeps the supplied message',async()=>{
  const f=fixture();
  try {
    const {ids:[id]}=f.store.queueNotices(G,U,[row({offsets:[30,5]})],NOW);
    await deliverNotices(f.client,f.store,NOW+1800000);
    assert.match(f.sends[0].embeds[0].data.title,/Reminder/);
    await deliverNotices(f.client,f.store,NOW+3300000);
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,3);
    assert.equal(f.sends[2].embeds[0].data.description,row().body);
    assert.ok(f.store.noticeHistory(G,id).every(j=>j.state==='sent'));
  }finally{f.store.close();}
});

test('paused server queues cannot block other servers and resume keeps their records',async()=>{
  const s=new Store(':memory:');
  try {
    s.queueNotices(G,U,Array.from({length:60},(_,n)=>row({title:`Paused ${n}`})),NOW);
    s.queueNotices(H,U,[row()],NOW);
    s.configure(G,{noticePaused:true});
    assert.deepEqual(s.dueNotices(NOW+3600000).map(n=>n.guild),[H]);
    assert.equal(s.noticeQueueCount(G),60);
    s.configure(G,{noticePaused:false});assert.equal(s.dueNotices(NOW+3600000,100).length,61);
  }finally{s.close();}
});

test('old reminders are missed and only a main notice within grace is delivered',async()=>{
  const f=fixture();
  try {
    const {ids:[id]}=f.store.queueNotices(G,U,[row({offsets:[30,5]})],NOW);
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,1);
    assert.deepEqual(f.store.noticeHistory(G,id).map(j=>j.state),['missed','missed','sent']);
    f.store.queueNotices(G,U,[row({title:'Too late'})],NOW);
    await deliverNotices(f.client,f.store,NOW+3600000+16*60000);
    assert.equal(f.sends.length,1);
    assert.equal(f.store.noticeList(G,'failed').rows[0].state,'missed');
  }finally{f.store.close();}
});

test('pausing during an API lookup preserves an unsent notice for resume',async()=>{
  const f=fixture();
  try {
    const {ids:[id]}=f.store.queueNotices(G,U,[row()],NOW);
    f.client.guilds.fetch=async()=>{f.store.configure(G,{noticePaused:true});return f.guild;};
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,0);
    assert.equal(f.store.noticeHistory(G,id)[0].state,'pending');
    f.store.configure(G,{noticePaused:false});f.client.guilds.fetch=async()=>f.guild;
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,1);
  }finally{f.store.close();}
});

test('cancelled batches never send and cancellation affects only their server',async()=>{
  const f=fixture();
  try {
    const {batch}=f.store.queueNotices(G,U,[row(),row({title:'Other'})],NOW);
    assert.equal(f.store.cancelNoticeBatch(H,batch),0);
    assert.equal(f.store.cancelNoticeBatch(G,batch),2);
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,0);assert.equal(f.store.noticeList(G,'cancelled').count,2);
  }finally{f.store.close();}
});

test('revoked creator permissions and mass-mention policies block pending sends',async()=>{
  const f=fixture();
  try {
    const {ids:[id]}=f.store.queueNotices(G,U,[row()],NOW);
    f.member.permissions=new PermissionsBitField();
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,0);assert.equal(f.store.noticeHistory(G,id)[0].state,'blocked');
    f.member.permissions=all;
    const {ids:[other]}=f.store.queueNotices(G,U,[row({ping:'everyone'})],NOW);
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(f.sends.length,0);assert.equal(f.store.noticeHistory(G,other)[0].state,'blocked');
  }finally{f.store.close();}
});

test('a partial long-notice failure retains sent-message IDs and is not automatically retried',async()=>{
  const f=fixture();let calls=0;
  try {
    f.channel.send=async()=>{if(++calls===2)throw new Error('Connection lost');return {id:'first-part'};};
    const {ids:[id]}=f.store.queueNotices(G,U,[row({body:'x'.repeat(6000)})],NOW);
    await deliverNotices(f.client,f.store,NOW+3600000);
    await deliverNotices(f.client,f.store,NOW+3600000);
    assert.equal(calls,2);
    const [job]=f.store.noticeHistory(G,id);
    assert.equal(job.state,'partial');assert.deepEqual(JSON.parse(job.messages),['first-part']);
  }finally{f.store.close();}
});

test('scheduling through the command saves a message without posting it immediately',async()=>{
  const f=fixture();
  try {
    f.store.configure(G,{announcementChannel:C});
    const values={title:'My written mail',body:'Send this exact text later.',utc:new Date(Date.now()+86400000).toISOString().slice(0,16).replace('T',' '),reminders:'none'};
    f.i.options={getSubcommand:()=> 'schedule',getString:key=>values[key]??null,getChannel:()=>null};
    await noticeCommand(f.i,f.store);
    assert.equal(f.sends.length,0);
    assert.equal(f.store.noticeQueueCount(G),1);
    assert.equal(f.store.noticeList(G).rows[0].body,values.body);
  }finally{f.store.close();}
});
