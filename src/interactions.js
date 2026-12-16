import { MessageFlags } from 'discord.js';
import { handleButton,handleCommand } from './handlers.js';
import { Planner } from './planner.js';
import { kvkAutocomplete,kvkPage } from './kvk.js';
import { noMentions,safeLog,UserError } from './util.js';

const defaultPlanner=new Planner();

export async function dispatchInteraction(i,store,{planner=defaultPlanner}={}) {
  if(i.isAutocomplete?.())return ['id','kvk'].includes(i.commandName)?kvkAutocomplete(i,store):i.respond([]);
  const planned=planner.owns(i);
  const paging=i.isButton()&&String(i.customId||'').startsWith('kvkpage:');
  if(!planned&&!i.isChatInputCommand()&&!i.isButton())return;
  try {
    if(!i.inCachedGuild()) {
      await i.reply({content:'Use this bot in a Discord server where it is installed.',flags:MessageFlags.Ephemeral,allowedMentions:noMentions});
      return;
    }
    // Opening a modal must be the first response to its interaction.
    if(planned)return await planner.handle(i,store);
    if(paging)return await kvkPage(i,store);
    await i.deferReply({flags:MessageFlags.Ephemeral});
    if(i.isChatInputCommand())await handleCommand(i,store);
    else await handleButton(i,store);
  }catch(error) {
    if(!(error instanceof UserError))safeLog('Command action',error);
    const content=error instanceof UserError?error.message:'The action could not finish. Check the bot’s permissions and role order, then try again. Staff: check PM2 logs for the error code.';
    const payload={content,allowedMentions:noMentions};
    if(!i.deferred&&!i.replied)await i.reply({...payload,flags:MessageFlags.Ephemeral}).catch(()=>{});
    else if((planned||paging)&&(i.isMessageComponent?.()||i.isModalSubmit?.()&&i.isFromMessage?.())) {
      // Keep the current panel so a validation error can be corrected.
      await i.followUp({...payload,flags:MessageFlags.Ephemeral}).catch(()=>{});
    }else await i.editReply(payload).catch(()=>{});
  }
}
