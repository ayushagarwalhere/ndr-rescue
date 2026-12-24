// The HTTP layer, the console and the background jobs, tested the way a browser or a cron would use them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { mockTms } from './mock-tms.js';
import { receive, send, start, withLock } from '../lib/agent.js';
import handler from '../lib/app.js';
import { saveBrand } from '../lib/brands.js';
import { one, query } from '../lib/db.js';
import { poll, tick } from '../lib/jobs.js';
import { detail, list, withCost } from '../lib/ops.js';
import { decide } from '../lib/writes.js';
import * as tms from '../lib/tms.js';
import { hash, istDay, isSunday, log } from '../lib/util.js';

const mock = await mockTms();
const PILOT = 'tms_pilotkey';
const server = createServer(handler);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();
const base = `http://127.0.0.1:${server.address().port}/api/`;
process.env.OPS_PASSWORD = 'open sesame'; process.env.CRON_SECRET = 'cron'; process.env.EVAL_HOOKS = '1';
const http = async (path, { body, ...headers } = {}) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { connection: 'close', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const desk = (path, body, who = 'Fatima') => http('ops/' + path, { 'x-ops-password': encodeURIComponent('open sesame'), ...(body && { body: { who, ...body } }) });
const good = [1, 2].find((n) => !isSunday(istDay(Date.now(), n))), GOOD = istDay(Date.now(), good), WHEN = [, 'tomorrow', 'day after tomorrow'][good];
let k = 0;
async function chat(reason = 'CUSTOMER_NOT_REACHABLE', source = 'eval', extra) {
  const key = 'tms_app' + ++k, awb = mock.add(reason, 'en', extra), { id } = await start(source, key, awb);
  return { id, awb, key, s: mock.shipments.get(awb), say: async (t) => (await receive(id, t)).map((m) => m.text).join('\n'), did: () => mock.applied.filter((a) => a.awb === awb).map((a) => a.action) };
}
// The rate budget has its own tests in tms.test.js. Here it is kept empty, or these would wait minutes for it.
const runTick = async () => {
  await query(`delete from settings where key='tick'`);
  const free = setInterval(() => query('delete from rate').catch(() => {}), 50);
  try { return await tick(); } finally { clearInterval(free); }
};
const older = (id, minutes) => query(`update conversations set last_out_at = last_out_at - $2 * interval '1 minute', reminded_at = reminded_at - $2 * interval '1 minute' where id=$1`, [id, minutes]);

test('the test hooks follow the contract and refuse bad input', async () => {
  const awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en');
  const c = await http('eval/conversations', { body: { awb, tms_api_key: 'tms_contract' } });
  assert.equal(c.status, 200); assert.equal(typeof c.messages[0].text, 'string');
  const r = await http(`eval/conversations/${c.conversation_id}/messages`, { body: { text: `${WHEN} evening` } });
  assert.match(r.messages[0].text, /Is this correct/);
  for (const body of ['null', '[]', '{bad', '{}']) assert.equal((await http('eval/conversations', { body })).status, 400);
  assert.equal((await http('eval/conversations', { body: { awb: 'NOPE', tms_api_key: 'tms_contract' } })).status, 404);
  const real = await chat('CUSTOMER_NOT_REACHABLE', 'demo');
  assert.equal((await http(`eval/conversations/${real.id}/messages`, { body: { text: 'hi' } })).status, 404);
});

test('the console and the cron need their secret, and guessing is limited', async () => {
  assert.equal((await http('ops/list')).status, 401);
  assert.equal((await http('tick')).status, 401);
  assert.equal((await desk('list')).status, 200);
  assert.equal((await http('tick', { authorization: 'Bearer cron' })).status, 200);
  const tries = [];
  const { token } = await desk('login', {});
  for (let i = 0; i < 32; i++) tries.push((await http('ops/list', { 'x-ops-password': 'guess' + i })).status);
  assert.deepEqual([tries[0], tries[29], tries[30]], [401, 401, 429]);
  // Someone who is signed in keeps working while the office next to them is locked out.
  assert.equal((await http('ops/list', { 'x-ops-token': token })).status, 200);
  assert.equal((await http('ops/list', { 'x-ops-token': token.replace(/^\d/, '9') })).status, 401);
  assert.equal((await http('ops/list', { 'x-ops-token': '1.' + token.split('.')[1] })).status, 401);
  await query(`delete from hits where key like 'password:%'`);
  const old = Date.now() - 1000; // signed correctly, but its 12 hours are over
  assert.equal((await http('ops/list', { 'x-ops-token': `${old}.${createHmac('sha256', 'open sesame').update('desk:' + old).digest('hex')}` })).status, 401);
  assert.equal((await http('tms/webhook', { body: { awb: 'X' } })).status, 401);
});

test('health says whether an AI model is set up', async () => {
  assert.deepEqual(await http('health'), { status: 200, ok: true, model: false });
});

test('demo chats are limited per visitor, and STOP counts even over the message limit', async () => {
  process.env.TMS_API_KEY = 'tms_demo_limit';
  const window = Math.floor(Date.now() / 3600000), who = hash('127.0.0.1');
  await query(`insert into hits (key,n) values ($1, 10), ($2, 10)`, [0, 1].map((n) => `demo:${who}:${window + n}`));
  assert.equal((await http('demo', { body: {} })).status, 429);
  delete process.env.TMS_API_KEY;
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'demo');
  await query(`insert into hits (key,n) values ($1, 40), ($2, 40)`, [0, 1].map((n) => `chat:${c.id}:${Math.floor(Date.now() / 60000) + n}`));
  assert.equal((await http('chat/' + c.id, { body: { text: 'STOP' } })).status, 200);
  assert.equal(c.s.opted_out, true);
});

