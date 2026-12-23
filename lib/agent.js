// The conversation. One rule holds everywhere: nothing is written to the TMS until the customer
// has seen exactly what will change and said yes.
import { brandConfig } from './brands.js';
import { event, one, query, save } from './db.js';
import { classify, llmReady } from './llm.js';
import { cityOf, moneyInAddress, parse } from './parse.js';
import { say } from './replies.js';
import * as tms from './tms.js';
import { hash, openDays, sleep, slotProblem } from './util.js';
import { decide, flush, shipmentState } from './writes.js';

const REASONS = [
  [/ADDRESS|PINCODE/i, 'address'], [/COD|CASH|PAYMENT/i, 'cod'],
  [/REFUS|NOT_ORDERED|CANCEL/i, 'refused'], [/FUTURE|RESCHEDUL/i, 'future'],
];
export const reasonKind = (code) => REASONS.find(([re]) => re.test(code || ''))?.[1] ?? 'reach';
const facts = (c) => ({
  item: c.ndr.items?.[0]?.name || 'order', brand: c.brand, amount: c.ndr.cod_amount,
  name: c.ndr.customer?.name?.split(' ')[0] || '',
});
const speak = (c) => (key, vars) => say(key, c.lang, { ...facts(c), ...vars });

// ---------- one message at a time per conversation ----------
// Two "yes" messages arriving together must not both act, even on two different servers.
const WORK_MS = 60000; // time one message may spend talking to the TMS
export async function withLock(id, work, waitMs = 45000) {
  const until = Date.now() + waitMs;
  for (;;) {
    const c = await one(
      `update conversations set locked_until = date_trunc('milliseconds', now()) + interval '200 seconds'
       where id=$1 and (locked_until is null or locked_until < now()) returning *`, [id]);
    if (c) {
      c.deadline = Date.now() + WORK_MS;
      const mine = c.locked_until;
      try { return await work(c); } finally {
        await query('update conversations set locked_until=null where id=$1 and locked_until=$2', [id, mine]); // only our own lock
      }
    }
    if (!(await one('select 1 from conversations where id=$1', [id]))) return undefined;
    if (Date.now() > until) throw Object.assign(new Error('Conversation is busy'), { status: 409 });
    await sleep(150);
  }
}

// ---------- STOP ----------
// Pilot: STOP covers the phone number. Demo and test chats: only the shipment, because every NDR made
// in the sandbox has the same phone number and one STOP would silence all the others.
// The last 10 digits, so "+91 98..." and "98..." are the same person.
const TEN = `right(regexp_replace(ndr->'customer'->>'phone', '\\D', '', 'g'), 10)`;
const phone = (c) => String(c.ndr.customer?.phone ?? '').replace(/\D/g, '').slice(-10);
async function hasStopped(c) {
  if (await one(`select 1 from conversations where tenant=$1 and awb=$2 and state='opted_out'`, [c.tenant, c.awb])) return true;
  return c.source === 'pilot' && Boolean(await one('select 1 from opt_outs where phone_hash=$1', [hash('phone:' + phone(c))]));
}

// The only way a message reaches a customer: agent, reminder, background job and desk all come through here.
export async function send(c, text, who = 'agent', { goodbye = false } = {}) {
  if (!goodbye && (await hasStopped(c))) return null;
  await query('insert into messages (conv,who,body) values ($1,$2,$3)', [c.id, who, text]);
  await save(c, { last_out_at: new Date() });
  return { text };
}

