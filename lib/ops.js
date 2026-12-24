// What the desk sees and does. Every function here sits behind the console password.
import { announce, contact, giveBack, send, withLock, writesFor } from './agent.js';
import { brandConfig } from './brands.js';
import { event, one, query, save } from './db.js';
import { cityOf, moneyInAddress, promisesMoney, talksMoney } from './parse.js';
import { checkPin } from './tms.js';
import { slotProblem, SLOTS } from './util.js';
import { decide } from './writes.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

function where(f) {
  const args = [], parts = ['true'];
  for (const col of ['state', 'lang', 'brand', 'reason', 'source', 'outcome']) {
    if (f[col]) { args.push(f[col]); parts.push(`${col}=$${args.length}`); }
  }
  if (!f.state) parts.push(`(state<>'new' or needs_human is not null)`); // the untouched backlog has its own filter
  if (f.queue) parts.push('needs_human is not null'); // the same count as the tile
  if (f.waiting) parts.push(WAITING);
  if (f.owner === 'nobody') parts.push('owner is null');
  else if (f.owner) { args.push(f.owner); parts.push(`owner=$${args.length}`); }
  if (Number(f.days) > 0) { args.push(Number(f.days)); parts.push(`created_at > now() - $${args.length} * interval '1 day'`); }
  const q = (f.q || '').trim();
  if (q) {
    const like = (x) => { args.push(`%${x.replace(/[\\%_]/g, '\\$&')}%`); return args.length; };
    const n = like(q), digits = q.replace(/\D/g, '');
    // "+91 98765 43210" finds 9876543210, however the TMS wrote it.
    const byPhone = /^[+\d\s().-]+$/.test(q) && digits.length >= 4;
    const phone = byPhone && like(digits.slice(-10));
    const names = q.split(/\s+/).slice(0, 5).map((w) => `ndr->'customer'->>'name' ilike $${like(w)}`).join(' and '); // "Sharma Kavya" finds Kavya Sharma
    parts.push(`(awb ilike $${n} or (${names})${byPhone ? ` or regexp_replace(ndr->'customer'->>'phone', '\\D', '', 'g') like $${phone}` : ''})`);
  }
  return [parts.join(' and '), args];
}

// "Rescued" is what the TMS says: the shipment is booked to go out again.
const RESCUED = `count(*) filter (where contacted_at is not null and tms->>'status'='REATTEMPT_SCHEDULED')::int as rescued`;
const RETURNED = `count(*) filter (where contacted_at is not null and tms->>'status'='RTO_CONFIRMED')::int as returned`;
// Since when the desk has been needed. A customer who only went quiet is less urgent than one who asked for a person.
const DESK_SINCE = `case when needs_human is not null and owner is null then (select max(at) from events e where e.conv=conversations.id and e.kind='sent_to_desk') end`;
const QUIET = `coalesce(needs_human like 'No reply%' or needs_human like 'Never messaged%', false)`;
// coalesce: without it a customer who never wrote gives NULL, and Postgres sorts NULL first.
const WAITING = `coalesce(state not in ('closed','opted_out') and last_in_at > coalesce(last_out_at,'-infinity'), false)`;

