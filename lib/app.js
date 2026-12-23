import { createHash, timingSafeEqual } from 'node:crypto';
import { receive, start } from './agent.js';
import { brandConfig, saveBrand } from './brands.js';
import { one, query } from './db.js';
import { tick, webhook } from './jobs.js';
import { act, detail, list } from './ops.js';
import { createNdr } from './tms.js';
import { log } from './util.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (given, secret) => Boolean(secret) && timingSafeEqual(digest(given ?? ''), digest(secret));
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function readBody(req) {
  if (req.method !== 'POST') return {};
  if (req.body !== undefined) return req.body || {}; // Vercel has already parsed it
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 20000) fail('Too large', 413); }
  try { return s ? JSON.parse(s) : {}; } catch { fail('Body must be JSON'); }
}
const messageText = (b) => (typeof b.text === 'string' && b.text.trim() ? b.text.slice(0, 1000) : fail('text is required'));
const awbText = (b) => (typeof b.awb === 'string' && b.awb.length < 60 ? b.awb : fail('awb is required'));

async function route(req, url) {
  const [area, a, b, c] = url.pathname.replace(/^\/api\//, '').split('/');
  const is = (method, ...path) => req.method === method && [area, a, b, c].every((p, i) => (path[i] === ':id' ? UUID.test(p ?? '') : p === path[i]));

  if (area === 'eval') {
    if (process.env.EVAL_HOOKS !== '1') fail('Not found', 404);
    const body = await readBody(req);
    if (is('POST', 'eval', 'conversations')) {
      if (typeof body.tms_api_key !== 'string' || !body.tms_api_key) fail('tms_api_key is required');
      const { id, messages } = await start('eval', body.tms_api_key, awbText(body));
      return { conversation_id: id, messages };
    }
    if (req.method === 'POST' && a === 'conversations' && UUID.test(b ?? '') && c === 'messages') return { messages: await receive(b, messageText(body)) ?? fail('Not found', 404) };
  }
  if (is('GET', 'health')) { await one('select 1 as ok'); return { ok: true }; }
  if (is('POST', 'demo')) {
    const body = await readBody(req);
    if ((await one(`select count(*)::int as n from conversations where source='demo' and created_at > now() - interval '1 hour'`)).n >= 60) fail('The demo is busy. Try again in a few minutes.', 429);
    const pick = (v, ok) => (ok.includes(v) ? v : ok[0]);
    const ndr = await createNdr(process.env.TMS_API_KEY, {
      reason_code: pick(body.reason, ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'COD_NOT_READY', 'CUSTOMER_REFUSED', 'FUTURE_DELIVERY_REQUESTED']),
      language: pick(body.language, ['en', 'hinglish', 'hi', 'ta']), customer_name: String(body.name || 'Asha').replace(/[^\p{L}\p{M} ]/gu, '').slice(0, 30) || 'Asha' });
    return { id: (await start('demo', process.env.TMS_API_KEY, ndr.awb)).id };
  }
  if (is('GET', 'chat', ':id')) {
    const conv = await one('select brand, state from conversations where id=$1', [a]) ?? fail('Not found', 404);
    return { brand: conv.brand, stopped: conv.state === 'opted_out', messages: await query(`select case who when 'customer' then 'me' else who end as who, body as text, at from messages where conv=$1 order by id`, [a]) };
  }
  if (is('POST', 'chat', ':id')) return { messages: await receive(a, messageText(await readBody(req))) ?? fail('Not found', 404) };

  const secret = url.searchParams.get('secret') ?? req.headers.authorization?.replace('Bearer ', '');
  if (area === 'tms' && a === 'webhook' && req.method === 'POST') { if (!same(secret, process.env.CRON_SECRET)) fail('Not allowed', 401); return { started: await webhook(await readBody(req)) }; }
  const desk = Boolean(process.env.OPS_PASSWORD) && same(req.headers['x-ops-password'], encodeURIComponent(process.env.OPS_PASSWORD));
  if (area === 'tick') { if (!desk && !same(secret, process.env.CRON_SECRET)) fail('Not allowed', 401); return tick(); }
  if (area === 'ops') {
    if (!desk) fail('Wrong password', 401);
    if (is('GET', 'ops', 'list')) return list(Object.fromEntries(url.searchParams));
    if (is('GET', 'ops', 'brands')) return Promise.all((await query('select distinct brand from conversations order by 1')).map(async ({ brand }) => ({ brand, ...(await brandConfig(brand)) })));
    if (req.method === 'POST' && a === 'brands' && b) return saveBrand(decodeURIComponent(b), await readBody(req));
    if (is('GET', 'ops', 'conv', ':id')) return detail(b);
    if (req.method === 'POST' && a === 'conv' && UUID.test(b ?? '') && c) return await act(b, c, await readBody(req)) ?? fail('Not found', 404);
  }
  fail('Not found', 404);
}

export default async function handler(req, res) {
  let status = 200, body;
  try { body = await route(req, new URL(req.url, 'http://x')); } catch (e) {
    // TMS problems are ours to report as a gateway error, except a bad key or an unknown AWB.
    status = e.temporary ? 503 : [400, 401, 403, 404, 409, 413, 422, 429].includes(e.status) ? e.status : 500;
    body = { error: status === 500 ? 'Something went wrong' : e.temporary ? 'The TMS is not answering, try again' : e.message };
    if (status >= 500) log('request_failed', { path: req.url.split('?')[0], error: e.message });
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