async function optOut(c, reply) {
  await save(c, { state: 'opted_out', draft: {}, needs_human: null });
  await event(c, 'opted_out');
  if (c.source === 'pilot' && phone(c)) {
    await query('insert into opt_outs (phone_hash) values ($1) on conflict do nothing', [hash('phone:' + phone(c))]);
    const others = await query(
      `update conversations set state='opted_out', draft='{}', needs_human=null
       where source='pilot' and id<>$1 and state<>'opted_out' and ${TEN}=$2 returning id`, [c.id, phone(c)]);
    for (const other of others) {
      await event(other, 'opted_out', { why: 'Said STOP on another order' });
      // Saved here, sent to the TMS by the next background run.
      await query(`insert into writes (conv,action,payload) values ($1,'opt_out','{}')`, [other.id]);
    }
  }
  await reply.goodbye(say('opted_out', c.lang));
  await optOutRefused(c, await decide(c, [['opt_out', {}]]));
}
async function optOutRefused(c, { status, row, code }) {
  if (status === 'refused' && row.action === 'opt_out') await toDesk(c, 'The TMS refused the opt-out: ' + code);
}

export async function toDesk(c, why) {
  if (c.needs_human === why) return;
  await save(c, { needs_human: why });
  await event(c, 'sent_to_desk', { why });
}

// ---------- starting ----------
export async function insertConversation(source, key, ndr, shipment) {
  const cfg = await brandConfig(ndr.brand);
  const wanted = ndr.customer?.preferred_language;
  const lang = cfg.languages.includes(wanted) ? wanted : cfg.languages[0];
  const c = await one(
    `insert into conversations (source,tenant,tms_key,awb,brand,reason,lang,ndr,tms) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
     on conflict (tenant,awb) where state in ('new','open','confirming') do nothing returning *`,
    [source, hash(key), key, ndr.awb, ndr.brand, ndr.reason_code, lang, JSON.stringify(ndr), JSON.stringify(shipmentState(shipment))]);
  if (c) await event(c, 'ndr_received', { reason: ndr.reason_code, remark: ndr.courier_remark, attempt: ndr.attempt_no, failed_at: ndr.attempted_at });
  return c;
}

export async function contact(c) {
  if (!['new', 'open'].includes(c.state) || (await one('select 1 from messages where conv=$1 limit 1', [c.id]))) return;
  // NDRs from the feed do not say whether the customer opted out. The shipment does.
  if (!c.tms.status) await save(c, { tms: shipmentState(await tms.getShipment(c.tms_key, c.awb, { deadline: c.deadline, spare: true })) });
  if (c.tms.opted_out || (await hasStopped(c))) {
    await save(c, { state: 'opted_out' });
    return event(c, 'not_contacted', { why: 'Customer opted out earlier' });
  }
  const cfg = await brandConfig(c.brand), kind = reasonKind(c.reason), text = speak(c);
  const opening = kind === 'cod' && !cfg.actions.includes('prepaid') ? 'open_reach' : 'open_' + kind;
  await save(c, { state: 'open', contacted_at: new Date() });
  await event(c, 'contacted', { language: c.lang, reason: c.reason });
  await send(c, `${text(cfg.tone)} ${text(opening)}\n\n${text('stop_hint')}`);
}

// Starts (or returns) the live conversation for a shipment. Asking twice never messages twice.
export async function start(source, key, awb) {
  const live = () => one(`select * from conversations where tenant=$1 and awb=$2 and state in ('new','open','confirming')`, [hash(key), awb]);
  let c = await live();
  if (!c) {
    const opts = { deadline: Date.now() + 90000 }; // many chats started at once on one key queue for its rate budget
    const [ndr, shipment] = await Promise.all([tms.findNdr(key, awb, opts), tms.getShipment(key, awb, opts)]);
    if (!ndr) throw Object.assign(new Error('No NDR for this AWB'), { status: 404 });
    c = (await insertConversation(source, key, ndr, shipment)) ?? (await live());
  }
  await withLock(c.id, contact);
  return { id: c.id, messages: await query(`select body as text from messages where conv=$1 and who='agent' order by id limit 1`, [c.id]) };
}

// ---------- one customer message ----------
export async function receive(id, text) {
  // Saved before anything else: if we crash now, the desk still finds it.
  const known = await one('update conversations set last_in_at=now(), replied_at=coalesce(replied_at,now()) where id=$1 returning id', [id]);
  if (!known) return undefined;
  await query(`insert into messages (conv,who,body) values ($1,'customer',$2)`, [id, text]);
  // The message before this one may be stuck on a slow TMS. Wait longer than that can take, or a STOP would be lost.
  return withLock(id, (c) => answer(c, text), WORK_MS + 50000);
}

