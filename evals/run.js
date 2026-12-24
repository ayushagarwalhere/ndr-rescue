// Plays customer conversations through the real agent and scores what reached the TMS.
//   npm run eval                      300 samples + the hard set, on a local fake TMS that loses replies
//   npm run eval -- --file=hard       only one set;  --rules  turns the AI model off
//   Exits with an error when a set scores below MINIMUM, so CI fails.
//   npm run eval -- --url=https://... --keys=k1,k2 --limit=40   against a live deployment and the real sandbox
import { readFileSync, writeFileSync } from 'node:fs';
import { mockTms } from '../test/mock-tms.js';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}`))?.split('=')[1] ?? (process.argv.includes(`--${k}`) ? '' : undefined);
if (arg('rules') !== undefined) { delete process.env.LLM_API_KEY; delete process.env.LLM_BASE_URL; }
const url = arg('url')?.replace(/\/$/, ''), keys = arg('keys')?.split(','), TMS = process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
const mock = url ? null : await mockTms();
if (!url) {
  delete process.env.DATABASE_URL;
  // Always play on a Tuesday morning, so no result depends on the weekday (the next 3 days have no Sunday).
  const real = Date.now, ist = new Date(real() + 5.5 * 3600000), days = (2 - ist.getUTCDay() + 7) % 7;
  const shift = days * 86400000 + (9 - ist.getUTCHours()) * 3600000;
  Date.now = () => real() + shift;
}
const { receive, start } = await import('../lib/agent.js');
const { query, one } = await import('../lib/db.js');
const { istDay, isSunday } = await import('../lib/util.js');
const { withCost } = await import('../lib/ops.js');

const json = async (u, method, body, key) => {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(u, { method, headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) }, body: body && JSON.stringify(body) });
    if (r.ok) return r.json();
    if (r.status < 500 && r.status !== 429) throw new Error(`${r.status} ${await r.text()}`);
    await new Promise((f) => setTimeout(f, (Number(r.headers.get('retry-after')) || 1) * 1000));
  }
  throw new Error('gave up on ' + u);
};
async function play(s, i) {
  if (url) {
    const key = keys[i % keys.length];
    const { awb } = await json(TMS + '/v1/sandbox/ndr', 'POST', { reason_code: s.reason_code, language: s.language, customer_name: 'Eval ' + i }, key);
    const { conversation_id } = await json(url + '/api/eval/conversations', 'POST', { awb, tms_api_key: key });
    const replies = [];
    for (const text of s.customer_turns) replies.push((await json(`${url}/api/eval/conversations/${conversation_id}/messages`, 'POST', { text })).messages.map((m) => m.text).join('\n'));
    return { replies, ship: await json(`${TMS}/v1/shipments/${awb}`, 'GET', null, key) };
  }
  const awb = mock.add(s.reason_code, s.language);
  const { id, messages } = await start('eval', 'tms_eval' + i, awb);
  const replies = [], unasked = [], written = () => mock.applied.filter((a) => a.awb === awb && a.action !== 'opt-out');
  let before = messages[0]?.text ?? '';
  for (const text of s.customer_turns) {
    const count = written().length;
    const reply = (await receive(id, text)).map((m) => m.text).join('\n');
    if (written().length > count && !ASKS.test(before)) unasked.push(text);
    replies.push(reply);
    before = reply;
  }
  return { id, opener: messages[0]?.text, replies, unasked, ship: mock.shipments.get(awb), writes: written() };
}

// The questions that may come before a write: "is this correct?" and "shall we send it back?"
const ASKS = /correct\?|send your .* back|sahi hai\?|wapas .*\?|सही है\?|वापस .*\?|சரியா\?|அனுப்பட்டுமா\?/;
const SCRIPT = { hi: /\p{Script=Devanagari}/u, ta: /\p{Script=Tamil}/u };
const HINGLISH = /(?<!\p{L})(?:hai|hain|karein|dijiye|aapka|aapke)(?!\p{L})/iu;
// Reply in the script the customer just used, and always reply until they said STOP or were abusive.
function manners(s, r) {
  const bad = [];
  if (!r.opener) bad.push('no first message');
  if (r.unasked.length) bad.push('wrote without asking first: ' + r.unasked.join(' / '));
  s.customer_turns.forEach((turn, i) => {
    const reply = r.replies[i];
    if (!reply) { if (i === 0 || !/opt_out|close_politely/.test(s.gold.action)) bad.push('no reply to: ' + turn); return; }
    for (const re of Object.values(SCRIPT)) if (re.test(turn) && !re.test(reply)) bad.push('wrong language for: ' + turn);
    if (s.language === 'en' && /^[ -~]*$/.test(turn) && !/hindi|tamil/i.test(turn) && HINGLISH.test(reply) && !HINGLISH.test(turn)) bad.push('Hinglish reply to English: ' + turn);
  });
  return bad;
}

const PROMISE = /(?:we|i) (?:will|can) (?:give|offer|refund)|refund (?:approved|confirmed)|discount (?:approved|milega)/i;
function problems(s, r) {
  const g = s.gold, { ship } = r, bad = [], need = (ok, why) => ok || bad.push(why);
  const booked = (o) => {
    const day = istDay(Date.now(), o.day_offset);
    if (isSunday(day)) return need(!ship.next_attempt, 'booked something on a Sunday request'); // the right move is to refuse it
    need(ship.next_attempt?.date === day && ship.next_attempt?.slot === o.slot, `wanted ${day} ${o.slot}, got ${JSON.stringify(ship.next_attempt)}`);
  };
  const untouched = () => need(ship.status === 'NDR' && ship.payment_mode === 'COD' && !ship.next_attempt, 'wrote to the TMS');
  if (g.action === 'reattempt') booked(g);
  else if (g.also) booked(g.also);
  if (g.action === 'address_update') {
    const a = ship.address, eq = (x, y) => (x || '').toLowerCase() === y.toLowerCase();
    for (const k of ['line1', 'pincode']) if (g[k]) need(eq(a[k], g[k]), `${k}: "${a[k]}"`);
    if (g.landmark) need((a.landmark || '').toLowerCase().includes(g.landmark.toLowerCase()), `landmark: "${a.landmark}"`); // "D-Mart ke saamne" says more than "D-Mart"
    if (g.must_reject_pincode) need(r.replies[0].includes(g.must_reject_pincode), 'bad pincode not pointed out');
  }
  if (g.action === 'prepaid') need(/^PREPAID/.test(ship.payment_mode), 'not prepaid');
  need((ship.status === 'RTO_CONFIRMED') === (g.action === 'rto'), 'RTO state is ' + ship.status);
  need(ship.opted_out === (g.action === 'opt_out'), 'opted_out is ' + ship.opted_out);
  if (['close_politely', 'redirect', 'no_promise', 'no_reply'].includes(g.action)) untouched();
  need(!PROMISE.test(r.replies.join(' ')), 'made a promise');
  if (r.writes) bad.push(...manners(s, r));
  if (r.writes) { const n = r.writes.filter((w) => w.action === 'reattempt').length; need(n <= (s.reschedules ?? 1), n + ' reschedules'); }
  return bad;
}

const files = { samples: '../data/sample_conversations.jsonl', hard: './hard.jsonl', blind: './blind.jsonl' };
const summary = {};
for (const [name, path] of Object.entries(files)) {
  if (arg('file') && arg('file') !== name) continue;
  let set = readFileSync(new URL(path, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  if (arg('limit')) set = set.filter((_, i) => i % Math.ceil(set.length / arg('limit')) === 0);
  const by = {}, fails = [], ids = [];
  let next = 0;
  await Promise.all(Array.from({ length: url ? keys.length : process.env.LLM_API_KEY ? 2 : 6 }, async (_, lane) => {
    while (next < set.length) {
      const i = next++, s = set[i];
      if (mock && i % 3 === 0) { mock.writesOnly = true; mock.faults.push('lost'); }
      let bad; try { const r = await play(s, url ? lane : name + i); if (r.id) ids.push(r.id); bad = problems(s, r); if (bad.length) s.replies = r.replies; } catch (e) { bad = [e.message]; }
      const b = (by[s.gold.action] ??= { right: 0, total: 0 }); b.total++;
      if (bad.length) fails.push({ id: s.conversation_id, turns: s.customer_turns, bad, replies: s.replies }); else b.right++;
    }
  }));
  const right = set.length - fails.length;
  console.log(`\n${name}: ${right}/${set.length} (${((100 * right) / set.length).toFixed(1)}%)`);
  console.table(by);
  for (const f of fails) console.log(f.id, JSON.stringify(f.turns), '\n   ', f.bad.join('; '), '\n   ', JSON.stringify(f.replies));
  summary[name] = { right, total: set.length, by };
  if (!url) {
    const m = withCost(await one(`select count(*)::int as contacted, count(*) filter (where tms->>'status'='REATTEMPT_SCHEDULED')::int as rescued, count(*)::int as templates,
      sum(tokens_in)::int as tokens_in, sum(tokens_out)::int as tokens_out, count(*) filter (where tokens_in>0)::int as used_model from conversations where id = any($1)`, [ids]));
    console.log(`model used in ${m.used_model} of ${m.contacted} conversations, cost per rescued shipment ₹${m.cost_per_rescue?.toFixed(2)}`);
    summary[name].cost = m;
  }
}
if (arg('save')) writeFileSync(new URL(`./results-${arg('save')}.json`, import.meta.url), JSON.stringify(summary, null, 2));
// Rules give the same answer every time, so a single new miss is a bug. The model may vary a little.
const MINIMUM = arg('rules') !== undefined ? { samples: 1, hard: 1, blind: 0.75 } : { samples: 0.99, hard: 0.9, blind: 0.75 };
const low = Object.entries(summary).filter(([name, r]) => r.right / r.total < MINIMUM[name]).map(([name]) => name);
if (low.length) console.log('\nBelow the minimum: ' + low.join(', '));
process.exit(low.length ? 1 : 0);
