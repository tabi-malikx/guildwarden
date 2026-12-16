import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync,mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Collection,PermissionFlagsBits as P,PermissionsBitField,ChannelType,MessageFlags } from 'discord.js';
import { unzipSync,zipSync,strToU8 } from 'fflate';
import { Store } from '../src/db.js';
import { canonicalHeading,normalizeKvkRows,metricNumber,governorId,validateXlsxArchive } from '../src/kvk-format.js';
import { downloadKvkFile,importKvkWorkbook } from '../src/kvk-import.js';
import { kvkCardPages,kpBadge,reached } from '../src/kvk-cards.js';
import { kvkCommand,governorCommand,kvkPage } from '../src/kvk.js';
import { handleCommand } from '../src/handlers.js';
import { dispatchInteraction } from '../src/interactions.js';
import { commands,commandPermission } from '../src/catalog.js';

const G='10000000000000001',H='10000000000000002',U='30000000000000001',C='20000000000000001',D='20000000000000002',S='20000000000000009';
const all=new PermissionsBitField(P.Administrator),none=new PermissionsBitField();
const headers=['Governor ID','Governor Name','Power','Power Diff','KP Requirements','KP','T4','T5','Acclaim','Healed','Dead Requirements','Total Dead','KP Reached','Dead Reached','DKP','Performance Tag'];
const alternate=['Gov ID','Name','Current Power','Start Power','Power Change','T4 Kills','T5 Kills','Dead Required','Dead','Kill Points Required','KP (T4+T5)','Healed','Acclaim','Trade Ratio','DKP','Reached KP','Reached Dead'];
const standardRow=['12345678','Example Whale',80000000,-10000000,100000000,200000000,6000000,7000000,1200000,2300000,550000,650000,2,650000/550000,57050000,'Excellent'];
const secondRow=['12345678','Example Whale',80000000,90000000,-10000000,6000000,7000000,550000,650000,100000000,200000000,2300000,1200000,20,57050000,2,650000/550000];
const snapshot=()=>normalizeKvkRows([headers,standardRow]);
const xlsx=readFileSync(new URL('../examples/kvk-example.xlsx',import.meta.url));
const attachment=bytes=>({name:'PRIVATE-SECRET.xlsx',url:'https://cdn.discordapp.com/attachments/1/2/source.xlsx',size:bytes.length});
const fetchWorkbook=async()=>new Response(xlsx);
function valid(payload) {
  for(const e of payload.embeds||[]) {
    const json=e.toJSON();assert.ok((json.fields||[]).length<=25);
    const size=(json.title||'').length+(json.description||'').length+(json.footer?.text||'').length+(json.fields||[]).reduce((n,f)=>n+f.name.length+f.value.length,0);
    assert.ok(size<=6000,`Embed size ${size}`);
    for(const f of json.fields||[]){assert.ok(f.name.length<=256);assert.ok(f.value.length<=1024);}
  }
  for(const row of payload.components||[])row.toJSON();
  if(payload.allowedMentions)assert.deepEqual(payload.allowedMentions.parse,[]);
}
function fixture(store=new Store(':memory:'),guildId=G) {
  const replies=[],messages=[],channels=new Collection(),denied=new Set();
  const member={id:U,permissions:all,permissionsIn:()=>all},me={id:'50000000000000001',permissions:all},everyone={id:guildId};
  const guild={id:guildId,roles:{everyone},members:{me,fetch:async()=>member,fetchMe:async()=>me},channels:{cache:channels,fetch:async id=>channels.get(id)||null}};
  for(const id of [C,D,S])channels.set(id,{id,guildId,type:ChannelType.GuildText,isTextBased:()=>true,isSendable:()=>true,
    permissionsFor:who=>(who===everyone||who===guildId)?(id===S?none:all):who===member&&denied.has(id)?none:all,
    send:async data=>{messages.push({channel:id,data});return{id:'posted',url:'https://discord.com/channels/test/posted'};}});
  const i={guildId,guild,channelId:S,user:{id:U},memberPermissions:all,customId:'',values:[],deferred:true,replied:false,
    inCachedGuild:()=>true,isChatInputCommand:()=>true,isButton:()=>false,isModalSubmit:()=>false,isMessageComponent:()=>false,isAutocomplete:()=>false,
    editReply:async payload=>{if(typeof payload==='object')valid(payload);replies.push(payload);},
    deferUpdate:async()=>{i.deferred=true;},deferReply:async payload=>{assert.equal(payload.flags,MessageFlags.Ephemeral);i.deferred=true;},
    followUp:async payload=>{assert.equal(payload.flags,MessageFlags.Ephemeral);replies.push(payload);},reply:async payload=>replies.push(payload)};
  function options(action,values={}) {
    i.options={getSubcommand:()=>action,getString:key=>values[key]??null,getBoolean:key=>values[key]??null,getInteger:key=>values[key]??null,
      getChannel:key=>typeof values[key]==='object'?values[key]:channels.get(values[key])||null,getAttachment:key=>values[key]??null,getFocused:()=>values.focused??''};
  }
  function save(name='Wind KvK',channel=C,stats=snapshot()) {return store.importKvk(guildId,{name,channel,source:S,snapshot:stats,filename:'PRIVATE-SECRET.xlsx',actor:U});}
  return {store,i,guild,member,me,channels,denied,replies,messages,options,save};
}

