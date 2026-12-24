import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mockTms } from './mock-tms.js';
import { receive, start } from '../lib/agent.js';
import { detail } from '../lib/ops.js';
import { toParsed } from '../lib/llm.js';
import { istDay, isSunday, mask } from '../lib/util.js';

const mock = await mockTms();
// A stand-in model: records the prompt and answers with whatever the test sets.
let answer, prompts = [];
const model = createServer(async (req, res) => {
  let s = ''; for await (const c of req) s += c;
  prompts.push(s);
  res.setHeader('connection', 'close');
  const reply = typeof answer === 'function' ? answer(s) : answer;
  if (reply === 'hang') return; // keeps the connection open and says nothing
  if (reply === 'down') return res.writeHead(500).end('{}');
  res.end(JSON.stringify({ choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
});
await new Promise((r) => model.listen(0, '127.0.0.1', r));
model.unref();
const day = istDay(Date.now(), [1, 2].find((n) => !isSunday(istDay(Date.now(), n))));

async function withModel(work) {
  process.env.LLM_BASE_URL = `http://127.0.0.1:${model.address().port}`; process.env.LLM_API_KEY = 'x'; process.env.LLM_MODEL = 'first,second'; prompts = [];
  try { await work(); } finally { delete process.env.LLM_BASE_URL; delete process.env.LLM_API_KEY; }
}
const begin = async (reason) => { const awb = mock.add(reason, 'en'); return { awb, id: (await start('eval', 'tms_llm' + awb, awb)).id, s: mock.shipments.get(awb) }; };

test('the model sees no name, phone, address or pincode, and its answer still needs a yes', () => withModel(async () => {
  const c = await begin('CUSTOMER_NOT_REACHABLE');
  answer = { intents: ['want'], date: day, slot: 'evening', language: 'en' };
  const [m] = await receive(c.id, 'This is Kavya Sharma, 9167021521, my mom is around later at Flat 9, Palm Grove, Hill Road near Shiva temple 400021, not sure about the hour though maybe she knows');
  for (const secret of ['Kavya', 'Sharma', '9167021521', 'Palm Grove', 'Hill Road', 'Shiva', '400021', 'Civil Lines']) assert.equal(prompts.join().includes(secret), false, secret + ' leaked');
  assert.match(m.text, /correct\?/);
  assert.equal(c.s.next_attempt, null);
}));

test('a model that is down, talks nonsense or invents values changes nothing by itself', () => withModel(async () => {
  const c = await begin('CUSTOMER_NOT_REACHABLE');
  for (answer of ['down', 'not json', { intents: 'refund', date: 'soon', slot: 'midnight' }]) assert.equal((await receive(c.id, 'hmm let me think about all that')).length, 1);
  assert.equal(c.s.status, 'NDR');
  assert.deepEqual(toParsed({ intents: null, date: '2026-99-99', slot: 'x' }), { sure: true });
}));

test('when the rules and the model read different days, the rules win; a day only the rules saw is dropped', () => withModel(async () => {
  const c = await begin('CUSTOMER_NOT_REACHABLE'), n = [1, 2].find((x) => istDay(Date.now(), x) === day), other = istDay(Date.now(), 3);
  answer = { intents: ['want'], date: other, slot: 'evening', language: 'en' };
  await receive(c.id, `If my brother is around then ${[, 'tomorrow', 'day after tomorrow'][n]} evening`);
  assert.equal((await detail(c.id)).draft.date, day);
  const d = await begin('CUSTOMER_NOT_REACHABLE');
  answer = { intents: [], date: null, slot: null, language: 'en' };
  await receive(d.id, 'your guy came today morning when I was out');
  assert.equal((await detail(d.id)).draft.date, undefined);
}));

test('when one model is over its limit the next one answers', () => withModel(async () => {
  const c = await begin('CUSTOMER_REFUSED');
  answer = (body) => (body.includes('"first"') ? 'down' : { intents: ['return'], language: 'en' });
  assert.match((await receive(c.id, 'got a better one from the market instead'))[0].text, /send your Kurta back/);
  assert.equal(prompts.length, 2);
}));

test('the timeline never stores the customer address or phone in plain "understood" events', async () => {
  const c = await begin('ADDRESS_ISSUE');
  await receive(c.id, 'Flat 9, Palm Grove, near Shiva temple, 400021');
  assert.equal(JSON.stringify((await detail(c.id)).events.filter((e) => e.kind === 'understood')).includes('Palm'), false);
});

test('a message with "stop" in it is never a yes, even if the model says so', () => withModel(async () => {
  const c = await begin('CUSTOMER_NOT_REACHABLE'), n = [1, 2].find((x) => istDay(Date.now(), x) === day);
  await receive(c.id, `${[, 'tomorrow', 'day after tomorrow'][n]} evening`);
  answer = { intents: ['yes'], language: 'en' };
  await receive(c.id, 'Kindly convey gratitude, wonderful bus stop chatter alongside everybody');
  assert.equal(prompts.length > 0, true);
  assert.equal(c.s.next_attempt, null);
}));

test('a key without a model name leaves the rules in charge', () => withModel(async () => {
  delete process.env.LLM_MODEL;
  const c = await begin('CUSTOMER_NOT_REACHABLE');
  assert.equal((await receive(c.id, 'hmm let me think about all that')).length, 1);
}));

test('mask() hides phones, pincodes, emails and keys', () => {
  assert.equal(mask('call 91670 21521 or +91-98765 43210, pin 400 021, a@b.in, tms_abc123'), 'call [PHONE] or [PHONE], pin [NUMBER], [EMAIL], [KEY]');
});

test('a model that never answers is given up on, and the rules answer', () => withModel(async () => {
  const c = await begin('CUSTOMER_REFUSED'), from = Date.now();
  answer = 'hang'; process.env.LLM_TIMEOUT_MS = '500';
  assert.equal((await receive(c.id, 'got a better one from the market instead')).length, 1);
  assert.ok(prompts.length > 0, 'the model was asked');
  delete process.env.LLM_TIMEOUT_MS;
  assert.ok(Date.now() - from < 8000);
}));