async function answer(c, text) {
  const out = [];
  const reply = async (...parts) => { const m = await send(c, parts.filter(Boolean).join('\n')); if (m) out.push(m); };
  reply.goodbye = async (t) => out.push(await send(c, t, 'agent', { goodbye: true }));
  await respond(c, text, reply);
  return out;
}

// The desk gives a chat back: the agent answers whatever the customer wrote in the meantime.
export async function giveBack(c, who) {
  await save(c, { owner: null, needs_human: null });
  await event(c, 'given_back', { by: who });
  const waiting = await query(
    `select body from messages where conv=$1 and who='customer' and id > coalesce((select max(id) from messages where conv=$1 and who<>'customer'),0) order by id`, [c.id]);
  if (waiting.length) await answer(c, waiting.map((m) => m.body).join('. '));
}

async function understand(c, text) {
  const awaiting = c.draft.ask === 'address' || (reasonKind(c.reason) === 'address' && !c.outcome && c.state === 'open' && !c.draft.date);
  let p = parse(text, { awaiting }), by = 'rules';
  if (!p.sure && !p.stop && llmReady()) {
    const read = await classify(text, { ndr: c.ndr, asked: c.draft.rto ? 'return' : (c.draft.ask ?? reasonKind(c.reason)), awaiting });
    if (read) {
      const { tokensIn, tokensOut, ...found } = read;
      await save(c, { tokens_in: c.tokens_in + tokensIn, tokens_out: c.tokens_out + tokensOut });
      // The model decides whether a day was asked for. If we both read one, ours is right: models miscount "parso".
      // Unless we were unsure which of two days was meant.
      if (found.date && p.date && !p.dayUnsure) found.date = p.date;
      if (p.noYes) delete found.yes;
      if (found.slot && p.slot) found.slot = p.slot;
      // What only our own code may read (addresses) or must decide (language, stop hints) is kept from the rules.
      p = { ...found, lang: p.lang ?? found.lang, address: p.address, addressOk: p.addressOk, noLandmark: p.noLandmark, stopHint: p.stopHint, callFirst: p.callFirst, leaveWith: p.leaveWith };
      by = 'model';
    }
  }
  const { lang, sure, address, dayUnsure, noYes, ...found } = p;
  await event(c, 'understood', { by, language: lang ?? c.lang, ...found, ...(address && { address: Object.keys(address) }) });
  return p;
}

// The parts of a draft that are decisions. The rest is bookkeeping about what we asked.
const decisions = ({ date, slot, address, prepaid, rto }) => ({ date, slot, address, prepaid, rto });
const snapshot = (d) => JSON.stringify(decisions(d));

