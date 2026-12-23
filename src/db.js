import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { reminderTimes,UserError } from './util.js';
import { MAX_NOTICES,noticeFingerprint,noticeJobs } from './notice-format.js';
import { KVK_LIMITS,kvkName,governorId } from './kvk-format.js';

export const defaults = {
  brand: null, welcomeChannel: null, welcomeTitle: 'Welcome!', welcomeText: 'Welcome {user} to {server}!',
  autoRole: null, logChannel: null, ticketCategory: null, supportRole: null,
  announcementChannel: null, timelineChannel: null, ticketPanelChannel: null, selfRolePanelChannel: null,botSetupChannel:null,
  ticketPanelTitle: 'Support', ticketPanelText: 'Need help? Open a private ticket to speak with the support team.',
  alertChannel: null, alertRole: null, allowEveryone: false,
  antiSpam: false, antiInvites: false, spamLimit: 6, spamWindow: 8,
  noticeReminders: '30;5', noticeGrace: 15, noticePaused: false,
  welcomePreset: 'community',welcomeFooter: '{server} • Glad you’re here',welcomeColor: 0x3c80f6,
  welcomeBannerFile: null,welcomeBannerURL: null,welcomeLinks: {},welcomeShowLinks: true,welcomeMention: false
};

export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS settings(guild TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cases(
        guild TEXT NOT NULL, number INTEGER NOT NULL, target TEXT NOT NULL, actor TEXT NOT NULL,
        action TEXT NOT NULL, reason TEXT NOT NULL, created INTEGER NOT NULL,
        revoked INTEGER, revoked_by TEXT, PRIMARY KEY(guild,number));
      CREATE TABLE IF NOT EXISTS selfroles(
        guild TEXT NOT NULL, role TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(guild,role));
      CREATE TABLE IF NOT EXISTS tickets(
        channel TEXT PRIMARY KEY, guild TEXT NOT NULL, opener TEXT NOT NULL,
        support TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS ticket_one_open ON tickets(guild,opener) WHERE status='open';
      CREATE TABLE IF NOT EXISTS events(
        id TEXT PRIMARY KEY, guild TEXT NOT NULL, channel TEXT NOT NULL, title TEXT NOT NULL,
        details TEXT NOT NULL, start INTEGER NOT NULL, ping TEXT NOT NULL,
        actor TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', message TEXT,
        delivery TEXT NOT NULL DEFAULT 'reminders');
      CREATE TABLE IF NOT EXISTS reminders(
        event TEXT NOT NULL REFERENCES events(id), minutes INTEGER NOT NULL, due INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(event,minutes));
      CREATE INDEX IF NOT EXISTS reminder_due ON reminders(state,due);
      CREATE TABLE IF NOT EXISTS rsvps(
        event TEXT NOT NULL REFERENCES events(id), user TEXT NOT NULL, choice TEXT NOT NULL,
        PRIMARY KEY(event,user));
      CREATE TABLE IF NOT EXISTS locks(
        guild TEXT NOT NULL, channel TEXT NOT NULL, previous TEXT NOT NULL, PRIMARY KEY(guild,channel));
      CREATE TABLE IF NOT EXISTS notices(
        id TEXT PRIMARY KEY, guild TEXT NOT NULL, channel TEXT NOT NULL, actor TEXT NOT NULL,
        title TEXT NOT NULL, body TEXT NOT NULL, start INTEGER NOT NULL, ping TEXT NOT NULL,
        ping_role TEXT, offsets TEXT NOT NULL, fingerprint TEXT NOT NULL, batch TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', created INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS notice_unique ON notices(guild,fingerprint) WHERE status='active';
      CREATE INDEX IF NOT EXISTS notice_server ON notices(guild,start);
      CREATE TABLE IF NOT EXISTS notice_jobs(
        notice TEXT NOT NULL REFERENCES notices(id), guild TEXT NOT NULL, revision INTEGER NOT NULL,
        minutes INTEGER NOT NULL, due INTEGER NOT NULL, channel TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
        messages TEXT NOT NULL DEFAULT '[]', error TEXT, sent INTEGER,
        PRIMARY KEY(notice,revision,minutes));
      CREATE INDEX IF NOT EXISTS notice_job_due ON notice_jobs(state,due);
      CREATE INDEX IF NOT EXISTS notice_job_server ON notice_jobs(guild,state,due);
      CREATE TABLE IF NOT EXISTS kvks(
        guild TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,name_key TEXT NOT NULL,channel TEXT NOT NULL,
        source_channel TEXT NOT NULL,columns_json TEXT NOT NULL,row_count INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,archived INTEGER NOT NULL DEFAULT 0,
        created INTEGER NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(guild,id),
        UNIQUE(guild,name_key),UNIQUE(guild,channel));
      CREATE TABLE IF NOT EXISTS kvk_players(
        guild TEXT NOT NULL,kvk TEXT NOT NULL,governor TEXT NOT NULL,values_json TEXT NOT NULL,
        PRIMARY KEY(guild,kvk,governor),FOREIGN KEY(guild,kvk) REFERENCES kvks(guild,id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS kvk_imports(
        number INTEGER PRIMARY KEY,guild TEXT NOT NULL,kvk TEXT NOT NULL,revision INTEGER NOT NULL,
        actor TEXT NOT NULL,filename TEXT NOT NULL,sheet TEXT NOT NULL,row_count INTEGER NOT NULL,created INTEGER NOT NULL,
        FOREIGN KEY(guild,kvk) REFERENCES kvks(guild,id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS kvk_import_history ON kvk_imports(guild,kvk,number DESC);
      CREATE TABLE IF NOT EXISTS published_panels(
        id TEXT PRIMARY KEY,guild TEXT NOT NULL,kind TEXT NOT NULL,channel TEXT NOT NULL,message TEXT NOT NULL,
        title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',color INTEGER NOT NULL DEFAULT 3942390,
        single_choice INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,updated INTEGER NOT NULL,
        UNIQUE(guild,channel,message));
      CREATE TABLE IF NOT EXISTS panel_roles(
        panel TEXT NOT NULL REFERENCES published_panels(id) ON DELETE CASCADE,role TEXT NOT NULL,
        label TEXT NOT NULL,emoji TEXT,style INTEGER NOT NULL DEFAULT 2,position INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(panel,role));
      CREATE TABLE IF NOT EXISTS member_events(
        id INTEGER PRIMARY KEY,guild TEXT NOT NULL,user TEXT NOT NULL,kind TEXT NOT NULL,created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS member_events_server ON member_events(guild,created DESC);
      CREATE TABLE IF NOT EXISTS bot_presence(
        id INTEGER PRIMARY KEY CHECK(id=1),status TEXT NOT NULL DEFAULT 'online',
        activity_type INTEGER NOT NULL DEFAULT 3,activity_name TEXT NOT NULL DEFAULT 'Guildwarden · /help',
        updated INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS polls(
        id TEXT PRIMARY KEY,guild TEXT NOT NULL,channel TEXT NOT NULL,message TEXT,
        creator TEXT NOT NULL,title TEXT NOT NULL,question TEXT NOT NULL,options_json TEXT NOT NULL,
        anonymous INTEGER NOT NULL DEFAULT 0,required_role TEXT,created INTEGER NOT NULL,ends INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'open');
      CREATE INDEX IF NOT EXISTS polls_server ON polls(guild,created DESC);
      CREATE TABLE IF NOT EXISTS poll_votes(
        poll TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,user TEXT NOT NULL,choice INTEGER NOT NULL,
        created INTEGER NOT NULL,PRIMARY KEY(poll,user));
    `);
    // Existing events retain their announcement/reminder behavior after an upgrade.
    if(!this.db.prepare('PRAGMA table_info(events)').all().some(column=>column.name==='delivery')) {
      this.db.exec("ALTER TABLE events ADD COLUMN delivery TEXT NOT NULL DEFAULT 'reminders'");
    }
    if(!this.db.prepare('PRAGMA table_info(selfroles)').all().some(column=>column.name==='choice_group')) {
      this.db.exec('ALTER TABLE selfroles ADD COLUMN choice_group TEXT');
    }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  settings(guild) {
    const row = this.db.prepare('SELECT json FROM settings WHERE guild=?').get(guild);
    const saved=JSON.parse(row?.json || '{}');
    const settings={...defaults,...saved};
    // Read earlier single-channel settings without changing existing queues.
    if(!Object.hasOwn(saved,'announcementChannel'))settings.announcementChannel=saved.alertChannel||null;
    if(!Object.hasOwn(saved,'timelineChannel'))settings.timelineChannel=saved.alertChannel||null;
    return settings;
  }
  configure(guild, patch) {
    const value = { ...this.settings(guild), ...patch };
    this.db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(guild) DO UPDATE SET json=excluded.json').run(guild, JSON.stringify(value));
    return value;
  }
  kvks(guild) {return this.db.prepare('SELECT * FROM kvks WHERE guild=? ORDER BY archived,name_key').all(guild);}
  kvk(guild,id) {return this.db.prepare('SELECT * FROM kvks WHERE guild=? AND id=?').get(guild,id);}
  kvkByName(guild,name) {return this.db.prepare('SELECT * FROM kvks WHERE guild=? AND name_key=?').get(guild,kvkName(name).key);}
  kvkByChannel(guild,channel) {return this.db.prepare('SELECT * FROM kvks WHERE guild=? AND channel=?').get(guild,channel);}
  kvkPlayer(guild,id,governor) {return this.db.prepare('SELECT * FROM kvk_players WHERE guild=? AND kvk=? AND governor=?').get(guild,id,governorId(governor));}
  kvkHistory(guild,id) {return this.db.prepare('SELECT * FROM kvk_imports WHERE guild=? AND kvk=? ORDER BY number DESC LIMIT 10').all(guild,id);}
  importKvk(guild,{name,channel,source,snapshot,filename,actor},now=Date.now()) {
    const named=kvkName(name);
    if(!snapshot?.players?.length||snapshot.players.length>KVK_LIMITS.rows)throw new UserError('The workbook has no usable data or too many governors.');
    return this.transaction(()=>{
      const byChannel=this.kvkByChannel(guild,channel),byName=this.kvkByName(guild,named.name);
      if(byChannel&&byChannel.name_key!==named.key)throw new UserError(`This channel is already linked to ${byChannel.name}. Use its existing name to refresh it, or choose another channel.`);
      if(byName&&byName.channel!==channel)throw new UserError('That KvK already has another channel. Use /kvk move to change its channel.');
      const existing=byChannel||byName;
      if(existing?.archived)throw new UserError('This KvK is archived. Unarchive it before uploading an update.');
      if(!existing&&this.kvks(guild).length>=KVK_LIMITS.seasons)throw new UserError(`This server can store ${KVK_LIMITS.seasons} KvKs. Remove an old KvK first.`);
      const total=this.db.prepare('SELECT COALESCE(SUM(row_count),0) total FROM kvks WHERE guild=?').get(guild).total;
      if(total-(existing?.row_count||0)+snapshot.players.length>KVK_LIMITS.totalRows)throw new UserError('This server can store up to 100000 governor records across its KvKs.');
      const id=existing?.id||randomBytes(6).toString('hex'),revision=(existing?.revision||0)+1;
      this.db.prepare(`INSERT INTO kvks(guild,id,name,name_key,channel,source_channel,columns_json,row_count,revision,created,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild,id) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,
        channel=excluded.channel,source_channel=excluded.source_channel,columns_json=excluded.columns_json,
        row_count=excluded.row_count,revision=excluded.revision,updated=excluded.updated`)
        .run(guild,id,named.name,named.key,channel,source,JSON.stringify(snapshot.columns),snapshot.players.length,revision,existing?.created||now,now);
      this.db.prepare('DELETE FROM kvk_players WHERE guild=? AND kvk=?').run(guild,id);
      const insert=this.db.prepare('INSERT INTO kvk_players(guild,kvk,governor,values_json) VALUES(?,?,?,?)');
      for(const player of snapshot.players)insert.run(guild,id,governorId(player.id),JSON.stringify(player.values));
      this.db.prepare('INSERT INTO kvk_imports(guild,kvk,revision,actor,filename,sheet,row_count,created) VALUES(?,?,?,?,?,?,?,?)')
        .run(guild,id,revision,actor,filename,snapshot.sheet,snapshot.players.length,now);
      this.db.prepare('DELETE FROM kvk_imports WHERE guild=? AND kvk=? AND number NOT IN (SELECT number FROM kvk_imports WHERE guild=? AND kvk=? ORDER BY number DESC LIMIT 20)').run(guild,id,guild,id);
      return this.kvk(guild,id);
    });
  }
  renameKvk(guild,id,name) {
    const named=kvkName(name),taken=this.kvkByName(guild,named.name);
    if(taken&&taken.id!==id)throw new UserError('Another KvK in this server already uses that name.');
    this.db.prepare('UPDATE kvks SET name=?,name_key=? WHERE guild=? AND id=?').run(named.name,named.key,guild,id);
    return this.kvk(guild,id);
  }
  moveKvk(guild,id,channel) {
    const taken=this.kvkByChannel(guild,channel);
    if(taken&&taken.id!==id)throw new UserError('That channel is already linked to another KvK.');
    this.db.prepare('UPDATE kvks SET channel=? WHERE guild=? AND id=?').run(channel,guild,id);
    return this.kvk(guild,id);
  }
  archiveKvk(guild,id,value) {this.db.prepare('UPDATE kvks SET archived=? WHERE guild=? AND id=?').run(value?1:0,guild,id);return this.kvk(guild,id);}
  removeKvk(guild,id) {return this.db.prepare('DELETE FROM kvks WHERE guild=? AND id=?').run(guild,id).changes>0;}
  addCase(guild, target, actor, action, reason) {
    return this.transaction(() => {
      const n = this.db.prepare('SELECT COALESCE(MAX(number),0)+1 n FROM cases WHERE guild=?').get(guild).n;
      this.db.prepare('INSERT INTO cases(guild,number,target,actor,action,reason,created) VALUES(?,?,?,?,?,?,?)').run(guild,n,target,actor,action,reason,Date.now());
      return n;
    });
  }
  cases(guild, user = null, warnings = false) {
    return this.db.prepare(`SELECT * FROM cases WHERE guild=? ${user ? 'AND target=?' : ''} ${warnings ? "AND action='warn' AND revoked IS NULL" : ''} ORDER BY number DESC LIMIT 25`).all(...(user ? [guild,user] : [guild]));
  }
  revokeWarning(guild, number, actor) {
    return this.db.prepare("UPDATE cases SET revoked=?,revoked_by=? WHERE guild=? AND number=? AND action='warn' AND revoked IS NULL").run(Date.now(),actor,guild,number).changes > 0;
  }
  roles(guild) { return this.db.prepare('SELECT * FROM selfroles WHERE guild=? ORDER BY label').all(guild); }
  setRole(guild, role, label, group = undefined) {
    if (group === undefined) {
      this.db.prepare('INSERT INTO selfroles(guild,role,label) VALUES(?,?,?) ON CONFLICT(guild,role) DO UPDATE SET label=excluded.label').run(guild,role,label);
    } else {
      this.db.prepare('INSERT INTO selfroles(guild,role,label,choice_group) VALUES(?,?,?,?) ON CONFLICT(guild,role) DO UPDATE SET label=excluded.label,choice_group=excluded.choice_group').run(guild,role,label,group);
    }
  }
  roleRow(guild, role) { return this.db.prepare('SELECT * FROM selfroles WHERE guild=? AND role=?').get(guild,role); }
  groupRoles(guild, group) { return group ? this.db.prepare('SELECT * FROM selfroles WHERE guild=? AND choice_group=?').all(guild,group) : []; }
  recordPanel(guild, {kind, channel, message, title, description = '', color = 0x3c80f6, singleChoice = false, choices = []}) {
    const now = Date.now();
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT id FROM published_panels WHERE guild=? AND channel=? AND message=?').get(guild,channel,message);
      const id = existing?.id || randomBytes(6).toString('hex');
      this.db.prepare(`INSERT INTO published_panels(id,guild,kind,channel,message,title,description,color,single_choice,created,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild,channel,message) DO UPDATE SET kind=excluded.kind,title=excluded.title,
        description=excluded.description,color=excluded.color,single_choice=excluded.single_choice,updated=excluded.updated`)
        .run(id,guild,kind,channel,message,title,description,color,singleChoice?1:0,now,now);
      this.db.prepare('DELETE FROM panel_roles WHERE panel=?').run(id);
      const ins = this.db.prepare('INSERT INTO panel_roles(panel,role,label,emoji,style,position) VALUES(?,?,?,?,?,?)');
      choices.forEach((c,n) => ins.run(id,c.roleId||c.role,c.label,c.emoji||null,Number.isInteger(c.style)?c.style:2,n));
      return this.panel(guild,id);
    });
  }
  panel(guild,id) {
    const row = this.db.prepare('SELECT * FROM published_panels WHERE guild=? AND id=?').get(guild,id);
    if (!row) return null;
    return {...row, single_choice: !!row.single_choice,
      choices: this.db.prepare('SELECT role,label,emoji,style,position FROM panel_roles WHERE panel=? ORDER BY position').all(id)};
  }
  panels(guild,kind=null) {
    const rows = kind
      ? this.db.prepare('SELECT id FROM published_panels WHERE guild=? AND kind=? ORDER BY updated DESC').all(guild,kind)
      : this.db.prepare('SELECT id FROM published_panels WHERE guild=? ORDER BY updated DESC').all(guild);
    return rows.map(r => this.panel(guild,r.id));
  }
  panelByMessage(guild,channel,message) {
    const row = this.db.prepare('SELECT id FROM published_panels WHERE guild=? AND channel=? AND message=?').get(guild,channel,message);
    return row ? this.panel(guild,row.id) : null;
  }
  deletePanel(guild,id) { return this.db.prepare('DELETE FROM published_panels WHERE guild=? AND id=?').run(guild,id).changes > 0; }
  recordMemberEvent(guild,user,kind) {
    this.db.prepare('INSERT INTO member_events(guild,user,kind,created) VALUES(?,?,?,?)').run(guild,user,kind,Date.now());
  }
  presence() { return this.db.prepare('SELECT * FROM bot_presence WHERE id=1').get() || null; }
  setPresence(status,activityType,activityName) {
    this.db.prepare(`INSERT INTO bot_presence(id,status,activity_type,activity_name,updated) VALUES(1,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,activity_type=excluded.activity_type,
      activity_name=excluded.activity_name,updated=excluded.updated`).run(status,activityType,activityName,Date.now());
    return this.presence();
  }
  removeRole(guild, role) { return this.db.prepare('DELETE FROM selfroles WHERE guild=? AND role=?').run(guild,role).changes; }
  ticket(guild, channel) { return this.db.prepare('SELECT * FROM tickets WHERE guild=? AND channel=?').get(guild,channel); }
  openTicket(guild, opener) { return this.db.prepare("SELECT * FROM tickets WHERE guild=? AND opener=? AND status='open'").get(guild,opener); }
  addTicket(guild, channel, opener, support) {
    this.db.prepare("INSERT INTO tickets VALUES(?,?,?,?,'open',?)").run(channel,guild,opener,support,Date.now());
  }
  ticketStatus(guild, channel, status) { this.db.prepare('UPDATE tickets SET status=? WHERE guild=? AND channel=?').run(status,guild,channel); }
  createEvent(guild, channel, title, details, start, ping, actor, now = Date.now(),offsets=[30,5],delivery='reminders') {
    const id = randomBytes(6).toString('hex');
    this.transaction(() => {
      this.db.prepare('INSERT INTO events(id,guild,channel,title,details,start,ping,actor,delivery) VALUES(?,?,?,?,?,?,?,?,?)').run(id,guild,channel,title,details,start,ping,actor,delivery);
      for (const r of reminderTimes(start,now,offsets)) this.db.prepare('INSERT INTO reminders(event,minutes,due) VALUES(?,?,?)').run(id,r.minutes,r.due);
    });
    return this.event(guild,id);
  }
  event(guild,id) { return this.db.prepare('SELECT * FROM events WHERE guild=? AND id=?').get(guild,id); }
  eventMessage(guild,id,message) { this.db.prepare('UPDATE events SET message=? WHERE guild=? AND id=?').run(message,guild,id); }
  events(guild, now = Date.now()) { return this.db.prepare("SELECT * FROM events WHERE guild=? AND status='active' AND start>? ORDER BY start LIMIT 50").all(guild,now); }
  cancelEvent(guild,id) {
    return this.transaction(() => {
      const result = this.db.prepare("UPDATE events SET status='cancelled' WHERE guild=? AND id=? AND status='active'").run(guild,id).changes;
      if (result) this.db.prepare("UPDATE reminders SET state='cancelled' WHERE event=? AND state='pending'").run(id);
      return result;
    });
  }
  rsvp(guild,id,user,choice,now = Date.now()) {
    const event = this.event(guild,id);
    if (!event || event.status !== 'active' || event.start <= now) return false;
    if (choice === 'clear') this.db.prepare('DELETE FROM rsvps WHERE event=? AND user=?').run(id,user);
    else this.db.prepare('INSERT INTO rsvps VALUES(?,?,?) ON CONFLICT(event,user) DO UPDATE SET choice=excluded.choice').run(id,user,choice);
    return true;
  }
  roster(guild,id) {
    return this.db.prepare('SELECT r.user,r.choice FROM rsvps r JOIN events e ON e.id=r.event WHERE e.guild=? AND e.id=? ORDER BY r.choice,r.user LIMIT 200').all(guild,id);
  }
  due(now) {
    return this.db.prepare("SELECT r.*,e.* FROM reminders r JOIN events e ON e.id=r.event WHERE r.state='pending' AND r.due<=? AND e.status='active' ORDER BY r.due LIMIT 25").all(now);
  }
  claim(guild,id,minutes) {
    return this.db.prepare("UPDATE reminders SET state='sending' WHERE event=? AND minutes=? AND state='pending' AND EXISTS(SELECT 1 FROM events WHERE id=? AND guild=? AND status='active')").run(id,minutes,id,guild).changes > 0;
  }
  finishReminder(id,minutes,state) { this.db.prepare('UPDATE reminders SET state=? WHERE event=? AND minutes=?').run(state,id,minutes); }
  recoverReminders(now) {
    this.db.prepare("UPDATE reminders SET state='unknown' WHERE state='sending'").run();
    this.db.prepare("UPDATE reminders SET state='missed' WHERE state='pending' AND due<?").run(now-15*60000);
  }
  reminderStatus(guild,id) {
    return this.db.prepare('SELECT r.minutes,r.state FROM reminders r JOIN events e ON e.id=r.event WHERE e.guild=? AND e.id=? ORDER BY r.minutes DESC').all(guild,id);
  }
  saveLock(guild,channel,previous) { this.db.prepare('INSERT INTO locks VALUES(?,?,?)').run(guild,channel,JSON.stringify(previous)); }
  lock(guild,channel) { const r=this.db.prepare('SELECT previous FROM locks WHERE guild=? AND channel=?').get(guild,channel); return r ? JSON.parse(r.previous) : null; }
  removeLock(guild,channel) { this.db.prepare('DELETE FROM locks WHERE guild=? AND channel=?').run(guild,channel); }
  notice(guild,id) { return this.db.prepare('SELECT * FROM notices WHERE guild=? AND id=?').get(guild,id); }
  noticeQueueCount(guild) {
    return this.db.prepare("SELECT COUNT(*) n FROM notices n JOIN notice_jobs j ON j.notice=n.id AND j.revision=n.revision AND j.minutes=0 WHERE n.guild=? AND n.status='active' AND j.state IN ('pending','sending')").get(guild).n;
  }
  queueNotices(guild,actor,rows,now=Date.now()) {
    return this.transaction(()=>{
      if(this.noticeQueueCount(guild)+rows.length>MAX_NOTICES) throw new UserError(`This server can hold up to ${MAX_NOTICES.toLocaleString('en-US')} queued notices. Cancel or finish some before adding more.`);
      const batch=randomBytes(4).toString('hex'),ids=[];
      const fingerprints=new Set();
      for(const row of rows) {
        const fingerprint=noticeFingerprint(row);
        if(fingerprints.has(fingerprint)||this.db.prepare("SELECT 1 FROM notices WHERE guild=? AND fingerprint=? AND status='active'").get(guild,fingerprint)) throw new UserError('The upload contains a duplicate notice or repeats one already queued. Nothing from this upload was added.');
        fingerprints.add(fingerprint);
        const jobs=noticeJobs(row,now);
        if(!jobs.some(job=>job.minutes===0))throw new UserError('A notice time passed during validation. Choose a later time.');
        const id=randomBytes(6).toString('hex');
        this.db.prepare('INSERT INTO notices(id,guild,channel,actor,title,body,start,ping,ping_role,offsets,fingerprint,batch,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,guild,row.channel,actor,row.title,row.body,row.start,row.ping,row.pingRole||null,JSON.stringify(row.offsets),fingerprint,batch,now);
        for(const job of jobs)this.db.prepare('INSERT INTO notice_jobs(notice,guild,revision,minutes,due,channel) VALUES(?,?,1,?,?,?)').run(id,guild,job.minutes,job.due,row.channel);
        ids.push(id);
      }
      return {batch,ids};
    });
  }
  noticeHistory(guild,id) { return this.db.prepare('SELECT revision,minutes,due,channel,state,messages,error,sent FROM notice_jobs WHERE guild=? AND notice=? ORDER BY revision DESC,minutes DESC').all(guild,id); }
  noticeStats(guild) {
    const rows=this.db.prepare('SELECT j.state,COUNT(*) n FROM notice_jobs j JOIN notices n ON n.id=j.notice AND n.revision=j.revision WHERE n.guild=? AND j.minutes=0 GROUP BY j.state').all(guild);
    return Object.fromEntries(rows.map(r=>[r.state,r.n]));
  }
  noticeList(guild,status='queued',limit=10,page=1) {
    const filter={queued:"AND j.state IN ('pending','sending')",sent:"AND j.state='sent'",failed:"AND j.state IN ('failed','blocked','unknown','missed','partial')",cancelled:"AND j.state='cancelled'",all:''}[status];
    if(filter===undefined)throw new UserError('Invalid queue status.');
    const where=`FROM notices n JOIN notice_jobs j ON j.notice=n.id AND j.revision=n.revision AND j.minutes=0 WHERE n.guild=? ${filter}`;
    const count=this.db.prepare('SELECT COUNT(*) n '+where).get(guild).n;
    const rows=this.db.prepare('SELECT n.*,j.state '+where+' ORDER BY n.start,n.id LIMIT ? OFFSET ?').all(guild,limit,(page-1)*limit);
    return {count,rows};
  }
  editNotice(guild,id,expectedRevision,actor,row,now=Date.now()) {
    return this.transaction(()=>{
      const current=this.notice(guild,id);
      if(!current||current.revision!==expectedRevision||current.status!=='active')throw new UserError('This notice changed while you were editing it. Open it again.');
      const sending=this.db.prepare("SELECT 1 FROM notice_jobs WHERE guild=? AND notice=? AND state='sending'").get(guild,id);
      const main=this.db.prepare('SELECT state FROM notice_jobs WHERE guild=? AND notice=? AND revision=? AND minutes=0').get(guild,id,current.revision);
      if(sending||main?.state!=='pending')throw new UserError('Only a queued notice that is not currently sending can be edited.');
      const fingerprint=noticeFingerprint(row);
      if(this.db.prepare("SELECT 1 FROM notices WHERE guild=? AND fingerprint=? AND status='active' AND id<>?").get(guild,fingerprint,id))throw new UserError('That edit would duplicate another scheduled notice.');
      const jobs=noticeJobs(row,now);
      if(!jobs.some(job=>job.minutes===0))throw new UserError('Choose a future notice time.');
      this.db.prepare("UPDATE notice_jobs SET state='cancelled' WHERE guild=? AND notice=? AND state='pending'").run(guild,id);
      const revision=current.revision+1;
      this.db.prepare('UPDATE notices SET channel=?,actor=?,title=?,body=?,start=?,ping=?,ping_role=?,offsets=?,fingerprint=?,revision=? WHERE guild=? AND id=?').run(row.channel,actor,row.title,row.body,row.start,row.ping,row.pingRole||null,JSON.stringify(row.offsets),fingerprint,revision,guild,id);
      for(const job of jobs)this.db.prepare('INSERT INTO notice_jobs(notice,guild,revision,minutes,due,channel) VALUES(?,?,?,?,?,?)').run(id,guild,revision,job.minutes,job.due,row.channel);
      return revision;
    });
  }
  cancelNotice(guild,id) {
    return this.transaction(()=>{
      const changed=this.db.prepare("UPDATE notices SET status='cancelled' WHERE guild=? AND id=? AND status='active' AND EXISTS(SELECT 1 FROM notice_jobs j WHERE j.notice=notices.id AND j.revision=notices.revision AND j.minutes=0 AND j.state IN ('pending','sending'))").run(guild,id).changes;
      if(changed)this.db.prepare("UPDATE notice_jobs SET state='cancelled' WHERE guild=? AND notice=? AND state='pending'").run(guild,id);
      return changed;
    });
  }
  cancelNoticeBatch(guild,batch) {
    return this.transaction(()=>{
      const ids=this.db.prepare("SELECT id FROM notices WHERE guild=? AND batch=? AND status='active' AND EXISTS(SELECT 1 FROM notice_jobs j WHERE j.notice=notices.id AND j.revision=notices.revision AND j.minutes=0 AND j.state IN ('pending','sending'))").all(guild,batch);
      for(const {id} of ids){
        this.db.prepare("UPDATE notices SET status='cancelled' WHERE guild=? AND id=?").run(guild,id);
        this.db.prepare("UPDATE notice_jobs SET state='cancelled' WHERE guild=? AND notice=? AND state='pending'").run(guild,id);
      }
      return ids.length;
    });
  }
  dueNotices(now,limit=50) {
    return this.db.prepare("SELECT n.*,j.minutes,j.due,j.state FROM notice_jobs j JOIN notices n ON n.id=j.notice AND n.revision=j.revision WHERE j.state='pending' AND j.due<=? AND n.status='active' AND COALESCE((SELECT json_extract(s.json,'$.noticePaused') FROM settings s WHERE s.guild=n.guild),0)=0 ORDER BY j.due,n.id,j.minutes LIMIT ?").all(now,limit);
  }
  claimNotice(guild,id,revision,minutes) {
    return this.db.prepare("UPDATE notice_jobs SET state='sending' WHERE guild=? AND notice=? AND revision=? AND minutes=? AND state='pending' AND EXISTS(SELECT 1 FROM notices WHERE id=? AND guild=? AND revision=? AND status='active')").run(guild,id,revision,minutes,id,guild,revision).changes>0;
  }
  finishNotice(guild,id,revision,minutes,state,messages=[],error=null) {
    this.db.prepare("UPDATE notice_jobs SET state=?,messages=?,error=?,sent=? WHERE guild=? AND notice=? AND revision=? AND minutes=? AND state='sending'").run(state,JSON.stringify(messages),error,state==='sent'?Date.now():null,guild,id,revision,minutes);
  }
  recordNoticeParts(guild,id,revision,minutes,messages) {
    this.db.prepare("UPDATE notice_jobs SET messages=? WHERE guild=? AND notice=? AND revision=? AND minutes=? AND state='sending'").run(JSON.stringify(messages),guild,id,revision,minutes);
  }
  releaseNotice(guild,id,revision,minutes) {
    this.db.prepare("UPDATE notice_jobs SET state='pending' WHERE guild=? AND notice=? AND revision=? AND minutes=? AND state='sending' AND messages='[]'").run(guild,id,revision,minutes);
  }
  recoverNoticeJobs() { this.db.prepare("UPDATE notice_jobs SET state='unknown',error='Interrupted during send; inspect channel before scheduling again' WHERE state='sending'").run(); }
  createPoll(guild,channel,creator,title,question,options,anonymous,requiredRole,ends) {
    const id=randomBytes(4).toString('hex');
    this.db.prepare('INSERT INTO polls(id,guild,channel,creator,title,question,options_json,anonymous,required_role,created,ends) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,guild,channel,creator,title,question,JSON.stringify(options),anonymous?1:0,requiredRole||null,Date.now(),ends);
    return this.poll(guild,id);
  }
  poll(guild,id) { const row=this.db.prepare('SELECT * FROM polls WHERE guild=? AND id=?').get(guild,id);return row?{...row,options:JSON.parse(row.options_json)}:null; }
  pollMessage(guild,id,message) { this.db.prepare('UPDATE polls SET message=? WHERE guild=? AND id=?').run(message,guild,id); }
  votePoll(guild,id,user,choice,now=Date.now()) {
    return this.transaction(()=>{
      const row=this.poll(guild,id);
      if(!row||row.status!=='open'||row.ends<=now||!Number.isInteger(choice)||choice<0||choice>=row.options.length)return {ok:false};
      this.db.prepare('INSERT INTO poll_votes(poll,user,choice,created) VALUES(?,?,?,?) ON CONFLICT(poll,user) DO UPDATE SET choice=excluded.choice,created=excluded.created').run(id,user,choice,now);
      return {ok:true,changed:true};
    });
  }
  pollCounts(id) { return this.db.prepare('SELECT choice,COUNT(*) count FROM poll_votes WHERE poll=? GROUP BY choice').all(id); }
  pollVoteOf(id,user) { return this.db.prepare('SELECT choice FROM poll_votes WHERE poll=? AND user=?').get(id,user)?.choice??null; }
  pollVoters(id,choice) { return this.db.prepare('SELECT user FROM poll_votes WHERE poll=? AND choice=? ORDER BY created').all(id,choice).map(r=>r.user); }
  closePoll(guild,id) { return this.db.prepare("UPDATE polls SET status='closed' WHERE guild=? AND id=? AND status='open'").run(guild,id).changes>0; }
  close() { this.db.close(); }
}
