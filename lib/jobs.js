// Background work. /api/tick runs all of it; a cron calls that every few minutes and an open
// console calls it every minute. Every step is safe to repeat or to be cut off half way.
import { contact, contactAgain, finishWaiting, insertConversation, send, withLock } from './agent.js';
import { allBrands, brandConfig } from './brands.js';
import { event, getSetting, one, query, save, setSetting } from './db.js';
import { say } from './replies.js';
import { findNdr, listNdrs } from './tms.js';
import { hash, log } from './util.js';

const setting = (name, fallback) => Number(process.env[name] ?? fallback);
const seconds = () => Date.now() / 1000;
const PAGE = 50, WALK_PAGES = 3;

export async function tick() {
  // Only one tick at a time. If a server dies half way, the claim runs out after 200 seconds, the longest a request may run.
  const started = seconds();
  const mine = await one(
    `insert into settings values ('tick', to_jsonb($1::float)) on conflict (key)
     do update set value=excluded.value where settings.value::text::float < $2 returning 1 as ok`, [started + 200, started]);
  if (!mine) return { skipped: true };
  // Steps that need no TMS come first, so a slow TMS cannot hold them up.
  const steps = { handed_over: handOver, reminded: remind, polled: poll, contacted: contactNew, writes: retryWrites, cleaned: clean };
  const report = {};
  for (const [name, step] of Object.entries(steps)) {
    try { report[name] = await step(); } catch (e) {
      report[name] = 'error: ' + (e.code || 'ERROR');
      log('tick_failed', { step: name, error: e.message });
    }
  }
  await setSetting('tick', Math.max(started + 50, seconds()));
  log('tick', report);
  return report;
}

// Runs one job on one conversation. A busy or broken conversation never stops the others.
const each = (id, work) => withLock(id, work, 1000).catch((e) => log('job_failed', { conv: id, error: e.message }));

// ---------- customers who went quiet, and customers we left waiting ----------
const QUIET = `state in ('open','confirming') and owner is null and needs_human is null and last_out_at is not null
  and (last_in_at is null or last_in_at <= last_out_at)`;
const DUE = `${QUIET} and reminded_at is null and last_out_at < now() - $1 * interval '1 minute'`;

async function remind() {
  const wait = setting('REMINDER_MINUTES', 30);
  const rows = await query(`select id from conversations where ${DUE} limit 100`, [wait]);
  for (const { id } of rows) await each(id, async (c) => {
    if (!(await one(`select 1 from conversations where ${DUE} and id=$2`, [wait, id]))) return; // they replied meanwhile
    await save(c, { reminded_at: new Date() }); // saved first: a crash here means no reminder, never two
    await event(c, 'reminder');
    await send(c, say('reminder', c.lang, { item: c.ndr.items?.[0]?.name, brand: c.brand }));
  });
  return rows.length;
}

async function handOver() {
  const toDesk = async (why, condition, args, also = '') => {
    const rows = await query(`update conversations set needs_human='${why}'${also} where ${condition} returning id`, args);
    for (const c of rows) await event(c, 'sent_to_desk', { why });
    return rows.length;
  };
  return await toDesk('No reply after one reminder',
    `${QUIET} and reminded_at is not null and last_out_at < now() - $1 * interval '1 minute'`, [setting('HANDOFF_MINUTES', 30)])
    // The server stopped before it could answer. A person should, rather than nobody.
    + await toDesk('A customer message was not answered',
      `state not in ('closed','opted_out') and owner is null and needs_human is null
       and last_in_at > coalesce(last_out_at, '-infinity') and last_in_at < now() - interval '5 minutes'`, [])
    // Someone took the chat over and forgot it. While it has an owner the agent stays silent, so give it back to the whole desk.
    + await toDesk('Taken over, then left alone for hours',
      `owner is not null and (state in ('open','confirming') or (state='done' and last_in_at > last_out_at)) and greatest(last_in_at, last_out_at) < now() - $1 * interval '1 hour'
       and not exists (select 1 from events e where e.conv=conversations.id and e.at > now() - $1 * interval '1 hour')`, [setting('OWNER_HOURS', 4)], ', owner=null')
    // It failed after we started, but we were down and its time for an automatic message is over. A person decides.
    + await toDesk('Never messaged: we saw this failure too late',
      `source='pilot' and state='new' and needs_human is null and not (brand = any($2)) and (ndr->>'attempted_at')::timestamptz < now() - $1 * interval '1 hour'
       and (ndr->>'attempted_at')::timestamptz > (select (value->>'since')::timestamptz from settings where key = 'feed:' || tenant)`, [setting('AUTO_CONTACT_HOURS', 2), await switchedOff()]);
}

// ---------- new failures ----------
const switchedOff = async () => Object.entries(await allBrands()).filter(([, b]) => b.auto_contact === false).map(([name]) => name);
async function contactNew() {
  const off = await switchedOff();
  // The second case is a chat that was opened but whose first message was never saved.
  const rows = await query(
    `select id from conversations where source='pilot' and not (brand = any($1))
       and ((state='new' and (ndr->>'attempted_at')::timestamptz > now() - $2 * interval '1 hour') or (state='open' and last_out_at is null))
     order by contact_tries, ndr->>'attempted_at' desc limit 60`, [off, setting('AUTO_CONTACT_HOURS', 2)]);
  const until = Date.now() + 90000; // with the feed (40 s) and the retries (30 s) a run stays under the 200 seconds it may take
  let done = 0;
  for (const { id } of rows) {
    if (Date.now() > until) break; // the rest wait for the next tick
    await each(id, async (c) => { 
      await save(c, { contact_tries: c.contact_tries + 1 }); // one broken shipment goes to the back of the line
      c.deadline = Math.min(until, Date.now() + 8000);
      await contact(c);
      done++;
    });
  }
  return done;
}