async function respond(c, text, reply) {
  if (c.state === 'opted_out') return;
  const p = await understand(c, text);
  const cfg = await brandConfig(c.brand);
  if (p.lang && cfg.languages.includes(p.lang) && c.lang !== p.lang) await save(c, { lang: p.lang });
  const t = speak(c);
  if (p.stop) return optOut(c, reply);
  if (c.owner) return; // a person from the desk is handling this chat

  if (p.wrongPerson) { await toDesk(c, 'Customer says this is a wrong number'); return reply(t('wrong_person')); }
  if (c.tms.status === 'RTO_CONFIRMED' && (p.want || p.date || p.slot || p.address || p.prepaid)) {
    await toDesk(c, 'Customer wants the parcel after the return was confirmed');
    return reply(t('human'));
  }

  if (p.cash && /^PREPAID/.test(c.tms.payment_mode || '')) {
    await toDesk(c, 'Customer wants to pay cash after switching to online payment');
    return reply(t('human'));
  }

  const kind = reasonKind(c.reason), notes = [];
  const d = structuredClone(c.draft), before = snapshot(d);
  await merge(c, d, p, text, cfg, notes, t);
  const changed = snapshot(d) !== before;
  const barred = changed && writesFor(c, d).map(([action]) => action).find((action) => !cfg.actions.includes(action));
  if (barred) {
    await toDesk(c, `${c.brand} wants a person to handle: ${barred}`);
    return reply(...notes, t('human'));
  }

  // ---- the answer to "is this correct?" ----
  if (c.state === 'confirming' && !changed && !p.money) {
    // "yes, send it back" and a second "send it back" are both a yes to the return question.
    if ((p.yes && !p.no) || (p.rto && d.rto)) return execute(c, d, reply);
    if (p.no) {
      const again = d.address && !d.rto ? { address: {}, ask: 'address' } : { want: true, ask: 'when' };
      await save(c, { draft: again, state: 'open' });
      return reply(t('what_change'), again.address ? t('ask_address') : t('ask_day_slot', { days: openDays() }));
    }
  }
  if (d.waiting && !changed && !p.human && !p.money) return reply(t('pending'));
  const courierNote = p.callFirst || p.leaveWith;
  if (c.state === 'done' && courierNote && !changed) { // the TMS takes a note only together with a booking
    await toDesk(c, 'Already booked. Customer asks the courier to ' + (p.callFirst ? 'call before coming' : 'leave it with a neighbour or guard'));
    return reply(t('human'));
  }

  // ---- plain yes or no to an open question ----
  const settled = c.state === 'done' || Boolean(c.outcome);
  let meant = changed || p.want || courierNote || p.noLandmark || c.draft.ask === 'landmark' || notes.length > 0;
  const plain = !meant && c.state !== 'confirming' && !p.abuse && !p.human && !p.question && !p.offtopic && !p.dunno;
  if (plain && p.yes !== p.no && (p.yes || p.no)) {
    if (settled && (p.no || c.state === 'done')) return reply(t('welcome'));
    if (p.yes && kind === 'cod' && !d.ask && cfg.actions.includes('prepaid')) d.prepaid = true;
    else if (p.yes && kind === 'address' && !d.ask) d.address ??= {};
    else if (p.yes || (kind === 'cod' && !d.ask)) d.want = true;
    else if (kind !== 'address' && !d.address) d.rto = 'Customer does not want the order';
    meant = true;
  }

  if (p.human) {
    await save(c, { draft: d });
    await toDesk(c, p.damaged ? 'Customer reports a damaged parcel' : p.paid ? 'Customer says they already paid' : 'Customer asked for a person, or says it already arrived');
    return reply(...notes, t('human'));
  }
  if (p.dunno && !meant) notes.push(t('take_your_time'));
  else if (!meant) {
    if (p.abuse) {
      // One polite close. If they carry on, silence is better than an argument.
      if (c.state === 'closed') return;
      await save(c, { state: 'closed', draft: {} });
      await event(c, 'closed_politely');
      return reply(t('close'));
    }
    if (settled && (p.thanks || p.yes)) return reply(t('welcome'));
    await save(c, { unclear: c.unclear + 1 });
    if (c.unclear >= 3) { await toDesk(c, 'Agent could not understand three messages'); return reply(t('human')); }
    notes.push(t(p.question ? 'about' : p.offtopic ? 'redirect' : 'not_understood'));
    if (c.state === 'done') return reply(...notes);
  } else if (c.unclear) await save(c, { unclear: 0 });

  // ---- ask for what is missing, or for the yes ----
  const q = nextQuestion(c, d, kind);
  d.repeats = q.key === d.asked && !changed ? (d.repeats || 0) + 1 : 0;
  Object.assign(d, { ask: q.ask, asked: q.key });
  if (d.repeats === 3) await toDesk(c, 'Asked the same question four times');
  await save(c, { draft: d, state: q.key.startsWith('confirm') ? 'confirming' : 'open' });
  if (c.state === 'confirming') await event(c, 'asked_to_confirm');
  if (q.key === 'confirm') return reply(...notes, t('confirm', { lines: lines(c, d) }));
  if (q.key === 'ask_pin' && notes.askedPin) return reply(...notes); // "not a valid pincode" already asks for another
  return reply(...notes, p.money && q.key === 'ask_day_slot' ? t('deliver_or_return') : t(q.key, q.vars));
}

