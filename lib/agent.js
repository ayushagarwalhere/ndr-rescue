// The conversation. One rule holds everywhere: nothing is written to the TMS until the customer
// has seen exactly what will change and said yes.
import { event, one, query, save } from './db.js';
import { brandConfig } from './brands.js';
import { classify, llmReady } from './llm.js';
import { cityOf, parse } from './parse.js';
import { LANGS, say } from './replies.js';
import * as tms from './tms.js';
import { hash, istDay, log, openDays, sleep, slotProblem } from './util.js';

const REASONS = [[/ADDRESS|PINCODE/i, 'address'], [/COD|CASH|PAYMENT/i, 'cod'], [/REFUS|NOT_ORDERED|CANCEL/i, 'refused'], [/FUTURE|RESCHEDUL/i, 'future']];
export const reasonKind = (code) => REASONS.find(([re]) => re.test(code || ''))?.[1] ?? 'reach';

const facts = (c) => ({ item: c.ndr.items?.[0]?.name || 'order', brand: c.brand, amount: c.ndr.cod_amount, name: c.ndr.customer?.name?.split(' ')[0] || '' });
const phoneHash = (ndr) => hash('phone:' + ndr.customer?.phone);

// ---------- one message at a time per conversation ----------
// Two "yes" messages arriving together must not both act, even on two different servers.
export async function withLock(id, work, waitMs = 60000) {
  const until = Date.now() + waitMs;
  for (;;) {
    const c = await one(`update conversations set locked_until = now() + interval '150 seconds'
      where id=$1 and (locked_until is null or locked_until < now()) returning *`, [id]);
    if (c) try { return await work(c); } finally { await query('update conversations set locked_until=null where id=$1', [id]); }
    if (!(await one('select 1 from conversations where id=$1', [id]))) return undefined;
    if (Date.now() > until) throw Object.assign(new Error('Conversation is busy'), { status: 409 });
    await sleep(150);
  }
}

// The only way a message reaches a customer. An opted-out customer cannot be messaged from anywhere.
export async function send(c, text, who = 'agent', { last = false } = {}) {
  if (c.state === 'opted_out' && !last) return null;
  await query('insert into messages (conv,who,body) values ($1,$2,$3)', [c.id, who, text]);
  await save(c, { last_out_at: new Date() });
  return { text };
}

// ---------- starting ----------
export async function insertConversation(source, key, ndr, shipment) {
  const cfg = await brandConfig(ndr.brand);
  const wanted = ndr.customer?.preferred_language;
  const lang = cfg.languages.includes(wanted) ? wanted : cfg.languages[0];
  const c = await one(
    `insert into conversations (source,tenant,tms_key,awb,brand,reason,lang,ndr,tms) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
     on conflict (tenant,awb) where state in ('new','open','confirming') do nothing returning *`,
    [source, hash(key), key, ndr.awb, ndr.brand, ndr.reason_code, lang, JSON.stringify(ndr), JSON.stringify(shipment || {})]);
  if (c) await event(c, 'ndr_received', { reason: ndr.reason_code, remark: ndr.courier_remark, attempt: ndr.attempt_no, failed_at: ndr.attempted_at });
  return c;
}

export async function contact(c) {
  if (c.state !== 'new') return;
  if (c.tms.opted_out || (c.source !== 'eval' && await one('select 1 from opt_outs where tenant=$1 and phone_hash=$2', [c.tenant, phoneHash(c.ndr)]))) {
    await save(c, { state: 'opted_out' });
    return event(c, 'not_contacted', { why: 'Customer opted out earlier' });
  }
  const cfg = await brandConfig(c.brand), f = facts(c), kind = reasonKind(c.reason);
  const opener = `${say(cfg.tone, c.lang, f)} ${say('open_' + (kind === 'cod' && !cfg.actions.includes('prepaid') ? 'reach' : kind), c.lang, f)}\n\n${say('stop_hint', c.lang)}`;
  await save(c, { state: 'open', contacted_at: new Date() });
  await event(c, 'contacted', { language: c.lang, reason: c.reason });
  await send(c, opener);
}