test('both supplied heading layouts map to the same metrics and arbitrary extra columns are retained',()=>{
  const a=snapshot(),b=normalizeKvkRows([['KvK report'],[],[...alternate,'Alliance'],[...secondRow,'77Wv']]);
  function metrics(data){return Object.fromEntries(data.columns.map((c,n)=>[c.key,data.players[0].values[n]]));}
  const am=metrics(a),bm=metrics(b);
  for(const key of ['governor_id','name','power','power_change','kp_required','kp','t4_kills','t5_kills','dead_required','dead','healed','acclaim','dkp'])assert.equal(am[key],bm[key],key);
  assert.equal(b.headerRow,3);assert.equal(bm.trade_ratio,'20');assert.equal(bm.extra_17,'77Wv');
  assert.equal(canonicalHeading(' Kill Points Required '),'kp_required');
  const id='000123456789012345678901';assert.equal(governorId(id),id);
  assert.equal(metricNumber('1,200,000'),1200000);assert.equal(metricNumber('2.5M'),2500000);assert.equal(metricNumber('(25,000)'),-25000);
});

test('invalid/duplicate IDs, ambiguous headings and formula errors reject an import instead of dropping rows',()=>{
  assert.throws(()=>normalizeKvkRows([headers,standardRow,standardRow]),/appears twice/);
  assert.throws(()=>normalizeKvkRows([headers,['not-an-id',...standardRow.slice(1)]]),/Row 2/);
  assert.throws(()=>normalizeKvkRows([['Name','Power'],['A',1]]),/No governor table/);
  assert.throws(()=>normalizeKvkRows([[...headers,'Current Power'],[...standardRow,1]]),/Two columns/);
  const bad=[...standardRow];bad[5]='#DIV/0!';assert.throws(()=>normalizeKvkRows([headers,bad]),/formula errors/);
  const missing=[...standardRow];missing[0]='';assert.throws(()=>normalizeKvkRows([headers,missing]),/no Governor ID/);
  const zero=[...standardRow];zero[5]=0;assert.equal(normalizeKvkRows([headers,zero]).players[0].values[5],'0');
});

test('the real XLSX workbook imports both worksheet layouts, cached formulas and text IDs',async()=>{
  const a=await importKvkWorkbook(attachment(xlsx),'Standard',{fetchFile:fetchWorkbook});
  const b=await importKvkWorkbook(attachment(xlsx),'Alternate',{fetchFile:fetchWorkbook});
  assert.equal(a.players.length,2);assert.equal(b.players.length,2);
  assert.equal(a.players[1].id,'00098765');
  assert.equal(a.players[0].values[a.columns.findIndex(c=>c.key==='kp_reached')],'2');
  assert.equal(b.players[0].values[b.columns.findIndex(c=>c.key==='trade_ratio')],'20');
  await assert.rejects(()=>importKvkWorkbook(attachment(xlsx),undefined,{fetchFile:fetchWorkbook}),/Several sheets/);
  await assert.rejects(()=>importKvkWorkbook(attachment(xlsx),'Wrong tab',{fetchFile:fetchWorkbook}),/worksheet was not found/);
});