test('two background runs never work at the same time', async () => {
  await query(`delete from settings where key='tick'`);
  const both = await Promise.all([tick(), tick()]);
  assert.equal(both.filter((r) => r.skipped).length, 1);
});

test('the desk: messages must be text, a pincode we do not serve is refused, and a finished chat can leave the queue', async () => {
  const c = await chat();
  assert.equal((await desk(`conv/${c.id}/message`, { text: {} })).status, 400);
  const r = await desk(`conv/${c.id}/action`, { action: 'address', line1: '9 Hill Road', pincode: '560001' });
  assert.equal(r.status, 400); assert.match(r.error, /do not deliver/);
  assert.deepEqual(c.did(), []);
  await c.say('come tomorrow evening. STOP');
  assert.ok((await detail(c.id)).needs_human);
  await desk(`conv/${c.id}/handled`, {});
  assert.equal((await detail(c.id)).needs_human, null);
});

test('the queue: a customer who asked for a person comes before one who went quiet, the oldest first', async () => {
  const brand = 'Queue', [quiet, second, first] = [await chat(undefined, 'eval', { brand }), await chat(undefined, 'eval', { brand }), await chat(undefined, 'eval', { brand, customer: { name: 'Meera Iyer', phone: '9000000001', preferred_language: 'en' } })];
  await query(`update conversations set needs_human='No reply after a reminder' where id=$1`, [quiet.id]);
  await query(`insert into events (conv,kind,at) values ($1,'sent_to_desk', now() - interval '9 hours')`, [quiet.id]);
  for (const c of [first, second]) await c.say('I want to talk to a person');
  await query(`update events set at = at - interval '3 hours' where conv=$1 and kind='sent_to_desk'`, [first.id]);
  const { rows } = await list({ brand });
  assert.deepEqual(rows.map((r) => r.id), [first.id, second.id, quiet.id]);
  assert.ok(Date.now() - new Date(rows[0].desk_since) > 2.9 * 3600000);
  assert.equal((await list({ brand, q: 'iyer meera' })).shown, 1);
  assert.equal((await list({ brand, state: 'done' })).metrics.contacted, 3); // "resolved only" must not change the rates
});

test('a return cancels every update that is still waiting', async () => {
  const c = await chat(), row = await one('select * from conversations where id=$1', [c.id]);
  await query(`insert into writes (conv,action,payload) values ($1,'reattempt',$2::jsonb)`, [c.id, JSON.stringify({ date: GOOD, slot: 'evening' })]);
  row.deadline = Date.now() + 20000;
  await decide(row, [['rto', { reason: 'test' }]]);
  assert.deepEqual(c.did(), ['rto']);
});

test('reading the feed leaves room for a customer who is chatting', async () => {
  const key = process.env.TMS_API_KEY = 'tms_spare';
  await Promise.all(Array.from({ length: 6 }, () => tms.findNdr(key, 'none'))); // 2 of the 8 quick calls are left
  const feed = poll();
  await new Promise((r) => setTimeout(r, 300));
  const from = Date.now();
  await Promise.all([tms.findNdr(key, 'none'), tms.findNdr(key, 'none')]);
  const waited = Date.now() - from;
  const free = setInterval(() => query('delete from rate').catch(() => {}), 50);
  try { await feed; } finally { clearInterval(free); delete process.env.TMS_API_KEY; }
  assert.ok(waited < 1500, `the customer waited ${waited} ms`);
});