// Adds what this message says to the draft, and checks it against the TMS rules.
async function merge(c, d, p, text, cfg, notes, t) {
  if (p.stopHint) notes.push(t('stop_hint'));
  if (p.money) notes.push(t('no_promise'));
  const wants = p.date || p.slot || p.address || p.prepaid || p.addressTalk || (p.want && !p.money);
  if (p.rto && !d.rto) { for (const k of Object.keys(d)) delete d[k]; d.rto = p.rto; }
  else if (wants && !p.rto) delete d.rto;
  if (p.want && !p.money) d.want = true;
  if (p.callFirst) d.callFirst = true;
  if (p.leaveWith) d.leaveWith = true;

  if (p.cash) { delete d.prepaid; d.want = true; }
  if (p.prepaid && cfg.actions.includes('prepaid')) d.prepaid = true;
  else if (p.prepaid) { notes.push(t('no_prepaid')); d.want = true; }

  // "make it evening instead" after a booking keeps the booked day.
  const booked = c.tms.status === 'REATTEMPT_SCHEDULED' ? c.tms.next_attempt : null;
  if (p.slot) { d.slot = p.slot; if (!p.date && !d.date && booked) d.date = booked.date; }
  if (p.date) { d.date = p.date; if (!p.slot && !d.slot && booked) d.slot = booked.slot; }
  if (d.date) {
    const problem = slotProblem(d.date, d.slot);
    if (problem) {
      notes.push(t(problem, { day: d.date }));
      delete d.date;
      if (problem === 'slot_passed') delete d.slot;
      d.want = true;
    }
  }

  if (p.address) {
    const { badPin, ...a } = p.address;
    const known = d.address?.line1 || c.tms.address?.line1 || c.ndr.address?.line1;
    if (a.line1) a.line1 = withStreet(a.line1, known);
    d.address = { ...d.address, ...a };
    const problem = badPin ? 'bad_pin' : a.pincode && (await pinProblem(c, a.pincode));
    if (problem) {
      delete d.address.pincode;
      d.needPin = true;
      notes.push(t(problem, { pin: badPin || a.pincode }));
      notes.askedPin = true;
      if (problem === 'no_service' && (d.pinFails = (d.pinFails || 0) + 1) >= 2) await toDesk(c, 'Two pincodes we do not serve');
    } else if (a.pincode) delete d.needPin;
  } else if (p.addressOk) { delete d.address; d.want = true; }
  else if (p.addressTalk) d.address ??= {};

  if (d.ask === 'landmark' && !p.address) {
    // Asked for a landmark: a short reply is the landmark, unless it says there is none.
    const none = p.noLandmark || p.no || p.dunno;
    if (!none && !p.yes && !wants && !p.money && !p.abuse && !p.rto && !p.human && !p.question && text.length < 80 && !moneyInAddress(text)) d.address.landmark = text.trim();
    d.noLandmark = true;
  } else if (p.noLandmark) d.noLandmark = true;
}

// "B-17" or "flat 19" alone changes the house number and keeps the street we already have.
export function withStreet(line1, old = '') {
  const named = line1.replace(/(?<!\p{L})(house|flat|plot|door|home|ghar|number|no|एच|मकान|फ्लैट|नंबर|எண்|வீட்டு|பிளாட்)(?!\p{L})/giu, '').match(/\p{L}{3,}/u);
  if (line1.includes(',') || named || !/\d/.test(line1) || !old) return line1;
  if (/^\s*(?:gali|street|lane|sector|cross|road|block|phase|गली|सेक्टर|ब्लॉक|தெரு)\s*(?:number|no\.?|नंबर|எண்)?\s*\d/iu.test(old)) return `${line1}, ${old}`; // that number is the street's
  const [first, ...street] = old.split(',');
  if (/\d/.test(first) && street.length) return [line1, ...street.map((s) => s.trim())].join(', ');
  return /\d/.test(old) ? old.replace(/(?:\p{L}-?)?\d[\w/-]*/u, line1.match(/(?:\p{L}-?)?\d[\w/-]*/u)[0]) : `${line1}, ${old}`;
}