test('attachment downloads reject external hosts, wrong extensions, excessive bytes and invalid ZIPs',async()=>{
  let fetched=false;
  await assert.rejects(()=>downloadKvkFile({...attachment(xlsx),url:'https://example.com/private.xlsx'},async()=>{fetched=true;}),/directly/);
  assert.equal(fetched,false);
  await assert.rejects(()=>downloadKvkFile({...attachment(xlsx),name:'macro.xlsm'}),/xlsx/);
  await assert.rejects(()=>downloadKvkFile(attachment(xlsx),async()=>new Response(Buffer.alloc(5*1024*1024+1))),/exceeds 5 MB/);
  assert.throws(()=>validateXlsxArchive(Buffer.from('not an excel file')),/XLSX/);
  const expanded=Buffer.from(xlsx);const central=expanded.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));expanded.writeUInt32LE(30*1024*1024,central+24);
  assert.throws(()=>validateXlsxArchive(expanded),/25 MB/);
  const wrong=zipSync({'random.txt':strToU8('not excel')});assert.throws(()=>validateXlsxArchive(wrong),/xlsx/);
  const contents=unzipSync(xlsx);assert.ok(contents['xl/workbook.xml']);
});

test('one upload at a time bounds parsing memory and a failed upload releases the importer',async()=>{
  let release;const waiting=new Promise(resolve=>{release=resolve;});
  const first=importKvkWorkbook(attachment(xlsx),'Standard',{fetchFile:async()=>{await waiting;return new Response(xlsx);}});
  await assert.rejects(()=>importKvkWorkbook(attachment(xlsx),'Standard',{fetchFile:fetchWorkbook}),/Another Excel/);
  release();assert.equal((await first).players.length,2);
  await assert.rejects(()=>importKvkWorkbook(attachment(Buffer.from('bad')),'Standard',{fetchFile:async()=>new Response('bad')}),/XLSX/);
  assert.equal((await importKvkWorkbook(attachment(xlsx),'Standard',{fetchFile:fetchWorkbook})).players.length,2);
});

test('private uploads link only the selected stats channel and never post or expose the Excel source',async()=>{
  const f=fixture();
  try {
    f.i.commandName='kvk';f.options('upload',{name:'Wind KvK',file:attachment(xlsx),channel:C});
    await kvkCommand(f.i,f.store,{importWorkbook:async()=>snapshot()});
    const kvk=f.store.kvkByChannel(G,C);assert.equal(kvk.source_channel,S);assert.equal(f.store.kvkByChannel(G,S),undefined);
    assert.equal(f.messages.length,0);
    f.i.commandName='id';f.i.channelId=C;f.options(null,{governor_id:'12345678'});await handleCommand(f.i,f.store);
    assert.equal(f.messages.length,1);assert.equal(f.messages[0].channel,C);
    const card=f.messages[0].data,text=JSON.stringify(card);valid(card);
    assert.match(text,/Whale Mode/);assert.match(text,/Both requirements achieved/);
    for(const secret of ['PRIVATE-SECRET','cdn.discordapp.com','source.xlsx',S])assert.equal(text.includes(secret),false);
    assert.match(text,/57,050,000/);assert.match(text,/200%/);assert.match(text,/118.2%/);
    assert.equal(card.files,undefined);assert.equal(card.flags,undefined);
    assert.equal(f.replies.at(-1).embeds,undefined);assert.match(f.replies.at(-1).content,/Stats posted/);
  }finally{f.store.close();}
});