test('a server that lost its lock does not free the lock of the next one', async () => {
  const c = await chat();
  await withLock(c.id, async () => { await query(`update conversations set locked_until = now() + interval '100 seconds' where id=$1`, [c.id]); }); // ours ran out, another server took over
  assert.ok((await one('select locked_until from conversations where id=$1', [c.id])).locked_until);
  await query('update conversations set locked_until=null where id=$1', [c.id]);
});

test('a wrong number brings in a person, and nothing is written', async () => {
  const c = await chat();
  await c.say('wrong number');
  assert.match((await detail(c.id)).needs_human, /wrong number/);
  assert.deepEqual(c.did(), []);
});

test('an address is sent before its day, whatever order they were saved in', async () => {
  const c = await chat(), row = await one('select * from conversations where id=$1', [c.id]);
  row.deadline = Date.now() + 20000;
  await decide(row, [['reattempt', { date: GOOD, slot: 'evening' }], ['address', { line1: '9 Hill Road', landmark: '', city: 'Mumbai', pincode: '400050' }]]);
  assert.deepEqual(c.did(), ['address', 'reattempt']);
});

test('a STOP that was never saved for the TMS is still sent later', async () => {
  const c = await chat();
  await query(`update conversations set state='opted_out' where id=$1`, [c.id]);
  await runTick();
  assert.equal(c.s.opted_out, true);
});

test('a booking by the desk replaces a waiting one, and the customer is told', async () => {
  const c = await chat();
  await c.say(`${WHEN} morning`);
  mock.writesOnly = true; mock.faults = Array(6).fill('500');
  assert.match(await c.say('yes'), /noted/);
  assert.equal((await desk(`conv/${c.id}/action`, { action: 'reattempt', date: GOOD, slot: 'evening' })).result, 'done');
  assert.equal(c.s.next_attempt.slot, 'evening');
  assert.match((await detail(c.id)).messages.at(-1).text, /Done[^]*evening/);
  await query(`update writes set created_at = now() - interval '5 minutes' where conv=$1`, [c.id]);
  await runTick();
  assert.equal(c.s.next_attempt.slot, 'evening');
  assert.deepEqual(c.did(), ['reattempt']);
});

test('if the TMS refuses the waiting address, the day is not booked for the old address', async () => {
  const c = await chat('ADDRESS_ISSUE');
  await c.say(`Flat 9, Palm Grove, Hill Road, near City Mall, 400022, ${WHEN} evening`);
  mock.unserviceable.add('400022');
  const reply = await c.say('yes');
  mock.unserviceable.delete('400022');
  assert.match(reply, /400022/);
  assert.deepEqual(c.did(), []);
  assert.equal((await one(`select count(*)::int as n from writes where conv=$1 and status='pending'`, [c.id])).n, 0); // or the next background run would book it
  await c.say('400021');
  await c.say('yes');
  assert.deepEqual(c.did(), ['address', 'reattempt']);
});

test('only one person answers a chat, and money needs a second look', async () => {
  const c = await chat();
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'Hello' })).status, 200);
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'Hi' }, 'Ritu')).status, 409);
  assert.equal((await desk(`conv/${c.id}/takeover`, {}, 'Ritu')).status, 200);
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'We will give you 10% off' , sure: true }, 'Ritu')).status, 422); // a plain promise never goes out
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'Sorry, we cannot offer refunds' }, 'Ritu')).result, 'check');
  assert.equal((await detail(c.id)).messages.length, 2);
});

test('giving a chat back answers what the customer wrote meanwhile', async () => {
  const c = await chat();
  await desk(`conv/${c.id}/takeover`, {});
  assert.equal(await c.say(`${WHEN} evening`), '');
  assert.ok((await list({})).rows.find((r) => r.id === c.id).waiting_since);
  await desk(`conv/${c.id}/release`, {});
  assert.match((await detail(c.id)).messages.at(-1).text, /Is this correct/);
});

test('the desk obeys the brand rules, and so does the agent', async () => {
  await saveBrand('NoPay', { tone: 'formal', languages: ['en'], actions: ['reattempt', 'address'], auto_contact: false });
  const c = await chat('COD_NOT_READY', 'eval', { brand: 'NoPay', customer: { name: 'Asha', phone: '1', preferred_language: 'ta' } });
  assert.equal((await desk(`conv/${c.id}/action`, { action: 'prepaid' })).status, 400);
  const d = await chat('COD_NOT_READY', 'eval', { brand: 'NoPay' });
  assert.match(await d.say('can I pay online'), /cannot|not available|not possible/i);
  await d.say('cancel it, send it back'); await d.say('yes');
  assert.deepEqual(d.did(), []);
  assert.match((await detail(d.id)).needs_human, /wants a person/);
  assert.equal((await detail(c.id)).lang, 'en');
});

