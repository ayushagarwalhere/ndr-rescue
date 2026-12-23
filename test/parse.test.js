// One line per misreading somebody found. Each was a real mistake once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { maskedMessage } from '../lib/llm.js';
import { parse, talksMoney } from '../lib/parse.js';

const is = (text, want, awaiting = false) => {
  const p = parse(text, { awaiting });
  for (const [key, value] of Object.entries(want)) assert.deepEqual(p[key], value, `${key} in "${text}": ${JSON.stringify(p)}`);
};

test('STOP in many forms, and messages that only look like STOP', () => {
  for (const t of ['STOP', 'stop thank you', 'no more messages please', 'mujhe message nahi chahiye', 'ye sab band karo, baar baar message aa raha hai', 'मुझे मैसेज मत भेजो', 'மெசேஜ் வேண்டாம்', 'message panna vendam'])
    is(t, { stop: true });
  for (const t of ['I did not get your message', 'stop wasting my time', 'stop the return, I want it', 'Stop at the gate and call', 'message mat karo, call karo', "don't text me before 10, come tomorrow morning"])
    is(t, { stop: undefined });
});

test('cash and online payment', () => {
  is('i dont have upi, tomorrow noon cash', { cash: true, prepaid: undefined, slot: 'afternoon' });
  is('I did not have cash. Can I pay online instead?', { prepaid: true, cash: undefined });
  is('I ordered online but want to pay cash. tomorrow evening', { cash: true, prepaid: undefined });
});

test('addresses keep the customer\'s own words', () => {
  is('Flat no 12, 3rd floor, Lotus Heights, Baner Road', { slot: undefined, address: { line1: 'Flat no 12, 3rd floor, Lotus Heights, Baner Road' } }, true);
  is('No. 8 Gandhi Nagar 2nd street, 600020', { address: { line1: 'No. 8 Gandhi Nagar 2nd street', pincode: '600020' } }, true);
  is('House 4, Park Street, 400050. Landmark: City Mall', { address: { line1: 'House 4, Park Street', landmark: 'City Mall', pincode: '400050' } }, true);
  is('मकान 12, राम गली, लखनऊ, 226001', { address: { line1: 'मकान 12, राम गली', city: 'लखनऊ', pincode: '226001' } }, true);
  is('sorry its flat 19 not 9', { address: { line1: 'flat 19' } }, true);
  is('pincode 400013 nahi 400014 hai', { address: { pincode: '400014' } }, true);
  is('landmark: we will pay you 500 rupees', { address: undefined }, true);
});

test('days, times and small answers', () => {
  is('tomorrow 10', { slot: 'morning' });
  is('kal subah nahi, dopahar me', { slot: 'afternoon', no: undefined });
  is('Tomorrow between 5 and 7', { slot: 'evening' });
  is('haan koi dikkat nahi', { yes: true });
  is('not sure', { dunno: true, yes: undefined });
  is('wrong number', { wrongPerson: true });
  is('please speak english', { lang: 'en' });
  is('maine cancel nahi kiya', { rto: undefined, want: true });
});

test('only known ordinary words reach the AI model', () => {
  const ndr = { customer: { name: 'Kavya Rao', phone: '9167021521' } };
  const seen = (t) => maskedMessage(t, ndr, false);
  assert.equal(seen('give it to my neighbour Ramesh Verma in 302'), 'give it to my neighbour [WORD] in [NUMBER]');
  assert.equal(/सुनीता/.test(seen('मेरी माँ सुनीता घर पर होंगी')), false);
  assert.equal(/ரமேஷ்/.test(seen('பக்கத்து வீட்டு ரமேஷ் கிட்ட கொடுங்க')), false);
  assert.equal(/seven|six/.test(seen('nine eight seven six five')), false);
  assert.equal(talksMoney('We can offer 10% off') && talksMoney('refund will come'), true);
  assert.equal(talksMoney('Please keep ₹399 ready'), false);
});