test('public/same/foreign upload channels and revoked staff authority cannot change saved stats',async()=>{
  const f=fixture();let reads=0;
  try {
    const upload=()=>kvkCommand(f.i,f.store,{importWorkbook:async()=>{reads++;return snapshot();}});
    f.i.channelId=C;f.options('upload',{name:'Wind',file:attachment(xlsx),channel:D});
    await assert.rejects(upload,/staff-only/);assert.equal(reads,0);
    f.i.channelId=S;f.options('upload',{name:'Wind',file:attachment(xlsx),channel:S});await assert.rejects(upload,/separate KvK stats/);
    const foreign={...f.channels.get(D),guildId:H};f.channels.set(D,foreign);
    f.options('upload',{name:'Wind',file:attachment(xlsx),channel:D});await assert.rejects(upload,/in this server/);
    f.options('upload',{name:'Wind',file:attachment(xlsx),channel:C});
    await assert.rejects(()=>kvkCommand(f.i,f.store,{importWorkbook:async()=>{f.member.permissions=none;return snapshot();}}),/required Discord permission/);
    assert.equal(f.store.kvks(G).length,0);assert.equal(f.messages.length,0);
  }finally{f.store.close();}
});

test('refreshes replace only that KvK and transaction failures preserve its old snapshot and history',()=>{
  const f=fixture();
  try {
    const a=f.save(),b=f.save('Fire KvK',D);const changed=[...standardRow];changed[5]=300000000;
    f.save('Wind KvK',C,normalizeKvkRows([headers,changed]));
    assert.equal(f.store.kvk(G,a.id).revision,2);assert.equal(f.store.kvk(G,b.id).revision,1);
    assert.equal(JSON.parse(f.store.kvkPlayer(G,b.id,'12345678').values_json)[5],'200000000');
    const corrupt=snapshot();corrupt.players.push(corrupt.players[0]);assert.throws(()=>f.save('Wind KvK',C,corrupt));
    assert.equal(f.store.kvk(G,a.id).revision,2);assert.equal(f.store.kvkHistory(G,a.id).length,2);
    assert.equal(JSON.parse(f.store.kvkPlayer(G,a.id,'12345678').values_json)[5],'300000000');
    assert.throws(()=>f.save('Other season',C),/already linked/);assert.throws(()=>f.save('Wind KvK',D),/already linked|another channel/);
  }finally{f.store.close();}
});

test('separate servers, private KvK channels and cross-server page IDs never leak governor stats',async()=>{
  const store=new Store(':memory:'),a=fixture(store),b=fixture(store,H);
  try {
    const season=a.save();b.save();
    assert.equal(store.kvkPlayer(H,season.id,'12345678'),undefined);
    a.i.channelId=D;a.options(null,{governor_id:'12345678'});await assert.rejects(()=>governorCommand(a.i,store),/No KvK/);
    a.options(null,{governor_id:'12345678',kvk:'Wind KvK'});a.denied.add(C);
    await assert.rejects(()=>governorCommand(a.i,store),/do not have access/);
    b.i.customId=`kvkpage:${season.id}:12345678:1:0:${U}`;
    await assert.rejects(()=>kvkPage(b.i,store),/No KvK/);
    assert.equal(b.replies.length,0);
  }finally{store.close();}
});

test('fun titles use the governor’s own KP requirement and never turn missing/zero goals into success',()=>{
  for(const [p,name]of [[0,'On the Grind'],[99.9,'On the Grind'],[100,'Target Smashed'],[150,'Big Killer'],[200,'Whale Mode'],[300,'Kingdom Menace']])assert.ok(kpBadge(p).text.includes(name));
  assert.equal(reached(0,100),0);assert.equal(reached(100,0),null);assert.equal(reached('',100),null);assert.equal(reached(100,''),null);
  const f=fixture();
  try {
    const row=[...standardRow];row[4]=0;row[5]=0;row[10]='';row[11]=0;
    const kvk=f.save('No targets',C,normalizeKvkRows([headers,row]));
    const card=kvkCardPages(f.store,G,kvk,f.store.kvkPlayer(G,kvk.id,'12345678'),U)[0];
    assert.match(JSON.stringify(card),/No KP target/);assert.doesNotMatch(JSON.stringify(card),/Both requirements achieved|Whale Mode/);
  }finally{f.store.close();}
});