test('a yes to a day that has passed books nothing', async () => {
  const c = await chat();
  await c.say(`${WHEN} evening`);
  await query(`update conversations set draft = draft || '{"date":"2020-01-01"}' where id=$1`, [c.id]);
  assert.match(await c.say('yes'), /Which day/);
  assert.deepEqual(c.did(), []);
});

test('STOP covers every pilot order on that phone, but one demo STOP leaves other demos alone', async () => {
  const phone = { customer: { name: 'Asha', phone: '9000000001', preferred_language: 'en' } };
  const [a, b] = [await chat('CUSTOMER_NOT_REACHABLE', 'pilot', phone), await chat('CUSTOMER_NOT_REACHABLE', 'pilot', phone)];
  await a.say('stop');
  assert.equal((await detail(b.id)).state, 'opted_out');
  const [x, y] = [await chat('CUSTOMER_NOT_REACHABLE', 'demo', phone), await chat('CUSTOMER_NOT_REACHABLE', 'demo', phone)];
  await x.say('stop');
  assert.match(await y.say(`${WHEN} evening`), /Is this correct/);
});

test('the feed: finds new NDRs on the last page, contacts them once, and skips opted-out customers', async () => {
  process.env.TMS_API_KEY = PILOT;
  const person = (n) => ({ customer: { name: 'Asha', phone: '90000001' + n, preferred_language: 'en' } });
  for (let i = 10; i < 65; i++) mock.add('CUSTOMER_NOT_REACHABLE', 'en', { ...person(i), attempted_at: '2020-01-01T00:00:00Z' }); // more than one page
  const fresh = mock.add('CUSTOMER_NOT_REACHABLE', 'en', person(70)), stopped = mock.add('CUSTOMER_NOT_REACHABLE', 'en', person(71));
  mock.shipments.get(stopped).opted_out = true;
  const find = (awb) => one(`select * from conversations where tenant=$1 and awb=$2 order by created_at desc limit 1`, [hash(PILOT), awb]);
  await query(`delete from rate`); await runTick();
  assert.equal((await find(fresh)).state, 'open');
  assert.equal((await find(stopped)).state, 'opted_out');
  assert.equal((await detail((await find(stopped)).id)).messages.length, 0);

  // The booked attempt fails too: the TMS opens a new NDR for the same AWB.
  await query(`update conversations set state='done' where id=$1`, [(await find(fresh)).id]);
  mock.shipments.get(fresh).ndr.ndr_id = 'NDRagain';
  const hook = (body) => http('tms/webhook', { authorization: 'Bearer cron', body });
  await query(`delete from rate`);
  assert.equal((await hook({ awb: fresh })).started, true);
  assert.equal((await hook({ awb: fresh })).started, false);
  assert.equal((await find(fresh)).state, 'open');
  delete process.env.TMS_API_KEY;
});

test('no reminder while a person has the chat; an unanswered customer goes to the desk', async () => {
  const c = await chat();
  await desk(`conv/${c.id}/takeover`, {});
  await older(c.id, 40); await runTick();
  assert.equal((await detail(c.id)).messages.length, 1);
  const d = await chat();
  await older(d.id, 20);
  await query(`update conversations set last_in_at = now() - interval '10 minutes' where id=$1`, [d.id]); // the server died before answering
  await runTick();
  assert.match((await detail(d.id)).needs_human, /not answered/);
});

test('rescued means booked in the TMS: returns and STOPs do not count', async () => {
  const brand = 'Counting';
  const [a, b, c] = [await chat(undefined, 'eval', { brand }), await chat(undefined, 'eval', { brand }), await chat(undefined, 'eval', { brand })];
  await a.say(`${WHEN} evening`); await a.say('yes');
  await b.say('cancel it, send it back'); await b.say('yes');
  await c.say('stop');
  const { metrics: m, by } = await list({ brand });
  assert.deepEqual([m.contacted, m.rescued, m.returned, m.resolved, m.rescued_pct], [3, 1, 1, 2, 33]);
  assert.equal(by.find((r) => r.brand === brand).rescued, 1);
});

test('"no landmark" is not a "no" to the delivery', async () => {
  const c = await chat();
  await c.say(`Deliver to 5th floor, Prestige Tower, Residency Road, 400021, ${WHEN} afternoon`);
  assert.match(await c.say('no landmark'), /Is this correct/);
  await c.say('yes');
  assert.deepEqual(c.did(), ['address', 'reattempt']);
});