export async function list(f) {
  const [w, args] = where(f), [all, allArgs] = where({ ...f, q: '', state: '', queue: '', waiting: '', owner: '' }), limit = Math.min(500, Math.max(1, Number(f.limit) || 50));
  // The numbers follow the filters, but not search, status, owner or the two work queues: "resolved only" would make every rate look better.
  const [rows, shown, m, by, options] = await Promise.all([
    query(
      `select id, awb, source, brand, reason, lang, state, outcome, needs_human, owner,
         ndr->'customer'->>'name' as name, ndr->'items'->0->>'name' as item,
         greatest(last_in_at, last_out_at, created_at) as at,
         case when ${WAITING} then (select min(at) from messages m where m.conv=conversations.id and m.who='customer'
           and m.id > coalesce((select max(id) from messages o where o.conv=conversations.id and o.who<>'customer'),0)) end as waiting_since,
         ${DESK_SINCE} as desk_since,
         (select body from messages where conv=conversations.id order by id desc limit 1) as last
       from conversations where ${w}
       order by ${WAITING} desc, waiting_since asc nulls last, (needs_human is not null and owner is null) desc, ${QUIET} asc, desk_since asc nulls last, greatest(last_in_at, last_out_at, created_at) desc
       limit ${limit}`, args),
    one(`select count(*)::int as n from conversations where ${w}`, args),
    one(
      `select count(*)::int as total, count(contacted_at)::int as contacted,
         count(*) filter (where contacted_at is not null and replied_at is not null)::int as replied,
         count(*) filter (where contacted_at is not null and resolved_at is not null)::int as resolved, ${RESCUED}, ${RETURNED},
         count(*) filter (where contacted_at - (ndr->>'attempted_at')::timestamptz <= interval '30 minutes')::int as fast,
         count(*) filter (where state='opted_out')::int as opted_out,
         count(*) filter (where needs_human is not null)::int as needs_desk, count(*) filter (where ${WAITING})::int as waiting,
         (percentile_cont(0.5) within group (order by extract(epoch from resolved_at-contacted_at)) filter (where resolved_at is not null))::float as median_seconds,
         count(contacted_at)::int + count(reminded_at)::int as templates,
         coalesce(sum(tokens_in),0)::int as tokens_in, coalesce(sum(tokens_out),0)::int as tokens_out
       from conversations where ${all}`, allArgs),
    query(
      `select reason, brand, count(contacted_at)::int as contacted, ${RESCUED}, ${RETURNED}
       from conversations where ${all} group by grouping sets ((reason),(brand)) having count(contacted_at) > 0 order by 3 desc`, allArgs),
    one(`select array_agg(distinct brand) as brands, array_agg(distinct reason) as reasons, array_agg(distinct owner) filter (where owner is not null) as owners, count(*) filter (where state='new')::int as backlog from conversations`),
  ]);
  return { rows, shown: shown.n, metrics: withCost(m), by, options };
}

// Prices are assumptions, set by env so finance can correct them. ARCHITECTURE.md lists them under "Cost".
export function withCost(m, env = process.env) {
  const n = (k, d) => Number(env[k] ?? d);
  const messages = m.templates * n('WHATSAPP_TEMPLATE_INR', 0.15);
  const dollars = (m.tokens_in * n('LLM_USD_PER_M_IN', 0.1) + m.tokens_out * n('LLM_USD_PER_M_OUT', 0.5)) / 1e6;
  const cost = messages + dollars * n('INR_PER_USD', 90);
  return {
    ...m, cost_inr: cost, cost_per_rescue: m.rescued ? cost / m.rescued : null,
    returned_pct: m.contacted ? Math.round((100 * m.returned) / m.contacted) : null,
    rescued_pct: m.contacted ? Math.round((100 * m.rescued) / m.contacted) : null,
  };
}

export async function detail(id) {
  const c = await one('select * from conversations where id=$1', [id]);
  if (!c) fail('Not found', 404);
  const { tms_key, tenant, locked_until, ...safe } = c;
  const [messages, events, cfg] = await Promise.all([
    query('select who, body as text, at from messages where conv=$1 order by id', [id]),
    query('select kind, detail, at from events where conv=$1 order by id', [id]),
    brandConfig(c.brand),
  ]);
  return { ...safe, messages, events, may_prepay: cfg.actions.includes('prepaid') };
}

export const act = (id, verb, body) => withLock(id, async (c) => {
  const who = String(body.who || '').trim().slice(0, 40) || fail('Your name is missing. Sign in again.');
  const take = async () => {
    if (c.owner === who) return;
    await save(c, { owner: who });
    await event(c, 'taken_over', { by: who });
  };
  if (verb === 'takeover') { await take(); return { result: 'done' }; }
  // Two people answering one customer is worse than one click more.
  if (c.owner && c.owner !== who) fail(`${c.owner} has this chat. Press "Take over" first.`, 409);

  if (verb === 'contact') {
    if (c.state !== 'new') fail('Already contacted');
    await contact(c);
    await save(c, { needs_human: null });
    if (c.state === 'opted_out') fail('This customer opted out earlier. Nothing was sent.', 409);
    if (c.state === 'done') fail('Nothing was sent: the TMS already shows ' + c.tms.status.toLowerCase().replaceAll('_', ' ') + '.', 409);
    return { result: 'done' };
  }
  // For chats the agent cannot answer any more, such as after STOP: otherwise they stay in the queue for ever.
  if (verb === 'handled') {
    if (c.needs_human) { await save(c, { needs_human: null }); await event(c, 'handled', { by: who }); }
    return { result: 'done' };
  }
  if (verb === 'release') { await giveBack(c, who); return { result: 'done' }; }
  if (c.state === 'new') fail('Start the chat first');
  if (verb === 'message') return message(c, who, body, take);
  if (verb === 'action') return action(c, who, body, take);
  fail('Unknown action', 404);
});

