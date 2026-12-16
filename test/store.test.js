import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.js';

test('settings, warnings, roles, tickets, events, and RSVPs are isolated by server',()=>{
  const s=new Store(':memory:');
  try {
    s.configure('a',{welcomeChannel:'channel-a',allowEveryone:true});
    assert.equal(s.settings('b').welcomeChannel,null);
    assert.equal(s.settings('b').allowEveryone,false);
    assert.equal(s.addCase('a','user','mod','warn','A warning'),1);
    assert.equal(s.addCase('b','user','mod','warn','B warning'),1);
    assert.equal(s.revokeWarning('b',2,'mod'),false);
    assert.equal(s.revokeWarning('a',1,'mod'),true);
    assert.equal(s.cases('a','user',true).length,0);
    assert.equal(s.cases('b','user',true).length,1);
    assert.equal(s.cases('a')[0].revoked_by,'mod');
    s.setRole('a','role','A role');assert.deepEqual(s.roles('b'),[]);
    s.removeRole('b','role');assert.equal(s.roles('a').length,1);
    s.addTicket('a','chan','user','support');
    assert.equal(s.ticket('b','chan'),undefined);
    assert.equal(s.openTicket('b','user'),undefined);
    assert.throws(()=>s.addTicket('a','chan2','user','support'));
    s.ticketStatus('b','chan','deleted');assert.equal(s.ticket('a','chan').status,'open');
    s.ticketStatus('a','chan','closed');s.addTicket('a','chan2','user','support');
    const e=s.createEvent('a','chan','Ruins','Instructions',6000000,'none','mod',0);
    assert.equal(s.event('b',e.id),undefined);
    assert.equal(s.cancelEvent('b',e.id),0);
    assert.equal(s.rsvp('b',e.id,'user','going',0),false);
    assert.equal(s.rsvp('a',e.id,'user','going',0),true);
    assert.equal(s.rsvp('a',e.id,'user','declined',0),true);
    assert.equal(s.roster('a',e.id).length,1);
    assert.deepEqual(s.roster('b',e.id),[]);
    s.rsvp('a',e.id,'user','clear',0);assert.equal(s.roster('a',e.id).length,0);
    s.saveLock('a','chan',{SendMessages:null});assert.equal(s.lock('b','chan'),null);
    s.removeLock('b','chan');assert.deepEqual(s.lock('a','chan'),{SendMessages:null});
  } finally {s.close();}
});

test('data and pending reminders survive a full database close/reopen',()=>{
  const dir=mkdtempSync(join(tmpdir(),'guardian-test-')),path=join(dir,'state.sqlite');
  try {
    let s=new Store(path);
    s.configure('a',{brand:'2777'});
    s.addCase('a','user','mod','warn','Persist');
    const event=s.createEvent('a','c','Pass 7','',6000000,'none','mod',0);
    assert.equal(s.claim('b',event.id,30),false);
    assert.equal(s.claim('a',event.id,30),true);
    s.close();s=new Store(path);
    assert.equal(s.settings('a').brand,'2777');
    assert.equal(s.cases('a').length,1);
    s.recoverReminders(4500000);
    assert.equal(s.reminderStatus('a',event.id).find(r=>r.minutes===30).state,'unknown');
    assert.equal(s.claim('a',event.id,30),false);
    assert.equal(s.reminderStatus('a',event.id).find(r=>r.minutes===5).state,'pending');
    s.close();
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('cancelled events cannot claim reminders or accept RSVPs',()=>{
  const s=new Store(':memory:');
  try {
    const event=s.createEvent('a','c','Ark','',6000000,'none','mod',0);
    assert.equal(s.due(4500000).length,1);
    s.cancelEvent('a',event.id);
    assert.equal(s.due(9000000).length,0);
    assert.equal(s.claim('a',event.id,30),false);
    assert.equal(s.rsvp('a',event.id,'user','going',0),false);
  } finally{s.close();}
});

test('a failed transaction rolls back without partial writes',()=>{
  const s=new Store(':memory:');
  try {
    assert.throws(()=>s.transaction(()=>{s.configure('a',{brand:'Should roll back'});throw new Error('fail');}));
    assert.equal(s.settings('a').brand,null);
  }finally{s.close();}
});

test('old databases upgrade without altering existing events and new scheduled messages survive restarts',()=>{
  const dir=mkdtempSync(join(tmpdir(),'guardian-upgrade-')),path=join(dir,'guardian.sqlite');
  let s;
  try {
    const old=new DatabaseSync(path);
    old.exec("CREATE TABLE events(id TEXT PRIMARY KEY,guild TEXT NOT NULL,channel TEXT NOT NULL,title TEXT NOT NULL,details TEXT NOT NULL,start INTEGER NOT NULL,ping TEXT NOT NULL,actor TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active',message TEXT)");
    old.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?,?)').run('legacy','a','c','Existing event','Existing instructions',6000000,'none','mod','active','posted-before-upgrade');
    old.close();
    s=new Store(path);
    assert.equal(s.event('a','legacy').delivery,'reminders');
    assert.equal(s.event('a','legacy').message,'posted-before-upgrade');
    const body='Complete message\n'.padEnd(4000,'x');
    const row=s.createEvent('a','c','Saved headline',body,6000000,'none','mod',0,[],'scheduled');
    s.close();s=new Store(path);s.recoverReminders(0);
    assert.equal(s.event('a',row.id).delivery,'scheduled');assert.equal(s.event('a',row.id).details,body);
    assert.equal(s.event('b',row.id),undefined);
    assert.equal(s.due(5999999).length,0);
    assert.deepEqual(s.due(6000000).map(job=>[job.id,job.minutes,job.state]),[[row.id,0,'pending']]);
    assert.equal(s.db.prepare('PRAGMA table_info(events)').all().filter(column=>column.name==='delivery').length,1);
  }finally{s?.close();rmSync(dir,{recursive:true,force:true});}
});
