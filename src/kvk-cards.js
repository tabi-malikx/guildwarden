import { ActionRowBuilder,ButtonBuilder,ButtonStyle } from 'discord.js';
import { embed } from './messages.js';
import { metricNumber } from './kvk-format.js';
import { splitNoticeBody } from './notice-format.js';
import { clip,noMentions,plain } from './util.js';

export function kpBadge(percent) {
  if(percent===null)return {text:'⚔️ No KP target supplied',color:0x64748b};
  if(percent>=300)return {text:'☠️ Kingdom Menace',color:0xa855f7};
  if(percent>=200)return {text:'🐋 Whale Mode',color:0x3b82f6};
  if(percent>=150)return {text:'🔥 Big Killer',color:0xf97316};
  if(percent>=100)return {text:'🎯 Target Smashed',color:0x22c55e};
  return {text:'⚔️ On the Grind',color:0x64748b};
}
export function reached(actual,goal) {
  const a=metricNumber(actual),g=metricNumber(goal);
  const result=a!==null&&a>=0&&g!==null&&g>0?a/g*100:null;
  return result!==null&&Number.isFinite(result)?result:null;
}
const percent=p=>`${p.toLocaleString('en-US',{maximumFractionDigits:1})}%`;
function numberText(value) {
  if(value===null||value===undefined||String(value).trim()==='')return 'Not supplied';
  const text=String(value).trim();
  if(/^[+-]?\d+$/.test(text))return BigInt(text).toLocaleString('en-US');
  const n=metricNumber(text);
  return n===null?text:n.toLocaleString('en-US',{maximumFractionDigits:10});
}
const deadBadge=p=>p===null?'💀 No dead target supplied':p>=200?'💀 Kingdom Shield':p>=150?'🛡️ Frontline Hero':p>=100?'🛡️ Target Reached':'⚔️ Still Fighting';
function progress(value,goal,p,badge) {
  const bar=p===null?'':`\n${'▰'.repeat(Math.min(10,Math.floor(p/10)))}${'▱'.repeat(Math.max(0,10-Math.floor(p/10)))} **${percent(p)}**`;
  return `**${numberText(value)}** / ${numberText(goal)}${bar}\n${badge}`;
}
function suppliedReached(value,p) {
  const n=metricNumber(value);
  if(p!==null&&n!==null&&(Math.abs(n-p)<1e-7||Math.abs(n*100-p)<1e-7))return percent(p);
  return numberText(value);
}

export function kvkCardPages(store,guild,kvk,record,owner) {
  const columns=JSON.parse(kvk.columns_json),values=JSON.parse(record.values_json),stats=Object.create(null);
  columns.forEach((column,index)=>{stats[column.key]=values[index];});
  const kp=reached(stats.kp,stats.kp_required),dead=reached(stats.dead,stats.dead_required),badge=kpBadge(kp);
  let dkp=stats.dkp,calculated=false;
  if(dkp===undefined||dkp==='') {
    const parts=['t5_dead','t4_dead','t5_kills','t4_kills'].map(key=>metricNumber(stats[key]));
    if(parts.every(n=>n!==null&&n>=0)){const total=parts[0]*7+parts[1]*5+parts[2]*5+parts[3]*3;if(Number.isSafeInteger(total)){dkp=String(total);calculated=true;}}
  }
  const name=stats.name?.trim()||'Governor';
  let description=`**${plain(name)}** · Governor ID: \`${record.governor}\`\n**${badge.text}**`;
  if(kp!==null&&dead!==null)description+=kp>=100&&dead>=100?'\n✅ Both requirements achieved!':`\n${kp>=100?'✅ KP target reached':'⚔️ KP target in progress'} · ${dead>=100?'✅ Dead target reached':'💀 Dead target in progress'}`;
  if(kvk.archived)description+='\n📚 Archived KvK';
  const fields=[];
  function field(label,value,inline=true) {
    const chunks=splitNoticeBody(plain(value),900);
    for(let n=0;n<chunks.length;n++)fields.push({name:clip(plain(label)+(n?' (continued)':''),200),value:chunks[n]||'Not supplied',inline:chunks.length===1&&inline});
  }
  field('⚔️ Kill Points',progress(stats.kp,stats.kp_required,kp,badge.text));
  field('💀 Total Dead',progress(stats.dead,stats.dead_required,dead,deadBadge(dead)));
  field('🏆 DKP',numberText(dkp)+(calculated?'\nCalculated from T4/T5 kills and deaths':''));
  const skip=new Set(['governor_id','name','kp','kp_required','dead','dead_required','dkp']);
  for(const [index,column] of columns.entries()) {
    if(skip.has(column.key))continue;
    const value=column.key==='kp_reached'?suppliedReached(values[index],kp):column.key==='dead_reached'?suppliedReached(values[index],dead):numberText(values[index]);
    field(column.key==='performance_tag'?'📋 Performance Tag (sheet)':column.label,value,!column.key.startsWith('extra_'));
  }
  if(!columns.some(column=>column.key==='power_change')) {
    const current=metricNumber(stats.power),start=metricNumber(stats.start_power);
    if(current!==null&&start!==null)field('Power Change (calculated)',numberText(current-start));
  }
  const pages=[];let selected=[],length=description.length+350;
  for(const next of fields) {
    const size=next.name.length+next.value.length;
    if(selected.length&&(selected.length>=20||length+size>5400)){pages.push(selected);selected=[];length=description.length+350;}
    selected.push(next);length+=size;
  }
  if(selected.length)pages.push(selected);
  return pages.map((page,index)=>{
    const card=embed(store,guild,`🏰 ${plain(kvk.name)} · KvK Stats`,description).setColor(badge.color).setFields(page).setTimestamp(kvk.updated);
    card.setFooter({text:clip(`${card.data.footer.text} · Revision ${kvk.revision} · Page ${index+1}/${pages.length}`,200)});
    const components=[];
    if(pages.length>1) {
      const custom=page=>`kvkpage:${kvk.id}:${record.governor}:${kvk.revision}:${page}:${owner}`;
      components.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(custom(index-1)).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(index===0),
        new ButtonBuilder().setCustomId(custom(index+1)).setLabel('More stats').setStyle(ButtonStyle.Primary).setDisabled(index===pages.length-1)
      ));
    }
    return {content:'',embeds:[card],components,allowedMentions:noMentions};
  });
}
