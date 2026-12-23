import { PermissionFlagsBits as P } from 'discord.js';

const str=(name,description,required=false,max_length=1000,choices)=>({type:3,name,description,required,max_length,...(choices?{choices:choices.map(value=>({name:value,value}))}:{})});
const int=(name,description,required=false,min_value=0,max_value=100000000000)=>({type:4,name,description,required,min_value,max_value});
const bool=(name,description)=>({type:5,name,description,required:false});
const user=(required=true)=>({type:6,name:'user',description:'Server member',required});
const role=(name,description,required=false)=>({type:8,name,description,required});
const attachment=()=>({type:11,name:'file',description:'CSV, JSON, or TXT schedule attachment (max 5 MB)',required:true});
const channel=(name,description,required=false,types=[0,5])=>({type:7,name,description,required,channel_types:types});
const sub=(name,description,options=[])=>({type:1,name,description,options});
const cmd=(name,description,permission,options=[])=>({
  type:1,name,description,contexts:[0],integration_types:[0],
  default_member_permissions:permission?permission.toString():null,options
});
const reason=()=>str('reason','Reason for the moderation case',true,500);
const ping=()=>str('ping','Explicit alert mention; none by default',false,20,['none','role','everyone']);
const destination=()=>str('destination','Use this server’s configured announcements or KvK timeline channel',false,20,['announcements','timeline']);
const kvkChoice=(required=true)=>({...str('name','KvK name',required,80),autocomplete:true});

