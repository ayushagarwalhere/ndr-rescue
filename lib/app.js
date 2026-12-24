// Every HTTP request comes through here: test hooks, demo, customer chat, console, cron and webhook.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { receive, start } from './agent.js';
import { brandConfig, saveBrand } from './brands.js';
import { allow, one, query } from './db.js';
import { tick, webhook } from './jobs.js';
import { act, detail, list } from './ops.js';
import { llmReady } from './llm.js';
import { parse } from './parse.js';
import { createNdr } from './tms.js';
import { hash, log } from './util.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (given, secret) => Boolean(secret) && timingSafeEqual(digest(given ?? ''), digest(secret));
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function readBody(req) {
  let body;
  try {
    body = req.body; // Vercel has already parsed it, and throws here if it is not JSON
    if (body === undefined) {
      let s = '';
      for await (const chunk of req) { s += chunk; if (s.length > 20000) fail('Too large', 413); }
      body = s ? JSON.parse(s) : {};
    }
  } catch (e) { fail(e.status === 413 ? e.message : 'Body must be JSON', e.status === 413 ? 413 : 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Body must be a JSON object');
  return JSON.parse(JSON.stringify(body), (_, v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v)); // Postgres cannot store a NUL
}
const messageText = (b) => (typeof b.text === 'string' && b.text.trim() ? b.text.slice(0, 1000) : fail('text is required'));
const awbText = (b) => (typeof b.awb === 'string' && b.awb && b.awb.length < 60 ? b.awb : fail('awb is required'));
const visitor = (req) => hash(req.headers['x-real-ip'] || req.socket?.remoteAddress || '');

// ---------- the graders' test hooks ----------
async function evalHooks(req, [, a, id, last]) {
  if (process.env.EVAL_HOOKS !== '1' || req.method !== 'POST' || a !== 'conversations') fail('Not found', 404);
  const body = await readBody(req);
  if (id === undefined) {
    if (typeof body.tms_api_key !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(body.tms_api_key)) fail('tms_api_key is required');
    if (!(await allow('eval:' + visitor(req), 2000, 3600))) fail('Too many test chats. Try again later.', 429); // far above any test run
    const { id: conversation_id, messages } = await start('eval', body.tms_api_key, awbText(body));
    return { conversation_id, messages };
  }
  // Only test chats can be reached from here, never a real customer's.
  if (!UUID.test(id) || last !== 'messages' || !(await one(`select 1 from conversations where id=$1 and source='eval'`, [id]))) fail('Not found', 404);
  if (!(await allow('chat:' + id, 120, 60))) fail('Too many messages. Wait a minute.', 429);
  return { messages: (await receive(id, messageText(body))) ?? fail('Not found', 404) };
}

// ---------- public pages ----------
const REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'COD_NOT_READY', 'CUSTOMER_REFUSED', 'FUTURE_DELIVERY_REQUESTED'];
async function demo(req) {
  if (req.method !== 'POST') fail('Not found', 404);
  const body = await readBody(req), pick = (v, ok) => (ok.includes(v) ? v : ok[0]);
  if (!(await allow('demo:' + visitor(req), 10, 3600)) || !(await allow('demo', 200, 3600))) fail('Too many demo chats. Try again later.', 429);
  const ndr = await createNdr(process.env.TMS_API_KEY, {
    reason_code: pick(body.reason, REASONS),
    language: pick(body.language, ['en', 'hinglish', 'hi', 'ta']),
    customer_name: String(body.name || '').replace(/[^\p{L}\p{M} ]/gu, '').trim().slice(0, 30) || 'Asha',
  });
  return { id: (await start('demo', process.env.TMS_API_KEY, ndr.awb)).id };
}

async function chat(req, [, id]) {
  const c = UUID.test(id ?? '') && (await one('select brand, state, lang from conversations where id=$1', [id]));
  if (!c) fail('Not found', 404);
  if (req.method === 'POST') {
    const text = messageText(await readBody(req));
    if (!(await allow('chat:' + id, 40, 60)) && !(c.state !== 'opted_out' && parse(text).stop)) fail('Too many messages. Wait a minute.', 429); // a STOP always counts
    return { messages: await receive(id, text) };
  }
  const messages = await query(`select case who when 'customer' then 'me' else who end as who, body as text, at from messages where conv=$1 order by id`, [id]);
  return { brand: c.brand, lang: c.lang, stopped: c.state === 'opted_out', messages };
}

// ---------- console, cron and webhook ----------
// Signing in swaps the password for a token that lasts 12 hours. The browser keeps only the token, and staff
// who are signed in are not locked out when someone else in the same office types the password wrong.
const sign = (until) => `${until}.${createHmac('sha256', process.env.OPS_PASSWORD).update('desk:' + until).digest('hex')}`;
const goodToken = (t) => Boolean(process.env.OPS_PASSWORD) && Number(t.split('.')[0]) > Date.now() && same(t, sign(t.split('.')[0]));
async function isDesk(req) {
  const token = req.headers['x-ops-token'];
  if (typeof token === 'string' && token) return goodToken(token);
  const given = req.headers['x-ops-password'];
  if (!given) return false;
  const tries = 'password:' + visitor(req);
  if (!(await allow(tries, 30, 600, 0))) fail('Too many wrong passwords. Wait 10 minutes.', 429);
  if (same(given, process.env.OPS_PASSWORD && encodeURIComponent(process.env.OPS_PASSWORD))) return true;
  await allow(tries, 30, 600);
  return false;
}
async function isCron(req, url) {
  const given = url.searchParams.get('secret') ?? req.headers.authorization?.replace('Bearer ', '');
  if (!given) return false;
  const tries = 'cron:' + visitor(req);
  if (!(await allow(tries, 20, 600, 0))) fail('Too many wrong secrets. Wait 10 minutes.', 429);
  if (same(given, process.env.CRON_SECRET)) return true;
  await allow(tries, 20, 600);
  return false;
}

async function desk(req, url, [, a, b, c]) {
  if (!(await isDesk(req))) fail('Wrong password', 401);
  if (req.method === 'POST' && a === 'login') return { token: sign(Date.now() + 12 * 3600000) };
  if (req.method === 'GET') {
    if (a === 'list') return list(Object.fromEntries([...url.searchParams].map(([k, v]) => [k, v.replaceAll('\0', '')])));
    if (a === 'conv' && UUID.test(b ?? '')) return detail(b);
    if (a === 'brands') {
      const names = await query('select distinct brand from conversations order by 1');
      return Promise.all(names.map(async ({ brand }) => ({ brand, ...(await brandConfig(brand)) })));
    }
  }
  if (req.method === 'POST' && a === 'brands' && b) {
    let brand;
    try { brand = decodeURIComponent(b); } catch { fail('Bad brand name'); }
    if (!(await one('select 1 from conversations where brand=$1 limit 1', [brand]))) fail('No such brand', 404);
    const body = await readBody(req);
    return saveBrand(brand, body, String(body.who || '').trim().slice(0, 40));
  }
  if (req.method === 'POST' && a === 'conv' && UUID.test(b ?? '') && c) return (await act(b, c, await readBody(req))) ?? fail('Not found', 404);
  fail('Not found', 404);
}

async function route(req, url) {
  const path = url.pathname.replace(/^\/api\//, '').split('/');
  switch (path[0]) {
    case 'eval': return evalHooks(req, path);
    case 'demo': return demo(req);
    case 'chat': return chat(req, path);
    case 'ops': return desk(req, url, path);
    case 'health': await one('select 1 as ok'); return { ok: true, model: llmReady() }; // without a model only the rules answer
    case 'tick': return (await isCron(req, url)) || (await isDesk(req)) ? tick() : fail('Not allowed', 401);
    case 'tms':
      if (path[1] !== 'webhook' || req.method !== 'POST') fail('Not found', 404);
      return (await isCron(req, url)) ? { started: await webhook(await readBody(req)) } : fail('Not allowed', 401);
    default: fail('Not found', 404);
  }
}

export default async function handler(req, res) {
  let status = 200, body;
  try { body = await route(req, new URL(req.url, 'http://x')); } catch (e) {
    // TMS problems are ours to report as a gateway error, except a bad key or an unknown AWB.
    status = e.temporary ? 503 : [400, 401, 403, 404, 409, 413, 422, 429].includes(e.status) ? e.status : 500;
    body = { error: status === 500 ? 'Something went wrong' : e.temporary ? 'The TMS is not answering, try again' : e.message };
    if (status >= 500) log('request_failed', { route: req.url.split(/[/?]/)[2], error: e.message });
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
