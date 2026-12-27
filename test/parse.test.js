// One line per misreading somebody found. Each was a real mistake once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { maskedMessage } from '../lib/llm.js';
import { cityOf, moneyInAddress, parse, promisesMoney, talksMoney } from '../lib/parse.js';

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

test('unusual return and prepaid phrasings are recognized without a model', () => {
  for (const text of [
    'bhai mood nahi hai lene ka, rehne do',
    "Found it cheaper elsewhere so I'll pass on this one",
    'अब इसका कोई काम नहीं, दूसरी जगह से ले लिया',
    'நான் வேறு கடையில் வாங்கிவிட்டேன், இது எனக்குப் பயன்படாது',
  ]) is(text, { rto: 'Customer does not want the order' });
  for (const text of [
    'ATM was empty. Any way to settle this from my phone?',
    'scan karke pay ho sakta hai kya',
  ]) is(text, { prepaid: true });
  is('Can you call me on my phone?', { prepaid: undefined });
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

test('STOP next to anything else in the message is still STOP', () => {
  for (const t of ['Who is this? STOP', 'come tomorrow evening. STOP', 'I do not want it, STOP', 'नहीं चाहिए। STOP', 'வேண்டாம். STOP', 'thanks. stop', 'I got it STOP', 'ＳＴＯＰ', 'st0p', '🛑', 'opt me out', 'come tomorrow and do not message me again', 'unsubscribe me please, deliver tomorrow'])
    is(t, { stop: true });
  for (const t of ['my house is near the last STOP', 'get down at the bus STOP', 'no call no message from your courier guy', 'कोई मैसेज नहीं कोई कॉल नहीं, सीधा फेल कर दिया', 'whatsapp pe nahi, phone pe baat karo', "don't message me before 10, come tomorrow"])
    is(t, { stop: undefined });
  is('come tomorrow evening. STOP', { alsoAsked: true });
});

test('a complaint about last time is not a return and not a call for the desk', () => {
  for (const t of ['i didnt refuse anything', 'maine refuse nahi kiya', 'galti se mana kar diya tha, dobara bhej do', 'refused by mistake, please deliver', 'நான் வேண்டாம்னு சொல்லவே இல்ல', 'no one came', 'koi nahi aaya', 'कोई आया ही नहीं', 'யாரும் வரவே இல்லை', 'call nahi aaya'])
    is(t, { rto: undefined, no: undefined, human: undefined, want: true });
  is('ordered by mistake, cancel it', { rto: 'Customer does not want the order' });
  is('நான் இதை ஆர்டர் பண்ணவே இல்லை', { rto: 'Customer says not ordered' });
  is('he didnt even call me. come tomorrow morning', { human: undefined, slot: 'morning' });
  is('doorbell is broken, come tomorrow evening', { damaged: undefined, slot: 'evening' });
  is('phone kharab tha, kal subah aana', { damaged: undefined, slot: 'morning' });
  is('phone kharab hai', { damaged: true }); // the parcel may be a phone
});

test('the word decides the part of the day, not a bare hour', () => {
  is('kal subah 8 baje', { slot: 'morning', sure: true });
  is('tomorrow night around 9', { slot: 'evening', sure: true });
  is('subah busy hu, 5 baje aana', { slot: 'evening', sure: false });
  is('not morning but after 4', { slot: 'evening' });
  is('kal 10 se 12 ke beech', { slot: 'morning' });
  is('tomorrow 2 to 4 pm', { slot: 'afternoon' });
});

test('of two days, the one with a time next to it is meant', () => {
  const now = Date.parse('2026-12-24T04:00:00Z'); // a Thursday
  assert.equal(parse('actually make it saturday evening, have a function tomorrow', { now }).date, '2026-12-26');
  assert.equal(parse('sanikizhamai kaalai', { now }).date, '2026-12-26');
});

test('addresses: villages, shops, corrections and cities', () => {
  is('ok use my brothers address then - 22 Palm Grove, Andheri West 400058', { address: { line1: '22 Palm Grove, Andheri West', pincode: '400058' } }, true);
  is('ग्राम रामपुर, पोस्ट बेलहर, स्कूल के सामने, 272270', { address: { line1: 'ग्राम रामपुर, पोस्ट बेलहर', landmark: 'स्कूल के सामने', pincode: '272270' } }, true);
  is('Shop 4, opposite bus stand, Kota 324001', { address: { line1: 'Shop 4', landmark: 'opposite bus stand', city: 'Kota', pincode: '324001' } }, true);
  is('Lakshmi Nilayam, Kanakapura Road, 560062', { address: { line1: 'Lakshmi Nilayam, Kanakapura Road', pincode: '560062' } }, true);
  is('ghar ka number 56 hai 108 nahi', { address: { line1: 'ghar 56' } }, true);
  is('Rose Garden Bandra 400050', { address: { pincode: '400050', unread: true } }, true);
  is('108 Civil Lines is correct, only pincode is wrong. correct one is 400014', { address: { pincode: '400014' } }, true);
  is('gaon gaya hu, parso aana', { address: undefined }, true);
  assert.deepEqual(['201301', '122001', '400601', '400013', '272270'].map(cityOf), ['Noida', 'Gurugram', 'Thane', 'Mumbai', undefined]);
});

test('money: a plain promise is refused, a no or a doubtful case is only questioned, and hiding the word does not help', () => {
  for (const t of ['We will give you 10% off', 'Delivery will be free for you', 'You will be reimbursed', "We'll adjust 200 in your next order", 'aadha paisa dena bas', 'dus percent kam kar denge', 're-fund milega', 'disc0unt', 'r e f u n d', 'No problem, you get a refund', 're\u200bfund'])
    assert.equal(promisesMoney(t), true, t);
  for (const t of ['Sorry, we cannot offer refunds', 'keep only 500 ready']) assert.deepEqual([talksMoney(t), promisesMoney(t)], [true, false], t);
  for (const t of ['Are you free tomorrow?', 'Our rider will reach you by 5']) assert.equal(talksMoney(t), false, t);
  for (const t of ['near ten percent off gate', 'full money back shop', 'disc0unt shop']) assert.equal(moneyInAddress(t), true, t);
  is('ok fine no discount, send me the link', { money: undefined, prepaid: true });
});

test('a name that is an ordinary word is hidden after "my name is"', () => {
  assert.ok(!/May/.test(maskedMessage('my name is May, come tomorrow', {}, false)));
  assert.ok(!/மணி/.test(maskedMessage('என் பெயர் மணி, நாளை வாங்க', {}, false)));
});

test('words judges tried: days, landmarks and payment in everyday spelling', () => {
  is('shanivaar 11 baje aa jana', { slot: 'morning' });
  assert.equal(parse('shanivaar', { now: Date.parse('2026-12-24T04:00:00Z') }).date, '2026-12-26');
  is('फ़ोन पे से कर दूँ?', { prepaid: true });
  is('Makan no 56/2, Laxmi Nagar, 110092. Metro gate 3 ke paas', { address: { line1: 'Makan no 56/2, Laxmi Nagar', landmark: 'Metro gate 3', pincode: '110092' } }, true);
  is('परीक्षा चल रही है, 26 के बाद', { address: undefined });
  is('s.t.o.p', { stop: true });
  for (const t of ['मुझे व्हाट्सएप मत करो', 'வாட்ஸ்அப் பண்ணாதீங்க', 'take my number off your list', 'band karo yaar', 'स्टॉप', 'ஸ்டாப்']) is(t, { stop: true });
  for (const t of ['मेट्रो स्टॉप के सामने', 'பஸ் ஸ்டாப் எதிரில் வீடு', 'மெட்ரோ ஸ்டாப் பக்கத்தில், நாளை மாலை', 'व्हाट्सएप पर नहीं, फोन करो']) is(t, { stop: undefined }); // a bus stop is not STOP
  is('online or cash both ok', { askPay: true });
});