test('extra metrics paginate without clipping, keep source performance tags and reject stale/foreign controls',async()=>{
  const f=fixture();
  try {
    const extra=Array.from({length:10},(_,n)=>`Extra ${n}`),text='Notes '.repeat(240);
    const kvk=f.save('Extended',C,normalizeKvkRows([[...headers,...extra],[...standardRow,...extra.map(()=>text)]]));
    const record=f.store.kvkPlayer(G,kvk.id,'12345678'),pages=kvkCardPages(f.store,G,kvk,record,U);
    assert.ok(pages.length>1);for(const page of pages)valid(page);
    assert.match(JSON.stringify(pages),/Excellent/);
    const allFields=pages.flatMap(page=>page.embeds[0].data.fields);
    for(const label of extra)assert.equal(allFields.filter(field=>field.name===label||field.name===`${label} (continued)`).map(field=>field.value).join(''),text.trim());
    f.i.customId=pages[0].components[0].toJSON().components[1].custom_id;
    f.i.channelId=C;
    await kvkPage(f.i,f.store);assert.equal(f.replies.length,1);
    f.i.user={id:'someone-else'};await assert.rejects(()=>kvkPage(f.i,f.store),/Only the person/);f.i.user={id:U};
    f.save('Extended',C);await assert.rejects(()=>kvkPage(f.i,f.store),/stats were updated/);
  }finally{f.store.close();}
});

test('KvKs can be renamed, archived, moved and explicitly removed without changing another season',async()=>{
  const f=fixture();
  try {
    const a=f.save();f.save('Fire',D);
    f.options('rename',{name:'Wind KvK',new_name:'Wind Season'});await kvkCommand(f.i,f.store);assert.equal(f.store.kvk(G,a.id).name,'Wind Season');
    f.options('archive',{name:'Wind Season',archived:true});await kvkCommand(f.i,f.store);
    assert.throws(()=>f.save('Wind Season',C),/archived/);
    f.options(null,{governor_id:'12345678',kvk:'Wind Season'});await governorCommand(f.i,f.store);assert.match(JSON.stringify(f.messages.at(-1).data),/Archived/);
    f.options('archive',{name:'Wind Season',archived:false});await kvkCommand(f.i,f.store);
    f.store.removeKvk(G,f.store.kvkByChannel(G,D).id);
    f.options('move',{name:'Wind Season',channel:D});await kvkCommand(f.i,f.store);assert.equal(f.store.kvkByChannel(G,C),undefined);
    f.options('remove',{name:'Wind Season'});await assert.rejects(()=>kvkCommand(f.i,f.store),/confirm:true/);
    f.options('remove',{name:'Wind Season',confirm:true});await kvkCommand(f.i,f.store);assert.equal(f.store.kvk(G,a.id),undefined);assert.equal(f.store.kvkPlayer(G,a.id,'12345678'),undefined);
  }finally{f.store.close();}
});

test('KvK links, schemas, extra columns and governor data persist through a database reopen',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kvk-persist-')),path=join(dir,'guardian.sqlite');let store;
  try {
    store=new Store(path);const f=fixture(store),kvk=f.save();store.close();store=new Store(path);
    assert.equal(store.kvkByChannel(G,C).id,kvk.id);assert.equal(store.kvk(G,kvk.id).source_channel,S);
    assert.equal(store.kvkHistory(G,kvk.id)[0].filename,'PRIVATE-SECRET.xlsx');
    assert.equal(JSON.parse(store.kvkPlayer(G,kvk.id,'12345678').values_json)[1],'Example Whale');
  }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});

test('only accessible KvKs appear in autocomplete and /id posts a normal stats message in its linked channel',async()=>{
  const f=fixture();
  try {
    f.save();f.save('Hidden KvK',D);f.denied.add(D);
    f.i.commandName='id';f.i.isAutocomplete=()=>true;f.options(null,{focused:''});
    let choices;f.i.respond=async values=>{choices=values;};await dispatchInteraction(f.i,f.store);assert.deepEqual(choices.map(v=>v.value),['Wind KvK']);
    f.i.isAutocomplete=()=>false;f.i.channelId=C;f.options(null,{governor_id:'12345678'});f.i.deferred=false;
    await dispatchInteraction(f.i,f.store);
    assert.equal(f.messages.length,1);assert.equal(f.messages[0].channel,C);
    assert.match(JSON.stringify(f.messages[0].data),/Whale Mode/);assert.equal(f.messages[0].data.flags,undefined);
    assert.equal(f.replies.at(-1).embeds,undefined);assert.match(f.replies.at(-1).content,/Stats posted/);
  }finally{f.store.close();}
});

