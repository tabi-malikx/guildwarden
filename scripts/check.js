import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
function collect(dir) {
  return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    if(['node_modules','data','backups'].includes(entry.name)||entry.name.startsWith('.')) return [];
    const path=join(dir,entry.name);
    return entry.isDirectory()?collect(path):/\.(?:js|cjs)$/.test(path)?[path]:[];
  });
}
let failed=false;
const files=collect('.');
for(const file of files) {
  const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});
  if(result.status!==0){failed=true;console.error(file,result.stderr);}
}
console.log(`Syntax checked ${files.length} JavaScript files.`);
if(failed)process.exitCode=1;