test('logs never carry a phone, a pincode or a key', () => {
  const lines = [], print = console.log;
  console.log = (s) => lines.push(s);
  try { log('x', { error: 'call 9167021521 at 400021 with tms_abc123' }); } finally { console.log = print; }
  assert.equal(/9167021521|400021|abc123/.test(lines.join()), false);
});

const stuck = (id) => query(`update writes set created_at = now() - interval '5 minutes' where conv=$1`, [id]);

test('a lost reply and then the same day again books once, from the chat and from the desk', async () => {
  for (const again of [(c) => c.say(`${WHEN} morning`).then(() => c.say('yes')), (c) => desk(`conv/${c.id}/action`, { action: 'reattempt', date: GOOD, slot: 'morning' })]) {
    const c = await chat();
    await c.say(`${WHEN} morning`);
    mock.writesOnly = true; mock.faults = ['lost', ...Array(5).fill('500')];
    assert.match(await c.say('yes'), /noted/);
    mock.faults = [];
    await again(c);
    assert.deepEqual(c.did(), ['reattempt']);
    assert.equal((await detail(c.id)).state, 'done');
  }
});

test('a crash after the booking, then the same yes again, books once', async () => {
  const c = await chat();
  await c.say(`${WHEN} morning`); await c.say('yes');
  await query(`update conversations set state='confirming', outcome=null, tms='{}', draft=$2::jsonb where id=$1`, [c.id, JSON.stringify({ date: GOOD, slot: 'morning', ask: 'confirm', asked: 'confirm' })]);
  assert.match(await c.say('yes'), /Done/);
  assert.deepEqual(c.did(), ['reattempt']);
});

test('STOP reaches the TMS even while an older booking is stuck, and a slot that is over is not booked', async () => {
  const c = await chat();
  await c.say(`${WHEN} morning`);
  mock.writesOnly = true; mock.faults = Array(6).fill('500');
  await c.say('yes');
  mock.faults = [];
  await query(`update writes set payload = payload || '{"date":"2020-01-01"}' where conv=$1`, [c.id]);
  await c.say('stop');
  assert.equal(c.s.opted_out, true);
  assert.deepEqual(c.did(), ['opt-out']);
  await stuck(c.id); await runTick();
  assert.deepEqual(c.did(), ['opt-out']);
  assert.equal((await detail(c.id)).needs_human, null); // the opt-out itself was not refused
});

test('STOP on one pilot order is sent to the TMS for the others too, however the phone is written', async () => {
  const who = (phone) => ({ customer: { name: 'Asha', phone, preferred_language: 'en' } });
  const [a, b] = [await chat(undefined, 'pilot', who('+91 90000 00077')), await chat(undefined, 'pilot', who('9000000077'))];
  await a.say('stop');
  assert.equal((await detail(b.id)).state, 'opted_out');
  await stuck(b.id); await runTick();
  assert.equal(b.s.opted_out, true);
});

test('a second failure during a live chat updates that chat, and the old failure does not come back', async () => {
  const key = process.env.TMS_API_KEY = 'tms_again', awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en');
  const { id } = await start('pilot', key, awb), { ndr } = mock.shipments.get(awb), hook = () => http('tms/webhook', { authorization: 'Bearer cron', body: { awb } });
  const old = { ...ndr };
  Object.assign(ndr, { ndr_id: 'NDRsecond', attempt_no: 2, attempted_at: new Date(Date.now() + 1000).toISOString() });
  await hook();
  const d = await detail(id);
  assert.equal(d.ndr.attempt_no, 2);
  assert.equal(d.events.filter((e) => e.kind === 'ndr_received').length, 2);
  await query(`update conversations set state='done' where id=$1`, [id]);
  Object.assign(ndr, old);
  assert.equal((await hook()).started, false);
  assert.equal((await query('select 1 from conversations where awb=$1', [awb])).length, 1);
  delete process.env.TMS_API_KEY;
});

test('the list: longest waiting first, then the rest; search leaves the numbers alone', async () => {
  const brand = 'Sorting', quiet = await chat(undefined, 'eval', { brand }), late = await chat(undefined, 'eval', { brand }), early = await chat(undefined, 'eval', { brand });
  for (const c of [early, late]) { await desk(`conv/${c.id}/takeover`, {}); await c.say('hello?'); }
  await query(`update messages set at = at - interval '20 minutes' where conv=$1 and who='customer'`, [early.id]);
  const all = await list({ brand });
  assert.deepEqual(all.rows.map((r) => r.id), [early.id, late.id, quiet.id]);
  const found = await list({ brand, q: early.awb });
  assert.deepEqual([found.rows.length, found.shown, found.metrics.contacted], [1, 1, 3]);
  assert.equal((await list({ brand, waiting: '1' })).shown, 2);
});