async function pinProblem(c, pin) {
  try {
    const r = await tms.checkPin(c.tms_key, pin, { deadline: Math.min(c.deadline, Date.now() + 15000) });
    return !r.valid ? 'bad_pin' : !r.serviceable ? 'no_service' : null;
  } catch { return null; } // TMS is down: carry on, the write itself refuses pincodes we do not serve
}

// What is still missing before we can ask for a yes?
function nextQuestion(c, d, kind) {
  if (d.rto) return { key: 'confirm_rto', ask: 'confirm' };
  if (d.address) {
    const a = d.address;
    if (!a.line1 && !a.landmark && !a.pincode && !d.needPin) return { key: 'ask_address', ask: 'address' };
    if (a.line1 && !/\d/.test(a.line1) && !d.askedHouse) { d.askedHouse = true; return { key: 'ask_house', ask: 'address' }; }
    if (d.needPin || (a.line1 && !a.pincode)) return { key: 'ask_pin', ask: 'address' };
    if (a.line1 && !a.landmark && !d.noLandmark) return { key: 'ask_landmark', ask: 'landmark' };
  }
  if (d.date && !d.slot) return { key: 'ask_slot', vars: { day: d.date }, ask: 'when' };
  if (d.slot && !d.date) return { key: 'ask_day', vars: { slot: d.slot, days: openDays() }, ask: 'when' };
  if (d.date || d.address || d.prepaid) return { key: 'confirm', ask: 'confirm' };
  if (kind === 'address' && !c.outcome && !d.want) return { key: 'ask_address', ask: 'address' };
  return { key: 'ask_day_slot', vars: { days: openDays() }, ask: 'when' };
}

// ---------- saying what will change, and what has changed ----------
function newAddress(c, a) {
  const old = c.tms.address || c.ndr.address || {};
  // A pincode from another region means the old city is wrong. No city is better than a wrong one.
  const moved = a.pincode && a.pincode.slice(0, 2) !== String(old.pincode ?? '').slice(0, 2);
  return {
    line1: a.line1 || old.line1, landmark: a.landmark ?? old.landmark ?? '',
    city: (a.pincode && cityOf(a.pincode)) || a.city || (moved ? '' : old.city), pincode: a.pincode || old.pincode,
  };
}
function lines(c, d, asking = true) {
  const t = speak(c), list = [];
  const show = (a) => [
    a.line1, a.landmark && (/^(behind|opp|in front|near)/i.test(a.landmark) ? a.landmark : t('near', { x: a.landmark })), a.city, a.pincode,
  ].filter(Boolean).join(', ');
  // For an address failure with no new address, show the one on file: a yes then covers it too.
  if (d.address) list.push(t('line_address', { address: show(newAddress(c, d.address)) }));
  else if (asking && d.date && reasonKind(c.reason) === 'address') list.push(t('line_address', { address: show(c.tms.address || c.ndr.address) }));
  if (d.prepaid) list.push(t('line_prepaid'));
  if (d.date) list.push(t('line_when', { day: d.date, slot: d.slot }));
  if (d.date && d.callFirst) list.push(t('line_call'));
  if (d.date && d.leaveWith) list.push(t('line_leave'));
  return list.join('\n');
}
export function writesFor(c, d) {
  if (d.rto) return [['rto', { reason: d.rto }]];
  const list = [];
  if (d.address) list.push(['address', newAddress(c, d.address)]);
  if (d.prepaid) list.push(['prepaid', { mode: 'prepaid' }]);
  const note = 'Confirmed by customer on chat' + (d.callFirst ? '. Call before coming' : '') + (d.leaveWith ? '. Can be left with a neighbour or guard' : '');
  if (d.date && d.slot) list.push(['reattempt', { date: d.date, slot: d.slot, note }]);
  return list;
}
// The other way round: from rows in the writes table back to a draft.
function draftOf(rows) {
  const d = {};
  for (const { action, payload } of rows) {
    if (action === 'address') d.address = { ...payload };
    if (action === 'prepaid') d.prepaid = true;
    if (action === 'reattempt') Object.assign(d, { date: payload.date, slot: payload.slot, callFirst: /Call before/.test(payload.note), leaveWith: /left with/.test(payload.note) });
    if (action === 'rto') d.rto = payload.reason;
  }
  return d;
}

