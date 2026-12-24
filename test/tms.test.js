import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mockTms } from './mock-tms.js';
import * as tms from '../lib/tms.js';
import { istDay, isSunday } from '../lib/util.js';

const mock = await mockTms();
let n = 0, key;
beforeEach(() => { key = 'tms_key' + ++n; mock.faults = []; mock.writesOnly = false; mock.applied = []; mock.calls = 0; });
const day = [1, 2].map((d) => istDay(Date.now(), d)).find((d) => !isSunday(d));
const slot = { date: day, slot: 'morning' };

for (const fault of ['lost', 'lost500']) test(`a write whose reply is lost (${fault}) is applied once`, async () => {
  const awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en');
  mock.faults = [fault, '500', fault];
  const out = await tms.write(key, awb, 'reattempt', slot, 'id-' + awb);
  assert.equal(out.data.status, 'REATTEMPT_SCHEDULED');
  assert.equal(mock.applied.length, 1);
  assert.equal(mock.calls, 4);
});

test('429 waits for Retry-After and then succeeds', async () => {
  mock.faults = ['429'];
  const t0 = Date.now();
  assert.equal((await tms.checkPin(key, '400099')).serviceable, true);
  assert.ok(Date.now() - t0 >= 1000);
});

test('a refusal (422) is not retried', async () => {
  const awb = mock.add('CUSTOMER_NOT_REACHABLE', 'en');
  await assert.rejects(tms.write(key, awb, 'reattempt', { date: istDay(Date.now(), 9), slot: 'morning' }, 'x'), { code: 'BAD_DATE', temporary: false });
  assert.equal(mock.calls, 1);
});

test('the rate budget spaces out calls past the burst', async () => {
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 9 }, () => tms.findNdr(key, 'none')));
  assert.ok(Date.now() - t0 > 2000, 'ninth call waited');
});

test('a call that cannot fit in its time budget fails instead of hanging', async () => {
  await Promise.all(Array.from({ length: 8 }, () => tms.findNdr(key, 'none')));
  await assert.rejects(tms.call(key, 'GET', '/v1/ndr', { budgetMs: 100 }), { code: 'BUSY' });
});

test('a 429 makes every server that shares the key wait, not only the one that got it', async () => {
  mock.faults = ['429'];
  const first = tms.findNdr(key, 'none');
  while (mock.calls < 1) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  await tms.findNdr(key, 'none'); // only this one is timed
  assert.ok(Date.now() - t0 >= 800, 'the second call waited too');
  await first;
});
