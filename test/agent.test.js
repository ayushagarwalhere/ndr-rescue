import test from 'node:test';
import assert from 'node:assert/strict';
import { mockTms } from './mock-tms.js';
import { istDay, isSunday, slotProblem } from '../lib/util.js';
import { receive, start } from '../lib/agent.js';
import { one, query } from '../lib/db.js';
import { act, detail, list } from '../lib/ops.js';
import { say } from '../lib/replies.js';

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

test('an address or prepaid write cannot follow a superseded return that may have reached the TMS', async () => {
  const { decide } = await import('../lib/writes.js');
  for (const [action, payload] of [
    ['address', { line1: '12 Church Street', city: 'Mumbai', pincode: '400021' }],
    ['prepaid', {}],
  ]) {
    const c = await chat('CUSTOMER_REFUSED', 'en');
    await query(`insert into writes (conv,action,payload,status,tries) values ($1,'rto','{}','superseded',1)`, [c.id]);
    c.s.status = 'RTO_CONFIRMED';
    const conv = await one('select * from conversations where id=$1', [c.id]);
    const result = await decide(conv, [[action, payload]]);
    assert.equal(result.status, 'refused');
    assert.equal(result.code, 'ALREADY_RETURNING');
    assert.deepEqual(c.writes(), []);
  }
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

test('every language names the right part of the day', async () => {
  const SLOT = { en: ['morning', 'afternoon', 'evening'], hinglish: ['subah', 'dopahar', 'shaam'], hi: ['सुबह', 'दोपहर', 'शाम'], ta: ['காலை', 'மதியம்', 'மாலை'] };
  for (const [lang, words] of Object.entries(SLOT)) for (const [i, word] of words.entries())
    assert.match(say('line_when', lang, { day: '2026-12-29', slot: ['morning', 'afternoon', 'evening'][i] }), new RegExp(word), lang);
});

const slowDown = async (c) => { c.faults(Array(12).fill('500')); assert.match(await c.say('yes'), /noted/); };
const recover = async (c) => {
  mock.faults = [];
  await query(`update writes set created_at = now() - interval '5 minutes' where conv=$1`, [c.id]);
  await query(`delete from settings where key='tick'`); await query('delete from rate');
  await (await import('../lib/jobs.js')).tick();
};

test('a newer wish is not lost when an older booking finally goes through', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await c.say(`${EN[good]} morning`); await slowDown(c);
  assert.match(await c.say(`make it ${EN[other]} evening instead`), /Is this correct/);
  await recover(c);
  const last = (await detail(c.id)).messages.at(-1).text;
  assert.match(last, /morning[^]*Is this correct/); // what was booked, and the open question again
  assert.match(await c.say('yes'), /Done/);
  assert.deepEqual(c.s.next_attempt, { date: istDay(Date.now(), other), slot: 'evening' });
});

test('a customer who writes while an update is waiting gets it done at once', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await c.say(`${EN[good]} morning`); await slowDown(c);
  mock.faults = []; await query('delete from rate');
  assert.match(await c.say('any update?'), /Done/);
  assert.equal(c.writes().length, 1);
  assert.equal((await detail(c.id)).needs_human, null);
});

test('"hello?" with an old update waiting and a newer wish open: the update goes out, the wish stays', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await c.say(`${EN[good]} morning`); await slowDown(c);
  await c.say(`make it ${EN[other]} evening instead`);
  mock.faults = []; await query('delete from rate');
  assert.match(await c.say('hello?'), /morning[^]*evening[^]*Is this correct/);
  await c.say('yes');
  assert.equal(c.s.next_attempt.slot, 'evening');
});

test('the payment link is sent even if the day after it had to wait', async () => {
  const c = await chat('COD_NOT_READY', 'en');
  await c.say(`I will pay online, come ${EN[good]} morning`);
  c.faults([null, ...Array(12).fill('500')]);
  assert.match(await c.say('yes'), /noted/);
  await recover(c);
  const all = (await detail(c.id)).messages.map((m) => m.text).join('\n');
  assert.equal(all.split('https://pay.example/').length, 2); // exactly once
});

test('cash after asking to pay online goes to a person, whether or not the switch got through', async () => {
  const c = await chat('COD_NOT_READY', 'en');
  await c.say('I will pay online'); await c.say('yes');
  await c.say('no, I want to pay cash');
  assert.match((await detail(c.id)).needs_human, /cash/);
  const d = await chat('COD_NOT_READY', 'en');
  await d.say('I will pay online'); await slowDown(d);
  await d.say('no, I want to pay cash');
  assert.match((await detail(d.id)).needs_human, /cash/);
  await recover(d);
  assert.equal(d.s.payment_mode, 'COD');
});