test('announcements have an explicit everyone toggle while policy and actor/bot permissions still apply',async()=>{
  const f=fixture();
  try {
    f.i.commandName='announce';f.store.configure(G,{announcementChannel:C,allowEveryone:true});
    f.options(null,{title:'Kingdom mail',body:'Full message',everyone:true});await handleCommand(f.i,f.store);
    assert.equal(f.messages[0].data.content,'@everyone');assert.deepEqual(f.messages[0].data.allowedMentions,{parse:['everyone']});
    f.options(null,{title:'Silent mail',body:'Full message',everyone:false});await handleCommand(f.i,f.store);assert.equal(f.messages[1].data.content,'');
    f.options(null,{title:'Conflicting choice',body:'Message',everyone:false,ping:'everyone'});await assert.rejects(()=>handleCommand(f.i,f.store),/one clear mention choice/);
    f.store.configure(G,{allowEveryone:false});f.options(null,{title:'Blocked',body:'Message',everyone:true});await assert.rejects(()=>handleCommand(f.i,f.store),/Enable @everyone/);
    f.store.configure(G,{allowEveryone:true});f.member.permissionsIn=()=>new PermissionsBitField([P.ViewChannel,P.SendMessages]);
    await assert.rejects(()=>handleCommand(f.i,f.store),/Mention Everyone/);assert.equal(f.messages.length,2);
  }finally{f.store.close();}
});

test('non-admin members cannot upload sheets, inspect upload history or alter KvK links',async()=>{
  const f=fixture();
  try {
    f.save();f.i.commandName='kvk';f.member.permissions=none;
    for(const action of ['upload','history','rename','move','archive','remove']) {
      f.options(action,{name:'Wind KvK',channel:D,file:attachment(xlsx)});
      await assert.rejects(()=>handleCommand(f.i,f.store),/required Discord permission/);
    }
    assert.equal(f.store.kvks(G).length,1);assert.equal(f.messages.length,0);
  }finally{f.store.close();}
});

test('the upload command exposes a required native channel picker and remains staff-only',()=>{
  const upload=commands.find(command=>command.name==='kvk').options.find(option=>option.name==='upload');
  const picker=upload.options.find(option=>option.name==='channel');
  assert.equal(picker.type,7);assert.equal(picker.required,true);assert.deepEqual(picker.channel_types,[ChannelType.GuildText,ChannelType.GuildAnnouncement]);
  assert.equal(commandPermission.get('kvk'),P.ManageGuild);assert.equal(commandPermission.get('id'),null);
});

test('a private setup channel can be selected, reviewed and reset without deleting linked KvKs',async()=>{
  const f=fixture();
  try {
    f.save();f.i.commandName='setup';f.options('channels',{bot_setup:S,announcements:C});await handleCommand(f.i,f.store);
    assert.equal(f.store.settings(G).botSetupChannel,S);assert.equal(f.store.settings(G).announcementChannel,C);
    f.options('channels',{bot_setup:D,announcements:D});await assert.rejects(()=>handleCommand(f.i,f.store),/staff-only/);
    assert.equal(f.store.settings(G).announcementChannel,C);assert.equal(f.store.settings(G).botSetupChannel,S);
    f.i.commandName='settings';await handleCommand(f.i,f.store);assert.match(JSON.stringify(f.replies.at(-1)),new RegExp(`Private bot setup.*${S}`));
    f.i.commandName='setup';f.options('reset',{feature:'bot_setup'});await handleCommand(f.i,f.store);
    assert.equal(f.store.settings(G).botSetupChannel,null);assert.equal(f.store.kvks(G).length,1);
  }finally{f.store.close();}
});