export const commands = [
  cmd('help','See bot features and command examples'),
  cmd('ping','Check connection and uptime'),
  cmd('invite','Get this bot’s multi-server invite link'),
  cmd('settings','View this server’s configuration',P.ManageGuild),
  cmd('welcome','Preview this server’s welcome embed privately',P.ManageGuild,[sub('preview','Preview the saved welcome using your profile')]),
  cmd('setup','Configure features for this server only',P.ManageGuild,[
    sub('brand','Set this server’s bot nickname and embed name',[str('name','Server-specific name (1–32 characters)',true,32)]),
    sub('channels','Choose this server’s channels from Discord selectors',[
      channel('announcements','Announcements and scheduled mail channel'),channel('timeline','KvK timeline and event channel'),
      channel('welcome','Welcome channel'),channel('staff_logs','Private staff log channel'),
      channel('ticket_panel','Channel for the ticket panel'),channel('self_roles','Channel for self-role panels'),channel('bot_setup','Staff-only channel for private Excel uploads')]),
    sub('logs','Choose a private staff log channel',[channel('channel','Staff-only log channel',true)]),
    sub('welcome','Configure greeting and safe auto-role',[
      channel('channel','Welcome channel'),role('role','Optional safe auto-role'),str('title','Welcome message title',false,150),
      str('text','Use {user}, {username}, {server}, {count}, and {brand}',false,3000),bool('enabled','Enable or disable welcomes'),
      str('preset','Apply a polished welcome style',false,20,['community','kingdom']),
      str('footer','Footer text; supports welcome placeholders',false,200),str('color','Six-digit hex color, e.g. #D6AD55',false,7),
      {type:11,name:'banner',description:'Upload a PNG/JPG/WebP/GIF welcome banner (max 5 MB)',required:false},
      str('banner_url','Optional HTTPS image URL instead of an uploaded banner',false,1000),
      bool('clear_banner','Remove the current welcome banner'),bool('show_links','Show useful server channels and link buttons'),
      bool('ping_member','Notify only the new member with the welcome mention')]),
    sub('welcome-links','Choose extra channels for welcome navigation',[
      channel('rules','Rules channel'),channel('introductions','Introductions channel'),channel('chat','General chat channel'),
      bool('clear','Clear the three extra welcome links')]),
    sub('tickets','Configure private support tickets',[
      channel('category','Dedicated ticket category',true,[4]),role('support','Support team role',true),
      channel('panel','Ticket panel channel'),str('title','Ticket panel title',false,150),str('text','Ticket panel description',false,2000)]),
    sub('alerts','Configure RoK alerts and optional mass mentions',[
      channel('channel','Optional announcement channel'),role('role','Alert subscribers role'),
      bool('everyone','Explicitly allow @everyone alerts; default disabled')]),
    sub('automod','Enable optional message protections',[
      bool('spam','Delete bursts of messages and add a 60-second timeout'),
      bool('invites','Delete Discord invite links from non-staff'),
      int('limit','Message count threshold',false,4,20),int('window','Burst window in seconds',false,3,30)]),
    sub('reset','Turn off a feature in this server',[str('feature','Feature to disable',true,20,['welcome','logs','tickets','alerts','announcements','timeline','bot_setup','automod'])])
  ]),
  cmd('warn','Record a member warning',P.ModerateMembers,[user(),reason()]),
  cmd('warnings','View the last 25 active warnings for a member',P.ModerateMembers,[user()]),
  cmd('removewarn','Revoke a warning while preserving case history',P.ModerateMembers,[int('case','Warning case number',true,1),reason()]),
  cmd('cases','View the last 25 moderation cases',P.ModerateMembers,[user(false)]),
  cmd('kick','Kick a current server member',P.KickMembers,[user(),reason()]),
  cmd('ban','Ban a current server member; keeps their messages',P.BanMembers,[user(),reason()]),
  cmd('unban','Unban a user by their Discord user ID',P.BanMembers,[str('user_id','Discord user ID',true,20),reason()]),
  cmd('timeout','Temporarily time out a member',P.ModerateMembers,[user(),str('duration','For example 10m, 2h, or 1d; max 28d',true,20),reason()]),
  cmd('untimeout','Remove a member timeout',P.ModerateMembers,[user(),reason()]),
  cmd('clear','Delete up to 100 recent messages in this text channel',P.ManageMessages,[int('amount','Messages younger than 14 days',true,1,100)]),
  cmd('slowmode','Set this text channel’s slowmode delay',P.ManageChannels,[int('seconds','0 disables slowmode',true,0,21600)]),
  cmd('lock','Block @everyone from sending in this text channel',P.ManageChannels,[reason()]),
  cmd('unlock','Restore the @everyone permissions saved by /lock',P.ManageChannels,[reason()]),
  cmd('announce','Send a formatted announcement with an optional everyone mention',P.ManageGuild,[str('title','Announcement title',true,150),str('body','Announcement text',true,3500),channel('channel','Override this server’s announcements channel'),bool('everyone','Mention @everyone? True = yes, false = no'),ping()]),
  cmd('kvk','Staff: upload private Excel sheets and manage separate KvK stats channels',P.ManageGuild,[
    sub('upload','Upload Excel privately and select its separate KvK stats channel',[
      str('name','Name of this KvK, e.g. KvK 5 — Wind',true,80),
      {type:11,name:'file',description:'Your .xlsx spreadsheet (max 5 MB)',required:true},
      channel('channel','Select the KvK channel where members will use /id',true),
      str('sheet','Optional exact worksheet tab name if the file has several governor tables',false,128)]),
    sub('list','List this server’s saved KvKs',[int('page','Page number',false,1,5)]),
    sub('info','View a KvK’s linked channel and last update',[kvkChoice(false)]),
    sub('history','View private upload history for a KvK',[kvkChoice()]),
    sub('rename','Rename a KvK without changing its saved stats',[kvkChoice(),str('new_name','Replacement KvK name',true,80)]),
    sub('move','Link a KvK to a different stats channel',[kvkChoice(),channel('channel','Select the replacement stats channel',true)]),
    sub('archive','Archive/unarchive a KvK; archived stats remain readable',[kvkChoice(),{...bool('archived','True locks uploads; false makes this KvK active again'),required:true}]),
    sub('remove','Permanently remove one KvK’s saved stats',[kvkChoice(),bool('confirm','Set true to permanently remove this KvK')])
  ]),
  cmd('id','Look up a governor’s KvK stats from this channel’s uploaded sheet',null,[
    str('governor_id','Governor ID, exactly as shown in the spreadsheet',true,24),
    {...str('kvk','Optional: choose another KvK you can access',false,80),autocomplete:true}]),
  cmd('ticket','Private support tickets',null,[
    sub('panel','Staff: post a ticket button',[channel('channel','Override this server’s saved panel channel')]),
    sub('close','Close the current ticket to new replies'),
    sub('reopen','Staff: reopen this closed ticket'),
    sub('delete','Staff: delete a closed ticket',[bool('confirm','Set true to permanently delete this ticket channel')]),
    sub('transcript','Download up to 500 ticket messages as a text file')
  ]),
  cmd('vote','Create and manage kingdom/community polls',null,[
    sub('create','Create a poll with 2–5 choices',[
      str('title','Poll headline',true,150),str('question','What are members voting on?',true,500),
      str('option1','First choice',true,80),str('option2','Second choice',true,80),
      str('option3','Third choice (optional)',false,80),str('option4','Fourth choice (optional)',false,80),str('option5','Fifth choice (optional)',false,80),
      int('duration','Voting duration in minutes (default 1440; max 10080)',false,1,10080),bool('anonymous','Hide voter identities in public results'),
      role('required_role','Only members with this role may vote'),channel('channel','Where to post the poll; defaults to this channel')]),
    sub('close','Close a poll early',[str('poll_id','Poll ID shown on the poll',true,12)]),
    sub('results','View poll results',[str('poll_id','Poll ID shown on the poll',true,12)])
  ]),
  cmd('selfrole','Configure safe interest and event roles',P.ManageGuild,[
    sub('add','Allow a role on the self-role panel',[role('role','Safe member/interest role',true),str('label','Button label',true,60)]),
    sub('remove','Remove an allowed role',[role('role','Role to remove',true)]),
    sub('panel','Post this server’s current role buttons',[channel('channel','Override this server’s saved panel channel')]),
    sub('list','View this server’s allowed self-roles')
  ]),
  cmd('notice','Schedule your written notices and bulk-upload UTC times',P.ManageGuild,[
    sub('schedule','Write your notice, select date and time, then choose ping Yes/No to finish',[
      str('title','Prefill the headline in the popup',false,150),str('body','Prefill your written notice; the popup supports up to 4000 characters',false,6000),
      str('utc','Advanced: send at UTC YYYY-MM-DD HH:mm; omit to open the planner',false,16),destination(),channel('channel','Optional channel override'),{...ping(),description:'Advanced UTC mode: none, role, or everyone; the planner asks Yes/No'},
      str('reminders','Minutes before sending, e.g. 60;15;5 or none',false,100)]),
    sub('upload','Queue up to 1000 notices or times from one file',[
      attachment(),str('title','Default title for times-only rows',false,150),
      str('body','Default written notice for times-only rows',false,6000),destination(),channel('channel','Optional destination override'),ping(),
      str('reminders','Default minutes before each notice, or none',false,100)]),
    sub('list','Browse this server’s saved queue',[
      str('status','Which notices to show',false,20,['queued','sent','failed','cancelled','all']),int('page','Page number',false,1,1000)]),
    sub('view','Preview one notice and its delivery history',[str('id','Notice ID',true,12)]),
    sub('edit','Change a notice before its main message is sent',[
      str('id','Notice ID',true,12),str('title','Replacement title',false,150),str('body','Replacement written notice',false,6000),
      str('utc','Replacement UTC time: YYYY-MM-DD HH:mm',false,16),destination(),channel('channel','Replacement destination override'),ping(),
      str('reminders','Replacement reminder minutes, or none',false,100)]),
    sub('cancel','Cancel one notice and its pending reminders',[str('id','Notice ID',true,12)]),
    sub('cancel-batch','Cancel every pending notice from one upload',[
      str('batch','Batch ID shown after upload',true,8),bool('confirm','Set true to cancel the entire batch')]),
    sub('export','Download a page of saved notices as reusable JSON',[
      str('status','Which notices to export',false,20,['queued','sent','failed','cancelled','all']),
      int('page','Page number',false,1,10000),int('limit','Rows per file',false,1,250)]),
    sub('defaults','Set server reminder defaults and late-delivery grace',[
      str('reminders','Default reminder minutes, or none',false,100),int('late_grace','Maximum minutes late before skipping',false,1,1440)]),
    sub('pause','Pause scheduled notice delivery in this server'),
    sub('resume','Resume this server’s scheduled notice delivery'),
    sub('templates','Download example upload files')
  ]),
  cmd('event','Schedule your event message for a chosen UTC date and time',null,[
    sub('create','Staff: headline and body, date, time, ping Yes/No; send the message at that time',[
      str('title','Prefill the event headline in the popup',false,150),
      str('utc','Advanced: UTC YYYY-MM-DD HH:mm; omit to open the planner',false,16),
      str('details','Prefill the event body in the popup',false,4000),channel('channel','Override this server’s timeline channel'),{...ping(),description:'Advanced UTC mode: none, role, or everyone; the planner asks Yes/No'}]),
    sub('list','Show upcoming events in this server'),
    sub('cancel','Staff: cancel a saved event and pending delivery',[str('id','Event ID from the saved confirmation or /event list',true,12)]),
    sub('roster','Staff: view up to 200 RSVP entries',[str('id','Event ID',true,12)]),
    sub('status','Staff: check scheduled message or reminder delivery status',[str('id','Event ID',true,12)])
  ]),
  cmd('dkp','Calculate DKP using the 2777 formula',null,[
    int('t5_deaths','T5 deaths',true),int('t4_deaths','T4 deaths',true),
    int('t5_kills','T5 kills',true),int('t4_kills','T4 kills',true)])
];

export const commandPermission = new Map(commands.map(command=>[command.name,command.default_member_permissions?BigInt(command.default_member_permissions):null]));
