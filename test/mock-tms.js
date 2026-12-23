// A stand-in for the TMS sandbox with the same rules we measured on the real one, plus faults on demand.
import { createServer } from 'node:http';
import { istDay, isSunday } from '../lib/util.js';

process.env.DB_MEMORY = '1';
let shared;
// Test files run in one process and share this server and one in-memory Postgres.
export const mockTms = () => (shared ??= create());
async function create() {
  const t = { shipments: new Map(), seen: new Map(), applied: [], calls: 0, faults: [], unserviceable: new Set(['560001', '999999']), n: 0 };
  t.add = (reason, language, extra = {}) => {
    const awb = 'DLVT' + ++t.n;
    const ndr = { ndr_id: 'NDR' + t.n, awb, brand: 'Wakefit', reason_code: reason, courier_remark: '', attempt_no: 1, attempted_at: new Date().toISOString(),
      payment_mode: 'COD', cod_amount: 399, customer: { name: 'Kavya Sharma', phone: '9167021521', preferred_language: language },
      address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' }, items: [{ sku: 'S1', name: 'Kurta', qty: 1 }], ...extra };
    t.shipments.set(awb, { ndr, awb, status: 'NDR', next_attempt: null, address: ndr.address, payment_mode: 'COD', payment_link: null, opted_out: false });
    return awb;
  };
  const server = createServer(async (req, res) => {
    t.calls++;
    let body = ''; for await (const c of req) body += c;
    body = body ? JSON.parse(body) : {};
    const send = (code, obj, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', connection: 'close', ...headers }); res.end(JSON.stringify(obj)); };
    const bad = (code, c) => send(code, { error: { code: c, message: c } });
    const url = new URL(req.url, 'http://x'), [, , kind, id, action] = url.pathname.split('/');
    const fault = req.method === 'POST' || !t.writesOnly ? t.faults.shift() : undefined;
    if (fault === '500') return bad(500, 'INTERNAL');
    if (fault === '429') return send(429, { error: { code: 'RATE_LIMITED' } }, { 'retry-after': '1' });
    if (kind === 'ndr') {
      let all = [...t.shipments.values()].map((s) => ({ ...s.ndr, status: s.status === 'NDR' ? 'open' : 'closed' }));
      const awb = url.searchParams.get('awb');
      if (awb) all = all.filter((x) => x.awb === awb); else all = all.filter((x) => x.status === 'open');
      const page = +url.searchParams.get('page') || 1, per = 50;
      return send(200, { data: all.slice((page - 1) * per, page * per), page, next_page: page * per < all.length ? page + 1 : null, total: all.length });
    }
    if (kind === 'pincodes') return send(200, { pincode: id, valid: /^[1-9]\d{5}$/.test(id), serviceable: !t.unserviceable.has(id) });
    const s = t.shipments.get(id);
    if (!s) return bad(404, 'NOT_FOUND');
    const { ndr, ...view } = s;
    if (req.method === 'GET') return send(200, view);
    const idem = req.headers['idempotency-key'];
    // Like the real TMS: a repeated key gets the first answer back, even if the shipment has changed since.
    if (idem && t.seen.has(idem) && !fault) return send(200, t.seen.get(idem));
    if (fault === 'ignored') return send(200, view); // says OK and does nothing
    if (!idem || !t.seen.has(idem)) {
      if (action === 'reattempt') {
        if (body.date < istDay() || body.date > istDay(Date.now(), 3)) return bad(422, 'BAD_DATE');
        if (isSunday(body.date)) return bad(422, 'SUNDAY');
        s.status = 'REATTEMPT_SCHEDULED'; s.next_attempt = { date: body.date, slot: body.slot };
      } else if (action === 'address') {
        if (t.unserviceable.has(body.pincode)) return bad(422, 'NOT_SERVICEABLE');
        s.address = { ...body, city: body.city || s.address.city, landmark: body.landmark || null }; // as measured on the real one
      } else if (action === 'payment-mode') { s.payment_mode = 'PREPAID_PENDING'; s.payment_link = 'https://pay.example/' + id; }
      else if (action === 'rto') s.status = 'RTO_CONFIRMED';
      else if (action === 'opt-out') s.opted_out = true;
      t.applied.push({ awb: id, action, body });
      const { ndr: _n, ...answer } = structuredClone(s);
      if (idem) t.seen.set(idem, answer);
    }
    if (fault === 'lost') return req.socket.resetAndDestroy(); // the write happened, the answer never arrives
    if (fault === 'lost500') return bad(500, 'INTERNAL');
    const { ndr: _, ...after } = s;
    send(200, after);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.url = `http://127.0.0.1:${server.address().port}`;
  process.env.TMS_BASE_URL = t.url;
  server.unref();
  return t;
}