async function message(c, who, body, take) {
  const text = (typeof body.text === 'string' ? body.text : '').trim().slice(0, 1000) || fail('Write a message first');
  const stopped = () => fail('This customer said STOP. They cannot be messaged.', 409);
  if (c.state === 'opted_out') stopped();
  // Last year's 10% offer came from a person, not a bot.
  if (promisesMoney(text)) fail('This offers money, a discount or something free. We may not promise those, so it was not sent.', 422);
  if (talksMoney(text) && body.sure !== true) return { result: 'check', why: 'This talks about money. We may not promise a refund, a discount or anything free.' };
  await take();
  if (!(await send(c, text, 'ops'))) stopped();
  if (talksMoney(text)) await event(c, 'money_message', { by: who });
  if (c.needs_human) await save(c, { needs_human: null });
  return { result: 'done' };
}

const REFUSED = { SUNDAY: 'no deliveries on Sunday', BAD_DATE: 'that day cannot be booked', OUT_OF_RANGE: 'that day cannot be booked', SLOT_PASSED: 'that slot is over',
  NOT_SERVICEABLE: 'we do not deliver to that pincode', NOT_APPLIED: 'it answered OK, but the shipment did not change' };
async function action(c, who, body, take) {
  const payload = await check(c, body);
  await take();
  const result = await decide(c, [[body.action, payload]], who);
  if (result.status === 'refused') {
    if (c.draft.waiting) { const { waiting, ...draft } = c.draft; await save(c, { draft }); } // nothing is on its way any more
    fail('The TMS refused this: ' + (REFUSED[result.code] ?? result.code), 422);
  }
  // The customer is told what was booked. While it is still waiting nobody is told anything.
  if (result.status === 'pending') { await announce(c, result, () => {}); return { result: 'pending' }; }
  await save(c, { needs_human: null });
  await announce(c, result, (...parts) => send(c, parts.filter(Boolean).join('\n')));
  return { result: 'done' };
}

// The desk goes through the same rules as the customer chat.
async function check(c, b) {
  if (b.action === 'reattempt') {
    if (!/^\d{4}-\d\d-\d\d$/.test(b.date) || !SLOTS.includes(b.slot)) fail('Pick a day and a slot');
    const problem = slotProblem(b.date, b.slot);
    if (problem) fail({ sunday: 'No deliveries on Sunday', out_of_range: 'Pick a day from today to 3 days ahead', slot_passed: 'That slot is over for today' }[problem]);
    return { date: b.date, slot: b.slot, note: 'Set by desk' };
  }
  if (b.action === 'address') {
    // The customer sees this text, so it follows the same rule about money as a message.
    if (moneyInAddress(`${b.line1} ${b.landmark}`)) fail('An address cannot mention money, a discount or a refund');
    const line1 = String(b.line1 || '').trim().slice(0, 200), pincode = String(b.pincode || '').trim();
    if (!line1 || !/^[1-9]\d{5}$/.test(pincode)) fail('Fill in the address and a 6-digit pincode');
    if (!(await checkPin(c.tms_key, pincode, { deadline: Date.now() + 15000 })).serviceable) fail('We do not deliver to pincode ' + pincode);
    return writesFor(c, { address: { line1, landmark: String(b.landmark || '').trim().slice(0, 100), pincode, city: cityOf(pincode) } })[0][1];
  }
  if (b.action === 'prepaid') {
    if (!(await brandConfig(c.brand)).actions.includes('prepaid')) fail(c.brand + ' does not allow online payment');
    return { mode: 'prepaid' };
  }
  if (b.action === 'rto') return { reason: String(b.reason || 'Confirmed by desk').slice(0, 200) };
  fail('Unknown action');
}
