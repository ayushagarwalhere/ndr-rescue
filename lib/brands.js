import { getSetting, query } from './db.js';
import { LANGS } from './replies.js';

// Per-brand rules. Anything a brand has not set comes from DEFAULT. Desk staff edit these in the console.
export const ACTIONS = ['reattempt', 'address', 'prepaid', 'rto'];
const DEFAULT = { tone: 'friendly', languages: LANGS, actions: ACTIONS, auto_contact: true };
const SEED = { Wakefit: { tone: 'formal' } };

export const allBrands = () => getSetting('brands', SEED);
export const brandConfig = async (brand) => ({ ...DEFAULT, ...(await allBrands())[brand] });
// Only the fields that were sent change, in one statement, so two people saving at once do not undo each other.
export async function saveBrand(brand, c, by) {
  const pick = (list, ok) => ok.filter((x) => Array.isArray(list) && list.includes(x));
  const next = {};
  if ('tone' in c) next.tone = c.tone === 'formal' ? 'formal' : 'friendly';
  if ('languages' in c) next.languages = pick(c.languages, LANGS);
  if ('actions' in c) next.actions = pick(c.actions, ACTIONS);
  if ('auto_contact' in c) next.auto_contact = Boolean(c.auto_contact);
  if (next.languages?.length === 0) throw Object.assign(new Error('Keep at least one language'), { status: 400 });
  if (by) next.changed = { by, at: new Date() };
  await query(`insert into settings values ('brands', $1::jsonb) on conflict do nothing`, [JSON.stringify(SEED)]);
  await query(`update settings set value = value || jsonb_build_object($1::text, coalesce(value->$1, '{}') || $2::jsonb) where key='brands'`, [brand, JSON.stringify(next)]);
  return brandConfig(brand);
}
