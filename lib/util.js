import { createHash } from 'node:crypto';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

// ---- Dates. Everything the customer and the TMS see is a calendar day in India. ----
const DAY = 86400000;
export const istDay = (now = Date.now(), plus = 0) =>
  new Date(+now + 5.5 * 3600000 + plus * DAY).toISOString().slice(0, 10);
export const istHour = (now = Date.now()) => new Date(+now + 5.5 * 3600000).getUTCHours();
export const isSunday = (day) => new Date(day + 'T00:00:00Z').getUTCDay() === 0;

export const SLOTS = ['morning', 'afternoon', 'evening'];
const SLOT_ENDS = { morning: 12, afternoon: 16, evening: 21 };

// Why the TMS (or common sense) would refuse this day and slot, or null if it is fine.
export function slotProblem(day, slot, now = Date.now()) {
  if (day < istDay(now) || day > istDay(now, 3)) return 'out_of_range';
  if (isSunday(day)) return 'sunday';
  const end = slot ? SLOT_ENDS[slot] : SLOT_ENDS.evening;
  if (day === istDay(now) && istHour(now) >= end) return 'slot_passed';
  return null;
}
export const openDays = (now = Date.now()) =>
  [0, 1, 2, 3].map((n) => istDay(now, n)).filter((d) => !slotProblem(d, null, now));

// ---- Masking. Used on every log line and on every prompt. ----
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function mask(text, known = []) {
  let s = String(text);
  for (const k of known.filter((k) => k && k.length > 2).sort((a, b) => b.length - a.length))
    s = s.replace(new RegExp(escape(k), 'giu'), '[HIDDEN]');
  return s
    .replace(/[\w.+-]+@[\w.-]+/g, '[EMAIL]')
    .replace(/tms_\w+/g, '[KEY]')
    .replace(/\+?\(?\d(?:[\s().-]{0,2}\d){8,}/g, '[PHONE]')
    .replace(/(?<!\d)\d{3}[\s-]?\d{2,5}(?!\d)/g, '[NUMBER]');
}
// Logs carry ids and codes only; mask() is the safety net for error text.
export const log = (event, fields = {}) =>
  console.log(JSON.stringify({ event, ...Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' && !/^(conv|action|step|model)$/.test(k) ? mask(v) : v])) }));
