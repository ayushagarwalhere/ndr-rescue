// The conversation. One rule holds everywhere: nothing is written to the TMS until the customer
// has seen exactly what will change and said yes.
import { brandConfig } from './brands.js';
import { event, one, query, save } from './db.js';
import { classify, llmReady } from './llm.js';
import { clean, cityOf, EXACT_SIDE, isKnownWord, moneyInAddress, parse } from './parse.js';
import { hit, NOT } from './phrases.js';
import { say } from './replies.js';
import * as tms from './tms.js';
import { hash, openDays, sleep, slotProblem } from './util.js';
import { decide, drop, flush, shipmentState } from './writes.js';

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

async function optOut(c, reply, alsoAsked) {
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
  if (alsoAsked) await toDesk(c, 'Said STOP, but the same message asks for a delivery');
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
  // The desk or the courier may have settled it since it failed. Then asking for a day only confuses. (Test and demo chats always start.)
  if (c.source === 'pilot' && c.tms.status && c.tms.status !== 'NDR') {
    await save(c, { state: 'done', needs_human: null });
    return event(c, 'not_contacted', { why: 'The TMS already shows ' + c.tms.status.toLowerCase().replaceAll('_', ' ') });
  }
  if (c.tms.opted_out || (await hasStopped(c))) {
    await save(c, { state: 'opted_out' });
    // The STOP was about another order. The next background run tells the TMS about this one too.
    if (!c.tms.opted_out) await query(`insert into writes (conv,action,payload) values ($1,'opt_out','{}')`, [c.id]);
    return event(c, 'not_contacted', { why: 'Customer opted out earlier' });
  }
  await save(c, { state: 'open', contacted_at: new Date() });
  await event(c, 'contacted', { language: c.lang, reason: c.reason });
  await send(c, await opening(c));
}
async function opening(c) {
  const cfg = await brandConfig(c.brand), kind = reasonKind(c.reason), text = speak(c);
  return `${text(cfg.tone)} ${text(kind === 'cod' && !cfg.actions.includes('prepaid') ? 'open_reach' : 'open_' + kind)}\n\n${text('stop_hint')}`;
}
// The courier failed again while this chat was still open, maybe for another reason: ask the question that fits now.
// Not in the middle of something: then the customer's own words lead.
export async function contactAgain(c) {
  if (!['open', 'confirming'].includes(c.state) || !c.contacted_at || c.owner || c.draft.waiting) return;
  if (undecided(c.draft)) {
    // A day alone does not help when the address is wrong: keep the day and ask for the address too.
    if (reasonKind(c.reason) !== 'address' || c.draft.address || c.draft.rto) return;
    await save(c, { state: 'open', draft: { ...c.draft, address: {}, ask: 'address', asked: 'ask_address' } });
  }
  await send(c, await opening(c));
}

