import { DatabaseSync,backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { env } from '../src/env.js';
const dir=resolve('backups');
mkdirSync(dir,{recursive:true,mode:0o700});
const file=join(dir,`guardian-${new Date().toISOString().replace(/[:.]/g,'-')}.sqlite`);
const db=new DatabaseSync(join(env.dataDir,'guardian.sqlite'),{readOnly:true});
try { await backup(db,file); console.log(`Backup created: ${file}`); }
finally { db.close(); }
