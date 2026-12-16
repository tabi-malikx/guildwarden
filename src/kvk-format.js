import { UserError } from './util.js';

export const KVK_LIMITS={upload:5*1024*1024,expanded:25*1024*1024,rows:20000,columns:80,cell:2000,json:16*1024*1024,seasons:50,totalRows:100000};
const groups={
  governor_id:['Governor ID','Gov ID','GovernorID','ID'],
  name:['Governor Name','Name','Governor'],
  power:['Power','Current Power'],start_power:['Start Power','Starting Power','Initial Power'],
  power_change:['Power Diff','Power Difference','Power Change'],
  kp_required:['KP Requirements','Kill Points Required','KP Required','KP Requirement','Required KP','Kill Point Requirement'],
  kp:['KP','Kill Points','KP (T4+T5)','T4+T5 KP'],
  t4_kills:['T4','T4 Kills','Tier 4 Kills'],t5_kills:['T5','T5 Kills','Tier 5 Kills'],
  acclaim:['Acclaim'],healed:['Healed','Healed Troops'],
  dead_required:['Dead Requirements','Dead Required','Dead Requirement','Required Dead','Deaths Required'],
  dead:['Total Dead','Dead','Deaths','Total Deaths'],
  kp_reached:['KP Reached','Reached KP','KP Completion','KP Percentage'],
  dead_reached:['Dead Reached','Reached Dead','Dead Completion','Dead Percentage'],
  dkp:['DKP','DKP Points'],performance_tag:['Performance Tag','Performance'],trade_ratio:['Trade Ratio'],
  t4_dead:['T4 Dead','T4 Deaths'],t5_dead:['T5 Dead','T5 Deaths']
};
export const headingKey=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
const aliases=new Map(Object.entries(groups).flatMap(([key,names])=>names.map(name=>[headingKey(name),key])));
export const canonicalHeading=value=>aliases.get(headingKey(value))||null;

export function governorId(value) {
  const id=String(value??'').trim().replace(/^(\d+)\.0+$/,'$1');
  if(!/^\d{1,24}$/.test(id))throw new UserError('Governor IDs must contain 1–24 digits. Store long IDs as Text in Excel.');
  return id;
}
export function kvkName(value) {
  const name=String(value??'').normalize('NFKC').trim();
  if(!name||name.length>80||/[\u0000-\u001f\u007f]/.test(name))throw new UserError('Choose a KvK name of 1–80 characters.');
  return {name,key:name.toLowerCase()};
}
export function metricNumber(value) {
  if(value===undefined||value===null||String(value).trim()==='')return null;
  let text=String(value).trim().replace(/[\s,_]/g,'').replace(/−/g,'-');
  if(/^\(.*\)$/.test(text))text='-'+text.slice(1,-1);
  const match=/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))([kmb])?$/i.exec(text);
  if(!match)return null;
  const number=Number(match[1])*({k:1000,m:1000000,b:1000000000}[match[2]?.toLowerCase()]||1);
  return Number.isFinite(number)&&Math.abs(number)<=Number.MAX_SAFE_INTEGER?number:null;
}