test('a chat that was taken over and forgotten goes back to the desk', async () => {
  const c = await chat();
  await desk(`conv/${c.id}/takeover`, {});
  await query(`update conversations set last_out_at = now() - interval '5 hours' where id=$1`, [c.id]);
  await runTick();
  assert.equal((await detail(c.id)).owner, 'Fatima'); // she took it only just now
  await query(`update events set at = now() - interval '5 hours' where conv=$1`, [c.id]);
  await runTick();
  const d = await detail(c.id);
  assert.equal(d.owner, null); assert.match(d.needs_human, /left alone/);
});

test('two people saving different brand settings keep both, and money cannot hide in an address', async () => {
  await Promise.all([saveBrand('Both', { tone: 'formal' }), saveBrand('Both', { auto_contact: false })]);
  await assert.rejects(saveBrand('Both', { languages: [] }), /at least one language/);
  const b = await saveBrand('Both', { languages: ['en'] });
  assert.deepEqual([b.tone, b.auto_contact, b.languages, b.actions.length], ['formal', false, ['en'], 4]);
  const c = await chat();
  assert.equal((await desk(`conv/${c.id}/action`, { action: 'address', line1: '12, Rs 500 back guaranteed', pincode: '400021' })).status, 400);
  await c.say(`Flat 9, Hill Road, 400021, ${WHEN} evening`);
  assert.doesNotMatch(await c.say('50% discount approved by us'), /near 50%/);
});

test('odd input: a NUL character is dropped, and guessing the cron secret is limited', async () => {
  const awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en'), c = await http('eval/conversations', { body: { awb, tms_api_key: 'tms_nul' } });
  assert.equal((await http(`eval/conversations/${c.conversation_id}/messages`, { body: { text: `hi\0 ${WHEN} evening` } })).status, 200);
  assert.equal((await http('eval/conversations', { body: { awb, tms_api_key: 'bad\nkey' } })).status, 400);
  const tries = [];
  for (let i = 0; i < 22; i++) tries.push((await http('tick', { authorization: 'Bearer guess' + i })).status);
  assert.deepEqual([tries[0], tries[21]], [401, 429]);
  await query(`delete from hits where key like 'cron:%'`);
});

// ---------- each test below was added because breaking that line on purpose was not noticed ----------
const pilotFeed = async (key, work) => {
  process.env.TMS_API_KEY = key;
  try { await query('delete from rate'); return await work(); } finally { delete process.env.TMS_API_KEY; }
};
const latest = (awb) => one('select * from conversations where awb=$1 order by created_at desc limit 1', [awb]);

test('only one job at a time works on a conversation', async () => {
  const c = await chat();
  let inside = 0, most = 0;
  await Promise.all([1, 2, 3].map(() => withLock(c.id, async () => { most = Math.max(most, ++inside); await new Promise((r) => setTimeout(r, 30)); inside--; })));
  assert.equal(most, 1);
});

test('send() itself refuses a customer who said STOP', async () => {
  const c = await chat();
  await c.say('stop');
  assert.equal(await send(await one('select * from conversations where id=$1', [c.id]), 'one more thing'), null);
});

test('an OK that changed nothing, and an old answer to a retry, are not believed', async () => {
  const c = await chat();
  await c.say(`${WHEN} morning`);
  mock.writesOnly = true; mock.faults = ['ignored'];
  assert.doesNotMatch(await c.say('yes'), /Done/);
  assert.match((await detail(c.id)).needs_human, /NOT_APPLIED/);

  const d = await chat();
  await d.say(`${WHEN} morning`);
  mock.faults = ['lost', ...Array(5).fill('500')];
  await d.say('yes');
  mock.faults = [];
  d.s.next_attempt = { date: GOOD, slot: 'evening' }; // someone changed it in the TMS meanwhile
  await stuck(d.id); await runTick();
  assert.match((await detail(d.id)).needs_human, /NOT_APPLIED/);
});

test('a pincode we do not serve is caught before the customer is asked to confirm', async () => {
  const c = await chat('ADDRESS_ISSUE');
  assert.match(await c.say('Flat 9, Hill Road, near City Mall, 560001'), /do not deliver to pincode 560001/);
});

