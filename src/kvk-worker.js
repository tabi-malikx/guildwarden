import { parentPort,workerData } from 'node:worker_threads';
import readExcelFile from 'read-excel-file/node';
import { findHeader,normalizeKvkRows,validateXlsxArchive } from './kvk-format.js';
import { UserError } from './util.js';

try {
  validateXlsxArchive(workerData.bytes);
  const sheets=await readExcelFile(Buffer.from(workerData.bytes),{parseNumber:value=>value,trim:false});
  if(sheets.length>12)throw new UserError('Use a workbook with at most 12 worksheets.');
  let selected;
  if(workerData.sheet)selected=sheets.find(sheet=>sheet.sheet===workerData.sheet);
  else {
    const candidates=sheets.filter(sheet=>findHeader(sheet.data)>=0);
    if(candidates.length>1)throw new UserError(`Several sheets contain governor tables. Set sheet to one of: ${candidates.map(s=>s.sheet).join(', ').slice(0,700)}.`);
    selected=candidates[0];
  }
  if(!selected)throw new UserError(workerData.sheet?'That worksheet was not found. Check its exact tab name.':'No sheet contains a Governor ID table.');
  parentPort.postMessage({ok:true,data:normalizeKvkRows(selected.data,{sheet:selected.sheet})});
}catch(error) {
  parentPort.postMessage({ok:false,error:error instanceof UserError?error.message:'Could not read this workbook. Open it in Excel, recalculate, and save it as .xlsx.'});
}