// Starts (or returns) the live conversation for a shipment. Asking twice never messages twice.
export async function start(source, key, awb) {
  const live = () => one(`select * from conversations where tenant=$1 and awb=$2 and state in ('new','open','confirming')`, [hash(key), awb]);
  let c = await live();
  // The feed may have found this shipment first. It belongs to whoever is testing it, unless a customer is already talking.
  if (c && c.source !== source) c = (await one('update conversations set source=$2 where id=$1 and replied_at is null returning *', [c.id, source]))
    ?? (() => { throw Object.assign(new Error('This shipment already has a live chat'), { status: 409 }); })();
  if (!c) {
    const opts = { deadline: Date.now() + 90000, crowd: true }; // many chats started at once on one key queue for its rate budget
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
  // After "is this correct?", "no, 24 Palm Grove" corrects the address.
  const awaiting = c.draft.ask === 'address' || (c.state === 'confirming' && c.draft.address && /\d\S*\s+\p{L}{3,}/u.test(text)) || (reasonKind(c.reason) === 'address' && !c.outcome && c.state === 'open' && !c.draft.date);
  const asked = awaiting || c.draft.ask === 'landmark' || Boolean(c.draft.address);
  let p = parse(text, { awaiting, asked }), by = 'rules';
  if (!p.sure && !p.stop && llmReady()) {
    const read = await classify(text, { ndr: c.ndr, asked: c.draft.rto ? 'return' : (c.draft.ask ?? reasonKind(c.reason)), awaiting });
    if (read) {
      const { tokensIn, tokensOut, ...found } = read;
      await save(c, { tokens_in: c.tokens_in + tokensIn, tokens_out: c.tokens_out + tokensOut });
      // The model decides whether a day was asked for. If we both read one, ours is right: models miscount "parso".
      // Unless we were unsure which of two days was meant.
      if (found.date && p.date && !p.dayUnsure) found.date = p.date;
      if (p.noYes) delete found.yes;
      if (found.slot && p.slot && !p.slotUnsure) found.slot = p.slot;
      // What only our own code may read (addresses) or must decide (language, stop hints) is kept from the rules.
      p = { ...found, lang: p.lang ?? found.lang, address: p.address, addressOk: p.addressOk, noLandmark: p.noLandmark, stopHint: p.stopHint, callFirst: p.callFirst, leaveWith: p.leaveWith, pays: p.pays };
      by = 'model';
    }
  }
  const { lang, sure, address, dayUnsure, slotUnsure, noYes, pays, ...found } = p;
  await event(c, 'understood', { by, language: lang ?? c.lang, ...found, ...(address && { address: Object.keys(address) }) });
  return p;
}

// The parts of a draft that are decisions. The rest is bookkeeping about what we asked.
const decisions = ({ date, slot, address, prepaid, rto }) => ({ date, slot, address, prepaid, rto });
const snapshot = (d) => JSON.stringify(decisions(d));
const undecided = (d) => Object.values(decisions(d)).some(Boolean); // something the customer asked for and has not confirmed

async function respond(c, text, reply) {
  if (c.state === 'opted_out') return;
  const p = await understand(c, text);
  const cfg = await brandConfig(c.brand);
  if (p.lang && cfg.languages.includes(p.lang) && c.lang !== p.lang) await save(c, { lang: p.lang });
  const t = speak(c);
  if (p.stop) return optOut(c, reply, p.alsoAsked);
  if (c.owner) return; // a person from the desk is handling this chat

  if (p.wrongPerson) { await toDesk(c, 'Customer says this is a wrong number'); return reply(t('wrong_person')); }
  if (c.tms.status === 'RTO_CONFIRMED' && (p.want || p.date || p.slot || p.address || p.prepaid)) {
    await toDesk(c, 'Customer wants the parcel after the return was confirmed');
    return reply(t('human'));
  }

  // The switch to online payment may still be on its way, or have reached the TMS without us hearing back.
  const switching = p.cash && await drop(c, ['prepaid']);
  if (p.cash && (switching.length || /^PREPAID/.test(c.tms.payment_mode || ''))) {
    await toDesk(c, 'Customer wants to pay cash after switching to online payment');
    return reply(t('human'));
  }

  if (c.draft.waiting && (await changedMind(c, p))) {
    if (c.tms.status === 'RTO_CONFIRMED') { await toDesk(c, 'Customer wants the parcel after the return was confirmed'); return reply(t('human')); }
    if (p.no && !wantsIt(p) && !p.rto) {
      await save(c, { state: 'open', draft: { want: true, ask: 'when', asked: 'ask_day_slot' } });
      return reply(t('what_change'), t('ask_day_slot', { days: openDays() }));
    }
  }

  // "Yes, final price 300?" agrees to the day, not to a lower price.
  if (p.pays && p.pays < c.ndr.cod_amount) p.money = true;
  // "number nahi hai", "no house number, everyone knows us" is an answer about the house, not a no to the delivery.
  const noHouse = hit(NOT, text) && (c.draft.asked === 'ask_house' || Boolean(c.draft.address?.line1 && !/\d/.test(text) && NUMBER_WORD.test(text)));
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
    const again = (p.rto && d.rto) || (p.prepaid && d.prepaid && !d.date && !d.address && !p.question);
    if ((p.yes && !p.no) || again) {
      const noCity = missingCity(c, d);
      if (noCity && !d.askedCity) {
        await save(c, { draft: { ...d, askedCity: true } });
        return reply(t('ask_city'));
      }
      // Asked twice and still only a yes: the pincode is enough for the courier. A person corrects the town.
      await execute(c, d, reply);
      if (noCity && !c.needs_human && c.state !== 'opted_out') await toDesk(c, 'Check the town of the new address: the customer did not say it');
      return;
    }
    if (p.no && !noHouse) {
      const again = d.address && !d.rto ? { address: {}, ask: 'address' } : { want: true, ask: 'when' };
      await save(c, { draft: again, state: 'open' });
      return reply(t('what_change'), again.address ? t('ask_address') : t('ask_day_slot', { days: openDays() }));
    }
  }
  if (d.waiting && !changed && !p.human && !p.money) {
    c.deadline = Math.min(c.deadline, Date.now() + 12000); // the customer is watching: one quick try, the background run does the rest
    const result = await flush(c);
    if (result.status === 'pending') return reply(t('pending'));
    if (result.status === 'refused' || result.applied.length) return announce(c, result, reply, { later: true });
    delete d.waiting; // nothing left to send
    if (c.needs_human === SLOW) await save(c, { needs_human: null });
  }
  const courierNote = p.callFirst || p.leaveWith;
  if (c.state === 'done' && courierNote && !changed) { // the TMS takes a note only together with a booking
    await toDesk(c, 'Already booked. Customer asks the courier to ' + (p.callFirst ? 'call before coming' : 'leave it with a neighbour or guard'));
    return reply(t('human'));
  }

  // ---- plain yes or no to an open question ----
  const settled = c.state === 'done' || Boolean(c.outcome);
  let meant = changed || p.want || p.cash || p.askPay || p.addressOk || p.date || p.slot || courierNote || p.noLandmark || noHouse || c.draft.ask === 'landmark' || notes.length > 0;
  const plain = !meant && c.state !== 'confirming' && !p.abuse && !p.human && !p.question && !p.offtopic && !p.dunno;
  if (plain && p.yes !== p.no && (p.yes || p.no)) {
    if (settled && (p.no || c.state === 'done')) return reply(t('welcome'));
    // "no" alone answers our question. A longer sentence with a no in it may be about anything, so it never starts a return.
    const brief = p.thanks || text.trim().split(/\s+/).length <= (kind === 'refused' ? 4 : 2);
    if (p.yes && kind === 'cod' && !d.ask && cfg.actions.includes('prepaid')) d.prepaid = true;
    else if (p.yes && kind === 'address' && !d.ask) d.address ??= {};
    else if (p.yes || (kind === 'cod' && !d.ask)) d.want = true;
    else if (brief && kind !== 'address' && !d.address) d.rto = 'Customer does not want the order';
    meant = Boolean(p.yes || brief || d.want);
  }

  if (p.human) {
    await save(c, { draft: d });
    await toDesk(c, p.damaged ? 'Customer reports a damaged parcel' : p.paid ? 'Customer says they already paid' : 'Customer asked for a person, or says it already arrived');
    return reply(...notes, t('human'));
  }
  if (p.dunno && !meant) { // asking again right after "take your time" would not be giving them time
    await save(c, { draft: d });
    return reply(...notes, t('take_your_time'));
  }
  if (!meant) {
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
  if (q.key === 'confirm') return reply(...notes, confirmation(c, d));
  if (q.key === 'ask_pin' && notes.askedPin) return reply(...notes); // "not a valid pincode" already asks for another
  // Nobody who refused the parcel should be asked for a day before they said they want it.
  const both = q.key === 'ask_day_slot' && (p.money || (kind === 'refused' && !meant && !d.want && !settled));
  return reply(...notes, both ? t('deliver_or_return') : t(q.key, q.vars));
}

// A new pincode in a region whose city we do not know: ask for the city along with the yes, so it costs no extra turn.
function confirmation(c, d) {
  const t = speak(c);
  return [t('confirm', { lines: lines(c, d) }), missingCity(c, d) && t('ask_city')].filter(Boolean).join('\n');
}
// The TMS keeps its old city when we send none, which would put "Mumbai" next to an Alwar pincode. So the first yes is answered with that question.
const missingCity = (c, d) => Boolean(d.address && !d.rto && !newAddress(c, d.address).city);

// ---------- a change of mind while an update is still waiting for the TMS ----------
const wantsIt = (p) => p.want || p.date || p.slot || p.address || p.addressOk || p.prepaid || p.cash;
// Takes back whatever this message contradicts, so the next retry cannot send it. Returns true if something was taken back.
async function changedMind(c, p) {
  const all = ['reattempt', 'address', 'prepaid', 'rto'], when = p.date || p.slot;
  const off = p.rto ? ['reattempt'] : p.no && !wantsIt(p) ? all
    : [wantsIt(p) && 'rto', p.no && when && 'reattempt', (p.addressOk || (p.no && p.address)) && 'address'].filter(Boolean);
  const gone = off.length ? await drop(c, off) : [];
  if (!gone.length) return false;
  // It may have got through without us hearing back. If the TMS is still down, the next write looks again.
  if (gone.some((w) => w.tries > 0)) {
    const now = await tms.getShipment(c.tms_key, c.awb, { deadline: Math.min(c.deadline, Date.now() + 8000) }).catch(() => null);
    if (now) await save(c, { tms: { ...c.tms, ...shipmentState(now) } });
  }
  if (!(await one(`select 1 from writes where conv=$1 and status='pending' limit 1`, [c.id]))) {
    const { waiting, ...draft } = c.draft;
    await save(c, { draft, ...(c.needs_human === SLOW && { needs_human: null }) });
  }
  return true;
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

  if (p.cash || p.prepaid) delete d.askPay;
  if (p.askPay) d.askPay = true;
  if (p.cash) { delete d.prepaid; d.want = true; }
  if (p.prepaid && cfg.actions.includes('prepaid')) d.prepaid = true;
  else if (p.prepaid) { notes.push(t('no_prepaid')); d.want = true; }

  // "make it evening instead" after a booking keeps the booked day.
  const booked = c.tms.status === 'REATTEMPT_SCHEDULED' ? c.tms.next_attempt : null;
  if (p.slot) { d.slot = p.slot; if (!p.date && !d.date && booked) d.date = booked.date; }
  if (p.date) { d.date = p.date; if (!p.slot && !d.slot && booked) d.slot = booked.slot; }
  // A new day replaces the whole booking in the TMS, so the note for the courier has to go along.
  if ((p.date || p.slot) && booked && c.tms.note) { d.callFirst ||= /Call before/.test(c.tms.note); d.leaveWith ||= /left with/.test(c.tms.note); }
  if (d.date) {
    const problem = slotProblem(d.date, d.slot);
    if (problem) {
      notes.push(t(problem, { day: d.date }));
      delete d.date;
      if (problem === 'slot_passed') delete d.slot;
      d.want = true;
    }
  }

  // Asked a second time for the house, or for the city: a reply that says nothing else is the answer, in their own words.
  const other = wants || p.rto || p.money || p.abuse || p.human || p.question || p.dunno || p.no || moneyInAddress(text);
  const own = clean(text).replace(/(?<!\d)\d{3}\s?\d{3}(?!\d)/g, ' ').replace(/[\s,-]+/g, (m) => (m.includes(',') ? ', ' : m.includes('-') ? m : ' ')).trim();
  const town = own.replace(/^(?:yes|haan|han|ha|ok|ji|हाँ|हां|जी|ஆம்|ஆமா)[\s,.]+/iu, ''); // "yes, Kurukshetra"
  if (d.asked === 'ask_house' && !d.address?.line1 && (p.address ? p.address.unread : !other && !p.yes) && /\s/.test(own) && own.length < 200) p.address = { ...p.address, line1: own };
  else if (d.asked === 'confirm' && d.address && !p.address && !other && d.address.pincode && !cityOf(d.address.pincode) && !d.address.city && /^[\p{L}\p{M}.]{2,}(?: [\p{L}\p{M}.]+){0,2}$/u.test(town) && !p.noLandmark && town.split(' ').some((w) => !isKnownWord(w)))
    d.address = { ...d.address, city: town.replace(/^(?:the )?(?:city|town|sheher|shahar|शहर)(?: ka naam| का नाम)?(?: is| hai| है)?\s+|\s+(?:hai|है|city|sheher)$/giu, '') };

  if (p.address) {
    const { badPin, unread, ...a } = p.address;
    // Asked for the house: "there is no number" keeps what we have, and a street name is added to it.
    if (d.asked === 'ask_house' && d.address?.line1 && a.line1 && !/\d/.test(a.line1)) a.line1 = /नहीं|nahi|nhi|\b(?:no|not|none)\b|illa|இல்ல/iu.test(text) ? d.address.line1 : `${a.line1}, ${d.address.line1}`;
    if (a.line1) delete d.unread; else if (unread) d.unread = true;
    const known = d.address?.line1 || c.tms.address?.line1 || c.ndr.address?.line1;
    // "add 3rd floor" says more about the address we have, it does not replace it.
    if (a.line1 && d.address?.line1 && PART.test(a.line1)) a.line1 = `${d.address.line1}, ${a.line1.replace(/^(?:please |pls )?(?:add|also|and|aur)\s+/i, '')}`;
    else if (a.line1) a.line1 = withStreet(a.line1, known);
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
    // Asked for a landmark: a short reply is the landmark, unless it says there is none or asks us something.
    const asks = p.question || /\?\s*$|^\W*(?:what|which|why|kya|kaisa|matlab|क्या|मतलब|என்ன)(?!\p{L})/iu.test(text);
    const none = p.noLandmark || p.no || p.dunno || hit(NOT, text) || /(?<!\p{L})(?:nothing|none|kuch nahi)(?!\p{L})/iu.test(text);
    const named = clean(text).replace(/^(?:(?:yes|ok|okay|haan|han|ha|ji|there is|there's|it is|it's|its|near|a|an|the|हाँ|हां|जी|ஆம்|ஆமா)(?![\p{L}\p{M}])[\s,.]*)+/iu, '').replace(/\s+(?:hai|है)\s*$/iu, '').trim();
    if (!none && !asks && named && !wants && !p.money && !p.abuse && !p.rto && !p.human && text.length < 80 && !moneyInAddress(text)) d.address.landmark = named;
    if (!asks) d.noLandmark = true;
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

const PART = /^\s*(?:(?:please|pls|add|also|and|aur)\s+)*(?:(?:\d+(?:st|nd|rd|th)?|ground|first|second|third|fourth|top|\p{L})\s+)?(?:floor|wing|tower|block|gate|मंजिल|मंज़िल|மாடி)\s*[\p{L}\d]{0,3}\s*$/iu;
const NUMBER_WORD = /(?<!\p{L})(?:number|num|nambar|no|नंबर|नम्बर|எண்|நம்பர்)(?!\p{L})/iu;
const VILLAGE = /(?<!\p{L})(?:gram|gaon|gao|village|vill|post|ग्राम|गांव|गाँव|पोस्ट|கிராம\p{M}*\p{L}*\p{M}*)(?!\p{L})/iu; // houses there have no number
// What is still missing before we can ask for a yes?
function nextQuestion(c, d, kind) {
  if (d.rto) return { key: 'confirm_rto', ask: 'confirm' };
  if (d.address) {
    const a = d.address;
    if (!a.line1 && !a.landmark && !a.pincode && !d.needPin) return { key: 'ask_address', ask: 'address' };
    if ((d.unread || (a.line1 && !/\d/.test(a.line1) && !VILLAGE.test(a.line1))) && !d.askedHouse) { d.askedHouse = true; return { key: 'ask_house', ask: 'address' }; }
    if (d.needPin || (a.line1 && !a.pincode)) return { key: 'ask_pin', ask: 'address' };
    if (a.line1 && !a.landmark && !d.noLandmark) return { key: 'ask_landmark', ask: 'landmark' };
  }
  if (d.askPay) return { key: 'ask_pay', ask: 'pay' };
  if (d.date && !d.slot) return { key: 'ask_slot', vars: { day: d.date }, ask: 'when' };
  if (d.slot && !d.date) return { key: 'ask_day', vars: { slot: d.slot, days: openDays() }, ask: 'when' };
  if (d.date || d.address || d.prepaid) return { key: 'confirm', ask: 'confirm' };
  if (kind === 'address' && !c.outcome && !d.want) return { key: 'ask_address', ask: 'address' };
  return { key: 'ask_day_slot', vars: { days: openDays() }, ask: 'when' };
}

// ---------- saying what will change, and what has changed ----------
// "Gram Rampur, Post Belhar, 272270": the post office is the town, or else the village itself.
function villageOf(line1 = '') {
  const after = (word) => line1.match(new RegExp(`(?<!\\p{L})(?:${word})[\\s:.-]+(?!office)([\\p{L}\\p{M}]{3,})`, 'iu'))?.[1];
  return after('post|पोस्ट') ?? after('gram|gaon|village|vill|ग्राम|गांव|गाँव|கிராமம்') ?? '';
}
function newAddress(c, a) {
  const old = c.tms.address || c.ndr.address || {};
  // A pincode from another region means the old city is wrong. No city is better than a wrong one.
  const moved = a.pincode && a.pincode.slice(0, 3) !== String(old.pincode ?? '').slice(0, 3);
  return {
    line1: a.line1 || old.line1, landmark: a.landmark ?? old.landmark ?? '',
    city: (a.pincode && cityOf(a.pincode)) || a.city || (moved ? villageOf(a.line1) : old.city), pincode: a.pincode || old.pincode,
  };
}
function lines(c, d, asking = true) {
  const t = speak(c), list = [];
  const show = (a) => [
    a.line1, a.landmark && (/^(behind|opp|in front|near)/i.test(a.landmark) || a.landmark.match(EXACT_SIDE) ? a.landmark : t('near', { x: a.landmark })), a.city, a.pincode,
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
// later: this answers a yes from some time ago, so the draft may already hold a newer wish. That one wins.
export async function announce(c, result, reply, { later = false } = {}) {
  // After a crash the draft can still hold exactly what has just been written. That is not a newer wish.
  const landed = new Set((result.applied ?? []).map((w) => w.action + JSON.stringify(Object.entries(w.payload).filter(([k]) => k !== 'note').sort())));
  const same = landed.size > 0 && writesFor(c, c.draft).every(([action, payload]) => landed.has(action + JSON.stringify(Object.entries(payload).filter(([k]) => k !== 'note').sort())));
  const t = speak(c), newer = later && undecided(c.draft) && !same;
  const askNewer = async (...first) => {
    const { waiting, ...d } = c.draft, q = nextQuestion(c, d, reasonKind(c.reason));
    await save(c, { state: q.key.startsWith('confirm') ? 'confirming' : 'open', draft: { ...d, ask: q.ask, asked: q.key }, ...(c.needs_human === SLOW && { needs_human: null }) });
    return reply(...first, q.key === 'confirm' ? confirmation(c, d) : t(q.key, q.vars));
  };
  // The link goes out once, however the payment change got through.
  const link = c.tms.payment_link && c.tms.payment_mode === 'PREPAID_PENDING' && !(await one('select 1 from messages where conv=$1 and position($2 in body) > 0', [c.id, c.tms.payment_link]))
    && t('link', { link: c.tms.payment_link });
  if (c.state === 'opted_out') return; // the write went through or not; either way we stay silent
  if (result.status === 'pending') {
    await save(c, { state: newer ? c.state : 'open', draft: newer ? c.draft : { waiting: true } });
    await toDesk(c, SLOW);
    return reply(t('pending'));
  }
  if (result.status === 'refused') {
    if (newer) return askNewer(link);
    const { row, code, blocked } = result, key = REFUSALS[code];
    if (!key) { await save(c, { state: 'open', draft: {} }); await toDesk(c, 'The TMS refused the update: ' + code); return reply(t('human')); }
    const d = draftOf([row, ...blocked]);
    if (row.action === 'address') { delete d.address.pincode; Object.assign(d, { needPin: true, ask: 'address' }); }
    else { delete d.date; d.ask = 'when'; }
    await save(c, { state: 'open', draft: d, needs_human: null });
    return reply(link, t(key, { pin: row.payload.pincode, day: row.payload.date }), key !== 'no_service' && t('ask_day_slot', { days: openDays() }));
  }
  const d = draftOf(result.applied);
  if (newer && !d.rto) return askNewer(result.applied.length > 0 && t(d.date ? 'done_day' : 'done', { lines: lines(c, d, false) }), link);
  if (c.needs_human === SLOW) await save(c, { needs_human: null });
  if (d.rto || c.tms.status === 'RTO_CONFIRMED') { await save(c, { state: 'done', draft: {} }); return reply(t('done_rto')); }
  // Address or payment fixed but no day booked: the courier still needs one. The chat stays open until then,
  // so the reminder and the desk hand-over still cover it.
  const needDay = c.tms.status !== 'REATTEMPT_SCHEDULED';
  await save(c, { state: needDay ? 'open' : 'done', draft: needDay ? { ask: 'when' } : {} });
  return reply(t(d.date ? 'done_day' : 'done', { lines: lines(c, d, false) }), link, needDay && t('ask_day_slot', { days: openDays() }));
}

// Background: finish writes that ran out of time, then tell the customer. Returns false if the TMS is still down.
export async function finishWaiting(c) {
  const result = await flush(c);
  if (result.status === 'pending') return false;
  await optOutRefused(c, result);
  if (result.applied.every((w) => w.action === 'opt_out') && result.status === 'done') return true;
  await announce(c, result, (...parts) => send(c, parts.filter(Boolean).join('\n')), { later: true });
  return true;
}
