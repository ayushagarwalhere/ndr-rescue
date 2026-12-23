// The HTTP layer, the console and the background jobs, tested the way a browser or a cron would use them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mockTms } from './mock-tms.js';
import { receive, start } from '../lib/agent.js';
import handler from '../lib/app.js';
import { saveBrand } from '../lib/brands.js';
import { one, query } from '../lib/db.js';
import { tick } from '../lib/jobs.js';
import { detail, list } from '../lib/ops.js';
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
const runTick = async () => { await query(`delete from settings where key='tick'`); return tick(); };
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
  for (let i = 0; i < 12; i++) tries.push((await http('ops/list', { 'x-ops-password': 'guess' + i })).status);
  assert.deepEqual([tries[0], tries[9], tries[10]], [401, 401, 429]);
  await query(`delete from hits where key like 'password:%'`);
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
  await c.say('400021');
  await c.say('yes');
  assert.deepEqual(c.did(), ['address', 'reattempt']);
});

test('only one person answers a chat, and money needs a second look', async () => {
  const c = await chat();
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'Hello' })).status, 200);
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'Hi' }, 'Ritu')).status, 409);
  assert.equal((await desk(`conv/${c.id}/takeover`, {}, 'Ritu')).status, 200);
  assert.equal((await desk(`conv/${c.id}/message`, { text: 'We will give you 10% off' }, 'Ritu')).result, 'check');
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