async function addNew(key, ndrs) {
  // A second failed attempt is a new NDR for the same AWB, so we compare NDR ids. "earlier" holds the ones a live chat has moved on from.
  const known = await query(`select x.id from conversations, jsonb_array_elements_text(coalesce(ndr->'earlier','[]') || jsonb_build_array(ndr->>'ndr_id')) x(id)
     where tenant=$1 and awb = any($3) and x.id = any($2)`, [hash(key), ndrs.map((n) => n.ndr_id), ndrs.map((n) => n.awb)]);
  const seen = new Set(known.map((r) => r.id));
  let added = 0;
  for (const ndr of ndrs) if (!seen.has(ndr.ndr_id)) {
    if (await insertConversation('pilot', key, ndr)) added++; else await failedAgain(key, ndr);
  }
  return added;
}

// The courier failed again while the chat about the last failure is still going. Same chat, newer facts.
async function failedAgain(key, ndr) {
  const c = await one(
    `update conversations set reason = $3::jsonb->>'reason_code', ndr = $3::jsonb || jsonb_build_object('earlier', coalesce(ndr->'earlier','[]') || jsonb_build_array(ndr->>'ndr_id'))
     where tenant=$1 and awb=$2 and state in ('new','open','confirming') and (ndr->>'attempted_at')::timestamptz < $4 returning *`,
    [hash(key), ndr.awb, JSON.stringify(ndr), ndr.attempted_at]);
  if (!c) return;
  await event(c, 'ndr_received', { reason: ndr.reason_code, remark: ndr.courier_remark, attempt: ndr.attempt_no, failed_at: ndr.attempted_at });
  const fresh = Date.now() - Date.parse(ndr.attempted_at) < setting('AUTO_CONTACT_HOURS', 2) * 3600000;
  if (c.source === 'pilot' && fresh && (await brandConfig(c.brand)).auto_contact) await each(c.id, contactAgain);
}

// New NDRs join the end of the feed, so the last page is read every time. The other pages are
// walked a few at a time, to catch anything we missed while we were down.
export async function poll() {
  const key = process.env.TMS_API_KEY;
  if (!key) return 0;
  const name = 'feed:' + hash(key), opts = { deadline: Date.now() + 40000, spare: true };
  const at = { last: 1, walk: 1, since: new Date(), ...(await getSetting(name, {})) };
  let feed = await listNdrs(key, at.last, opts), added = await addNew(key, feed.data);
  const last = Math.max(1, Math.ceil(feed.total / PAGE));
  if (last !== at.last) {
    feed = await listNdrs(key, last, opts);
    added += await addNew(key, feed.data);
  }
  await setSetting(name, { ...at, last });
  for (let i = 0; i < WALK_PAGES; i++) {
    const { data, next_page } = await listNdrs(key, at.walk, opts);
    added += await addNew(key, data);
    at.walk = next_page || 1;
    await setSetting(name, { ...at, last });
    if (!next_page) break;
  }
  return added;
}

// The webhook body is only a hint. The NDR itself is always read back from the TMS.
export async function webhook(body) {
  const key = process.env.TMS_API_KEY, awb = body.awb || body.data?.awb || body.ndr?.awb;
  if (typeof awb !== 'string' || !key) return false;
  const ndr = await findNdr(key, awb);
  if (!ndr || !(await addNew(key, [ndr]))) return false;
  if ((await brandConfig(ndr.brand)).auto_contact) {
    const c = await one(`select id from conversations where tenant=$1 and ndr->>'ndr_id'=$2`, [hash(key), ndr.ndr_id]);
    await withLock(c.id, contact);
  }
  return true;
}

// ---------- updates the TMS did not take the first time ----------
async function retryWrites() {
  // A STOP whose row was never saved, because the server died in between. The customer is already silent; the TMS has to know too.
  await query(`insert into writes (conv, action, payload, created_at) select id, 'opt_out', '{}', now() - interval '1 minute' from conversations c
     where state='opted_out' and coalesce(tms->>'opted_out','') <> 'true' and (locked_until is null or locked_until < now())
       and not exists (select 1 from writes w where w.conv=c.id and w.action='opt_out')`);
  const until = Date.now() + 30000, down = new Set();
  const convs = await query(
    `select w.conv as id, c.tenant from writes w join conversations c on c.id=w.conv
     where w.status='pending' and w.created_at < now() - interval '30 seconds' group by 1, 2 order by min(w.tries), min(w.seq) limit 20`);
  let finished = 0;
  for (const { id, tenant } of convs) {
    if (Date.now() > until || down.has(tenant)) continue; // still down for one shipment means down for all of them
    await each(id, async (c) => {
      c.deadline = Math.min(c.deadline, until);
      if (await finishWaiting(c)) finished++; else down.add(tenant);
    });
  }
  return finished;
}

const clean = async () => (await query(`delete from hits where at < now() - interval '1 day' returning 1`)).length;
