import { ActionRowBuilder,AttachmentBuilder,ButtonBuilder,ButtonStyle,LabelBuilder,MessageFlags,ModalBuilder,PermissionFlagsBits as P,StringSelectMenuBuilder,TextInputBuilder,TextInputStyle } from 'discord.js';
import { randomBytes } from 'node:crypto';
import { calendarDays,calendarPNG,monthBounds,monthNumber,selectedUTC,two } from './calendar.js';
import { actor,assertPing,staffChannel } from './guards.js';
import { embed,log } from './messages.js';
import { parseOffsets } from './notice-format.js';
import { scheduleEvent } from './event-service.js';
import { noMentions,plain,UserError,withLock } from './util.js';

const expiry=30*60000;
function resetTime(d) {Object.assign(d,{stage:'time',hour:null,minute:null,timeError:null});}

export function plannerEntry(i) {
  if(!i.isChatInputCommand?.())return null;
  if(i.commandName==='event'&&i.options.getSubcommand()==='create'&&!i.options.getString('utc'))return 'event';
  if(i.commandName==='notice'&&i.options.getSubcommand()==='schedule'&&!i.options.getString('utc'))return 'notice';
  return null;
}

function admin(i) {
  if(!i.memberPermissions?.has(P.ManageGuild))throw new UserError('You need Administrator or Manage Server permission to use the event planner.');
}

