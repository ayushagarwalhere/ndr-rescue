import { getSetting, setSetting } from './db.js';
import { LANGS } from './replies.js';

// Per-brand rules. Anything a brand has not set comes from DEFAULT. Desk staff edit these in the console.
export const ACTIONS = ['reattempt', 'address', 'prepaid', 'rto'];
const DEFAULT = { tone: 'friendly', languages: LANGS, actions: ACTIONS, auto_contact: true };
const SEED = { Wakefit: { tone: 'formal' } };

export const allBrands = () => getSetting('brands', SEED);
export const brandConfig = async (brand) => ({ ...DEFAULT, ...(await allBrands())[brand] });
export async function saveBrand(brand, c) {
  const pick = (list, ok) => ok.filter((x) => Array.isArray(list) && list.includes(x));
  const next = { tone: c.tone === 'formal' ? 'formal' : 'friendly', languages: pick(c.languages, LANGS), actions: pick(c.actions, ACTIONS), auto_contact: Boolean(c.auto_contact) };
  if (!next.languages.length) next.languages = ['en'];
  await setSetting('brands', { ...(await allBrands()), [brand]: next });
  return next;
}
