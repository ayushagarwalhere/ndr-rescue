// Reads one customer message with plain rules, in English, Hinglish, Hindi and Tamil.
// Addresses are ONLY read here, never by the AI model, so they never leave our server.
// `sure: false` means the rules are guessing and the AI model should have a look.
import { istDay } from './util.js';

const L = '\\p{L}\\p{M}\\p{N}';
// Latin and Hindi words must match whole; Tamil words take endings, so only their start is fixed.
const words = (latinHindi, tamil) => new RegExp(
  [latinHindi && `(?<![${L}])(?:${latinHindi})(?![${L}])`, tamil && `(?<![${L}])(?:${tamil})[${L}]*`].filter(Boolean).join('|'), 'giu');
const hit = (re, s) => { re.lastIndex = 0; return re.test(s); };

export const clean = (s) => String(s).normalize('NFC').replace(/[़‌‍]/g, '').normalize('NFC')
  .replace(/[०-९]/g, (d) => d.charCodeAt(0) - 0x966).replace(/[௦-௯]/g, (d) => d.charCodeAt(0) - 0xbe6)
  .replace(/[’‘`]/g, "'");
// Hindi patterns are written normally below and go through the same clean-up as the message.
const W = (lh, ta) => words(lh && clean(lh), ta && clean(ta));

// ---------- language ----------
const HINGLISH = W('hai|hain|hu|hoon|nahi|nahin|nhi|nai|kal|parso|parson|aaj|subah|shaam|sham|dopahar|haan|han|haa|karo|kar|karna|bhej|bhejo|do|dena|mujhe|mera|meri|mere|chahiye|theek|thik|sahi|galat|wapas|ghar|tha|thi|kya|kyun|kab|bhaiya|bhai|aao|aa|jao|ji|paas|yaar|mat|abhi|baad|se|ko|ka|ki|ke|toh|hum|aap|tum|band|bekaar|accha|acha|paise|kaun|batao|raha|rahe');
const TANGLISH = W('naalai|nalai|naalaiku|venum|vendum|vendam|vendaam|illa|illai|aama|aamaa|sari|kaalai|kalaila|maalai|madhiyam|anuppunga|vaanga|enaku|ennoda|naan|pannunga|pannala|irukku|mudiyuma|panam');
const ENGLISH = W("the|is|it|it's|i|i'm|my|please|want|need|tomorrow|today|come|deliver|delivery|can|you|your|not|don't|what|who|when|address|yes|will|would|this|that|ordered");
export function language(s) {
  if (/\p{Script=Tamil}/u.test(s)) return 'ta';
  if (/\p{Script=Devanagari}/u.test(s)) return 'hi';
  const count = (re) => new Set((s.match(re) || []).map((w) => w.toLowerCase())).size;
  const en = count(ENGLISH), hin = count(HINGLISH), tan = count(TANGLISH);
  if (tan > hin && tan >= en) return 'ta';
  if (hin && hin >= en) return 'hinglish';
  return en > 1 ? 'en' : null; // too short to tell: keep the language we were using
}

// ---------- day and slot ----------
const NUM = { one: 1, two: 2, three: 3, ek: 1, do: 2, teen: 3, 'एक': 1, 'दो': 2, 'तीन': 3 };
const DAYS = [
  ['sunday|sun|ravivar|itwar|रविवार|इतवार', 'ஞாயிறு|ஞாயிற்று'], ['monday|mon|somvar|somwar|सोमवार', 'திங்கள்|திங்கட்'], ['tuesday|tue|tues|mangalvar|mangalwar|मंगलवार', 'செவ்வாய்'],
  ['wednesday|wed|budhvar|budhwar|बुधवार', 'புதன்'], ['thursday|thu|thurs|guruvar|guruwar|गुरुवार|बृहस्पतिवार', 'வியாழ'], ['friday|fri|shukravar|shukrawar|शुक्रवार', 'வெள்ளி'],
  ['saturday|sat|shanivar|shaniwar|शनिवार', 'சனி'],
].map(([a, b]) => W(a, b));
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NOT_AFTER = new RegExp(`^(?:[^,.।!?;]*?)(?<![${L}])(?:nahi|nahin|nhi|nai|mat|not|won't|can't|cannot|no|नहीं|मत)(?![${L}])|^[^,.।!?;]*(?:முடியாது|வேண்டாம்|இல்லை|இருக்க மாட்டேன்)`, 'iu');
const NOT_BEFORE = /(?:not|don't|dont|can't|cannot|won't|instead of|except|mat aana|मत)\s+(?:\S+\s+){0,3}$/iu;

// Finds every mention, drops the ones the customer is ruling out ("kal nahi, parso"), keeps the last.
function choose(text, finders) {
  const found = [];
  let rest = text;
  for (const [re, value] of finders) rest = rest.replace(re, (...m) => {
    const at = typeof m.at(-1) === 'object' ? m.at(-3) : m.at(-2);
    const v = typeof value === 'function' ? value(m) : value;
    if (v == null) return m[0];
    found.push({ at, end: at + m[0].length, v });
    return ' '.repeat(m[0].length);
  });
  found.sort((a, b) => a.at - b.at);
  const kept = found.filter((f, i) => {
    const next = found[i + 1]?.at ?? text.length;
    const after = text.slice(f.end, next), before = text.slice(found[i - 1]?.end ?? 0, f.at).split(/[,.।!?;]/).pop();
    return !NOT_AFTER.test(after) && !NOT_BEFORE.test(before + (before.endsWith(' ') ? '' : ' '));
  });
  const values = [...new Set(kept.map((f) => f.v))];
  return { value: values.at(-1) ?? null, unsure: values.length > 1 || kept.length < found.length, any: found.length > 0, rest };
}

// inAddress: "14/2" and "2nd Cross" are house and street numbers there, not dates.
function findDay(s, now, inAddress = false) {
  const today = istDay(now), plus = (n) => istDay(now, n);
  const nextWeekday = (d) => plus((d - new Date(today + 'T00:00:00Z').getUTCDay() + 7) % 7);
  const calendar = (d, m) => {
    d = +d; if (d < 1 || d > 31) return null;
    for (let i = 0; i < 60; i++) { const x = plus(i); if (+x.slice(8) === d && (m == null || +x.slice(5, 7) === m)) return x; }
    return plus(60);
  };
  const month = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?(?![a-z])';
  return choose(s, [
    [W('(?:the )?day after(?: tomorrow| tmrw| tmr)?|overmorrow|parso|parson|parsu|परसों|परसो|naalai maru ?naal', 'நாளை மறுநாள்|நாளை மறு நாள்|நாளைக்கு மறுநாள்|நாளன்னைக்கு|மறுநாள்'), plus(2)],
    [W('tomorrow|tommorow|tomorow|tmrw|tmr|kal|kl|कल|naalai|nalai|naalaiku|naalaikku', 'நாளை'), plus(1)],
    [W('today|tonight|aaj|aj|आज|indru|innaiku', 'இன்று|இன்னைக்கு'), today],
    [W('(?:in|after) (\\d+|one|two|three) days?|(\\d+|ek|do|teen|एक|दो|तीन) (?:din|दिन) (?:baad|bad|ke baad|बाद|में|mein)'), (m) => { const n = NUM[(m[1] || m[2])?.toLowerCase()] ?? +(m[1] || m[2]); return Number.isFinite(n) ? plus(Math.min(n, 60)) : null; }],
    [W('next week|agle hafte|agle week|अगले हफ्ते|next month|agle mahine|अगले महीने', 'அடுத்த வாரம்|அடுத்த மாதம்'), plus(7)],
    ...DAYS.map((re, d) => [re, nextWeekday(d)]),
    [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${month}`, 'gi'), (m) => calendar(m[1], MONTHS.indexOf(m[2].toLowerCase()) + 1)],
    [new RegExp(`(?<![a-z])${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`, 'gi'), (m) => calendar(m[2], MONTHS.indexOf(m[1].toLowerCase()) + 1)],
    ...(inAddress ? [] : [[/(?<![\d/])(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?(?![\d/])/g, (m) => (+m[2] <= 12 ? calendar(m[1], +m[2]) : null)],
    [/(?<!\d)(\d{1,2})(?:st|nd|rd|th)(?![a-z])(?!\s*(?:cross|main|floor|stage|street|st|road|phase|block|lane|avenue))|(?<!\d)(\d{1,2})\s*(?:tarikh|tareekh|तारीख|ம் தேதி|தேதி)/giu, (m) => calendar(m[1] || m[2])]]),
  ]);
}

