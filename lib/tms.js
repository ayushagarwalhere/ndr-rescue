import { one, query } from './db.js';
import { hash, log, sleep } from './util.js';

const BASE = () => (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, '');
// The TMS allows 30 calls a minute per key. 8 at once, then one every 2.7s, never passes 30 in any minute.
const BURST = 8, GAP = 2.7;

export class TmsError extends Error {
  constructor(code, message, status, temporary) { super(message); Object.assign(this, { code, status, temporary }); }
}

// The budget lives in Postgres because several server instances share one key.
// spare: background work only takes a turn while half the burst is free, so a customer never queues behind it.
// crowd: many chats starting at once may queue 15 seconds ahead and no further, so a "yes" still gets a turn in time.
async function takeTurn(tenant, deadline, { spare, crowd }) {
  // A caller who could not wait long enough gets no row back, and takes nothing from the budget.
  const patience = spare ? (BURST * GAP) / 2 : BURST * GAP + Math.min(crowd ? 15 : Infinity, Math.max(0, deadline - Date.now()) / 1000);
  const turn = await one(
    `insert into rate values ($1, now() + $2 * interval '1 second')
     on conflict (key) do update set tat = greatest(rate.tat, now()) + $2 * interval '1 second'
       where greatest(rate.tat, now()) + $2 * interval '1 second' <= now() + $3 * interval '1 second'
     returning extract(epoch from tat - now())::float as ahead`, [tenant, GAP, patience]);
  if (!turn && Date.now() + 1000 < deadline) { // full now, but the queue moves
    await sleep(1000);
    return takeTurn(tenant, deadline, { spare, crowd });
  }
  if (!turn) throw new TmsError('BUSY', 'TMS rate budget is used up', 429, true);
  const wait = (turn.ahead - BURST * GAP) * 1000;
  if (wait > 0) await sleep(wait);
}
const backOff = (tenant, seconds) =>
  query(`update rate set tat = greatest(tat, now() + $2 * interval '1 second') where key=$1`, [tenant, seconds + BURST * GAP]);

// Retries 5xx, 429, timeouts and dropped connections. Safe for writes because the same
// idempotency key goes out on every try: if the first try worked and only the reply was lost,
// the TMS recognises the key and does nothing the second time.
export async function call(key, method, path, { body, idem, budgetMs = 30000, deadline = Date.now() + budgetMs, tries = 6, info = {}, spare = false, crowd = false } = {}) {
  const tenant = hash(key);
  let last;
  for (let n = 1; n <= tries; n++) {
    await takeTurn(tenant, deadline, { spare, crowd });
    info.calls = (info.calls || 0) + 1;
    let res, data;
    try {
      res = await fetch(BASE() + path, {
        method, signal: AbortSignal.timeout(Math.max(1000, Math.min(8000, deadline - Date.now()))),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(idem && { 'idempotency-key': idem }) },
        body: body && JSON.stringify(body),
      });
      data = await res.json();
      if (res.ok) return data;
    } catch (e) {
      last = new TmsError('NO_RESPONSE', 'No answer from the TMS: ' + e.name, 0, true); // e.message can quote the key
    }
    if (res && !res.ok) {
      last = new TmsError(data?.error?.code || 'HTTP_' + res.status, data?.error?.message || 'TMS error', res.status, res.status >= 500 || res.status === 429);
      if (!last.temporary) throw last;
    }
    log('tms_retry', { method, route: path.split(/[/?]/)[2] + (method === 'POST' ? '/' + path.split('/').pop() : ''), n, code: last.code }); // never the AWB or pincode
    let pause = 300 * 2 ** (n - 1) * (0.5 + Math.random());
    if (res?.status === 429) {
      const seconds = Number(res.headers.get('retry-after')) || 5;
      await backOff(tenant, seconds);
      pause = seconds * 1000;
      n--; // waiting our turn is not a failed try; the deadline still bounds it
    }
    if (n === tries || Date.now() + pause > deadline) break;
    await sleep(pause);
  }
  throw last;
}

const id = encodeURIComponent;
export const listNdrs = (key, page, opts) => call(key, 'GET', `/v1/ndr?status=open&page=${page}&per_page=50`, opts);
export const findNdr = async (key, awb, opts) => (await call(key, 'GET', `/v1/ndr?awb=${id(awb)}`, opts)).data.at(-1);
export const getShipment = (key, awb, opts) => call(key, 'GET', `/v1/shipments/${id(awb)}`, opts);
export const createNdr = (key, body) => call(key, 'POST', '/v1/sandbox/ndr', { body, tries: 3 }); // no key here: at worst the sandbox gets one more practice NDR

const pins = new Map();
export async function checkPin(key, pin, opts) {
  if (!pins.has(pin)) pins.set(pin, await call(key, 'GET', `/v1/pincodes/${id(pin)}`, opts));
  return pins.get(pin);
}

const PATHS = { reattempt: 'reattempt', address: 'address', prepaid: 'payment-mode', rto: 'rto', opt_out: 'opt-out' };
export async function write(key, awb, action, payload, idem, opts) {
  const info = {};
  const data = await call(key, 'POST', `/v1/shipments/${id(awb)}/${PATHS[action]}`, { ...opts, body: payload, idem, info });
  return { data, retried: info.calls > 1 };
}

// Does the shipment already look the way this write would leave it?
export function matches(tms, action, p) {
  if (!tms) return false;
  if (action === 'reattempt') return tms.status === 'REATTEMPT_SCHEDULED' && tms.next_attempt?.date === p.date && tms.next_attempt?.slot === p.slot;
  // The TMS keeps its old city when we send none, so then the city says nothing about our write.
  if (action === 'address') return ['line1', 'landmark', ...(p.city ? ['city'] : []), 'pincode'].every((k) => (tms.address?.[k] || '') === (p[k] || ''));
  if (action === 'prepaid') return /^PREPAID/.test(tms.payment_mode || '');
  if (action === 'rto') return tms.status === 'RTO_CONFIRMED';
  return tms.opted_out === true;
}
