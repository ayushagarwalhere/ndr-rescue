// Background work. /api/tick runs all of it; a cron calls that every few minutes and an open
// console calls it every minute. Every step is safe to repeat or to be cut off half way.
import { allBrands, brandConfig } from './brands.js';
import { contact, flushWrites, insertConversation, send, start, withLock } from './agent.js';
import { event, getSetting, one, query, save, setSetting } from './db.js';
import { say } from './replies.js';
import { listNdrs } from './tms.js';
import { hash, log } from './util.js';

const minutes = (name, fallback) => Number(process.env[name] ?? fallback);
const PAGES_PER_TICK = 5; // leaves most of the 30 calls a minute for live conversations

export async function tick() {
  const mine = await one(`insert into settings values ('tick', to_jsonb(extract(epoch from now()))) on conflict (key)
    do update set value=excluded.value where settings.value::text::float < extract(epoch from now()) - 50 returning 1 as ok`);
  if (!mine) return { skipped: true };
  const report = {};
  // One step failing (the TMS is often down) must not stop the others.
  for (const [name, job] of Object.entries({ writes: retryWrites, poll, contacted: contactNew, reminded: remind, handed_over: handOver })) {
    try { report[name] = await job(); } catch (e) { report[name] = 'error: ' + (e.code || 'ERROR'); log('tick_failed', { step: name, error: e.message }); }
  }
  log('tick', report);
  return report;
}

async function retryWrites() {
  const convs = await query(`select conv as id, min(seq) as first from writes where status='pending' and created_at < now() - interval '30 seconds' group by conv order by 2 limit 10`);
  for (const { id } of convs) await withLock(id, async (c) => {
    if (!(await flushWrites(c)) || !c.needs_human?.startsWith('TMS is slow')) return;
    await save(c, { needs_human: null });
    if (c.tms.next_attempt) await send(c, say('done', c.lang, { lines: say('line_when', c.lang, { day: c.tms.next_attempt.date, slot: c.tms.next_attempt.slot }) }));
  }, 1000).catch((e) => log('retry_failed', { error: e.message }));
  return convs.length;
}

// Walks the paginated feed a few pages at a time and remembers where it stopped.
export async function poll(pages = PAGES_PER_TICK) {
  const key = process.env.TMS_API_KEY;
  if (!key) return 0;
  const cursor = 'cursor:' + hash(key);
  let page = await getSetting(cursor, 1), added = 0;
  for (let i = 0; i < pages; i++) {
    const { data, next_page } = await listNdrs(key, page, { budgetMs: 20000 });
    const known = new Set((await query('select awb from conversations where tenant=$1 and awb = any($2)', [hash(key), data.map((n) => n.awb)])).map((r) => r.awb));
    for (const ndr of data) if (!known.has(ndr.awb) && await insertConversation('pilot', key, ndr)) added++;
    page = next_page || 1;
    await setSetting(cursor, page);
    if (!next_page) break;
  }
  return added;
}

async function contactNew() {
  const off = Object.entries(await allBrands()).filter(([, b]) => b.auto_contact === false).map(([name]) => name);
  const rows = await query(`select id from conversations where state='new' and source='pilot' and not (brand = any($1))
    and (ndr->>'attempted_at')::timestamptz > now() - $2 * interval '1 hour' order by ndr->>'attempted_at' desc limit 40`, [off, minutes('AUTO_CONTACT_HOURS', 2)]);
  for (const { id } of rows) await withLock(id, contact, 1000);
  return rows.length;
}

const QUIET = `state in ('open','confirming') and owner is null and needs_human is null and (last_in_at is null or last_in_at < last_out_at)`;
async function remind() {
  const due = `${QUIET} and reminded_at is null and last_out_at < now() - $1 * interval '1 minute'`, wait = minutes('REMINDER_MINUTES', 30);
  const rows = await query(`select id from conversations where ${due} limit 100`, [wait]);
  for (const { id } of rows) await withLock(id, async (c) => {
    if (!(await one(`select 1 from conversations where ${due} and id=$2`, [wait, id]))) return; // they replied while we were on our way
    await save(c, { reminded_at: new Date() }); // saved first: a crash here means no reminder, never two
    await event(c, 'reminder');
    await send(c, say('reminder', c.lang, { item: c.ndr.items?.[0]?.name, brand: c.brand }));
  }, 1000);
  return rows.length;
}
async function handOver() {
  const rows = await query(`update conversations set needs_human='No reply after one reminder' where ${QUIET} and reminded_at < now() - $1 * interval '1 minute' and last_out_at <= reminded_at + interval '1 minute' returning id`, [minutes('HANDOFF_MINUTES', 30)]);
  for (const c of rows) await event(c, 'sent_to_desk', { why: 'No reply after one reminder' });
  return rows.length;
}

// The webhook body is only a hint. The NDR itself is always read back from the TMS.
export async function webhook(body) {
  const awb = body?.awb || body?.data?.awb || body?.ndr?.awb;
  if (!awb || !process.env.TMS_API_KEY) return false;
  const key = process.env.TMS_API_KEY;
  if (await one('select 1 from conversations where tenant=$1 and awb=$2', [hash(key), awb])) return false;
  if (!(await brandConfig(body.brand || body.data?.brand || body.ndr?.brand)).auto_contact) return false;
  await start('pilot', key, awb);
  return true;
}