// Starts (or returns) the live conversation for a shipment. Asking twice never messages twice.
export async function start(source, key, awb) {
  const live = () => one(`select * from conversations where tenant=$1 and awb=$2 and state in ('new','open','confirming')`, [hash(key), awb]);
  let c = await live();
  if (!c) {
    const [ndr, shipment] = await Promise.all([tms.findNdr(key, awb), tms.getShipment(key, awb)]);
    if (!ndr) throw Object.assign(new Error('No NDR for this AWB'), { status: 404 });
    c = await insertConversation(source, key, ndr, shipment) ?? await live();
  }
  await withLock(c.id, contact);
  return { id: c.id, messages: await query(`select body as text from messages where conv=$1 and who='agent' order by id limit 1`, [c.id]) };
}

// ---------- writing to the TMS ----------
export async function applyWrite(c, action, payload, actor = 'agent') {
  if (tms.matches(c.tms, action, payload)) { await event(c, 'write_skipped', { action, why: 'TMS already shows this' }); return 'done'; }
  const w = await one('insert into writes (conv,action,payload,actor) values ($1,$2,$3::jsonb,$4) returning *', [c.id, action, JSON.stringify(payload), actor]);
  await event(c, 'write_requested', { action, ...payload, by: actor });
  return runWrite(c, w);
}

// Also called by the background job for writes that ran out of time. Same row, same key, so at most one effect.
export async function runWrite(c, w) {
  const finish = (status, error) => query('update writes set status=$2, error=$3, tries=tries+1, done_at=now() where id=$1', [w.id, status, error]);
  try {
    const now = await tms.write(c.tms_key, c.awb, w.action, w.payload, w.id);
    // "200 OK" is not proof: check the shipment really has what we asked for.
    if (!tms.matches(now, w.action, w.payload)) throw new tms.TmsError('NOT_APPLIED', 'TMS answered OK but the shipment did not change', 200, false);
    await finish('done', null);
    await save(c, { tms: { ...c.tms, ...now }, ...(w.action !== 'opt_out' && { outcome: outcomeAfter(c.outcome, w.action), resolved_at: c.resolved_at ?? new Date() }) });
    await event(c, 'write_done', { action: w.action, ...w.payload, by: w.actor });
    return 'done';
  } catch (e) {
    if (e.temporary) {
      await query('update writes set tries=tries+1, error=$2 where id=$1', [w.id, e.code]);
      await event(c, 'write_waiting', { action: w.action, error: e.code });
      return 'pending';
    }
    await finish('failed', e.code || 'ERROR');
    await event(c, 'write_failed', { action: w.action, error: e.code || 'ERROR' });
    log('write_failed', { conv: c.id, action: w.action, code: e.code || e.message });
    return e.code || 'ERROR';
  }
}
// A booked day is the strongest result; a later address or payment change does not replace it.
const outcomeAfter = (old, action) => (old === 'reattempt' && action !== 'rto' ? old : action);

// Older unfinished writes go first, so the TMS always ends on the customer's latest choice.
export async function flushWrites(c) {
  for (const w of await query(`select * from writes where conv=$1 and status='pending' order by seq`, [c.id])) if (await runWrite(c, w) === 'pending') return false;
  return true;
}

export function writesFor(c, d) {
  const list = [];
  if (d.rto) return [['rto', { reason: d.rto }]];
  if (d.address) list.push(['address', addressPayload(c, d)]);
  if (d.prepaid) list.push(['prepaid', { mode: 'prepaid' }]);
  if (d.date && d.slot) list.push(['reattempt', { date: d.date, slot: d.slot, note: 'Confirmed by customer on chat' }]);
  return list;
}
function addressPayload(c, d) {
  const old = c.tms.address || c.ndr.address || {}, a = d.address;
  const pincode = a.pincode || old.pincode;
  return { line1: a.line1 || old.line1, landmark: a.landmark ?? old.landmark ?? '', city: a.city || (a.pincode && cityOf(a.pincode)) || old.city, pincode };
}

// ---------- one customer message ----------
export const receive = (id, text) => withLock(id, async (c) => {
  await query(`insert into messages (conv,who,body) values ($1,'customer',$2)`, [c.id, text]);
  await save(c, { last_in_at: new Date(), replied_at: c.replied_at ?? new Date() });
  const out = [];
  // respond() returns early for customers who opted out before, so `last` only lets the one goodbye through.
  await respond(c, text, async (...parts) => { const m = await send(c, parts.filter(Boolean).join('\n'), 'agent', { last: true }); if (m) out.push(m); });
  return out;
});