test('three messages in a row we cannot read bring in a person', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  for (const t of ['blarg fnord', 'zibble wump', 'qwop snark']) await c.say(t);
  assert.match((await detail(c.id)).needs_human, /could not understand/);
});

test('a longer sentence with a "no" in it does not start a return', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  assert.doesNotMatch(await c.say('no that is not how it went at all'), /send your/);
  const d = await chat('CUSTOMER_REFUSED', 'en');
  assert.match(await d.say('no thanks'), /send your/);
});

test('an address in a region we do not know: the customer can still name another town', async () => {
  const c = await chat('ADDRESS_ISSUE', 'en');
  assert.match(await c.say('Vill- Rampur, Post- Belhar, near primary school, 272270'), /Belhar, 272270/); // no house number asked in a village
  assert.match(await c.say('Basti'), /Basti, 272270/);
  await c.say('yes');
  assert.equal(c.s.address.city, 'Basti');
  const d = await chat('ADDRESS_ISSUE', 'en');
  assert.match(await d.say('Rose Garden Bandra 400050'), /house or flat number/); // the old house is not kept in silence
  await d.say('22 palm grove'); await d.say('near market');
  assert.match(await d.say('no wait its 24 palm grove'), /24 palm grove/);
});

test('a chat the feed opened can be used for a test, but not one a customer is in', async () => {
  const awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en'), a = await start('pilot', 'tms_same', awb);
  assert.equal((await start('eval', 'tms_same', awb)).id, a.id);
  assert.equal((await detail(a.id)).source, 'eval');
  await receive(a.id, 'hi');
  await assert.rejects(start('demo', 'tms_same', awb), { status: 409 });
});

test('the same question four times brings in a person', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  for (let i = 0; i < 4; i++) await c.say('yes');
  assert.match((await detail(c.id)).needs_human ?? '', /same question/);
});

test('a house number alone keeps the street, and a correction keeps only the right number', async () => {
  for (const [text, want] of [['flat 19', /19.*Civil Lines/], ['108 nahi 110 likho', /^110, Civil Lines/], ['change 108 to 110', /^110, Civil Lines/]]) {
    const c = await chat('ADDRESS_ISSUE', 'en');
    await c.say(text); await c.say('400013'); await c.say('no landmark'); await c.say('yes');
    assert.match(c.s.address.line1, want, text);
    assert.doesNotMatch(c.s.address.line1, /108/, text);
  }
});

test('afternoon ends at 16:00', () => {
  assert.equal(slotProblem('2026-12-24', 'afternoon', Date.parse('2026-12-24T16:30:00+05:30')), 'slot_passed');
  assert.equal(slotProblem('2026-12-24', 'afternoon', Date.parse('2026-12-24T15:30:00+05:30')), null);
});

test('the town: a village names its own, otherwise it is asked once and never blocks the customer', async () => {
  const v = await chat('ADDRESS_ISSUE', 'en');
  assert.match(await v.say('Gram Rampur, Post Belhar, near the school, 272270'), /Belhar, 272270/);
  await v.say('yes');
  assert.equal(v.s.address.city, 'Belhar');
  const c = await chat('ADDRESS_ISSUE', 'en');
  await c.say('9 Station Road, near the temple, 272270');
  assert.match(await c.say('yes'), /city or town/);
  assert.deepEqual(c.writes(), []);
  await c.say('yes');
  assert.deepEqual(c.writes().map((w) => w.action), ['address']);
  assert.match((await detail(c.id)).needs_human, /town/);
  const named = await chat('ADDRESS_ISSUE', 'en');
  await named.say('9 Station Road, near the temple, 272270'); await named.say('yes'); await named.say('Basti'); await named.say('yes');
  assert.equal(named.s.address.city, 'Basti');
});

test('"yes" with a lower price agrees to nothing', async () => {
  const c = await chat('COD_NOT_READY', 'en');
  await c.say(`${EN[good]} evening`);
  assert.match(await c.say('yes, final price 300?'), /discount|price|refund/i);
  assert.deepEqual(c.writes(), []);
});

test('a "no" while the booking waits for the TMS takes it back', async () => {
  const c = await chat('CUSTOMER_NOT_REACHABLE', 'en');
  await c.say(`${EN[good]} evening`);
  c.faults(Array(6).fill('500'));
  await c.say('yes');
  mock.faults = [];
  await c.say('no, wait');
  assert.deepEqual(c.writes(), []);
  assert.equal((await one(`select count(*)::int as n from writes where conv=$1 and status='pending'`, [c.id])).n, 0);
});
