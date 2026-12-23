// What the desk sees and does. Every function here sits behind the console password.
import { applyWrite, contact, send, withLock, writesFor } from './agent.js';
import { event, one, query, save } from './db.js';
import { checkPin } from './tms.js';
import { cityOf } from './parse.js';
import { slotProblem, SLOTS } from './util.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

function where(f) {
  const args = [], parts = ['true'];
  for (const col of ['state', 'lang', 'brand', 'reason', 'source', 'outcome']) if (f[col]) { args.push(f[col]); parts.push(`${col}=$${args.length}`); }
  if (!f.state) parts.push(`state<>'new'`); // the untouched backlog has its own filter
  if (f.queue) parts.push('(needs_human is not null or owner is not null)');
  if (f.q) { args.push(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`); parts.push(`(awb ilike $${args.length} or ndr->'customer'->>'name' ilike $${args.length})`); }
  return [parts.join(' and '), args];
}

export async function list(f) {
  const [w, args] = where(f);
  const [rows, m, options] = await Promise.all([
    query(`select id, awb, source, brand, reason, lang, state, outcome, needs_human, owner, ndr->'customer'->>'name' as name, ndr->'items'->0->>'name' as item,
        coalesce(last_in_at, last_out_at, created_at) as at,
        (select body from messages where conv=conversations.id order by id desc limit 1) as last
      from conversations where ${w} order by (needs_human is not null and owner is null) desc, greatest(last_in_at, last_out_at, created_at) desc limit 100`, args),
    one(`select count(*)::int as total, count(contacted_at)::int as contacted, count(replied_at)::int as replied, count(resolved_at)::int as resolved,
        count(*) filter (where outcome in ('reattempt','address','prepaid'))::int as rescued,
        count(*) filter (where outcome='rto')::int as returned, count(*) filter (where state='opted_out')::int as opted_out,
        count(*) filter (where needs_human is not null)::int as waiting,
        (percentile_cont(0.5) within group (order by extract(epoch from resolved_at-contacted_at)) filter (where resolved_at is not null))::float as median_seconds,
        count(contacted_at)::int + count(reminded_at)::int as templates, coalesce(sum(tokens_in),0)::int as tokens_in, coalesce(sum(tokens_out),0)::int as tokens_out
      from conversations where ${w}`, args),
    one(`select array_agg(distinct brand) as brands, array_agg(distinct reason) as reasons, count(*) filter (where state='new')::int as backlog from conversations`),
  ]);
  return { rows, metrics: withCost(m), options };
}

// Prices are assumptions, set by env so finance can correct them. See docs/costs in ARCHITECTURE.md.
export function withCost(m, env = process.env) {
  const n = (k, d) => Number(env[k] ?? d);
  const rupees = m.templates * n('WHATSAPP_TEMPLATE_INR', 0.15) + ((m.tokens_in * n('LLM_USD_PER_M_IN', 0.1) + m.tokens_out * n('LLM_USD_PER_M_OUT', 0.5)) / 1e6) * n('INR_PER_USD', 90);
  return { ...m, rescued_pct: m.contacted ? Math.round((100 * m.rescued) / m.contacted) : null, cost_inr: rupees, cost_per_rescue: m.rescued ? rupees / m.rescued : null };
}

export async function detail(id) {
  const c = await one('select * from conversations where id=$1', [id]);
  if (!c) fail('Not found', 404);
  const { tms_key, tenant, locked_until, ...safe } = c;
  const [messages, events] = await Promise.all([
    query('select who, body as text, at from messages where conv=$1 order by id', [id]),
    query('select kind, detail, at from events where conv=$1 order by id', [id]),
  ]);
  return { ...safe, messages, events };
}

export const act = (id, verb, body) => withLock(id, async (c) => {
  const who = String(body.who || 'desk').slice(0, 40);
  const take = async () => { if (c.owner !== who) { await save(c, { owner: who }); await event(c, 'taken_over', { by: who }); } };
  if (verb === 'contact') { if (c.state !== 'new') fail('Already contacted'); await contact(c); }
  else if (verb === 'takeover') await take();
  else if (verb === 'release') { await save(c, { owner: null, needs_human: null }); await event(c, 'given_back', { by: who }); }
  else if (verb === 'message') {
    const text = String(body.text || '').trim().slice(0, 1000);
    if (!text) fail('Write a message first');
    if (c.state === 'opted_out') fail('This customer said STOP. They cannot be messaged.', 409);
    await take();
    await send(c, text, 'ops');
  } else if (verb === 'action') {
    const payload = await check(c, body);
    await take();
    const result = await applyWrite(c, body.action, payload, who);
    if (result !== 'done' && result !== 'pending') fail('The TMS refused this: ' + result, 422);
    if (result === 'done') await save(c, { needs_human: null, draft: {}, state: c.state === 'opted_out' ? c.state : 'done' });
    return { result };
  } else fail('Unknown action', 404);
  return { result: 'done' };
});

// The desk goes through the same rules as the customer chat.
async function check(c, b) {
  if (b.action === 'reattempt') {
    if (!/^\d{4}-\d\d-\d\d$/.test(b.date) || !SLOTS.includes(b.slot)) fail('Pick a day and a slot');
    const problem = slotProblem(b.date, b.slot);
    if (problem) fail({ sunday: 'No deliveries on Sunday', out_of_range: 'Pick a day from today to 3 days ahead', slot_passed: 'That slot is over for today' }[problem]);
    return { date: b.date, slot: b.slot, note: 'Set by desk' };
  }
  if (b.action === 'address') {
    const line1 = String(b.line1 || '').trim().slice(0, 200), pincode = String(b.pincode || '').trim();
    if (!line1 || !/^[1-9]\d{5}$/.test(pincode)) fail('Fill in the address and a 6-digit pincode');
    if (!(await checkPin(c.tms_key, pincode)).serviceable) fail('We do not deliver to pincode ' + pincode);
    return writesFor(c, { address: { line1, landmark: String(b.landmark || '').trim().slice(0, 100), pincode, city: cityOf(pincode) } })[0][1];
  }
  if (b.action === 'prepaid') return { mode: 'prepaid' };
  if (b.action === 'rto') return { reason: String(b.reason || 'Confirmed by desk').slice(0, 200) };
  fail('Unknown action');
}