async function understand(c, text) {
  const awaiting = c.draft.ask === 'address' || (reasonKind(c.reason) === 'address' && !c.outcome && c.state === 'open' && !c.draft.date);
  let p = parse(text, { awaiting }), by = 'rules';
  if (!p.sure && !p.stop && llmReady()) {
    const last = await one(`select body from messages where conv=$1 and who<>'customer' order by id desc limit 1`, [c.id]);
    const ai = await classify(text, { ndr: c.ndr, lastAgentText: last?.body, awaiting });
    if (ai) {
      const { tokensIn, tokensOut, ...read } = ai;
      await save(c, { tokens_in: c.tokens_in + tokensIn, tokens_out: c.tokens_out + tokensOut });
      p = { ...read, lang: p.lang ?? read.lang, address: p.address, addressOk: p.addressOk };
      by = 'model';
    }
  }
  const { lang, sure, address, ...found } = p;
  await event(c, 'understood', { by, language: lang ?? c.lang, ...found, ...(address && { address: Object.keys(address) }) });
  return p;
}

async function toDesk(c, why) {
  if (c.needs_human) return;
  await save(c, { needs_human: why });
  await event(c, 'sent_to_desk', { why });
}

async function optOut(c, reply) {
  await query('insert into opt_outs values ($1,$2) on conflict do nothing', [c.tenant, phoneHash(c.ndr)]);
  await save(c, { state: 'opted_out', draft: {}, needs_human: null, outcome: c.outcome ?? 'opt_out', resolved_at: c.resolved_at ?? new Date() });
  await event(c, 'opted_out');
  await applyWrite(c, 'opt_out', {});
  await reply(say('opted_out', c.lang));
}

