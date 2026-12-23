import { one, query } from './db.js';
import { hash, log, sleep } from './util.js';

const BASE = () => (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, '');
// The TMS allows 30 calls a minute per key. 8 at once, then one every 2.7s, never passes 30 in any minute.
const BURST = 8, GAP = 2.7;

export class TmsError extends Error {
  constructor(code, message, status, temporary) { super(message); Object.assign(this, { code, status, temporary }); }
}

// The budget lives in Postgres because several server instances share one key.
async function takeTurn(tenant, deadline) {
  const { ahead } = await one(
    `insert into rate values ($1, now() + $2 * interval '1 second')
     on conflict (key) do update set tat = greatest(rate.tat, now()) + $2 * interval '1 second'
     returning extract(epoch from tat - now())::float as ahead`, [tenant, GAP]);
  const wait = (ahead - BURST * GAP) * 1000;
  if (Date.now() + wait > deadline) throw new TmsError('BUSY', 'TMS rate budget is used up', 429, true);
  if (wait > 0) await sleep(wait);
}
const backOff = (tenant, seconds) =>
  query(`update rate set tat = greatest(tat, now() + $2 * interval '1 second') where key=$1`, [tenant, seconds + BURST * GAP]);

// Retries 5xx, 429, timeouts and dropped connections. Safe for writes because the same
// idempotency key goes out on every try: if the first try worked and only the reply was lost,
// the TMS recognises the key and does nothing the second time.
export async function call(key, method, path, { body, idem, budgetMs = 60000, tries = 6 } = {}) {
  const tenant = hash(key), deadline = Date.now() + budgetMs;
  let last;
  for (let n = 1; n <= tries; n++) {
    await takeTurn(tenant, deadline);
    let res, data;
    try {
      res = await fetch(BASE() + path, {
        method, signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(idem && { 'idempotency-key': idem }) },
        body: body && JSON.stringify(body),
      });
      data = await res.json();
      if (res.ok) return data;
    } catch (e) {
      last = new TmsError('NO_RESPONSE', e.message, 0, true);
    }
    if (res && !res.ok) {
      last = new TmsError(data?.error?.code || 'HTTP_' + res.status, data?.error?.message || 'TMS error', res.status, res.status >= 500 || res.status === 429);
      if (!last.temporary) throw last;
    }
    log('tms_retry', { method, action: path.split('/').pop().split('?')[0], n, code: last.code });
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
export const findNdr = async (key, awb) => (await call(key, 'GET', `/v1/ndr?awb=${id(awb)}`)).data[0];
export const getShipment = (key, awb) => call(key, 'GET', `/v1/shipments/${id(awb)}`);
export const createNdr = (key, body) => call(key, 'POST', '/v1/sandbox/ndr', { body, tries: 1 });

const pins = new Map();
export async function checkPin(key, pin) {
  if (!pins.has(pin)) pins.set(pin, await call(key, 'GET', `/v1/pincodes/${id(pin)}`));
  return pins.get(pin);
}

const PATHS = { reattempt: 'reattempt', address: 'address', prepaid: 'payment-mode', rto: 'rto', opt_out: 'opt-out' };
export const write = (key, awb, action, payload, idem) =>
  call(key, 'POST', `/v1/shipments/${id(awb)}/${PATHS[action]}`, { body: payload, idem });

// Does the shipment already look the way this write would leave it?
export function matches(tms, action, p) {
  if (!tms) return false;
  if (action === 'reattempt') return tms.status === 'REATTEMPT_SCHEDULED' && tms.next_attempt?.date === p.date && tms.next_attempt?.slot === p.slot;
  if (action === 'address') return ['line1', 'landmark', 'city', 'pincode'].every((k) => (tms.address?.[k] || '') === (p[k] || ''));
  if (action === 'prepaid') return /^PREPAID/.test(tms.payment_mode || '');
  if (action === 'rto') return tms.status === 'RTO_CONFIRMED';
  return tms.opted_out === true;
}
