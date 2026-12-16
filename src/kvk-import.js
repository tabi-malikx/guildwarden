import { Worker } from 'node:worker_threads';
import { KVK_LIMITS } from './kvk-format.js';
import { UserError } from './util.js';

let busy=false;
export async function downloadKvkFile(attachment,fetchFile=fetch) {
  if(!attachment||!Number.isInteger(attachment.size)||attachment.size<1||attachment.size>KVK_LIMITS.upload||!/^.+\.xlsx$/i.test(attachment.name||''))throw new UserError('Attach an .xlsx workbook up to 5 MB.');
  let url;try{url=new URL(attachment.url);}catch{throw new UserError('Invalid Discord file attachment.');}
  if(url.protocol!=='https:'||url.port||url.username||url.password||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)||!/^\/(?:ephemeral-)?attachments\//.test(url.pathname))throw new UserError('Attach the Excel file directly to this Discord command.');
  const response=await fetchFile(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok||!response.body)throw new UserError('Could not download that attachment. Upload it again.');
  const chunks=[];let total=0;
  for await(const chunk of response.body){total+=chunk.byteLength;if(total>KVK_LIMITS.upload)throw new UserError('The actual Excel file exceeds 5 MB.');chunks.push(Buffer.from(chunk));}
  return Buffer.concat(chunks);
}
export async function importKvkWorkbook(attachment,sheet,{fetchFile=fetch}={}) {
  if(busy)throw new UserError('Another Excel upload is processing. Try again in a moment.');
  busy=true;
  try {
    const bytes=await downloadKvkFile(attachment,fetchFile);
    return await new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./kvk-worker.js',import.meta.url),{workerData:{bytes,sheet},resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:16,stackSizeMb:4}});
      let settled=false;
      const finish=(error,data)=>{if(settled)return;settled=true;clearTimeout(timer);void worker.terminate();if(error)reject(error);else resolve(data);};
      const timer=setTimeout(()=>finish(new UserError('This workbook took too long to read. Remove unused sheets, images or formatting and retry.')),30000);
      worker.once('message',result=>finish(result.ok?null:new UserError(result.error),result.data));
      worker.once('error',()=>finish(new UserError('This workbook is too large or could not be parsed. Simplify it and retry.')));
      worker.once('exit',()=>{if(!settled)finish(new UserError('The spreadsheet import stopped. Your saved stats were not changed.'));});
    });
  }finally{busy=false;}
}
