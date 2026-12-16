import { Resvg } from '@resvg/resvg-js';
import { join } from 'node:path';
import { UserError,parseUTC } from './util.js';

export const two=n=>String(n).padStart(2,'0');
export const monthNumber=(year,month)=>year*12+month;
export function monthBounds(now=Date.now()) {
  const first=new Date(now),last=new Date(now+366*86400000);
  return {min:monthNumber(first.getUTCFullYear(),first.getUTCMonth()),max:monthNumber(last.getUTCFullYear(),last.getUTCMonth())};
}
export function calendarDays(year,month,now=Date.now()) {
  const count=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  const today=new Date(now).toISOString().slice(0,10),last=new Date(now+366*86400000).toISOString().slice(0,10);
  return Array.from({length:count},(_,n)=>{
    const day=n+1,iso=`${year}-${two(month+1)}-${two(day)}`;
    return {day,iso,enabled:iso>=today&&iso<=last,label:new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'long'})};
  });
}
export function selectedUTC(draft,now=Date.now()) {
  if(!draft.date)throw new UserError('Choose a calendar date first.');
  if(!Number.isInteger(draft.hour)||draft.hour<0||draft.hour>23||!Number.isInteger(draft.minute)||draft.minute<0||draft.minute>59)throw new UserError('Choose an hour and minute.');
  return parseUTC(`${draft.date} ${two(draft.hour)}:${two(draft.minute)}`,now);
}
export function calendarSVG(year,month,selected,now=Date.now()) {
  const first=(new Date(Date.UTC(year,month,1)).getUTCDay()+6)%7;
  const monthName=new Date(Date.UTC(year,month,1)).toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
  const today=new Date(now).toISOString().slice(0,10);
  const parts=[`<svg xmlns="http://www.w3.org/2000/svg" width="840" height="570" viewBox="0 0 840 570"><rect width="840" height="570" rx="24" fill="#101827"/><rect x="20" y="20" width="800" height="530" rx="18" fill="#172237"/><g font-family="DejaVu Sans"><text x="48" y="69" fill="#f2ca75" font-size="30" font-weight="bold">${monthName}</text><text x="790" y="68" text-anchor="end" fill="#a7bbd7" font-size="16">UTC calendar</text>`];
  for(const [n,name]of ['MON','TUE','WED','THU','FRI','SAT','SUN'].entries())parts.push(`<text x="${84+n*112}" y="124" text-anchor="middle" fill="${n>=5?'#d8b56b':'#8fa9cd'}" font-size="15">${name}</text>`);
  for(const item of calendarDays(year,month,now)) {
    const cell=first+item.day-1,x=84+(cell%7)*112,y=177+Math.floor(cell/7)*59;
    if(item.iso===selected)parts.push(`<rect x="${x-34}" y="${y-32}" width="68" height="49" rx="14" fill="#3479ee"/>`);
    else if(item.iso===today)parts.push(`<rect x="${x-34}" y="${y-32}" width="68" height="49" rx="14" fill="none" stroke="#d8b56b" stroke-width="2"/>`);
    parts.push(`<text x="${x}" y="${y}" text-anchor="middle" fill="${item.iso===selected?'#ffffff':item.enabled?'#e6eefb':'#52627a'}" font-size="24">${item.day}</text>`);
  }
  parts.push('<text x="48" y="530" fill="#9eb4d2" font-size="14">Choose a day from the dropdown below. Gold outline = today.</text></g></svg>');
  return parts.join('');
}
export function calendarPNG(year,month,selected,now=Date.now()) {
  return new Resvg(calendarSVG(year,month,selected,now),{font:{fontFiles:[join(import.meta.dirname,'..','assets','DejaVuSans.ttf')],loadSystemFonts:false,defaultFontFamily:'DejaVu Sans'}}).render().asPng();
}