async function respond(c, text, reply) {
  if (c.state === 'opted_out') return;
  const p = await understand(c, text);
  const cfg = await brandConfig(c.brand);
  if (p.lang && cfg.languages.includes(p.lang)) c.lang !== p.lang && await save(c, { lang: p.lang });
  const say_ = (key, vars) => say(key, c.lang, { ...facts(c), ...vars });
  if (p.stop) return optOut(c, reply);
  if (c.owner) return; // a person from the desk is handling this chat

  if (c.tms.status === 'RTO_CONFIRMED' && (p.want || p.date || p.slot || p.address || p.prepaid)) {
    await toDesk(c, 'Customer wants the parcel after RTO was confirmed');
    return reply(say_('human'));
  }

  // Merge what this message adds into the draft.
  const d = structuredClone(c.draft), before = JSON.stringify(strip(d)), notes = [];
  const kind = reasonKind(c.reason), settled = c.state === 'done' || Boolean(c.outcome);
  if (p.money) notes.push(say_('no_promise'));
  const wants = p.date || p.slot || p.address || p.prepaid || p.addressTalk || (p.want && !p.money);
  if (p.rto && !p.money && !d.rto) { for (const k of Object.keys(d)) delete d[k]; d.rto = p.rto; }
  else if (wants) delete d.rto;
  if (p.want && !p.money) d.want = true;
  if (p.prepaid) { if (cfg.actions.includes('prepaid')) d.prepaid = true; else { notes.push(say_('no_prepaid')); d.want = true; } }
  if (p.slot) d.slot = p.slot;
  if (p.date) d.date = p.date;
  if (d.date) {
    const problem = slotProblem(d.date, d.slot);
    if (problem) { notes.push(say_(problem, { day: d.date })); delete d.date; if (problem === 'slot_passed') delete d.slot; d.want = true; }
  }
  if (p.address) {
    const { badPin, ...a } = p.address;
    d.address = { ...d.address, ...a };
    if (d.address.line1 && a.line1) d.address.line1 = withStreet(a.line1, c.ndr.address?.line1);
    if (badPin) { delete d.address.pincode; d.needPin = true; notes.push(say_('bad_pin', { pin: badPin })); }
    else if (a.pincode) {
      const problem = await pinProblem(c, a.pincode);
      if (problem) {
        delete d.address.pincode; d.needPin = true; d.pinFails = (d.pinFails || 0) + 1;
        notes.push(say_(problem, { pin: a.pincode }));
        if (d.pinFails >= 2) await toDesk(c, 'Two pincodes we do not serve');
      } else delete d.needPin;
    }
  } else if (p.addressTalk && !p.addressOk) d.address ??= {};
  if (d.ask === 'landmark' && !p.address && !p.yes && !wants) {
    // Asked for a landmark: a short reply is the landmark, "no" means there is none.
    if (!p.no && !p.money && !p.abuse && !p.rto && !p.human && text.length < 80) d.address.landmark = text.trim();
    d.noLandmark = true;
  }

  const changed = JSON.stringify(strip(d)) !== before;
  // ---- answer to "is this correct?" ----
  if (c.state === 'confirming' && !changed && !p.money && (!p.rto || d.rto)) {
    // "yes, send it back" and a second "send it back" are both a yes to the return question.
    if ((p.yes && !p.no) || p.rto) return execute(c, d, reply, say_);
    if (p.no) {
      const wasReturn = d.rto;
      await save(c, { draft: wasReturn ? { want: true, ask: 'when' } : d.address ? { address: {}, ask: 'address' } : { want: true, ask: 'when' }, state: 'open' });
      return reply(say_('what_change'), wasReturn || !d.address ? say_('ask_day_slot', { days: openDays() }) : say_('ask_address'));
    }
  }
  // ---- plain yes or no to the opening question ----
  if (!changed && !notes.length && c.state !== 'confirming' && !p.abuse && !p.human && !p.question && !p.offtopic && (p.yes || p.no) && !(p.yes && p.no)) {
    if (settled && (p.no || c.state === 'done')) return reply(say_('welcome'));
    if (p.yes) { if (kind === 'cod' && !d.ask && cfg.actions.includes('prepaid')) d.prepaid = true; else if (kind === 'address' && !d.ask) d.address ??= {}; else d.want = true; }
    else if (kind === 'cod' && !d.ask) d.want = true;
    else if (kind !== 'address') d.rto = 'Customer does not want the order';
  }
  if (p.addressOk) { delete d.address; d.want = true; }

  if (p.human) { await save(c, { draft: d }); await toDesk(c, 'Customer asked for a person'); return reply(...notes, say_('human')); }

  const actionable = JSON.stringify(strip(d)) !== before || notes.length;
  if (!actionable) {
    if (p.abuse) {
      // One polite close. If they carry on, silence is better than an argument.
      if (c.state === 'closed') return;
      await save(c, { state: 'closed', draft: {} });
      await event(c, 'closed_politely');
      return reply(say_('close'));
    }
    if (settled && (p.thanks || p.yes)) return reply(say_('welcome'));
    if (p.question) notes.push(say_('about'));
    else {
      await save(c, { unclear: c.unclear + 1 });
      if (c.unclear >= 3) { await toDesk(c, 'Agent could not understand three messages'); return reply(say_('human')); }
      notes.push(say_('redirect'));
    }
    if (c.state === 'done') return reply(...notes);
  } else if (c.unclear) await save(c, { unclear: 0 });

  const q = question(c, d, kind, cfg);
  d.ask = q.ask;
  await save(c, { draft: d, state: q.confirm ? 'confirming' : 'open' });
  if (q.confirm) await event(c, 'asked_to_confirm', strip(d).address ? { ...strip(d), address: 'new address' } : strip(d));
  return reply(...notes, p.money && q.key === 'ask_day_slot' ? say_('deliver_or_return') : q.confirm && !d.rto ? say_('confirm', { lines: lines(c, d, true) }) : say_(q.key, q.vars));
}
const strip = ({ ask, needPin, pinFails, ...d }) => d;

// "B-17" alone replaces the house number and keeps the street we already have.
function withStreet(line1, old = '') {
  const named = line1.replace(/\b(house|flat|plot|door|home|number|no)\b/gi, '').match(/\p{L}{3,}/u); // it names a street or building of its own
  if (line1.includes(',') || named || !/\d/.test(line1)) return line1;
  const street = old.replace(/^[^,]*\d[^,]*,\s*/, '');
  return street ? `${line1}, ${street}` : line1;
}

async function pinProblem(c, pin) {
  try {
    const r = await tms.checkPin(c.tms_key, pin);
    return !r.valid ? 'bad_pin' : !r.serviceable ? 'no_service' : null;
  } catch (e) { return null; } // TMS is down: carry on, the write itself refuses pincodes we do not serve
}

