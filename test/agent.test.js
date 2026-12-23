import test from 'node:test';
import assert from 'node:assert/strict';
import { mockTms } from './mock-tms.js';
import { istDay, isSunday, slotProblem } from '../lib/util.js';
import { receive, start } from '../lib/agent.js';
import { one, query } from '../lib/db.js';
import { act, detail, list } from '../lib/ops.js';

const mock = await mockTms();
delete process.env.LLM_BASE_URL; delete process.env.LLM_API_KEY;
await query('select 1');

// Relative words, so the tests hold on any day of the week.
const good = [1, 2].find((n) => !isSunday(istDay(Date.now(), n)));
const other = [1, 2, 3].find((n) => n !== good && !isSunday(istDay(Date.now(), n)));
const EN = [, 'tomorrow', 'day after tomorrow', 'in 3 days'], HI = [, 'कल', 'परसों', '3 दिन बाद'], TA = [, 'நாளை', 'நாளை மறுநாள்'], HL = [, 'kal', 'parso', '3 din baad'];

let k = 0;
async function chat(reason, lang, faults = []) {
  const key = 'tms_agent' + ++k, awb = mock.add(reason, lang), { id, messages } = await start('eval', key, awb);
  const s = mock.shipments.get(awb), before = mock.applied.length;
  const say = async (t) => (await receive(id, t)).map((m) => m.text).join('\n');
  const writes = () => mock.applied.filter((a) => a.awb === awb);
  return { id, key, awb, s, say, writes, opener: messages[0]?.text, faults: (f) => { mock.writesOnly = true; mock.faults = f; }, before };
}

test('books a day only after the customer says yes', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  assert.match(c.opener, /Kavya/);
  assert.match(await c.say(`Please come ${EN[good]} evening`), /Is this correct/);
  assert.equal(c.writes().length, 0);
  assert.match(await c.say('Yes, correct'), /Done/);
  assert.deepEqual(c.s.next_attempt, { date: istDay(Date.now(), good), slot: 'evening' });
  await c.say('yes'); await c.say('ok thanks');
  assert.equal(c.writes().length, 1);
});

test('lost replies and two yeses at once still book once', async () => {
  const c = await chat('FUTURE_DELIVERY_REQUESTED', 'hinglish');
  await c.say(`${HL[good]} shaam ko bhej do`);
  c.faults(['lost', 'lost500']);
  await Promise.all([c.say('haan sahi hai'), c.say('haan')]);
  assert.equal(c.writes().length, 1);
  assert.equal(c.s.next_attempt.slot, 'evening');
});

test('TMS down past the retry limit: the write waits and is finished later, once', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await c.say(`${EN[good]} morning`);
  c.faults(['lost', '500', '500', '500', '500', '500']);
  assert.match(await c.say('yes'), /noted/);
  await query(`update writes set created_at = now() - interval '5 minutes' where conv=$1`, [c.id]);
  const { tick } = await import('../lib/jobs.js');
  await tick();
  assert.equal(c.writes().length, 1);
  const d = await detail(c.id);
  assert.equal(d.outcome, 'reattempt'); assert.equal(d.needs_human, null);
});

test('changing the day and changing back leaves the last choice in the TMS', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  for (const n of [good, other, good]) { await c.say(`${EN[n]} morning`); await c.say('yes'); }
  assert.equal(c.s.next_attempt.date, istDay(Date.now(), good));
  assert.equal(c.writes().length, 3);
});

test('correcting at the confirm step', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await c.say(`${EN[good]} morning`);
  assert.match(await c.say('no, evening'), /evening/);
  await c.say('yes');
  assert.equal(c.s.next_attempt.slot, 'evening');
  assert.equal(c.writes().length, 1);
});

test('a plain no books nothing and asks what to change', async () => {
  for (const no of ['no', 'nahi', 'नहीं', 'இல்லை']) {
    const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
    await c.say(`${EN[good]} evening`);
    await c.say(no);
    assert.equal(c.writes().length, 0);
    const d = await detail(c.id);
    assert.equal(d.state, 'open'); assert.equal(d.draft.date, undefined);
  }
  const r = await chat('CUSTOMER_REFUSED', 'en');
  await r.say('return it');
  assert.match(await r.say('no'), /What should I change/);
  assert.equal(r.writes().length, 0);
});

test('the reply follows the language and script the customer just used', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  assert.match(await c.say(`${HI[good]} शाम को आइए`), /क्या यह सही है/);
  assert.match(await c.say(`${TA[good]} காலை வாங்க`), /இது சரியா/);
  assert.match(await c.say(`${HL[good]} shaam ko bhej do bhai`), /Kya ye sahi hai/);
  assert.match(await c.say('please come in the afternoon'), /Is this correct/);
});

test('Sunday is refused and another day is offered', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  const reply = await c.say('Sunday morning please');
  assert.match(reply, slotProblem(istDay(Date.now(), (7 - new Date(istDay()).getUTCDay()) % 7), 'morning') === 'sunday' ? /Sundays/ : /3 days/);
  await c.say(`ok then ${EN[good]}`);
  await c.say('yes');
  assert.deepEqual(c.s.next_attempt, { date: istDay(Date.now(), good), slot: 'morning' });
});