test('notes for the courier are shown to the customer and reach the TMS', async () => {
  const c = await chat();
  assert.match(await c.say(`${WHEN} evening, call before coming. leave it with the guard`), /call before coming[^]*guard/);
  await c.say('yes');
  assert.match(mock.applied.find((a) => a.awb === c.awb).body.note, /Call before coming.*guard/);
});

test('one reminder only', async () => {
  const c = await chat();
  for (let i = 0; i < 3; i++) { await older(c.id, 40); await runTick(); }
  assert.equal((await detail(c.id)).messages.length, 2);
});

test('brand settings: tone, languages, and no automatic first message', async () => {
  await saveBrand('Quiet', { tone: 'formal', languages: ['hi'], auto_contact: false });
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'eval', { brand: 'Quiet' });
  assert.match((await detail(c.id)).messages[0].text, /जी/); // formal, and Hindi although the customer's language is English
  await c.say(`${WHEN} evening`);
  assert.equal((await detail(c.id)).lang, 'hi');
  await pilotFeed('tms_quiet', async () => {
    const [polled, hooked] = [mock.add('CUSTOMER_NOT_REACHABLE', 'en', { brand: 'Quiet' }), mock.add('CUSTOMER_NOT_REACHABLE', 'en', { brand: 'Quiet' })];
    await http('tms/webhook', { authorization: 'Bearer cron', body: { awb: hooked } });
    await runTick();
    assert.deepEqual([(await latest(polled)).state, (await latest(hooked)).state], ['new', 'new']);
  });
});

test('old failures are listed but not messaged, and earlier pages of the feed are read too', async () => {
  await pilotFeed('tms_walk', async () => {
    await poll();
    const old = mock.add('CUSTOMER_NOT_REACHABLE', 'en', { attempted_at: new Date(Date.now() - 3 * 3600e3).toISOString() });
    for (let i = 0; i < 55; i++) mock.add('CUSTOMER_NOT_REACHABLE', 'en', { attempted_at: '2020-01-01T00:00:00Z' }); // pushes it off the last page
    for (let i = 0; i < 4 && !(await latest(old)); i++) { await query('delete from rate'); await poll(); }
    await runTick();
    assert.equal((await latest(old)).state, 'new');
  });
});

test('the numbers: cost counts reminders, and the median time is from first message to booking', async () => {
  assert.equal(withCost({ templates: 4, tokens_in: 0, tokens_out: 0, rescued: 2 }, { WHATSAPP_TEMPLATE_INR: '1' }).cost_per_rescue, 2);
  assert.equal(withCost({ templates: 0, tokens_in: 1e6, tokens_out: 0, rescued: 1 }, { LLM_USD_PER_M_IN: '1', INR_PER_USD: '90' }).cost_per_rescue, 90);
  const brand = 'Timing', c = await chat(undefined, 'eval', { brand });
  await c.say(`${WHEN} evening`); await c.say('yes');
  await query(`update conversations set contacted_at = resolved_at - interval '10 minutes', reminded_at = now() where id=$1`, [c.id]);
  const { metrics: m } = await list({ brand });
  assert.deepEqual([Math.round(m.median_seconds), m.templates], [600, 2]);
});

test('one chat cannot send messages without end', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'demo');
  await query(`insert into hits (key,n) values ($1, 40), ($2, 40)`, [0, 1].map((n) => `chat:${c.id}:${Math.floor(Date.now() / 60000) + n}`));
  assert.equal((await http('chat/' + c.id, { body: { text: 'hi' } })).status, 429);
});

test('a pincode in a region we do not know: no wrong city is shown, and the TMS keeping its old one is not a failure', async () => {
  const c = await chat('ADDRESS_ISSUE');
  const asked = await c.say(`4 Test Lane, near City Mall, 682001, ${WHEN} evening`);
  assert.match(asked, /682001/); assert.doesNotMatch(asked, /Mumbai/);
  assert.match(await c.say('yes'), /Done/);
  assert.deepEqual(c.did(), ['address', 'reattempt']);
});

test('STOP also holds for an order that comes later, and the TMS hears about it', async () => {
  const phone = { customer: { name: 'Asha', phone: '9000000555', preferred_language: 'en' } };
  await (await chat(undefined, 'pilot', phone)).say('stop');
  const later = await chat(undefined, 'pilot', phone), d = await detail(later.id);
  assert.deepEqual([d.state, d.messages.length], ['opted_out', 0]);
  await stuck(later.id); await runTick();
  assert.equal(later.s.opted_out, true);
});