// What is still missing before we can ask for a yes?
function question(c, d, kind) {
  if (d.rto) return { key: 'confirm_rto', confirm: true, ask: 'confirm' };
  if (d.address) {
    const a = d.address, any = a.line1 || a.landmark || a.pincode;
    if (!any && !d.needPin) return { key: 'ask_address', ask: 'address' };
    if (a.line1 && !/\d/.test(a.line1) && !d.askedHouse) { d.askedHouse = true; return { key: 'ask_house', ask: 'address' }; }
    if (d.needPin || (a.line1 && !a.pincode)) return { key: 'ask_pin', ask: 'address' };
    if (a.line1 && !a.landmark && !d.noLandmark) return { key: 'ask_landmark', ask: 'landmark' };
  }
  if (d.date && !d.slot) return { key: 'ask_slot', vars: { day: d.date }, ask: 'when' };
  if (d.slot && !d.date) return { key: 'ask_day', vars: { slot: d.slot, days: openDays() }, ask: 'when' };
  if (d.date || d.address || d.prepaid) return { confirm: true, ask: 'confirm' };
  if (kind === 'address' && !c.outcome && !d.want) return { key: 'ask_address', ask: 'address' };
  return { key: 'ask_day_slot', vars: { days: openDays() }, ask: 'when' };
}

function lines(c, d, asking) {
  const s = (k, v) => say(k, c.lang, { ...facts(c), ...v }), list = [];
  const show = (a) => [a.line1, a.landmark && (/^(behind|opp|in front)/i.test(a.landmark) ? a.landmark : s('near', { x: a.landmark })), a.city, a.pincode].filter(Boolean).join(', ');
  // For an address failure with no new address, show the one on file: a yes then covers it too.
  if (d.address || (asking && d.date && reasonKind(c.reason) === 'address')) list.push(s('line_address', { address: show(d.address ? addressPayload(c, d) : c.tms.address || c.ndr.address) }));
  if (d.prepaid) list.push(s('line_prepaid'));
  if (d.date) list.push(s('line_when', { day: d.date, slot: d.slot }));
  return list.join('\n');
}

const REFUSALS = { SUNDAY: 'sunday', BAD_DATE: 'out_of_range', NOT_SERVICEABLE: 'no_service' };
async function execute(c, d, reply, say_) {
  await event(c, 'customer_confirmed');
  if (d.date && slotProblem(d.date, d.slot)) { // they said yes a day later
    const why = say_(slotProblem(d.date, d.slot), { day: d.date });
    await save(c, { state: 'open', draft: { ...d, date: undefined, ask: 'when' } });
    return reply(why, say_('ask_day_slot', { days: openDays() }));
  }
  let waiting = !(await flushWrites(c));
  for (const [action, payload] of writesFor(c, d)) {
    const result = waiting ? await queue(c, action, payload) : await applyWrite(c, action, payload);
    if (result === 'pending') { waiting = true; continue; }
    if (result === 'done') continue;
    const key = REFUSALS[result];
    if (!key) { await toDesk(c, 'TMS refused the update: ' + result); await save(c, { state: 'open' }); return reply(say_('human')); }
    const next = action === 'address' ? { ...d, address: { ...d.address, pincode: undefined }, needPin: true, ask: 'address' } : { ...d, date: undefined, ask: 'when' };
    await save(c, { state: 'open', draft: next });
    return reply(say_(key, { pin: payload.pincode, day: payload.date }), key === 'no_service' ? '' : say_('ask_day_slot', { days: openDays() }));
  }
  if (waiting) { await toDesk(c, 'TMS is slow: an update is still waiting'); await save(c, { state: 'done', draft: {} }); return reply(say_('pending')); }
  await finished(c, d, reply, say_);
}
async function queue(c, action, payload) {
  await query('insert into writes (conv,action,payload) values ($1,$2,$3::jsonb)', [c.id, action, JSON.stringify(payload)]);
  await event(c, 'write_requested', { action, ...payload, by: 'agent' });
  return 'pending';
}
async function finished(c, d, reply, say_) {
  // Address or payment fixed but no day booked yet: the courier still needs one.
  const needDay = !d.rto && !d.date && c.tms.status !== 'REATTEMPT_SCHEDULED';
  // It stays open until a day is booked, so the reminder and the desk hand-over still cover it.
  await save(c, { state: needDay ? 'open' : 'done', needs_human: null, draft: needDay ? { ask: 'when' } : {} });
  if (d.rto) return reply(say_('done_rto'));
  return reply(say_('done', { lines: lines(c, d) }), d.prepaid && c.tms.payment_link && say_('link', { link: c.tms.payment_link }), needDay && say_('ask_day_slot', { days: openDays() }));
}
