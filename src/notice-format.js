import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { parseUTC,UserError } from './util.js';

export const MAX_NOTICES=10000;
export const MAX_IMPORT=1000;
export const MAX_UPLOAD_BYTES=5*1024*1024;
export const MAX_BODY=12000;
export const NOTICE_FIELDS=['utc','title','body','destination','channel_id','ping','reminders'];

export function parseOffsets(value='30;5') {
  if(Array.isArray(value)) value=value.join(';');
  if(typeof value!=='string') throw new UserError('Reminders must be minutes such as 60;15;5, or none.');
  if(value.trim().toLowerCase()==='none') return [];
  const tokens=value.trim().split(/[;,]/).map(s=>s.trim());
  if(tokens.length>10||tokens.some(s=>!/^\d+$/.test(s)||Number(s)<1||Number(s)>10080)) throw new UserError('Use up to 10 reminder offsets in minutes (1–10080), such as 60;15;5, or none.');
  return [...new Set(tokens.map(Number))].sort((a,b)=>b-a);
}

export function parseNoticeFile(text,name) {
  if(Buffer.byteLength(text,'utf8')>MAX_UPLOAD_BYTES) throw new UserError('The upload must be 5 MB or smaller.');
  let rows;
  try {
    if(/\.json$/i.test(name)) rows=JSON.parse(text.replace(/^\uFEFF/,''));
    else if(/\.txt$/i.test(name)) rows=text.replace(/^\uFEFF/,'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(utc=>({utc}));
    else if(/\.csv$/i.test(name)) rows=parse(text,{
      bom:true,skip_empty_lines:true,max_record_size:65536,to:MAX_IMPORT+1,
      columns:headers=>{
        const keys=headers.map(s=>s.trim().toLowerCase());
        if(new Set(keys).size!==keys.length||!keys.includes('utc')||keys.some(s=>!NOTICE_FIELDS.includes(s))) throw new UserError('CSV needs a utc column and may include title, body, destination, channel_id, ping, reminders. Headers must be unique.');
        return keys;
      }
    });
    else throw new UserError('Upload CSV, JSON, or a TXT file with one UTC date/time per line.');
  }catch(error){
    if(error instanceof UserError)throw error;
    throw new UserError(`Could not read ${/\.json$/i.test(name)?'JSON':'CSV'}. Check the file’s syntax, including quotes around CSV messages containing commas or newlines.`);
  }
  if(!Array.isArray(rows)||!rows.length||rows.length>MAX_IMPORT) throw new UserError('Upload between 1 and 1000 schedule rows at a time.');
  return rows;
}

export function normalizeNotice(row,fallback={},now=Date.now()) {
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(k=>!NOTICE_FIELDS.includes(k))) throw new UserError('Each row may contain only utc, title, body, destination, channel_id, ping, and reminders.');
  const choose=key=>row[key]===undefined||row[key]===null||row[key]===''?fallback[key]:row[key];
  const title=choose('title'),body=choose('body'),utc=choose('utc');
  if(typeof title!=='string'||!title.trim()||title.length>150) throw new UserError('Provide a title of 1–150 characters.');
  if(typeof body!=='string'||!body.trim()||body.length>MAX_BODY) throw new UserError('Provide your written message (1–12000 characters).');
  if(typeof utc!=='string') throw new UserError('Provide a UTC time in YYYY-MM-DD HH:mm format.');
  const present=value=>value!==undefined&&value!==null&&value!=='';
  const destination=choose('destination')||'announcements';
  if(!['announcements','timeline'].includes(destination))throw new UserError('Destination must be announcements or timeline.');
  const rawChannel=present(row.channel_id)?row.channel_id:present(row.destination)?fallback.channels?.[destination]:fallback.channel_id||fallback.channels?.[destination];
  if(rawChannel===undefined||rawChannel===null)throw new UserError(`An admin must choose this server’s ${destination==='timeline'?'KvK timeline':'announcements'} channel using /setup channels, or supply a channel override.`);
  if(typeof rawChannel!=='string')throw new UserError('Provide channel_id as a quoted string, so Discord’s long IDs stay exact.');
  const channel=rawChannel.trim();
  if(!/^\d{17,20}$/.test(channel)) throw new UserError('Choose a channel or provide a valid channel_id.');
  const ping=choose('ping')||'none';
  if(!['none','role','everyone'].includes(ping)) throw new UserError('Ping must be none, role, or everyone.');
  return {title,body,start:parseUTC(utc.trim(),now),channel,ping,offsets:parseOffsets(choose('reminders')??'30;5')};
}

export function noticeFingerprint(row) {
  return createHash('sha256').update(JSON.stringify([row.channel,row.title,row.body,row.start,row.ping,row.pingRole||null,row.offsets])).digest('hex');
}

export function noticeJobs(row,now=Date.now()) {
  return [...row.offsets,0].map(minutes=>({minutes,due:row.start-minutes*60000})).filter(job=>job.due>now);
}

export function splitNoticeBody(text,max=3900) {
  const parts=[];
  let remaining=text;
  while(remaining.length>max) {
    let size=max;
    // Do not split an emoji surrogate pair between Discord messages.
    if(/[\uD800-\uDBFF]/.test(remaining[max-1]))size--;
    parts.push(remaining.slice(0,size));remaining=remaining.slice(size);
  }
  if(remaining)parts.push(remaining);
  return parts;
}

export function noticeNonce(id,revision,minutes,part) {
  return createHash('sha256').update(`${id}:${revision}:${minutes}:${part}`).digest('hex').slice(0,24);
}

export async function downloadNoticeFile(attachment,fetchFile=fetch) {
  if(!attachment||!Number.isInteger(attachment.size)||attachment.size<1||attachment.size>MAX_UPLOAD_BYTES) throw new UserError('Upload a CSV, JSON, or TXT attachment of at most 5 MB.');
  let url;
  try{url=new URL(attachment.url);}catch{throw new UserError('Invalid Discord attachment URL.');}
  if(url.protocol!=='https:'||url.port||url.username||url.password||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)||!/^\/(?:ephemeral-)?attachments\//.test(url.pathname)) throw new UserError('Use a file attachment uploaded directly to Discord.');
  const response=await fetchFile(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok||!response.body)throw new UserError('Could not download that attachment. Upload it again.');
  const chunks=[];let total=0;
  for await(const chunk of response.body) {
    total+=chunk.byteLength;
    if(total>MAX_UPLOAD_BYTES)throw new UserError('The actual file exceeds 5 MB.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