const hourSlot = (h, pm) => {
  h = +h; if (h > 24 || h < 1) return null;
  if (/a/i.test(pm || '')) h %= 12; else if (/p/i.test(pm || '')) h = (h % 12) + 12; else if (h < 9) h += 12;
  return h < 12 ? 'morning' : h < 16 ? 'afternoon' : 'evening';
};
function findSlot(s) {
  s = s.replace(/good\s+(morning|afternoon|evening|night)/gi, (m) => ' '.repeat(m.length));
  return choose(s, [
    [W('morning|mornin|subah|subha|subeh|सुबह|सवेरे|kaalai|kaalaila|kalaila|before noon', 'காலை'), 'morning'],
    [W('afternoon|noon|(?:post|after) lunch|dopahar|dophar|dopehar|दोपहर|lunch ?time|madhiyam|mathiyam', 'மதிய|பிற்பகல்|நண்பகல்'), 'afternoon'],
    [W('evening|evng|eve|shaam|sham|शाम|night|tonight|raat|रात|maalai|malai|saayangalam', 'மாலை|சாயங்கால|சாயந்திர|இரவு|ராத்திரி'), 'evening'],
    [/(?<!\d)(\d{1,2})(?::\d{2})?\s*(am|pm|a\.m\.?|p\.m\.?|o'?clock|ish|baje|bje|बजे|மணி)/giu, (m) => hourSlot(m[1], /^[ap]\.?m/i.test(m[2]) ? m[2] : '')],
    [/(?:after|by|around|before)\s+(\d{1,2})(?!\d)/gi, (m) => hourSlot(m[1])],
    [W('any ?time|whenever|kabhi bhi|कभी भी|poora din|full day|all day|whole day', 'எப்ப வேண்டுமானாலும்|எப்போது வேண்டுமானாலும்|எப்போ வேணும்னாலும்'), 'afternoon'],
  ]);
}

// ---------- address ----------
const CITIES = { 110: 'Delhi', 400: 'Mumbai', 411: 'Pune', 560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 500: 'Hyderabad', 226: 'Lucknow', 302: 'Jaipur', 800: 'Patna' };
export const cityOf = (pin) => CITIES[String(pin).slice(0, 3)];
const CITY = W('delhi|new delhi|mumbai|pune|bengaluru|bangalore|chennai|coimbatore|hyderabad|lucknow|jaipur|patna');
const NOUN = W("flat|plot|sector|apartments?|apts?|lane|cross|road|rd|street|st|nagar|colony|extension|extn|block|floor|tower|wing|phase|villa|society|residency|enclave|vihar|layout|marg|chowk|gali|mohalla|bhavan|bhawan|complex|building|bldg|stage|main road|h\\.?no|makaan|makan|salai|theru|puram|फ्लैट|प्लॉट|मकान|सेक्टर|गली|रोड|नगर|कॉलोनी|मोहल्ला|मार्ग|अपार्टमेंट|ब्लॉक|मंजिल", 'தெரு|சாலை|நகர்|பிளாட்|ஃபிளாட்|அடுக்கு');
const HOUSE = new RegExp(`(?:house|door|home|flat|plot|घर|मकान|வீட்டு|கதவு)\\s*(?:no|number|num|नंबर|எண்)?\\.?\\s*(?:is|hai|है)?\\s*[:#-]?\\s*(?:[a-z][-/]?)?\\d|^#?\\s*(?:[a-z]\\s?-?\\s?)?\\d+[-/]?[a-z0-9]*(?![${L}])`, 'iu');
const PIN_WORD = "(?:pin ?code|pin|postal code|zip|पिन ?कोड|पिन|பின்கோடு|பின் கோடு|பின்|அஞ்சல் குறியீடு)";
const NEAR_PRE = "(?:near ?by|near|next to|beside|behind|opposite|opp\\.?|in front of|landmark(?: is| hai)?|close to|लैंडमार्क|அடையாளம்)";
const NEAR_POST = "(?:ke paas(?: mein)?|ke pass|k paas|ke saamne|ke samne|ke peeche|ke piche|ke bagal(?: mein)?|के पास|के सामने|के पीछे|के बगल में|அருகில்|அருகே|பக்கத்தில்|எதிரில்|எதிரே|பின்னால்|பின்புறம்|kitta|pakkathula)";
const LEAD = new RegExp(`^(?:(?:we|i|have|has|moved|shifted|hi|hello|sorry|please|pls|actually|no|yes|haan|ok|okay|and|so|it is|it's|its|this is|the|my|our|mera|meri|naya|new|correct|right|sahi|full|complete|updated?|change|house number|deliver(?: it)?|send(?: it)?|bring(?: it)?|to|at|on|address|delivery address|pata|ghar ka|is|hai|मेरा|सही|पूरा|नया|पता|है|यह|என்|சரியான|முழு|புதிய|முகவரி|enga|en|no|is)(?![${L}])[\\s:,-]*)+`, 'iu');
// Sentences that talk about the address without giving one: "address galat hai", "house no is missing".
const ABOUT = W("wrong|incorrect|missing|incomplete|galat|गलत|अधूरा|kaat|update|change|adhura|tha", 'தவறு|தவறான|விடுபட்ட|மாற்ற');
const POLITE = W('please|pls|kindly|thanks|thank you|dhanyavaad|shukriya|bhaiya|bhai|sir|madam|sorry|hai|है|hi|hello|ok|haan|yes|deliver|bhejo|bhej do|aana|aao|come|deliver it|send it|is|it|and|aur|on|at|by|in|the|को|में|ko|mein|me|se');

export function findAddress(raw, awaiting) {
  let s = clean(raw).replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, ' '); // phone numbers are not addresses
  const out = {};
  const pins = [];
  s = s.replace(new RegExp(`(?:${PIN_WORD}\\s*(?:is|hai|है|no\\.?|number)?\\s*[:.-]?\\s*)?(?<![\\d₹])(\\d{3}[\\s-]?\\d{3})(?!\\d)(\\s*(?:nahi|nahin|not|नहीं))?`, 'giu'), (m, pin, not, at) => {
    const denied = not || /(?:not|nahi)\s*$/i.test(s.slice(0, at));
    if (!denied) pins.push(pin.replace(/\D/g, ''));
    return ' , ';
  });
  if (pins.length) out.pincode = pins.at(-1);
  s = s.replace(new RegExp(`(?:${PIN_WORD}\\s*(?:is|hai|है|no\\.?|number)?\\s*[:.-]?\\s*)(\\d{1,9})(?!\\d)|(?<![\\d₹])(\\d{5}|\\d{7,8})(?!\\d)`, 'giu'), (m, a, b) => { if (!out.pincode) out.badPin = a || b; return ' , '; });
  if (out.pincode?.startsWith('0')) { out.badPin = out.pincode; delete out.pincode; }

  const segs = s.replace(/\b(no|st|rd|dr|opp|h)\.(?=\s*\S)/gi, '$1 ').split(/[,;\n।|]+|[.!?:]+(?=\s|$)/).map((x) => x.trim()).filter(Boolean);
  const line = [], rest = [];
  let started = false;
  for (let seg of segs) {
    let m;
    if ((m = seg.match(new RegExp(`(?<![${L}])(${NEAR_PRE})\\s*[:-]?\\s+(?:to |the |a )?(.{2,60})$`, 'iu')))) {
      const [land, after] = splitTiming(m[2]);
      out.landmark = (/behind|opp|front/i.test(m[1]) ? m[1].replace(/\.$/, '') + ' ' : '') + land;
      if (after) rest.push(after);
      seg = seg.slice(0, m.index).trim();
    } else if ((m = seg.match(new RegExp(`^(.*?)\\s*(${NEAR_POST})(?![${L}])(.*)$`, 'iu')))) {
      const before = m[1].replace(LEAD, '').split(/\s+/);
      // No comma to tell the house from the landmark: the last two words are the landmark.
      const cut = before.length > 3 && hit(NOUN, m[1]) ? before.length - 2 : 0;
      out.landmark = before.slice(cut).join(' ');
      if (m[3].trim()) rest.push(m[3].trim());
      seg = before.slice(0, cut).join(' ');
    }
    if (!seg) continue;
    const house = HOUSE.test(seg.replace(LEAD, '')), noun = hit(NOUN, seg) || /\d+(st|nd|rd|th) (cross|main|floor|stage)/i.test(seg);
    const about = hit(ABOUT, seg) && !/\d/.test(seg);
    const [body, timing] = splitTiming(seg);
    const looksLikeTime = timing && !noun && !/\d{2,}/.test(body);
    if (!about && !looksLikeTime && (house || noun || (started && body.split(/\s+/).length <= 6 && !hit(INTENT_WORD, seg)))) {
      const c = body.match(CITY);
      if (c && body.replace(CITY, '').trim() === '') { out.city = c[0][0].toUpperCase() + c[0].slice(1).toLowerCase(); continue; }
      const text = (started ? body : body.replace(LEAD, '')).replace(/\s+(?:hai|है)$/iu, '').trim();
      if (text) { line.push(text); started = true; }
      if (timing) rest.push(timing);
    } else rest.push(seg);
  }
  // Only trust a house-looking phrase if the message is really about an address.
  const strong = out.pincode || out.badPin || out.landmark || awaiting || line.length > 1 || (line[0] && hit(NOUN, line[0]) && /\d/.test(line[0]));
  if (line.length && strong) out.line1 = line.join(', ').slice(0, 200);
  else if (line.length) return { ...out, rest: clean(raw) };
  if (out.landmark) out.landmark = out.landmark.replace(/^(?:is|hai)\s+/i, '').trim().slice(0, 100);
  return { ...out, rest: rest.join(', ') };
}
// "Hanuman temple tomorrow evening" -> ["Hanuman temple", "tomorrow evening"]
function splitTiming(seg) {
  const day = findDay(seg, Date.now(), hit(NOUN, seg)), slot = findSlot(day.rest);
  if (!day.any && !slot.any) return [seg, ''];
  let body = slot.rest;
  if (body.replace(POLITE, '').trim() === '') return ['', seg];
  return [body.replace(/\s+/g, ' ').replace(/\s+(?:deliver|please|on|at|by|in|ko|mein|and|aur|bhejo|bhej do|aa jao|come|pls)(?=\s|$)/gi, '').trim(), seg];
}

// ---------- everything else ----------
const YES = W("yes|yep|yeah|yup|ya|y|correct|right|ok|okay|okey|k|sure|confirm|confirmed|perfect|fine|go ahead|haan|haa|han|ha|haanji|ji|sahi|theek|thik|thk|bilkul|done|हाँ|हां|हा|जी|सही|ठीक|बिल्कुल|ओके|aama|aamaa|aamam|sari|seri|correct ah", 'ஆம்|ஆமா|சரி|ஓகே');
const NO = W("no|nope|nah|not correct|not right|nahi|nahin|nhi|nai|wrong|incorrect|galat|नहीं|नही|गलत|illa|illai", 'இல்லை|இல்ல|தவறு|தவறான');
const KEEP = W("(?:don't|dont|do not|never) (?:cancel|return)(?: it)?|cancel mat (?:karo|karna|kijiye)|(?:wapas|return) mat (?:karo|bhejo|karna)|रद्द मत|कैंसल मत|cancel panna(?:adhinga|dhinga)", 'ரத்து செய்ய வேண்டாம்|ரத்து செய்யாதீர்கள்');
const RTO = W("(?:don't|dont|do not|didn't|no longer|not) (?:want|need|wanted)(?: it| this)?|not interested|return (?:it|this|the|order|karo|kar do)|send (?:it )?back|take (?:it )?back|cancel(?:led)?|never ordered|(?:didn't|didnt|did not|haven't|have not|not) order(?:ed)?|not (?:mine|my (?:order|parcel|package))|no need|refuse|zaroorat nahi|zarurat nahi|nahi (?:chahiye|chaiye|chahie|lena|mangaya|mangwaya)|nhi chahiye|nahin chahiye|wapas|vapas|vapis|order (?:hi )?(?:nahi|nahin|nhi) (?:kiya|kia|diya)|रद्द|कैंसल|कैंसिल|वापस|(?:ज़रूरत|जरूरत) नहीं|नहीं (?:चाहिए|लेना|मंगाया|मंगवाया)|(?:ऑर्डर|आर्डर) (?:ही )?नहीं|vendam|vendaam|venam|order pannala|thiruppi", 'வேண்டாம்|தேவையில்லை|தேவை இல்லை|திருப்பி|திரும்ப அனுப்|ரத்து|ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல|கேன்சல்');
const NOT_ORDERED = W("never ordered|(?:didn't|didnt|did not|haven't|have not|not) order(?:ed)?|not (?:mine|my (?:order|parcel|package))|order (?:hi )?(?:nahi|nahin|nhi) (?:kiya|kia|diya)|नहीं (?:मंगाया|मंगवाया)|(?:ऑर्डर|आर्डर) (?:ही )?नहीं|order pannala", 'ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல');
const WANT = W("(?:i |still |yes )*(?:want|need) (?:it|this|the|my)|deliver again|re-?deliver|come again|try again|chahiye|चाहिए|venum|vendum", 'வேண்டும்|வேணும்');
const PREPAID = W("online|upi|gpay|google pay|phone ?pe|paytm|prepaid|pre-paid|payment link|pay ?link|link|net ?banking|(?:debit|credit) card|card se|ऑनलाइन|यूपीआई|लिंक|गूगल पे|फोनपे|पेटीएम", 'ஆன்லைன|யுபிஐ|லிங்க்|ஜிபே');
const CASH = W("cash|nakad|नकद|कैश", 'பணம்|ரொக்க');
const MONEY = W("discounts?|refund(?:ed)?|cash ?back|coupon|offer|(?:for |delivery )free|free (?:delivery|mein|me|gift)|muft|compensation|(?:kam|less) (?:karo|kar do|price)|price kam|reduce (?:the )?price|\\d+ ?% ?(?:off)?|छूट|डिस्काउंट|रिफंड|पैसे वापस|कम करो|मुफ्त|paise (?:wapas|vapas)|thallupadi", 'தள்ளுபடி|டிஸ்கவுண்ட்|ரீஃபண்ட்|ரீபண்ட்|பணத்தை திரு|பணம் திரு|இலவச');
const ABUSE = W("idiots?|stupid|useless|worst|go to hell|shut up|fools?|nonsense|rubbish|pathetic|fuck\\w*|f\\*+k|shit\\w*|bastards?|assholes?|bloody|morons?|bekaa?r|bewa?koof (?:ho|log|hai|insaan)|pagal|paagal|gadhe?|dimaag mat|dimag mat|dimaag kharab|chutiy\\w*|madarchod|bhenchod|behenchod|bc|mc|saal[ae]|haram\\w*|kutt[ae]|kamin\\w*|bakwas|pareshan|बेकार|पागल|परेशान|बकवास|हरामी|हरामखोर|कमीने|कुत्ते|साले|मूर्ख|गधे|बेवकूफ|दिमाग मत|loosu|muttal|waste fellow", 'பயனற்ற|தொல்லை|முட்டாள்|லூசு|பைத்திய|மோசமான|நாயே');
const STOP = W("unsubscribe|opt ?out|stop (?:it )?(?:sending|messaging|messages?|msgs?|texting|contacting|bhejna|karo|all)|(?:don't|dont|do not|never) (?:message|msg|text|contact|whatsapp)(?: me)?|(?:message|msg|messages|sms|whatsapp) (?:mat|band|bhejna band|karna band|na) ?(?:karo|kar do|bhejo|karna|kariye|kijiye)?|(?:मैसेज|संदेश|मेसेज) (?:मत|बंद|भेजना बंद|करना बंद)|remove (?:me|my number)|take me off|leave me alone|(?:dobara |phir )?(?:contact|sampark) mat|संपर्क (?:मत|न)|स्टॉप", 'செய்தி அனுப்பாதீர்கள்|மெசேஜ் அனுப்பாதீர்கள்|மெசேஜ் பண்ணாதீங்க|செய்தி அனுப்ப வேண்டாம்|மெசேஜ் அனுப்ப வேண்டாம்|செய்திகளை நிறுத்து|ஸ்டாப்');
const STOP_ALONE = /^\W*(?:please |pls |just )*(?:stop|रुको|बंद करो|band karo|நிறுத்து\S*)(?: (?:it|now|please|pls|this|stop|karo|कर दो))*\W*$/iu;
const HUMAN = W("(?:talk|speak) to (?:a |an |some|the |your )?(?:human|agent|person|someone|manager|executive|supervisor)|human|real person|customer care|call me|call back|call karo|phone karo|call kijiye|baat kara\\w*|baat karni|insaan|manager|(?:already|have) (?:received|got|delivered)|already (?:have|got) it|mil (?:gaya|chuka)|मिल गया|बात करनी|बात कराओ|कॉल करो|कॉल कीजिए", 'பேச வேண்டும்|பேசணும்|கால் பண்ணுங்க|அழைக்கவும்|கிடைத்துவிட்டது');
const QUESTION = W("who (?:is this|are you)|which (?:order|product|item|company)|what (?:order|product|item|is this|is it)|how much|scam|fraud|fake|kaun ho|kaun sa|konsa|kaunsa|kitna|kitne|kitni|कौन (?:हो|हैं|सा)|कौनसा|कितना|कितने|yaaru|evlo", 'யார் நீங்க|எவ்வளவு|எந்த ஆர்டர்|என்ன ஆர்டர்');
const THANKS = W("thanks?|thank you|thx|ty|dhanyavaad|dhanyawad|shukriya|great|nice|धन्यवाद|शुक्रिया|nandri|bye", 'நன்றி');
const OFFTOPIC = W("match|cricket|score|ipl|weather|mausam|joke|movie|song|news|recommend|good phone|accha phone|acha phone|मैच|क्रिकेट|मौसम|चुटकुला|अच्छा फोन", 'மேட்ச்|கிரிக்கெட்|வானிலை|நல்ல போன்|ஜோக்');
const DELIVER = W("deliver\\w*|come|send|bring|aao|aa|aana|aaiye|bhej\\w*|la|lao|available|free|home|ghar|works|theek|ok|आ|आना|आइए|भेज|भेजो|दे|लाओ|vaanga|anuppunga|kudunga", 'வா|அனுப்பு|கொடு|கொண்டு|டெலிவரி');
const ADDRESS_TALK = W("address|pata|पता|location|house number|ghar ka number", 'முகவரி|விலாச');
const ADDRESS_OK = W("(?:address|pata|पता) (?:is |to |तो |bilkul |already |ekdum )*(?:correct|right|fine|same|ok|sahi|theek|सही|ठीक)|same address|wahi address|usi address", 'முகவரி சரி');
const INTENT_WORD = new RegExp([RTO, PREPAID, MONEY, ABUSE, STOP, HUMAN, QUESTION, THANKS, WANT].map((r) => r.source).join('|'), 'iu');

export function parse(raw, { awaiting = false, now = Date.now() } = {}) {
  const text = clean(raw).trim();
  const p = { lang: language(text), sure: true };
  if (STOP_ALONE.test(text) || hit(STOP, text)) return { ...p, stop: true };

  const { rest, ...address } = findAddress(text, awaiting);
  if (address.line1 || address.landmark || address.pincode || address.badPin) p.address = address;
  let s = rest;
  if (hit(ADDRESS_OK, s)) p.addressOk = true;
  else if (!p.address && hit(ADDRESS_TALK, s)) p.addressTalk = true;

  const day = findDay(s, now), slot = findSlot(s);
  if (day.value) p.date = day.value;
  if (slot.value) p.slot = slot.value;
  if (day.unsure || slot.unsure) p.sure = false;

  if (hit(MONEY, s)) { p.money = true; s = s.replace(MONEY, ' '); }
  if (hit(KEEP, s)) { p.want = true; s = s.replace(KEEP, ' '); }
  const refused = hit(RTO, s);
  if (refused && !p.date) p.rto = hit(NOT_ORDERED, s) ? 'Customer says not ordered' : 'Customer does not want the order';
  if (refused && p.date) p.sure = false;
  if (hit(PREPAID, s) && !/online order|order online/i.test(s)) {
    p.prepaid = true;
    if (/(?:online|link|upi)[^,.]*(?:nahi|not|नहीं)|(?:nahi|not|can't|don't|नहीं)[^,.]*(?:online|upi|link|ऑनलाइन)/iu.test(s)) { p.prepaid = undefined; p.sure = false; }
  } else if (hit(CASH, s) && /ready|de dunga|dunga|de denge|will (?:pay|give|have|keep)|rakh|have (?:the )?cash|तैयार|दूंगा|दे देंगे|தயார்/iu.test(s)) p.want = true;
  if (!refused && hit(WANT, s)) p.want = true;
  if (hit(HUMAN, s)) p.human = true;
  if (hit(ABUSE, s)) p.abuse = true;
  if (!p.abuse && hit(QUESTION, s)) p.question = true;

  const yes = hit(YES, text), no = hit(NO, text), size = text.split(/\s+/).length;
  if (no && !p.rto) p.no = true; else if (yes && !p.rto) p.yes = true;
  if (/^\s*(?:👍|✅|🙏)+\s*$/u.test(text)) p.yes = true;
  if (hit(THANKS, s)) p.thanks = true;

  if (hit(OFFTOPIC, s) && !p.slot && !p.address) { p.offtopic = true; delete p.date; p.sure = false; }
  // "today" on its own inside a longer sentence may be about anything, not the delivery.
  if (p.date && !p.slot && size > 3 && !hit(DELIVER, s)) p.sure = false;

  const useful = p.address || p.date || p.slot || p.rto || p.prepaid || p.money || p.human || p.question || p.want || p.abuse || p.addressTalk || p.addressOk;
  if (!useful && !((p.yes || p.no || p.thanks) && size <= 5)) p.sure = false;
  if (p.rto && p.prepaid) p.sure = false;
  if (!p.address && size > 25) p.sure = false;
  return p;
}