export function findHeader(rows) {
  for(let index=0;index<Math.min(rows.length,50);index++) {
    const keys=(rows[index]||[]).map(canonicalHeading);
    if(keys.includes('governor_id')&&(keys.includes('name')||keys.filter(Boolean).length>=3))return index;
  }
  return -1;
}
function cellText(value) {
  if(value===null||value===undefined)return '';
  const text=value instanceof Date?value.toISOString():typeof value==='boolean'?(value?'Yes':'No'):String(value);
  if(text.length>KVK_LIMITS.cell)throw new UserError(`A cell exceeds ${KVK_LIMITS.cell} characters.`);
  if(/^#(?:REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!)/.test(text))throw new UserError('The sheet contains formula errors. Recalculate and save it in Excel before uploading.');
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');
}
export function normalizeKvkRows(rows,{sheet='Sheet1'}={}) {
  const header=findHeader(rows);
  if(header<0)throw new UserError('No governor table found. Include Governor ID (or Gov ID) and a name/stat header in the first 50 rows.');
  if(rows.length-header-1>KVK_LIMITS.rows+100)throw new UserError(`Use at most ${KVK_LIMITS.rows.toLocaleString('en-US')} governor rows per sheet.`);
  const width=rows.slice(header).reduce((max,row)=>Math.max(max,row.length),0);
  if(width>KVK_LIMITS.columns)throw new UserError(`Use at most ${KVK_LIMITS.columns} columns per sheet.`);
  const known=new Set(),labels=new Map();
  const columns=Array.from({length:width},(_,index)=>{
    const label=String(rows[header][index]??'').trim()||`Column ${index+1}`;
    if(label.length>100)throw new UserError('Column headings must be 100 characters or shorter.');
    const canonical=canonicalHeading(label);
    if(canonical&&known.has(canonical))throw new UserError(`Two columns mean “${label}”. Remove the duplicate or rename the additional column.`);
    if(canonical)known.add(canonical);
    const n=(labels.get(label)||0)+1;labels.set(label,n);
    return {key:canonical||`extra_${index}`,label:n>1?`${label} (${n})`:label};
  });
  const idColumn=columns.findIndex(column=>column.key==='governor_id'),nameColumn=columns.findIndex(column=>column.key==='name');
  const players=[],ids=new Set();let bytes=0;
  for(let index=header+1;index<rows.length;index++) {
    const row=rows[index]||[];
    if(!row.some(value=>value!==null&&value!==undefined&&String(value).trim()!==''))continue;
    if(row.length>KVK_LIMITS.columns)throw new UserError(`Row ${index+1} has too many columns.`);
    const raw=row[idColumn];
    // Ignore totals/notes, but never silently drop a row which looks like a governor.
    if(raw===null||raw===undefined||String(raw).trim()==='') {
      if(nameColumn>=0&&/^(?:grand\s*)?total(?:s)?$/i.test(String(row[nameColumn]??'').trim()))continue;
      throw new UserError(`Row ${index+1} has no Governor ID. Remove notes/total rows from the data table.`);
    }
    if(/^(?:grand\s*)?total(?:s)?$/i.test(String(raw).trim()))continue;
    let id;try{id=governorId(raw);}catch(error){throw new UserError(`Row ${index+1}: ${error.message}`);}
    if(ids.has(id))throw new UserError(`Governor ${id} appears twice. Nothing was imported.`);
    ids.add(id);
    const values=columns.map((column,n)=>n===idColumn?id:cellText(row[n]));
    const json=JSON.stringify(values);bytes+=Buffer.byteLength(json);
    if(Buffer.byteLength(json)>16384||bytes>KVK_LIMITS.json)throw new UserError('The governor table is too large. Remove long notes or split the workbook.');
    players.push({id,values});
    if(players.length>KVK_LIMITS.rows)throw new UserError(`Use at most ${KVK_LIMITS.rows.toLocaleString('en-US')} governors per sheet.`);
  }
  if(!players.length)throw new UserError('The selected sheet has no governor data.');
  return {sheet,headerRow:header+1,columns,players};
}

export function validateXlsxArchive(bytes) {
  const data=Buffer.from(bytes);
  if(data.length<22||data.length>KVK_LIMITS.upload)throw new UserError('Upload an XLSX file up to 5 MB.');
  let end=-1;
  for(let n=data.length-22;n>=Math.max(0,data.length-65557);n--)if(data.readUInt32LE(n)===0x06054b50){end=n;break;}
  if(end<0||data.readUInt16LE(end+4)||data.readUInt16LE(end+6))throw new UserError('This file is not a supported XLSX workbook.');
  const count=data.readUInt16LE(end+10),size=data.readUInt32LE(end+12),offset=data.readUInt32LE(end+16);
  if(!count||count>3000||offset+size>end)throw new UserError('The workbook archive is too complex or invalid.');
  let position=offset,expanded=0;const names=new Set();
  for(let n=0;n<count;n++) {
    if(position+46>data.length||data.readUInt32LE(position)!==0x02014b50)throw new UserError('The workbook archive is damaged.');
    if(data.readUInt16LE(position+8)&1)throw new UserError('Password-protected workbooks are not supported.');
    const length=data.readUInt16LE(position+28),extra=data.readUInt16LE(position+30),comment=data.readUInt16LE(position+32);
    const uncompressed=data.readUInt32LE(position+24);expanded+=uncompressed;
    if(expanded>KVK_LIMITS.expanded)throw new UserError('The uncompressed workbook exceeds 25 MB. Remove images or unused formatting.');
    if(position+46+length+extra+comment>offset+size)throw new UserError('The workbook archive is damaged.');
    const name=data.subarray(position+46,position+46+length).toString('utf8');
    if(names.has(name))throw new UserError('The workbook contains duplicate archive entries.');
    names.add(name);position+=46+length+extra+comment;
  }
  if(!names.has('[Content_Types].xml')||!names.has('xl/workbook.xml'))throw new UserError('Upload an .xlsx workbook, not a CSV, ZIP or renamed file.');
}