async function execute(c, d, reply) {
  await event(c, 'customer_confirmed');
  const late = d.date && slotProblem(d.date, d.slot); // they said yes a day later
  if (late) {
    const day = d.date;
    delete d.date;
    await save(c, { state: 'open', draft: { ...d, ask: 'when' } });
    return reply(speak(c)(late, { day }), speak(c)('ask_day_slot', { days: openDays() }));
  }
  await announce(c, await decide(c, writesFor(c, d)), reply);
}

// Tells the customer what really happened. Used after a yes, after a background retry and after a desk booking.
const SLOW = 'The TMS is slow: an update is still waiting';
const REFUSALS = { SUNDAY: 'sunday', BAD_DATE: 'out_of_range', NOT_SERVICEABLE: 'no_service', OUT_OF_RANGE: 'out_of_range', SLOT_PASSED: 'slot_passed' };
export async function announce(c, result, reply) {
  const t = speak(c);
  if (c.state === 'opted_out') return; // the write went through or not; either way we stay silent
  if (result.status === 'pending') {
    await save(c, { state: 'open', draft: { waiting: true } });
    await toDesk(c, SLOW);
    return reply(t('pending'));
  }
  if (result.status === 'refused') {
    const { row, code, blocked } = result, key = REFUSALS[code];
    if (!key) { await save(c, { state: 'open', draft: {} }); await toDesk(c, 'The TMS refused the update: ' + code); return reply(t('human')); }
    const d = draftOf([row, ...blocked]);
    if (row.action === 'address') { delete d.address.pincode; Object.assign(d, { needPin: true, ask: 'address' }); }
    else { delete d.date; d.ask = 'when'; }
    await save(c, { state: 'open', draft: d, needs_human: null });
    return reply(t(key, { pin: row.payload.pincode, day: row.payload.date }), key !== 'no_service' && t('ask_day_slot', { days: openDays() }));
  }
  const d = draftOf(result.applied);
  if (c.needs_human === SLOW) await save(c, { needs_human: null });
  if (d.rto || c.tms.status === 'RTO_CONFIRMED') { await save(c, { state: 'done', draft: {} }); return reply(t('done_rto')); }
  // Address or payment fixed but no day booked: the courier still needs one. The chat stays open until then,
  // so the reminder and the desk hand-over still cover it.
  const needDay = c.tms.status !== 'REATTEMPT_SCHEDULED';
  await save(c, { state: needDay ? 'open' : 'done', draft: needDay ? { ask: 'when' } : {} });
  const link = d.prepaid && c.tms.payment_link;
  return reply(t(d.date ? 'done_day' : 'done', { lines: lines(c, d, false) }), link && t('link', { link }), needDay && t('ask_day_slot', { days: openDays() }));
}

// Background: finish writes that ran out of time, then tell the customer. Returns false if the TMS is still down.
export async function finishWaiting(c) {
  const result = await flush(c);
  if (result.status === 'pending') return false;
  await optOutRefused(c, result);
  if (result.applied.every((w) => w.action === 'opt_out') && result.status === 'done') return true;
  await announce(c, result, (...parts) => send(c, parts.filter(Boolean).join('\n')));
  return true;
}