test('configured upload locations are enforced before a workbook is downloaded',async()=>{
  const f=fixture();let reads=0;
  try {
    f.store.configure(G,{botSetupChannel:S});f.i.channelId=C;
    f.options('upload',{name:'Wind',file:attachment(xlsx),channel:D});
    await assert.rejects(()=>kvkCommand(f.i,f.store,{importWorkbook:async()=>{reads++;return snapshot();}}),/configured staff setup/);
    assert.equal(reads,0);assert.equal(f.store.kvks(G).length,0);
  }finally{f.store.close();}
});

test('moving a KvK during an access check cannot reveal its newly linked private stats',async()=>{
  const f=fixture();
  try {
    const season=f.save();f.denied.add(D);f.i.channelId=C;f.options(null,{governor_id:'12345678'});
    f.guild.channels.fetch=async id=>{f.store.moveKvk(G,season.id,D);return f.channels.get(id);};
    await assert.rejects(()=>governorCommand(f.i,f.store),/channel changed/);assert.equal(f.replies.length,0);
    f.store.moveKvk(G,season.id,C);f.i.customId=`kvkpage:${season.id}:12345678:1:0:${U}`;
    await assert.rejects(()=>kvkPage(f.i,f.store),/channel changed/);assert.equal(f.replies.length,0);
  }finally{f.store.close();}
});

test('selecting a KvK from another channel posts only in its linked channel, including restricted channels',async()=>{
  const f=fixture();
  try {
    f.save('Staff KvK',D);f.i.commandName='id';f.i.channelId=C;f.member.permissions=none;
    const target=f.channels.get(D),permissions=target.permissionsFor;
    target.permissionsFor=who=>who===f.guild.roles.everyone?none:permissions(who);
    f.options(null,{governor_id:'12345678',kvk:'Staff KvK'});
    await dispatchInteraction(f.i,f.store);
    assert.deepEqual(f.messages.map(message=>message.channel),[D]);
    valid(f.messages[0].data);assert.match(JSON.stringify(f.messages[0].data),/Whale Mode/);
    assert.equal(f.replies.at(-1).embeds,undefined);
    f.denied.add(D);f.i.deferred=false;await dispatchInteraction(f.i,f.store);
    assert.equal(f.messages.length,1);assert.match(f.replies.at(-1).content,/do not have access/);
  }finally{f.store.close();}
});

test('lookup errors stay private and missing bot posting permissions never create a stats message',async()=>{
  const f=fixture();
  try {
    f.save();f.i.commandName='id';f.i.channelId=C;f.i.deferred=false;
    f.options(null,{governor_id:'99999999'});await dispatchInteraction(f.i,f.store);
    assert.equal(f.messages.length,0);assert.match(f.replies.at(-1).content,/not in this KvK/);assert.equal(f.replies.at(-1).embeds,undefined);
    const channel=f.channels.get(C),permissions=channel.permissionsFor;
    channel.permissionsFor=who=>who===f.me?new PermissionsBitField(P.ViewChannel):permissions(who);
    f.options(null,{governor_id:'12345678'});f.i.deferred=false;await dispatchInteraction(f.i,f.store);
    assert.equal(f.messages.length,0);assert.match(f.replies.at(-1).content,/missing a required permission/);
  }finally{f.store.close();}
});

test('a moved KvK cannot update a previously posted card in the old channel and its error is private',async()=>{
  const f=fixture();
  try {
    const kvk=f.save(),record=f.store.kvkPlayer(G,kvk.id,'12345678');
    f.i.channelId=C;f.i.customId=`kvkpage:${kvk.id}:${record.governor}:1:0:${U}`;
    f.i.isChatInputCommand=()=>false;f.i.isButton=()=>true;f.i.isMessageComponent=()=>true;f.i.deferred=false;
    f.store.moveKvk(G,kvk.id,D);await dispatchInteraction(f.i,f.store);
    assert.equal(f.messages.length,0);assert.equal(f.replies.length,1);
    assert.equal(f.replies[0].flags,MessageFlags.Ephemeral);assert.equal(f.replies[0].embeds,undefined);
    assert.match(f.replies[0].content,/moved to another stats channel/);
  }finally{f.store.close();}
});
