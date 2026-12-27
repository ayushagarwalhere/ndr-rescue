// The outbox. Each decision is saved as a row BEFORE the TMS is called, and the row's id is the
// Idempotency-Key. Whatever crashes or times out, the row says what is still to be done.
import { event, one, query, save } from './db.js';
import * as tms from './tms.js';
import { log, slotProblem } from './util.js';

// A new decision cancels older ones it replaces, if they have not reached the TMS yet.
const REPLACES = {
  reattempt: ['reattempt', 'rto'],
  rto: ['reattempt', 'rto', 'address', 'prepaid'],
  address: ['address', 'rto'], // nobody corrects the address of a parcel they are sending back
  prepaid: ['prepaid', 'rto'],
  opt_out: ['opt_out'],
};

// Takes back updates that have not reached the TMS, as far as we know. One we already tried may have got through, so then we look.
export async function drop(c, actions) {
  const dropped = await query(
    `update writes set status='superseded', done_at=now() where conv=$1 and status='pending' and action = any($2) returning action, payload, tries`, [c.id, actions]);
  for (const w of dropped) await event(c, 'write_dropped', { action: w.action, ...w.payload, tried: w.tries > 0 });
  return dropped;
}

// list = [[action, payload], ...]. All rows are saved in one statement, so a crash cannot lose half of them.
export async function decide(c, list, actor = 'agent') {
  const replaced = [...new Set(list.flatMap(([action]) => REPLACES[action]))];
  await drop(c, replaced);
  await query(
    `insert into writes (conv,action,payload,actor)
     select $1, x->>0, x->1, $3 from jsonb_array_elements($2::jsonb) with ordinality t(x,n) order by n`,
    [c.id, JSON.stringify(list), actor],
  );
  for (const [action, payload] of list) await event(c, 'write_requested', { action, ...payload, by: actor });
  return flush(c);
}

// Sends everything still waiting and stops at the first one that does not go through. A STOP goes first,
// so an older stuck booking cannot hold it up. An address goes before the day that depends on it.
export async function flush(c) {
  const applied = [];
  let stopRefused;
  const rows = await query(`select * from writes where conv=$1 and status='pending' order by action='opt_out' desc, action='address' desc, seq`, [c.id]);
  for (const [i, w] of rows.entries()) {
    const result = await send(c, w);
    if (result === 'done') applied.push(w);
    else if (result === 'pending') return { status: 'pending', applied };
    else if (w.action === 'opt_out') stopRefused = { status: 'refused', code: result, row: w, blocked: [], applied }; // nothing else depends on it
    else {
      // The TMS said no. Booking a day for an address it refused would send the courier to the old address.
      const blocked = rows.slice(i + 1).filter((r) => r.action !== 'opt_out');
      await query(`update writes set status='superseded', done_at=now() where id = any($1)`, [blocked.map((r) => r.id)]);
      for (const r of blocked) await event(c, 'write_dropped', { action: r.action, ...r.payload, why: 'the TMS refused the update before it' });
      return { status: 'refused', code: result, row: w, blocked, applied };
    }
  }
  return stopRefused ?? { status: 'done', applied };
}

const FIELDS = ['status', 'next_attempt', 'address', 'payment_mode', 'payment_link', 'opted_out'];
// The note for the courier that the customer asked for, without our own opening words.
const courierNote = (note = '') => note.replace(/^(?:Confirmed by customer on chat|Set by desk)\.?\s*/, '');
export const shipmentState = (s) => Object.fromEntries(FIELDS.filter((k) => s?.[k] !== undefined).map((k) => [k, s[k]]));

async function send(c, w) {
  const finish = (status, error) =>
    query('update writes set status=$2, error=$3, tries=tries+1, done_at=now() where id=$1', [w.id, status, error]);
  const opts = { deadline: c.deadline };
  try {
    let now, skipped, retried = false;
    // A retry can come hours later, when the slot is already over.
    const late = w.action === 'reattempt' && slotProblem(w.payload.date, w.payload.slot);
    // We asked for this kind of change before, and a crash or a lost reply may have hidden the result.
    // A new key would do the same thing twice, so look at the shipment first.
    const before = await one(`select payload->>'note' as note from writes where conv=$1 and action=$2 and status in ('superseded','done') and seq < $3 order by seq desc limit 1`, [c.id, w.action, w.seq]);
    // A return we took back may have reached the TMS all the same.
    const returned = ['reattempt', 'address', 'prepaid'].includes(w.action) && await one(`select 1 from writes where conv=$1 and action='rto' and status='superseded' and tries > 0`, [c.id]);
    if (late || before || returned || tms.matches(c.tms, w.action, w.payload)) {
      // Our copy may be out of date either way, so look before sending and before skipping.
      now = await tms.getShipment(c.tms_key, c.awb, opts);
      if (returned && now.status === 'RTO_CONFIRMED') throw new tms.TmsError('ALREADY_RETURNING', 'The return got through', 409, false);
      // The TMS does not show the courier's note, so a booking with a new note is sent even if day and slot are the same.
      skipped = tms.matches(now, w.action, w.payload) && (!courierNote(w.payload.note) || courierNote(w.payload.note) === courierNote(before?.note));
    }
    if (late && !skipped) throw new tms.TmsError(late.toUpperCase(), 'That slot is over', 422, false);
    if (!skipped) {
      const answer = await tms.write(c.tms_key, c.awb, w.action, w.payload, w.id, opts);
      now = answer.data;
      retried = answer.retried || w.tries > 0;
      // A repeated key gets the TMS's ORIGINAL answer back, which may be out of date. Read the shipment itself.
      if (retried) now = await tms.getShipment(c.tms_key, c.awb, opts).catch(() => now);
      if (!tms.matches(now, w.action, w.payload))
        throw new tms.TmsError('NOT_APPLIED', 'TMS answered OK but the shipment did not change', 200, false);
    }
    await finish('done', null);
    const decided = w.action === 'reattempt' || w.action === 'rto';
    await save(c, {
      tms: { ...c.tms, ...shipmentState(now), ...(w.action === 'reattempt' && { note: courierNote(w.payload.note) }) },
      ...(w.action !== 'opt_out' && { outcome: outcomeAfter(c.outcome, w.action) }),
      ...(decided && { resolved_at: c.resolved_at ?? new Date() }),
    });
    await event(c, skipped ? 'write_skipped' : 'write_done', {
      action: w.action, ...w.payload, by: w.actor, ...(retried && { retried }), ...(skipped && { why: 'the TMS already shows this' }),
    });
    return 'done';
  } catch (e) {
    // Only the TMS can refuse an update. If our own side failed, we do not know the result, so the row stays and is sent again with the same key.
    const ours = !(e instanceof tms.TmsError), code = ours ? 'OUR_SIDE' : e.code;
    if (ours) log('write_error', { conv: c.id, action: w.action, error: e.message });
    if (ours || e.temporary) {
      await query('update writes set tries=tries+1, error=$2 where id=$1', [w.id, code]);
      if (w.tries === 0) await event(c, 'write_waiting', { action: w.action, error: code }); // once: a line for every retry would bury the rest
      return 'pending';
    }
    await finish('failed', code);
    await event(c, 'write_failed', { action: w.action, ...w.payload, error: code });
    log('write_failed', { conv: c.id, action: w.action, code });
    return code;
  }
}
// A booked day is the strongest result; a later address or payment change does not replace it.
const outcomeAfter = (old, action) => (old === 'reattempt' && action !== 'rto' ? old : action);