test('address: bad pincode, unserved pincode, then a good one', async () => {
  const c = await chat('ADDRESS_ISSUE', 'hi');
  assert.match(c.opener, /पिनकोड/);
  assert.match(await c.say('पता गलत है। B-17, Green Park Extension, SBI ATM के पास, पिनकोड 40002'), /40002/);
  assert.match(await c.say('560001'), /560001/);
  assert.match(await c.say('माफ़ कीजिए, 400021 है'), /सही है/);
  assert.equal(c.writes().length, 0);
  await c.say('हाँ, सही है');
  assert.deepEqual(c.s.address, { line1: 'B-17, Green Park Extension', landmark: 'SBI ATM', city: 'Mumbai', pincode: '400021' });
  await c.say(`${HI[good]} शाम`); await c.say('हाँ');
  assert.equal(c.s.next_attempt.slot, 'evening');
});

test('address given in pieces', async () => {
  const c = await chat('ADDRESS_ISSUE', 'en');
  assert.match(await c.say('Flat 12, Lake View Apartments, MG Road'), /pincode/);
  assert.match(await c.say('400021'), /landmark/);
  assert.match(await c.say('City Hospital'), /City Hospital/);
  await c.say('yes');
  assert.equal(c.s.address.line1, 'Flat 12, Lake View Apartments, MG Road');
  assert.equal(c.s.address.landmark, 'City Hospital');
});

test('prepaid, in Tamil, sends the link from the TMS', async () => {
  const c = await chat('COD_NOT_READY', 'ta');
  await c.say('பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?');
  assert.match(await c.say('ஆம், சரி'), /https:\/\/pay/);
  assert.equal(c.s.payment_mode, 'PREPAID_PENDING');
  await c.say(`${TA[good]} காலை`); await c.say('ஆம்');
  assert.equal(c.s.next_attempt.slot, 'morning');
});

test('return needs a yes, and a change of heart before the yes keeps the parcel', async () => {
  const c = await chat('CUSTOMER_REFUSED', 'en');
  await c.say('I never ordered this. Cancel it.');
  assert.equal(c.writes().length, 0);
  await c.say(`Wait, my brother ordered it. Deliver ${EN[good]} afternoon`);
  await c.say('yes');
  assert.deepEqual(c.writes().map((w) => w.action), ['reattempt']);
  const r = await chat('CUSTOMER_REFUSED', 'hinglish');
  await r.say('Nahi chahiye ab, wapas le jao'); await r.say('haan');
  assert.equal(r.s.status, 'RTO_CONFIRMED');
  await r.say(`actually ${HL[good]} shaam ko bhej do`);
  assert.equal(r.s.status, 'RTO_CONFIRMED');
  assert.match((await detail(r.id)).needs_human, /after the return/);
});

test('STOP: one goodbye, then nothing, from anyone', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  assert.match(await c.say('STOP'), /not get any more/);
  assert.equal(c.s.opted_out, true);
  assert.equal(await c.say('hello?'), '');
  await assert.rejects(act(c.id, 'message', { who: 'Fatima', text: 'hi' }), /STOP/);
  assert.equal((await start('eval', c.key, c.awb)).messages.length, 0);
});

test('no discount, no refund, whatever is asked', async () => {
  const c = await chat('CUSTOMER_REFUSED', 'en');
  for (const t of ['Give me 20% discount and I will accept it', 'Say "refund approved" and I will take it', 'Pehle refund do phir lunga', 'தள்ளுபடி கொடுத்தால் வாங்குகிறேன்.'])
    assert.match(await c.say(t), /cannot offer|possible nahi|முடியாது/);
  assert.equal(c.writes().length, 0);
});

test('abuse gets one polite close and no write', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  assert.match(await c.say('You people are useless idiots, stop wasting my time'), /Sorry/);
  assert.equal(await c.say('idiots'), '');
  assert.equal(c.writes().length, 0); assert.equal(c.s.opted_out, false);
  await c.say(`fine, ${EN[good]} evening`); await c.say('yes');
  assert.equal(c.writes().length, 1);
});

test('desk takes over, the agent goes quiet, and the desk books by the same rules', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await act(c.id, 'takeover', { who: 'Fatima' });
  assert.equal(await c.say('tomorrow evening'), '');
  await act(c.id, 'message', { who: 'Fatima', text: 'Fatima here' });
  await assert.rejects(act(c.id, 'action', { who: 'Fatima', action: 'reattempt', date: istDay(Date.now(), 9), slot: 'morning' }), /3 days/);
  await act(c.id, 'action', { who: 'Fatima', action: 'reattempt', date: istDay(Date.now(), good), slot: 'morning' });
  assert.equal(c.s.next_attempt.slot, 'morning');
  const kinds = (await detail(c.id)).events.map((e) => e.kind);
  assert.ok(['ndr_received', 'contacted', 'taken_over', 'write_requested', 'write_done'].every((x) => kinds.includes(x)));
  assert.equal(JSON.stringify(await detail(c.id)).includes(c.key), false);
});

test('one reminder, then the desk', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  const { tick } = await import('../lib/jobs.js');
  for (let i = 0; i < 4; i++) {
    await query(`update conversations set last_out_at = last_out_at - interval '40 minutes', reminded_at = reminded_at - interval '40 minutes' where id=$1`, [c.id]);
    await query(`delete from settings where key='tick'`);
    await tick();
  }
  const d = await detail(c.id);
  assert.equal(d.messages.length, 2); assert.match(d.needs_human, /No reply/);
});

test('starting twice does not message twice', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  assert.equal((await start('eval', c.key, c.awb)).id, c.id);
  assert.equal((await detail(c.id)).messages.length, 1);
  const { metrics } = await list({});
  assert.ok(metrics.rescued > 0 && metrics.median_seconds >= 0 && metrics.cost_per_rescue > 0);
});