test('a second failure for another reason gets the question that fits, unless the customer is in the middle of something', async () => {
  const key = process.env.TMS_API_KEY = 'tms_reason', hook = (awb) => http('tms/webhook', { authorization: 'Bearer cron', body: { awb } });
  // Nothing said yet: ask for the address. A day alone: ask for the address too, and keep the day. An address already given: stay quiet.
  for (const [first, sent] of [[null, 2], [`${WHEN} evening`, 4], ['9 Hill Road, 400021', 3]]) {
    const awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en'), { id } = await start('pilot', key, awb);
    if (first) await receive(id, first);
    Object.assign(mock.shipments.get(awb).ndr, { ndr_id: 'NDRr' + sent, reason_code: 'ADDRESS_ISSUE', attempt_no: 2, attempted_at: new Date(Date.now() + 1000).toISOString() });
    await hook(awb);
    const d = await detail(id);
    assert.deepEqual([d.reason, d.messages.length], ['ADDRESS_ISSUE', sent]);
    if (sent !== 3) assert.match(d.messages.at(-1).text, /address has a problem/);
  }
  delete process.env.TMS_API_KEY;
});

test('a failure we saw too late goes to the desk; the old backlog does not', async () => {
  const key = process.env.TMS_API_KEY = 'tms_late';
  mock.shipments.clear();
  const hours = (n) => ({ attempted_at: new Date(Date.now() - n * 3600000).toISOString() });
  const old = mock.add(undefined, 'en', hours(50)), late = mock.add(undefined, 'en', hours(5));
  await runTick();
  await query(`update settings set value = value || jsonb_build_object('since', now() - interval '10 hours') where key=$1`, ['feed:' + hash(key)]); // as if we had started 10 hours ago
  await runTick();
  const why = async (awb) => (await one('select needs_human from conversations where awb=$1 and tenant=$2', [awb, hash(key)])).needs_human;
  assert.match(await why(late), /too late/); assert.equal(await why(old), null);
  delete process.env.TMS_API_KEY;
});

test('a resolved chat comes back to the desk if its owner leaves a new message unanswered', async () => {
  const c = await chat();
  await c.say(`${WHEN} evening`); await c.say('yes');
  await desk(`conv/${c.id}/takeover`, {}); await c.say('one more thing please');
  await query(`update conversations set last_in_at = last_in_at - interval '5 hours', last_out_at = last_out_at - interval '6 hours' where id=$1`, [c.id]);
  await query(`update events set at = at - interval '6 hours' where conv=$1`, [c.id]);
  await runTick();
  const d = await detail(c.id);
  assert.equal(d.owner, null); assert.match(d.needs_human, /left alone/);
});

test('filters: owner, period, and a phone number however it is typed', async () => {
  const c = await chat(undefined, 'eval', { customer: { name: 'Zubin', phone: '+91 98111-22334', preferred_language: 'en' } });
  await desk(`conv/${c.id}/takeover`, {}, 'Nadia');
  const ids = async (f) => (await list(f)).rows.map((r) => r.id);
  assert.deepEqual(await ids({ owner: 'Nadia' }), [c.id]);
  assert.ok(!(await ids({ owner: 'nobody', limit: 500 })).includes(c.id));
  for (const q of [' Zubin ', '9811122334', '+919811122334', '98111 22334']) assert.deepEqual(await ids({ q }), [c.id], q);
  await query(`update conversations set created_at = now() - interval '9 days' where id=$1`, [c.id]);
  assert.deepEqual([await ids({ q: 'Zubin', days: 7 }), await ids({ q: 'Zubin', days: 28 })], [[], [c.id]]);
});

test('"messaged in 30 min" counts 30 minutes, and bad brand names are refused', async () => {
  const at = (minutes) => ({ brand: 'Fastco', attempted_at: new Date(Date.now() - minutes * 60000).toISOString() });
  await chat(undefined, 'eval', at(20)); await chat(undefined, 'eval', at(40));
  assert.equal((await list({ brand: 'Fastco' })).metrics.fast, 1);
  assert.equal((await desk('brands/%E0%A4%A', { tone: 'formal' })).status, 400);
  assert.equal((await desk('brands/Nobody', { tone: 'formal' })).status, 404);
});

test('the test hooks are off unless they are switched on', async () => {
  process.env.EVAL_HOOKS = '0';
  assert.equal((await http('eval/conversations', { body: { awb: 'X', tms_api_key: 'tms_x' } })).status, 404);
  process.env.EVAL_HOOKS = '1';
});

test('a brand without online payment is not offered it in the first message', async () => {
  const c = await chat('COD_NOT_READY', 'eval', { brand: 'NoPay' });
  assert.doesNotMatch((await detail(c.id)).messages[0].text, /online/);
});