export class Planner {
  constructor({clock=Date.now,renderCalendar=calendarPNG,scheduleEventFn=scheduleEvent}={}) {
    this.clock=clock;this.renderCalendar=renderCalendar;this.scheduleEventFn=scheduleEventFn;this.drafts=new Map();this.locks=new Set();
  }
  owns(i) {return Boolean(plannerEntry(i)||String(i.customId||'').startsWith('plan:'));}
  collect() {for(const[id,d]of this.drafts)if(d.expires<=this.clock())this.drafts.delete(id);}
  id(d,action){return `plan:${d.id}:${d.revision}:${action}`;}
  button(d,label,action,style=ButtonStyle.Secondary,disabled=false){return new ButtonBuilder().setCustomId(this.id(d,action)).setLabel(label).setStyle(style).setDisabled(disabled);}
  select(d,action,placeholder,options) {
    return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(this.id(d,action)).setPlaceholder(placeholder).setMinValues(1).setMaxValues(1).setOptions(options));
  }
  form(d) {
    const title=new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(150).setPlaceholder('Your headline');
    const body=new TextInputBuilder().setCustomId('body').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setPlaceholder('Write the complete message to send at the chosen time.');
    if(d.title)title.setValue(d.title);if(d.body)body.setValue(d.body);
    return new ModalBuilder().setCustomId(this.id(d,'details')).setTitle(d.kind==='event'?'Create event':'Schedule notice').addLabelComponents(
      new LabelBuilder().setLabel('Headline').setTextInputComponent(title),
      new LabelBuilder().setLabel(d.kind==='event'?'Body of event':'Body of notice').setTextInputComponent(body)
    );
  }
  async start(i,store,kind) {
    admin(i);this.collect();
    if(this.drafts.size>=1000)throw new UserError('The planner is busy. Try again shortly.');
    for(const[id,draft]of this.drafts)if(draft.owner===i.user.id&&draft.guild===i.guildId&&draft.status==='editing')this.drafts.delete(id);
    const config=store.settings(i.guildId),now=this.clock();
    const rawBody=i.options.getString(kind==='event'?'details':'body')||'';
    const body=rawBody.trim()?rawBody:'';
    if(body.length>4000)throw new UserError('The popup accepts up to 4000 characters. Use typed UTC options or a notice file upload for a longer message.');
    const destination=kind==='event'?'timeline':i.options.getString('destination')||'announcements';
    const d={id:randomBytes(6).toString('hex'),guild:i.guildId,owner:i.user.id,kind,revision:0,status:'editing',stage:'details',expires:now+expiry,
      title:i.options.getString('title')?.trim()||'',body,year:new Date(now).getUTCFullYear(),month:new Date(now).getUTCMonth(),date:null,
      hour:null,minute:null,channel:i.options.getChannel('channel')?.id||(destination==='timeline'?config.timelineChannel:config.announcementChannel)||i.channelId,
      ping:'none',offsets:kind==='event'?[]:parseOffsets(i.options.getString('reminders')??config.noticeReminders)};
    this.drafts.set(d.id,d);
    return i.showModal(this.form(d));
  }
  draft(i) {
    const [,id,revision,action]=String(i.customId).split(':');
    const d=this.drafts.get(id);
    if(!d||d.expires<=this.clock()){if(d)this.drafts.delete(id);throw new UserError('This planner expired or the bot restarted. Run /event create or /notice schedule again.');}
    if(d.guild!==i.guildId||d.owner!==i.user.id)throw new UserError('Only the person who opened this planner can use it, in the same server.');
    admin(i);
    if(d.status!=='editing')throw new UserError('This planner was already submitted or cancelled. Check your saved events/notices.');
    if(!/^\d+$/.test(revision)||Number(revision)!==d.revision)throw new UserError('That is an older version of the planner. Use the latest panel.');
    return {d,action};
  }
  view(d,store) {
    const now=this.clock(),config=store.settings(d.guild),rows=[],files=[];
    const base={content:undefined,embeds:[],components:rows,attachments:[],files,allowedMentions:noMentions};
    if(d.stage==='calendar') {
      const bounds=monthBounds(now),current=monthNumber(d.year,d.month);
      const card=embed(store,d.guild,'📅 1/3 · Select date',`**${plain(d.title)}**\nChoose a day below. All times use **UTC**.`).setImage('attachment://calendar.png');
      files.push(new AttachmentBuilder(this.renderCalendar(d.year,d.month,d.date,now),{name:'calendar.png'}));base.embeds=[card];
      for(const[part,min,max]of [['a',1,16],['b',17,31]]) {
        const options=calendarDays(d.year,d.month,now).filter(day=>day.enabled&&day.day>=min&&day.day<=max).map(day=>({label:day.label,value:String(day.day),default:day.iso===d.date}));
        if(options.length)rows.push(this.select(d,`day-${part}`,`Choose a day (${min}–${max})`,options));
      }
      rows.push(new ActionRowBuilder().addComponents(this.button(d,'Previous month','previous-month',ButtonStyle.Secondary,current<=bounds.min),this.button(d,'Today','today'),this.button(d,'Next month','next-month',ButtonStyle.Secondary,current>=bounds.max),this.button(d,'Cancel','cancel',ButtonStyle.Danger)));
      return base;
    }
    const complete=d.date&&d.hour!==null&&d.minute!==null;
    const epoch=complete?Date.parse(`${d.date}T${two(d.hour)}:${two(d.minute)}:00Z`):null;
    const time=`**UTC:** ${d.date} · ${d.hour===null?'HH':two(d.hour)}:${d.minute===null?'MM':two(d.minute)}${epoch?`\n**Your time:** <t:${Math.floor(epoch/1000)}:F>`:''}`;
    if(d.stage==='time') {
      base.embeds=[embed(store,d.guild,'🕒 2/3 · Select time',`${time}\n\nChoose an hour, then one minute from any of the three minute menus. Every number from **00–59** is available.${d.timeError?`\n\n⚠️ ${d.timeError}`:''}`)];
      rows.push(this.select(d,'hour','Hour · UTC (00–23)',Array.from({length:24},(_,n)=>({label:`${two(n)}:xx UTC`,value:String(n),default:n===d.hour}))));
      for(const min of [0,20,40])rows.push(this.select(d,`minute-${min}`,`Minute · ${two(min)}–${two(min+19)}`,Array.from({length:20},(_,n)=>({label:two(min+n),value:String(min+n),default:min+n===d.minute}))));
      rows.push(new ActionRowBuilder().addComponents(this.button(d,'← Date','back'),this.button(d,'Cancel','cancel',ButtonStyle.Danger)));
      return base;
    }
    if(d.stage==='ping') {
      const destination=d.channel?`<#${d.channel}>`:'No destination configured';
      base.embeds=[embed(store,d.guild,'📣 3/3 · Ping everyone?',`**${plain(d.title)}**\n${time}\n\n**Send to:** ${destination}\nYour saved headline and full body will be sent at this time.\n\nChoose **Yes** or **No** to save the schedule.${!config.allowEveryone?'\n\nEveryone pings are off in this server. An admin can enable them once with `/setup alerts everyone:true`.':''}`)];
      rows.push(new ActionRowBuilder().addComponents(this.button(d,'Yes, ping everyone','finish-everyone',ButtonStyle.Success,!config.allowEveryone),this.button(d,'No ping','finish-none',ButtonStyle.Primary),this.button(d,'← Time','back'),this.button(d,'Cancel','cancel',ButtonStyle.Danger)));
      return base;
    }
    throw new UserError('This planner step is unavailable. Start again.');
  }
  async validate(i,store,d) {
    const start=selectedUTC(d,this.clock());
    if(!d.channel)throw new UserError(`Set this server’s default channel with /setup channels ${d.kind==='event'?'timeline':'announcements'}, then reopen the planner.`);
    await actor(i,P.ManageGuild);
    const {channel,member}=await staffChannel(i,d.channel);
    const config=store.settings(i.guildId);
    assertPing(config,d.ping,member.permissionsIn(channel),channel.permissionsFor(i.guild.members.me));
    return {start,config};
  }
  async handle(i,store) {
    const kind=plannerEntry(i);if(kind)return this.start(i,store,kind);
    const {d,action}=this.draft(i);
    return withLock(this.locks,d.id,async()=>{
      // Recheck the revision after acquiring the operation lock.
      this.draft(i);
      if(i.isModalSubmit?.()) {
        if(action!=='details'||d.stage!=='details')throw new UserError('This message form is no longer available.');
        const title=i.fields.getTextInputValue('title').trim(),body=i.fields.getTextInputValue('body');
        if(!title||title.length>150||body.length>4000||!body.trim())throw new UserError('Provide a headline and body (up to 4000 characters).');
        d.title=title;d.body=body;d.stage='calendar';d.revision++;
        if(i.isFromMessage?.())await i.deferUpdate();else await i.deferReply({flags:MessageFlags.Ephemeral});
        return i.editReply(this.view(d,store));
      }
      await i.deferUpdate();
      if(action==='cancel'){d.status='cancelled';d.revision++;return i.editReply({content:'Planner cancelled. Nothing was scheduled.',embeds:[],components:[],attachments:[]});}
      if(['finish-everyone','finish-none'].includes(action)) {
        if(d.stage!=='ping')throw new UserError('Choose a date and time before finishing.');
        d.ping=action==='finish-everyone'?'everyone':'none';
        const {start,config}=await this.validate(i,store,d);
        d.status='publishing';d.revision++;
        await i.editReply({content:'Saving your confirmed schedule…',embeds:[],components:[],attachments:[]});
        try {
          let text;
          if(d.kind==='event') {
            const event=await this.scheduleEventFn(i,store,{title:d.title,details:d.body,start,channel:d.channel,ping:d.ping});
            text=`✅ Saved! Your headline and body will be sent to <#${d.channel}> at <t:${Math.floor(start/1000)}:F>. Ping: ${d.ping==='everyone'?'@everyone':'none'}. Event ID: ${event.id}.`;
          }else {
            const {ids,batch}=store.queueNotices(i.guildId,i.user.id,[{title:d.title,body:d.body,start,channel:d.channel,ping:d.ping,pingRole:d.ping==='role'?config.alertRole:null,offsets:d.offsets}],this.clock());
            await log(store,i.guild,'Written notice scheduled',`Notice \`${ids[0]}\` · by <@${i.user.id}>`);
            text=`✅ Done! Notice saved for <t:${Math.floor(start/1000)}:F> in <#${d.channel}>. Ping: ${d.ping==='everyone'?'@everyone':'none'}. ID: ${ids[0]} · batch ${batch}.`;
          }
          d.status='done';return i.editReply({content:text,embeds:[],components:[],attachments:[],allowedMentions:noMentions});
        }catch(error){d.status='failed';await i.editReply({content:'The schedule could not finish saving. Check the events/notices list and destination channel before retrying.',components:[],embeds:[],attachments:[]}).catch(()=>{});throw error;}
      }
      const value=i.values?.[0];
      if(d.stage==='calendar') {
        if(['previous-month','next-month'].includes(action)) {
          const bounds=monthBounds(this.clock()),next=monthNumber(d.year,d.month)+(action==='next-month'?1:-1);
          if(next<bounds.min||next>bounds.max)throw new UserError('Choose a month within the next year.');
          d.year=Math.floor(next/12);d.month=next%12;d.date=null;
        }else if(action==='today') {const now=new Date(this.clock());d.year=now.getUTCFullYear();d.month=now.getUTCMonth();d.date=now.toISOString().slice(0,10);resetTime(d);}
        else if(['day-a','day-b'].includes(action)) {
          const day=calendarDays(d.year,d.month,this.clock()).find(day=>String(day.day)===value&&day.enabled);
          if(!day)throw new UserError('Choose an available day from the calendar.');d.date=day.iso;resetTime(d);
        }
        else throw new UserError('Use the current calendar controls.');
      }else if(d.stage==='time') {
        let changed=false;
        if(action==='hour'){if(!/^\d+$/.test(value||'')||Number(value)>23)throw new UserError('Choose an hour from 00 to 23.');d.hour=Number(value);changed=true;}
        else if(/^minute-(0|20|40)$/.test(action)) {
          const min=Number(action.split('-')[1]);
          if(!/^\d+$/.test(value||'')||Number(value)<min||Number(value)>min+19)throw new UserError('Choose a minute from that menu.');
          d.minute=Number(value);changed=true;
        }
        else if(action==='back')d.stage='calendar';
        else throw new UserError('Use the current time controls.');
        if(changed) {
          d.timeError=null;
          if(d.hour!==null&&d.minute!==null) {
            try{selectedUTC(d,this.clock());d.stage='ping';}
            catch(error){if(!(error instanceof UserError))throw error;d.timeError=error.message;}
          }
        }
      }else if(d.stage==='ping') {
        if(action==='back')resetTime(d);else throw new UserError('Choose Yes or No to finish, or go back to change the time.');
      }else throw new UserError('Finish the event details form first.');
      d.revision++;return i.editReply(this.view(d,store));
    });
  }
}
