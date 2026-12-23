// The outbox. Each decision is saved as a row BEFORE the TMS is called, and the row's id is the
// Idempotency-Key. Whatever crashes or times out, the row says what is still to be done.
import { event, query, save } from './db.js';
import * as tms from './tms.js';
import { log } from './util.js';

// A new decision cancels older ones it replaces, if they have not reached the TMS yet.
const REPLACES = {
  reattempt: ['reattempt', 'rto'],
  rto: ['reattempt', 'rto', 'address', 'prepaid'],
  address: ['address'],
  prepaid: ['prepaid'],
  opt_out: ['opt_out'],
};

// list = [[action, payload], ...]. All rows are saved in one statement, so a crash cannot lose half of them.
export async function decide(c, list, actor = 'agent') {
  const replaced = [...new Set(list.flatMap(([action]) => REPLACES[action]))];
  const dropped = await query(
    `update writes set status='superseded', done_at=now() where conv=$1 and status='pending' and action = any($2) returning action, payload`,
    [c.id, replaced],
  );
  for (const w of dropped) await event(c, 'write_dropped', { action: w.action, ...w.payload });
  await query(
    `insert into writes (conv,action,payload,actor)
     select $1, x->>0, x->1, $3 from jsonb_array_elements($2::jsonb) with ordinality t(x,n) order by n`,
    [c.id, JSON.stringify(list), actor],
  );
  for (const [action, payload] of list) await event(c, 'write_requested', { action, ...payload, by: actor });
  return flush(c);
}

// Sends everything still waiting, oldest first, and stops at the first one that does not go through.
export async function flush(c) {
  const applied = [];
  const rows = await query(`select * from writes where conv=$1 and status='pending' order by seq`, [c.id]);
  for (const [i, w] of rows.entries()) {
    const result = await send(c, w);
    if (result === 'done') applied.push(w);
    else if (result === 'pending') return { status: 'pending', applied };
    else {
      // The TMS said no. Booking a day for an address it refused would send the courier to the old address.
      const blocked = rows.slice(i + 1).filter((r) => r.action !== 'opt_out');
      await query(`update writes set status='superseded', done_at=now() where id = any($1)`, [blocked.map((r) => r.id)]);
      return { status: 'refused', code: result, row: w, blocked, applied };
    }
  }
  return { status: 'done', applied };
}

const FIELDS = ['status', 'next_attempt', 'address', 'payment_mode', 'payment_link', 'opted_out'];
export const shipmentState = (s) => Object.fromEntries(FIELDS.filter((k) => s?.[k] !== undefined).map((k) => [k, s[k]]));

async function send(c, w) {
  const finish = (status, error) =>
    query('update writes set status=$2, error=$3, tries=tries+1, done_at=now() where id=$1', [w.id, status, error]);
  const opts = { deadline: c.deadline };
  try {
    let now, skipped;
    if (tms.matches(c.tms, w.action, w.payload)) {
      // Our copy says it is already so. Someone may have changed it elsewhere, so look before skipping.
      now = await tms.getShipment(c.tms_key, c.awb, opts);
      skipped = tms.matches(now, w.action, w.payload);
    }
    if (!skipped) {
      const answer = await tms.write(c.tms_key, c.awb, w.action, w.payload, w.id, opts);
      now = answer.data;
      // A repeated key gets the TMS's ORIGINAL answer back, which may be out of date. Read the shipment itself.
      if (answer.retried || w.tries > 0) now = await tms.getShipment(c.tms_key, c.awb, opts).catch(() => now);
      if (!tms.matches(now, w.action, w.payload))
        throw new tms.TmsError('NOT_APPLIED', 'TMS answered OK but the shipment did not change', 200, false);
    }
    await finish('done', null);
    const decided = w.action === 'reattempt' || w.action === 'rto';
    await save(c, {
      tms: { ...c.tms, ...shipmentState(now) },
      ...(w.action !== 'opt_out' && { outcome: outcomeAfter(c.outcome, w.action) }),
      ...(decided && { resolved_at: c.resolved_at ?? new Date() }),
    });
    await event(c, skipped ? 'write_skipped' : 'write_done', {
      action: w.action, ...w.payload, by: w.actor, ...(skipped && { why: 'the TMS already shows this' }),
    });
    return 'done';
  } catch (e) {
    const code = e.code || 'ERROR';
    if (e.temporary) {
      await query('update writes set tries=tries+1, error=$2 where id=$1', [w.id, code]);
      await event(c, 'write_waiting', { action: w.action, error: code });
      return 'pending';
    }
    await finish('failed', code);
    await event(c, 'write_failed', { action: w.action, error: code });
    log('write_failed', { conv: c.id, action: w.action, code });
    return code;
  }
}
// A booked day is the strongest result; a later address or payment change does not replace it.
const outcomeAfter = (old, action) => (old === 'reattempt' && action !== 'rto' ? old : action);
