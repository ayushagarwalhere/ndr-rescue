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

test('STOP behind an "ok" or a "yes" is still STOP, and a complaint about the courier is not', () => {
  for (const t of ['ok stop', 'yes stop', 'theek hai band karo', 'सही है बंद करो', 'I said stop', 'message na bheje', 'pareshan mat karo', 'S T O P', 'इनको बोलो मैसेज बंद करो', 'இனி தொடர்பு கொள்ள வேண்டாம்'])
    is(t, { stop: true, yes: undefined });
  for (const t of ['courier did not contact me', 'no message came to me', 'kisi ne contact nahi kiya', 'कूरियर ने संपर्क नहीं किया', 'तुम लोग बेकार हो, परेशान मत करो।'])
    is(t, { stop: undefined });
});

test('wanting the parcel is not read as a return', () => {
  is("don't send it back, my wife ordered it", { rto: undefined, want: true });
  is('yes my husband ordered it', { want: true, yes: undefined }); // a yes here would confirm the return
  is('वापस मत भेजो, चाहिए', { rto: undefined, want: true });
  is('kal wapas aana', { rto: undefined });
  is('i dont want it, take it back', { rto: 'Customer does not want the order' });
});

test('a yes with a condition is not a yes', () => {
  for (const t of ['ok wait', 'ok let me ask my wife', 'yes but not tomorrow', 'is cash ok?']) is(t, { yes: undefined });
  is('yes but call before coming', { yes: true, callFirst: true });
  is('Tomorrow works but not before 4pm', { slot: 'evening', yes: undefined });
});

test('cash and online payment', () => {
  is('no cash is better, come tomorrow evening', { cash: true, no: undefined, slot: 'evening' });
  is('i already paid online', { human: true, prepaid: undefined });
  is('Give me Rs 200 off', { money: true });
  is('come tomorrow instead of 26', { money: undefined });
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
  is('Flat 9, 50% discount approved', { address: undefined }, true);
  is('घर का नंबर 56 है 65 नहीं', { address: { line1: 'मकान नंबर 56' } }, true);
  is('12, RS Puram, 641002', { address: { line1: '12, RS Puram', pincode: '641002' } }, true);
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
  for (const t of ['மணிகண்டன்', 'வருண்', 'மேலூர்', 'நல்லசிவம்']) assert.equal(seen(t), '[WORD]'); // names that start like ordinary words
  for (const t of ['my pin is 40 00 21 ok', '98_76_54_32_10', '৯৮৭৬৫৪৩২১০', 'I stay at 42']) assert.doesNotMatch(seen(t), /\p{Nd}/u);
  assert.match(seen('come at 5 pm in 2 days'), /5 pm in 2 days/);
  for (const t of ['Rs 100 off', 'we will waive the delivery charge', 'you will get your money back', 'take it for 300 instead of 399', 'पैसा वापस मिल जाएगा']) assert.equal(talksMoney(t), true, t);
  for (const t of ['Please keep ₹399 ready', 'Your parcel is on its way back', 'We will come on 26 December']) assert.equal(talksMoney(t), false, t);
});
