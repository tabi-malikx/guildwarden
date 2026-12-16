export class UserError extends Error {}

export const noMentions = { parse: [], repliedUser: false };
export const clip = (text, max = 1000) => String(text ?? '').slice(0, max);
export const plain = text => String(text ?? '').replace(/@/g, '@\u200b');

export function parseDuration(value) {
  const match = /^(\d+)(s|m|h|d)$/i.exec(value.trim());
  const factors = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  const ms = match ? Number(match[1]) * factors[match[2].toLowerCase()] : NaN;
  if (!Number.isSafeInteger(ms) || ms < 5000 || ms > 28 * 86400000) {
    throw new UserError('Use a duration from 5s to 28d, for example 10m, 2h, or 1d.');
  }
  return ms;
}

export function parseUTC(value, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) throw new UserError('Use UTC in YYYY-MM-DD HH:mm format.');
  const iso = value.replace(' ', 'T') + ':00.000Z';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== iso) throw new UserError('That UTC date does not exist.');
  if (ms < now + 60000 || ms > now + 366 * 86400000) throw new UserError('Choose a UTC time at least 1 minute and at most 1 year from now.');
  return ms;
}

export function reminderTimes(start, now = Date.now(),offsets=[30,5]) {
  return [...new Set([...offsets,0])].sort((a,b)=>b-a).map(minutes => ({ minutes, due: start - minutes * 60000 })).filter(row => row.due > now);
}

export function calculateDKP(t5Deaths, t4Deaths, t5Kills, t4Kills) {
  return t5Deaths * 7 + t4Deaths * 5 + t5Kills * 5 + t4Kills * 3;
}

export async function withLock(locks, key, action) {
  if (locks.has(key)) throw new UserError('That action is already running. Please wait a moment.');
  locks.add(key);
  try { return await action(); } finally { locks.delete(key); }
}

export function safeLog(label, error) {
  // Discord HTTP errors may contain request bodies; log only codes, never the whole error.
  const code = error?.code || error?.name || 'Error';
  console.error(`${new Date().toISOString()} ${label}: ${code}`);
}
