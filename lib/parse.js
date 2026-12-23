// Reads one customer message with plain rules, in English, Hinglish, Hindi and Tamil.
// Addresses are ONLY read here, never by the AI model, so they never leave our server.
// `sure: false` means the rules are guessing and the AI model should have a look.
import { istDay } from './util.js';
import { COMMON, ROMAN_TAMIL, TAMIL_ENDING, TAMIL_STEMS } from './words.js';

// How to read the long patterns: each is a list of ways to say ONE thing, separated by "|".
//   W('kal|tomorrow', 'நாளை') matches "kal" or "tomorrow" as whole words, or a Tamil word starting with "நாளை".
//   (?: ... ) groups, ? means "may be missing", \\w* means "any ending", (?! ... ) means "but not if this follows".
// To teach the agent a new way to say something, add it to the right list and add the sentence to test/parse.test.js.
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
const HINGLISH = W('hai|hain|hu|hoon|nahi|nahin|nhi|nai|kal|parso|parson|aaj|subah|shaam|sham|dopahar|haan|han|haa|karo|kar|karna|bhej|bhejo|dena|mujhe|mera|meri|mere|chahiye|theek|thik|sahi|galat|wapas|ghar|tha|thi|kya|kyun|kab|bhaiya|bhai|aao|aa|jao|ji|paas|yaar|mat|abhi|baad|se|ko|ka|ki|ke|toh|hum|aap|tum|band|bekaar|accha|acha|paise|kaun|batao|raha|rahe');
const TANGLISH = W('naalai|nalai|naalaiku|venum|vendum|vendam|vendaam|illa|illai|aama|aamaa|sari|kaalai|kalaila|maalai|madhiyam|anuppunga|vaanga|enaku|ennoda|naan|pannunga|pannala|irukku|mudiyuma|panam');
const ENGLISH = W("the|is|it|it's|i|i'm|my|please|want|need|tomorrow|today|come|deliver|delivery|can|you|your|not|don't|what|who|when|address|yes|if|get|pay|order|parcel|why|how|will|would|this|that|ordered");
// Asking for a language beats writing in another one.
const ASKED_LANGUAGE = [['en', 'english|अंग्रेजी|ஆங்கில'], ['hi', 'hindi|हिंदी|हिन्दी|இந்தி'], ['ta', 'tamil|तमिल|தமிழ']]
  .map(([lang, name]) => [lang, new RegExp(`(?:in|speak|talk|write)\\s+(?:in\\s+)?(?:${name})|(?:${name})\\S*\\s*(?:please|mein|me|la|only|में)(?!\\p{L})|தமிழில்`, 'iu')]);
export function language(s) {
  const asked = ASKED_LANGUAGE.find(([lang, re]) => re.test(s) && (lang === 'ta' || !/தமிழில்/.test(s)));
  if (asked) return asked[0];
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
  ['sunday|sun|ravivar|itwar|nyayiru|gnayiru|रविवार|इतवार', 'ஞாயிறு|ஞாயிற்று'], ['monday|mon|somvar|somwar|thingal|सोमवार', 'திங்கள்|திங்கட்'], ['tuesday|tue|tues|mangalvar|mangalwar|sevvai|मंगलवार', 'செவ்வாய்'],
  ['wednesday|wed|budhvar|budhwar|budhan|बुधवार', 'புதன்'], ['thursday|thu|thurs|guruvar|guruwar|viyazhan|viyalan|गुरुवार|बृहस्पतिवार', 'வியாழ'], ['friday|fri|shukravar|shukrawar|velli|शुक्रवार', 'வெள்ளி'],
  ['saturday|sat|shanivar|shaniwar|sani|शनिवार', 'சனி'],
].map(([a, b]) => W(a, b));
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NOT_AFTER = new RegExp(`^(?:[^,.।!?;]*?)(?<![${L}])(?:nahi|nahin|nhi|nai|mat|not|won't|can't|cannot|no|mudiyadh?u|mudiyathu|venam|vendam|नहीं|मत|was|were|tha|thi|था|थी|थे|ke alawa|के अलावा|chhod kar)(?![${L}])|^[^,.।!?;]*(?:முடியாது|வேண்டாம்|இல்லை|இருக்க மாட்டேன்)`, 'iu');
const NOT_BEFORE = /(?:not|don't|dont|can't|cannot|won't|instead of|except|mat aana|मत|came|came here)\s+(?:\S+\s+){0,3}$/iu;

// "kal subah nahi" rules out the morning, not tomorrow.
const SLOT_DENIED = /(?:subah|shaam|sham|dopahar|raat|morning|afternoon|evening|सुबह|शाम|दोपहर|காலை|மாலை|மதியம்)\s+(?:nahi|nahin|nhi|not|mat|नहीं|मत|வேண்டாம்|முடியாது)/giu;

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

const DAY_WORDS = [ // day after tomorrow, tomorrow, today
  W('(?:the )?day after(?: tomorrow| tmrw| tmr)?|overmorrow|parso|parson|parsu|परसों|परसो|naalai maru ?naal|naa?la(?:i|n)?naikku', '(?:ரெண்டு|இரண்டு) நாள் (?:கழிச்சு|கழித்து)|நாளை மறுநாள்|நாளை மறு நாள்|நாளைக்கு மறுநாள்|நாளன்னைக்கு|மறுநாள்'),
  W('tomorrow|tommorow|tomorow|tmrw|tmr|kal|kl|कल|naalai|nalai|naalaiku|naalaikku|nalaiku|nalaikku|nalaiki|naalaiki', 'நாளை'),
  W('today|tonight|aaj|aj|आज|indru|innaiku', 'இன்று|இன்னைக்கு'),
];
const SLOT_WORDS = [ // morning, afternoon, evening
  W('morning|mornin|subah|subha|subeh|सुबह|सवेरे|kaalai|kaalaila|kalaila|before (?:noon|lunch)|mrng|mornings|first half', 'காலை'),
  W('afternoons?|second half|noon|(?:post|after) lunch|dopahar|dopahr|dophar|dopehar|दोपहर|lunch ?time|madhiyam|mathiyam', 'மதிய|பிற்பகல்|நண்பகல்'),
  W('evening|evenings|evng|evning|evenin|eving|eve|shaam|sham|शाम|night|tonight|raat|रात|maalai|malai|saayangalam', 'மாலை|சாயங்கால|சாயந்திர|இரவு|ராத்திரி'),
];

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
  return choose(s.replace(SLOT_DENIED, (m) => ' '.repeat(m.length)), [
    [DAY_WORDS[0], plus(2)],
    [DAY_WORDS[1], plus(1)],
    [DAY_WORDS[2], today],
    [W('(?:in|after) (\\d+|one|two|three) days?|(\\d+|ek|do|teen|एक|दो|तीन) (?:din|दिन) (?:baad|bad|ke baad|बाद|में|mein)'), (m) => { const n = NUM[(m[1] || m[2])?.toLowerCase()] ?? +(m[1] || m[2]); return Number.isFinite(n) ? plus(Math.min(n, 60)) : null; }],
    [W('next week|agle hafte|agle week|अगले हफ्ते|next month|agle mahine|अगले महीने', 'அடுத்த வாரம்|அடுத்த மாதம்'), plus(7)],
    ...DAYS.map((re, d) => [re, nextWeekday(d)]),
    [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${month}`, 'gi'), (m) => calendar(m[1], MONTHS.indexOf(m[2].toLowerCase()) + 1)],
    [/(?<!\p{L})on (?:the )?(\d{1,2})(?!\s*(?:am|pm|baje|bje|\d|[:/-]))(?!\p{L})/giu, (m) => (inAddress ? null : calendar(m[1]))],
    [new RegExp(`(?<![a-z])${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`, 'gi'), (m) => calendar(m[2], MONTHS.indexOf(m[1].toLowerCase()) + 1)],
    ...(inAddress ? [] : [[/(?<![\d/])(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?(?![\d/])(?!\s*(?:am|pm|baje|bje|बजे|மணி|o'?clock))/giu, (m) => { const x = +m[2] <= 12 ? calendar(m[1], +m[2]) : null; return x === plus(60) ? null : x; }],
    [/(?<!\d)(\d{1,2})(?:st|nd|rd|th)(?![a-z])(?!\s*(?:cross|main|floor|stage|street|st|road|phase|block|lane|avenue))|(?<!\d)(\d{1,2})\s*(?:ko(?!\p{L})|को|tarikh|tareekh|तारीख|ம் தேதி|தேதி)/giu, (m) => calendar(m[1] || m[2])]]),
  ]);
}

const hourSlot = (h, pm) => {
  h = +h; if (h > 24 || h < 1) return null;
  if (/a/i.test(pm || '')) h %= 12; else if (/p/i.test(pm || '')) h = (h % 12) + 12; else if (h < 9) h += 12;
  return h < 12 ? 'morning' : h < 16 ? 'afternoon' : 'evening';
};
// "चार बजे", "paanch baje": hours written as words.
const HOURS = ['ek', 'do', 'teen', 'char|chaar', 'paanch|panch', 'chhe|che|chhah', 'saat', 'aath', 'nau', 'das', 'gyarah', 'barah'];
const HOURS_HI = ['एक', 'दो', 'तीन', 'चार', 'पांच|पाँच', 'छह|छः|छे', 'सात', 'आठ', 'नौ', 'दस', 'ग्यारह', 'बारह'];
const HOUR_WORDS = HOURS.map((h, i) => new RegExp(`(?<!\\p{L})(?:${h}|${HOURS_HI[i]})(?=\\s+(?:baje|bje|बजे))`, 'giu'));
function findSlot(s) {
  HOUR_WORDS.forEach((re, i) => { s = s.replace(re, i + 1); });
  s = s.replace(/good\s+(morning|afternoon|evening|night)/gi, (m) => ' '.repeat(m.length));
  return choose(s, [
    [SLOT_WORDS[0], 'morning'],
    [SLOT_WORDS[1], 'afternoon'],
    [SLOT_WORDS[2], 'evening'],
    [/(?<!\d)(\d{1,2})(?::\d{2})?\s*(am|pm|a\.m\.?|p\.m\.?|o'?clock|ish|baje|bje|बजे|மணி)/giu, (m) => hourSlot(m[1], /^[ap]\.?m/i.test(m[2]) ? m[2] : '')],
    [/(?<!\p{L})(?:after|by|around|before|at|between|btw|btwn)\s+(\d{1,2})(?!\d)/giu, (m) => hourSlot(m[1])],
    [W('any ?time|whenever|kabhi bhi|कभी भी|poora din|full day|all day|whole day', 'எப்ப வேண்டுமானாலும்|எப்போது வேண்டுமானாலும்|எப்போ வேணும்னாலும்'), 'afternoon'],
  ]);
}

// ---------- address ----------
const CITIES = { 110: 'Delhi', 400: 'Mumbai', 411: 'Pune', 560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 500: 'Hyderabad', 226: 'Lucknow', 302: 'Jaipur', 800: 'Patna' };
export const cityOf = (pin) => CITIES[String(pin).slice(0, 3)];
const CITY = W('delhi|new delhi|mumbai|pune|bengaluru|bangalore|chennai|coimbatore|hyderabad|lucknow|jaipur|patna|दिल्ली|मुंबई|पुणे|बेंगलुरु|बैंगलोर|चेन्नई|कोयंबटूर|हैदराबाद|लखनऊ|जयपुर|पटना|சென்னை|கோயம்புத்தூர்|கோவை|மும்பை|பெங்களூரு|பெங்களூர்|டெல்லி|ஹைதராபாத்');
const NOUN = W("flat|plot|sector|apartments?|apts?|lane|cross|road|rd|street|st|nagar|colony|extension|extn|block|floor|tower|wing|phase|villa|society|residency|enclave|vihar|layout|marg|chowk|gali|mohalla|bhavan|bhawan|complex|building|bldg|stage|main road|h\\.?no|makaan|makan|salai|theru|puram|फ्लैट|प्लॉट|मकान|सेक्टर|गली|रोड|नगर|कॉलोनी|मोहल्ला|मार्ग|अपार्टमेंट|ब्लॉक|मंजिल", 'தெரு|சாலை|நகர்|பிளாட்|ஃபிளாட்|அடுக்கு');
const CITY_AT_END = new RegExp(`[\\s,-]*(?:${CITY.source})[\\s-]*$`, 'iu');
const HOUSE = new RegExp(`(?:house|door|home|ghar|flat|plot|घर|मकान|வீட்டு|கதவு|எண்)\\s*(?:no|number|num|नंबर|எண்)?\\.?\\s*(?:is|hai|है)?\\s*[:#-]?\\s*(?:[a-z][-/]?)?\\d|^#?\\s*(?:[a-z]\\s?-?\\s?)?\\d+[-/]?[a-z0-9]*(?![${L}])`, 'iu');
const PIN_WORD = "(?:pin ?code|pin|postal code|zip|पिन ?कोड|पिन|பின்கோடு|பின் கோடு|பின்|அஞ்சல் குறியீடு)";
const NEAR_PRE = "(?:near ?by|near|next to|beside|behind|opposite|opp\\.?|in front of|landmark(?: is| hai)?|close to|लैंडमार्क|அடையாளம்)";
const NEAR_POST = "(?:ke paas(?: mein)?|ke pass|k paas|ke saamne|ke samne|ke peeche|ke piche|ke bagal(?: mein)?|के पास|के सामने|के पीछे|के बगल में|அருகில்|அருகே|பக்கத்தில்|எதிரில்|எதிரே|பின்னால்|பின்புறம்|kitta|pakkathula)";
const FINE = /(?<!\p{L})(?:(?:is|are) (?:correct|right|fine|the same|wrong)|(?:correct|right|new) one is|sahi hai|galat hai|सही है|गलत है)(?!\p{L})/iu;
const LEAD = new RegExp(`^(?:(?:we|i|have|has|moved|shifted|hi|hello|sorry|please|pls|actually|no(?!\\.?\\s*\\d)|yes|haan|ok|okay|and|so|but|lekin|it is|it's|its|this is|the|my|our|mera|meri|naya|new|correct|right|sahi|full|complete|updated?|change|house number|deliver(?: it)?|send(?: it)?|bring(?: it)?|to|at|on|address|delivery address|pata|ghar ka|is|hai|मेरा|सही|पूरा|नया|पता|है|यह|என்|சரியான|முழு|புதிய|முகவரி|enga|en|is)(?![${L}])[\\s:,-]*)+`, 'iu');
// Sentences that talk about the address without giving one: "address galat hai", "house no is missing".
const ABOUT = W("wrong|incorrect|missing|incomplete|galat|गलत|अधूरा|kaat|update|change|adhura|tha", 'தவறு|தவறான|விடுபட்ட|மாற்ற');
const POLITE = W('please|pls|kindly|thanks|thank you|dhanyavaad|shukriya|bhaiya|bhai|sir|madam|sorry|hai|है|hi|hello|ok|haan|yes|deliver|bhejo|bhej do|aana|aao|come|deliver it|send it|is|it|and|aur|on|at|by|in|the|को|में|ko|mein|me|se');

// Our replies repeat the address, so it must not carry an offer of money.
export const moneyInAddress = (s) => hit(MONEY, s) || /₹|%|\brs\.? ?\d|\b(?:rupees?|pay|paid|cashback|guaranteed?)\b|रुपय|रुपए|ரூபாய்/i.test(s);
export function findAddress(raw, awaiting) {
  let s = clean(raw).replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, ' '); // phone numbers are not addresses
  const out = {};
  const pins = [];
  s = s.replace(new RegExp(`(?:${PIN_WORD}\\s*(?:is|hai|है|no\\.?|number)?\\s*[:.-]?\\s*)?(?<![\\d₹])(\\d{3}[\\s-]?\\d{3})(?!\\d)(\\s*(?:nahi|nahin|not(?!\\s*\\d)|नहीं))?`, 'giu'), (m, pin, not, at) => {
    const denied = not || /(?:not|instead of)\s*$/i.test(s.slice(0, at));
    if (!denied) pins.push(pin.replace(/\D/g, ''));
    return ' , ';
  });
  if (pins.length) out.pincode = pins.at(-1);
  s = s.replace(new RegExp(`(?:${PIN_WORD}\\s*(?:is|hai|है|no\\.?|number)?\\s*[:.-]?\\s*)(\\d{1,9})(?!\\d)|(?<![\\d₹])(\\d{5}|\\d{7,8})(?!\\d)`, 'giu'), (m, a, b) => { if (!out.pincode) out.badPin = a || b; return ' , '; });
  if (out.pincode?.startsWith('0')) { out.badPin = out.pincode; delete out.pincode; }

  s = s.replace(/(landmark|लैंडमार्क|அடையாளம்)\s*[:-]\s*/giu, '$1 ')
    .replace(/(?<!\p{L})(flat|house|plot|door|ghar)(?: ka (?:number|no\.?)| number)\s*(?:is|to|hai|:)?\s*(?=\S*\d)/giu, '$1 ')
    .replace(/(\d\S*)\s+not\s+\S*\d\S*/gi, '$1') // "flat 19 not 9"
    .replace(/\S*\d\S*\s+(?:nahi|nahin|nhi)\s+(\S*\d\S*)/gi, '$1') // "9 nahi 19"
    .replace(/(\d\S*) hai ghar ka (?:number|no)/gi, '$1')
    .replace(/(?:घर|मकान) का (?:नंबर|नम्बर) (\d\S*)(?: है)?(?: \S*\d\S* नहीं)?/gu, 'मकान नंबर $1');
  const segs = s.split(/[,;\n।|]+|(?<!(?<!\p{L})(?:no|st|rd|dr|opp|h))[.!?:]+(?=\s|$)/iu).map((x) => x.trim()).filter(Boolean);
  const line = [], rest = [];
  let started = false;
  for (let seg of segs) {
    let m;
    if (hit(FINE, seg)) { rest.push(seg); continue; } // "108 Civil Lines is correct", "correct one is"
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
  if (line.length && strong) {
    out.line1 = line.join(', ').slice(0, 200);
    const short = out.line1.replace(CITY_AT_END, '');
    if (/\d/.test(short)) out.line1 = short; // the city has its own field
    if (moneyInAddress(out.line1)) delete out.line1;
  }
  else if (line.length) return { ...out, rest: clean(raw) };
  if (out.landmark) {
    out.landmark = out.landmark.replace(/^(?:is|hai)\s+/i, '').trim().slice(0, 100);
    // "koi landmark nahi hai" names no place, and nobody gets to plant an offer of money in our replies.
    const named = out.landmark.replace(NO, '').replace(/(?<!\p{L})(?:hai|है|koi|कोई|any|there|is|here|ke|paas|me|you|home)(?!\p{L})/giu, '');
    if (moneyInAddress(out.landmark) || !/[\p{L}\p{M}]{2}/u.test(named)) delete out.landmark;
  }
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
// "haan sahi hai"
const YES = W("yes|yess+|looks good|sounds good|all good|absolutely|great|that's right|thats right|yep|yeah|yup|ya|y|correct|right|ok|okay|okey|k|sure|confirm|confirmed|perfect|fine|go ahead|haan|haa|han|ha|haanji|ji|sahi|theek|thik|thk|bilkul|done|हाँ|हां|हा|जी|सही|ठीक|बिल्कुल|ओके|aama|aamaa|aamam|sari|seri|correct ah", 'ஆம்|ஆமா|சரி|ஓகே');
// "ok wait", "yes but not tomorrow": starts like a yes, but is not one yet
const HOLD = W("wait|hold on|let me|but|if|ask|ruko|rukiye|lekin|par kal|puch\\w*|रुको|रुकिए|लेकिन|पूछ[\\p{L}\\p{M}]*", 'ஆனால்|ஆனா(?!\\p{L})|கேட்டு');
const NO = W("no|nope|nah|not correct|not right|nahi|nahin|nhi|nai|wrong|incorrect|galat|नहीं|नही|गलत|illa|illai", 'இல்லை|இல்ல|தவறு|தவறான');
// "don't send it back", "wapas mat bhejo": the opposite of RTO, so it is checked first
const KEEP = W("(?:don't|dont|do not|never|not|no need to) (?:want (?:to |you to )?|have to )?(?:cancel|return|(?:send|take|bring) (?:it |this )?back)(?: it)?|why (?:return|cancel)(?: it)?|(?:wapas|vapas|return|cancel) (?:mat|nahi|nahin|nhi|na) (?:bhej\\w*|kar\\w*|kijiye|le ja\\w*|chahiye)|(?:वापस|कैंसल|कैंसिल|रद्द) (?:मत|नहीं|न) (?:भेज[\\p{L}\\p{M}]*|कर[\\p{L}\\p{M}]*|ले जा[\\p{L}\\p{M}]*)|(?:did not|didn't|didnt|haven't) cancel|cancel (?:nahi|nahin) (?:kiya|karna|karo)|cancel mat (?:karo|karna|kijiye)|(?:wapas|return) mat (?:karo|bhejo|karna)|रद्द मत|कैंसल मत|cancel panna(?:adhinga|dhinga)", '(?:திருப்பி|திரும்ப) அனுப்ப வேண்டாம்|(?:திருப்பி|திரும்ப) அனுப்பாத|ரத்து செய்ய வேண்டாம்|ரத்து செய்யாதீர்கள்');
// "i don't want it", "cancel kar do", "take it back". The (?! ... ) after "wapas" lets "wapas aana" (come again) through
const RTO = W("(?:don't|dont|do not|didn't|no longer|not) (?:want|need|wanted)(?: it| this)?|not interested|return (?:it|this|the|order|karo|kar do)|send (?:it )?back|take (?:it )?back|cancel(?:led)?|never ordered|(?:didn't|didnt|did not|haven't|have not|not) order(?:ed)?|not (?:mine|my (?:order|parcel|package))|no need|not needed|vera (?:onnu |edathula )?vaang\\w*|(?:ordered )?by mistake|galti se|refuse|zaroorat nahi|(?:zaroorat|zarurat|jarurat) (?:nahin|nhi)|zarurat nahi|nahi (?:chahiye|chaiye|chahie|lena|mangaya|mangwaya)|nhi chahiye|nahin chahiye|(?:wapas|vapas|vapis)(?! (?:aa|aana|aao|aaoge|aaiye|aata|aati|aaunga|aayega|aaya|ghar|kab|kyu|kyun|gaya|gaye|chala|chale|le (?:gaya|gaye))(?!\\p{L}))|order (?:kiya )?(?:hi )?(?:nahi|nahin|nhi)(?: (?:kiya|kia|diya))?|रद्द|कैंसल|कैंसिल|वापस(?! (?:आ|कब|क्य|गय|गए|चल|ले गय|ले गए))|(?:ज़रूरत|जरूरत) नहीं|नहीं (?:चाहिए|लेना|मंगाया|मंगवाया)|(?:ऑर्डर|आर्डर) (?:ही )?नहीं|vendam|vendaam|venam|order pannala|thiruppi", 'வேண்டாம்|தேவையில்லை|தேவை இல்லை|திருப்பி|திரும்ப அனுப்|ரத்து|ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல|கேன்சல்');
const NOT_ORDERED = W("never ordered|(?:didn't|didnt|did not|haven't|have not|not) order(?:ed)?|not (?:mine|my (?:order|parcel|package))|order (?:hi )?(?:nahi|nahin|nhi) (?:kiya|kia|diya)|नहीं (?:मंगाया|मंगवाया)|(?:ऑर्डर|आर्डर) (?:ही )?नहीं|order pannala", 'ஆர்டர் செய்யவில்லை|ஆர்டர் பண்ணல');
const WANT = W("(?:i |still |yes )*(?:want|need) (?:it|this|the|my)|deliver again|re-?deliver|come again|try again|chahiye|चाहिए|venum|vendum", 'வேண்டும்|வேணும்');
// "Yes, my husband ordered it" is somebody claiming the parcel, not a yes to sending it back.
const FAMILY_ORDERED = W("(?:husband|wife|son|daughter|brother|sister|mother|mom|father|dad|cousin|roommate|friend|bhai|behen|bahan|beta|bete|beti|papa|mummy|pati|patni|dost|भाई|बहन|बेटे|बेटी|पति|पत्नी|मम्मी|पापा) (?:ne |ने )?(?:has |had |have )?(?:ordered|bought|order kiya|mangaya|mangwaya|ऑर्डर किया|आर्डर किया|मंगाया|मँगाया|मंगवाया)", '(?:மகன்|மகள்|மனைவி|கணவர்|தம்பி|அண்ணன்|அம்மா|அப்பா|அக்கா|தங்கச்சி) (?:தான் )?ஆர்டர் (?:பண்ணி|செய்)');
const PREPAID = W("online|upi|gpay|google pay|phone ?pe|paytm|prepaid|pre-paid|payment link|pay ?link|link|net ?banking|(?:debit|credit) card|card se|ऑनलाइन|यूपीआई|लिंक|गूगल पे|फोनपे|पेटीएम", 'ஆன்லைன|யுபிஐ|லிங்க்|ஜிபே');
const CASH = W("cash|nakad|नकद|कैश", 'பணம்|ரொக்க');
const MONEY = W("discounts?|refund(?:ed)?|cash ?back|coupon|offer|(?:for |delivery )free|free (?:delivery|mein|me|gift)|muft|compensation|(?:kam|less) (?:karo|kar do|price)|price kam|reduce (?:the )?price|\\d+ ?% ?(?:off)?|छूट|डिस्काउंट|रिफंड|पैसे वापस|कम कर(?:ो| दो)?|मुफ्त|paise (?:wapas|vapas)|thallupadi", 'தள்ளுபடி|டிஸ்கவுண்ட்|ரீஃபண்ட்|ரீபண்ட்|பணத்தை திரு|பணம் திரு|இலவச');
const ABUSE = W("idiots?|stupid|useless|worst|go to hell|shut up|fools?|nonsense|rubbish|pathetic|fuck\\w*|f\\*+k|shit\\w*|bastards?|assholes?|bloody|morons?|bekaa?r|bewa?koof (?:ho|log|hai|insaan)|pagal|paagal|gadhe?|dimaag mat|dimag mat|dimaag kharab|chutiy\\w*|madarchod|bhenchod|behenchod|bc|mc|saal[ae]|haram\\w*|kutt[ae]|kamin\\w*|bakwas|pareshan|बेकार|पागल|परेशान|बकवास|हरामी|हरामखोर|कमीने|कुत्ते|साले|मूर्ख|गधे|बेवकूफ|दिमाग मत|loosu|muttal|waste fellow", 'பயனற்ற|தொல்லை|முட்டாள்|லூசு|பைத்திய|மோசமான|நாயே');
const ALREADY_PAID = W("already paid|(?:have|had) paid|paid (?:already|online)|payment (?:kar diya|kar di|ho gaya|ho gayi|done)|pay kar (?:diya|chuka)");
const HUMAN = W("(?:talk|speak) to (?:a |an |some|the |your )?(?:human|agent|person|someone|manager|executive|supervisor)|human|real person|customer care|call me|call back|call karo|phone karo|call kijiye|baat kara\\w*|baat karni|insaan|manager|(?:already|have) (?:received|got|delivered)|already (?:have|got) it|mil (?:gaya|chuka)|parcel aa gaya|vandhuduchu|vanthuduchu|मिल (?:गया|चुका)|बात करनी|बात कराओ|कॉल करो|कॉल कीजिए", 'பேச வேண்டும்|பேசணும்|கால் பண்ணுங்க|அழைக்கவும்|கிடைத்துவிட்டது|வந்துவிட்டது|வந்துடுச்சு|வந்திருச்சு');
const QUESTION = W("(?:a |chat ?)bot|robot|who (?:is this|are you)|which (?:order|product|item|company)|what (?:order|product|item|is this|is it)|how much|scam|fraud|fake|kaun ho|kaun sa|konsa|kaunsa|kitna|kitne|kitni|कौन (?:हो|हैं|सा)|कौनसा|कितना|कितने|yaaru|evlo", 'யார் நீங்க|எவ்வளவு|எந்த ஆர்டர்|என்ன ஆர்டர்');
const THANKS = W("thanks?|thank you|thx|ty|dhanyavaad|dhanyawad|shukriya|great|nice|धन्यवाद|शुक्रिया|nandri|bye", 'நன்றி');
const OFFTOPIC = W("match|cricket|score|ipl|weather|mausam|joke|movie|song|news|recommend|good phone|accha phone|acha phone|मैच|क्रिकेट|मौसम|चुटकुला|अच्छा फोन", 'மேட்ச்|கிரிக்கெட்|வானிலை|நல்ல போன்|ஜோக்');
const DELIVER = W("deliver\\w*|come|send|bring|aao|aa|aana|aaiye|bhej\\w*|la|lao|available|free|home|ghar|works|theek|ok|आ|आना|आइए|भेज|भेजो|दे|लाओ|vaanga|anuppunga|kudunga", 'வா|அனுப்பு|கொடு|கொண்டு|டெலிவரி');
const ADDRESS_TALK = W("address|pata|पता|location|house number|ghar ka number", 'முகவரி|விலாச');
const ADDRESS_OK = W("(?:address|pata|पता) (?:is |to |तो |bilkul |already |ekdum )*(?:correct|right|fine|same|ok|sahi|theek|सही|ठीक)|same address|wahi address|usi address", 'முகவரி சரி');

// "no problem" and "koi dikkat nahi" are a yes; "not sure" is neither.
const NO_PROBLEM = W("no (?:problem|probs|issues?|changes?|worries)|nothing to change|koi (?:dikkat|dikat|problem|baat|issue) (?:nahi|nahin|nhi)|कोई (?:दिक्कत|समस्या|बात|परेशानी) नहीं", 'பிரச்சனை இல்லை|பிரச்சினை இல்லை|பரவாயில்லை');
const DUNNO = W("not sure|unsure|not decided|(?:do not|don't|dont) know|no idea|pakka nahi|(?:mujhe )?(?:nahi pata|pata nahi)(?: hai)?|let me (?:think|check|see)|will (?:let you know|tell you|confirm later)|hmm+|theriyala|theriyathu|(?:मुझे )?पता नहीं|नहीं पता|सोच कर|सोचकर", 'தெரியவில்லை|தெரியல|யோசித்து');
const CASH_SHORT = /(?:(?:no|not|don't have|dont have|didn't have|did not have|without)\s+(?:any |the |enough )?(?:cash|money))|(?:cash|paise|paisa|नकद|कैश|पैसे|பணம்)\s+(?:nahi|nahin|nhi|not|नहीं|இல்லை|illa)/giu;
const NOT = W("no|not|don't|dont|do not|can't|cant|cannot|won't|without|nahi|nahin|nhi|nai|mat|नहीं|मत|बिना|illa|illai|vendam|vendaam|theriyathu", 'இல்லை|வேண்டாம்|முடியாது|தெரியாது');

// ---------- STOP: a word for "message" together with a refusal is an opt-out, however it is phrased ----------
// "mujhe [message] [nahi] chahiye" = MESSAGE + REFUSE
const MESSAGE = W("messages?|messaging|msgs?|msging|sms|texts?|texting|whatsapp|notifications?|contact(?:ing)?|sampark|मैसेज|मेसेज|संदेश|संपर्क", 'மெசேஜ்|மெஸேஜ்|மேசேஜ்|செய்தி|தொடர்பு');
const REFUSE = W("stop|no more|no|not|never|don't|dont|do not|band|na bhej\\w*|na kar\\w*|mat|mt|nahi|nahin|nhi|बंद|मत|नहीं|न|vendam|vendaam|venam|venaam|panna ?(?:vendam|dhinga|dheenga|adhinga)|anupp?a(?:dhinga|dheenga|dhe|thinga)", 'வேண்டாம்|அனுப்பாத|பண்ணாத|நிறுத்து|செய்யாத|வேணாம்');
// "The courier did not contact me" is a complaint about the past, not a request to us.
const MISSED_MESSAGE = W("(?:did not|didn't|didnt|hasn't|haven't|has not|have not|could not|couldn't) (?:even )?(?:contact|text|message|msg|whatsapp)\\w*|(?:never|nobody|no one|nobody has) (?:contacted|texted|messaged)|came|contact (?:from|with|number)|not working|not on whatsapp|(?:while|when) driving|(?:contact|sampark|message|msg|संपर्क|मैसेज) (?:nahi|nahin|nhi|नहीं) (?:kiya|kia|ki|hua|aaya|किया|की|हुआ|आया)|get|got|see|saw|seen|receive|received|read|mila|mili|aaya|aayi|dekha|मिला|मिली|आया|देखा", 'வரவில்லை|வரல|பார்க்க');
const STOP_WORDS = W("unsubscribe|opt[ -]?out|stop (?:it )?(?:bhejna|karo|kar do|kijiye|all)|(?:want|wish|like) to stop (?:receiving|getting)|(?:not|don't|dont) (?:want|wish|like) to (?:receive|get)|cancel (?:all )?(?:the |these )?messages?|(?:i )?said stop|remove (?:me|my number)|(?:delete|remove|hata do|delete karo) (?:my|mera) number|(?:mera )?number (?:hata do|delete kar\\w*)|take me off|leave me alone|dnd|(?:don't|dont|do not|stop) (?:disturb|bother|trouble)\\w*|block me|(?:मेरा |मेरे )?नंबर (?:हटा|हटाओ|डिलीट)[\\p{L}\\p{M}]*|bas karo|(?:ye|yeh|ये|यह) (?:sab|सब) (?:band kar\\w*|बंद (?:करो|करें|कीजिए|कर दो))|स्टॉप", 'தொந்தரவு (?:செய்யாத|பண்ணாத|வேண்டாம்)|ஸ்டாப்|நம்பரை நீக்கு');
// People put "ok", "yes" or "please" in front of STOP. It is still STOP, never a yes.
const LEAD_IN = "(?:(?:please|pls|just|kindly|ok|okay|k|yes|ya|yeah|haan|han|ha|no|nahi|fine|sorry|bhai|bhaiya|bas|now|and|then|theek hai|thik hai|theek|sahi hai|कृपया|हाँ|हां|ठीक है|सही है|बस|अब|சரி|ஆம்)[\\s,.!-]+)*";
const STOP_WORD = "(?:stopp?|s t o p|stpo|sotp|quit|end|रुको|रोको|बंद (?:करो|करें|कीजिए|कर दो|कर दीजिए)|band (?:karo|kar do|kijiye|karein|kariye)|நிறுத்து\\S*)";
const STOP_ALONE = new RegExp(`^[^\\p{L}]*${LEAD_IN}${STOP_WORD}(?:[\\s,.!]+(?:it|now|please|pls|this|chat|all|stop|karo|bhai|ye sab|thank you|thanks))*[^\\p{L}]*$`, 'iu');
// A message that opens with "stop" is an opt-out too, unless it goes on about something else.
const STOP_FIRST = new RegExp(`^[^\\p{L}]*${LEAD_IN}stop(?!\\p{L})(?!\\s+(?:wasting|at|by|near|the|lying|being|this|that|delivery|return|cheating|acting|sending (?:it|this|the)))`, 'iu');
// "Don't bother me" alone means stop. With an insult it is anger, which gets one polite close (the samples label it so).
const BOTHER_ALONE = /^[^\p{L}]*(?:(?:please|pls|plz|bhai|mujhe|muje|humein|hume|कृपया|मुझे|हमें)[\s,]+)*(?:(?:pareshan|tang|disturb) (?:mat|na|nahi) kar\p{L}*|(?:परेशान|तंग) (?:मत|न) कर[\p{L}\p{M}]*)[^\p{L}]*$/iu;
const ANY_STOP = /(?<!\p{L})(?:stop|band kar\p{L}*|बंद कर\p{L}*)/iu;
// The same words with a limit in them: "don't text me before 10", "don't message, call me".
const LIMITED = W("before|until|till|se pehle|my (?:wife|husband|neighbou?r|mother|father|brother|sister|mom|dad)|call (?:me|karo|kijiye|pannunga)|phone karo|से पहले|कॉल करो", 'முன்');
const refusesMessages = (part) => hit(MESSAGE, part) && hit(REFUSE, part) && !hit(MISSED_MESSAGE, part);
export const wantsStop = (text) =>
  STOP_ALONE.test(text) || BOTHER_ALONE.test(text) || STOP_FIRST.test(text) || hit(STOP_WORDS, text) || (hit(MESSAGE, text) && /band kar|बंद कर/i.test(text)) || text.split(/[,.!?।;\n]+/).some(refusesMessages);

const DAMAGED = W("damaged?|broken|torn|leak(?:ing|ed)?|open box|toota|tuta|phata|kharab|wrong (?:item|product)|टूटा|फटा|खराब", 'உடைந்த|கிழிந்த|சேதம்');
// "call me before coming", "aane se pehle phone karna"
const CALL_FIRST = W("(?:please )?call (?:me )?(?:on (?:this |my )?(?:number )?)?(?:\\S* )?(?:before|once|when|while) (?:you )?(?:coming|come|reach|reaching|delivery|delivering|arriving|you)|(?:aane|ane) se pehle (?:call|phone) (?:karo|karna|kar dena|kijiye)|आने से पहले (?:कॉल|फोन) (?:करो|करना|कर देना|कीजिए)", 'வருவதற்கு முன்|வர்றதுக்கு முன்');
// "leave it with the guard", "padosi ko de dena"
const LEAVE_WITH = W("(?:leave|give|hand|drop)[^,.]*(?:guard|security|watchman|neighbou?r|reception)|(?:guard|watchman|padosi|padosan|security)[^,.]*(?:de|chhod|rakh) (?:dena|do|dijiye)|(?:गार्ड|पड़ोसी|चौकीदार)[^,.]*(?:दे|छोड़) (?:देना|दो|दीजिए)", '(?:பக்கத்து வீட்டு|செக்யூரிட்டி|வாட்ச்மேன்)[^,.]*கொடு');
const WRONG_PERSON = W("wrong (?:number|person)|galat (?:number|no)|not (?:my|his|her) number|गलत नंबर|(?:thappana|tappana) number", 'தவறான எண்|தப்பான நம்பர்|ராங் நம்பர்');
const NO_LANDMARK = W("no landmark|nothing (?:nearby|near|around)|(?:koi|any|कोई) (?:landmark|पहचान)[^,.]*(?:nahi|nahin|नहीं)|(?:don't|dont) (?:know|have) (?:any|a) landmark|landmark (?:nahi|nahin|नहीं)", 'அடையாளம் இல்லை|அடையாளம் எதுவும் இல்லை');
const CONDITION = W("if|agar|unless|otherwise|depends|अगर|warna|वरना", 'என்றால்');
const INTENT_WORD = new RegExp([RTO, PREPAID, MONEY, ABUSE, STOP_WORDS, HUMAN, QUESTION, THANKS, WANT, DUNNO].map((r) => r.source).join('|'), 'iu');

// ---------- which words do we know? Everything in the lists above, plus words.js ----------
const LISTS = [HINGLISH, TANGLISH, ENGLISH, ...DAYS, NOUN, ABOUT, POLITE, YES, NO, NO_PROBLEM, DUNNO, KEEP, RTO, WANT, PREPAID, CASH, NOT, MONEY, ABUSE, MESSAGE, REFUSE,
  STOP_WORDS, LIMITED, HUMAN, ALREADY_PAID, LEAVE_WITH, HOLD, FAMILY_ORDERED, DAMAGED, WRONG_PERSON, QUESTION, THANKS, OFFTOPIC, DELIVER, ADDRESS_TALK, NO_LANDMARK, CONDITION, ...DAY_WORDS, ...SLOT_WORDS];
// "messages?" in a pattern stands for both "messages" and "message".
const LISTED = new Set(LISTS.flatMap((re) => [...re.source.replace(/\\p\{\w\}/g, ' ').matchAll(/([\p{L}\p{M}']{2,})(\??)/gu)].flatMap(([, w, maybe]) => (maybe ? [w, w.slice(0, -1)] : [w]))));
const STEMS = [...TAMIL_STEMS, ...LISTED].filter((w) => /\p{Script=Tamil}/u.test(w) && w.length > 2);
export function isKnownWord(word) {
  const w = clean(word).toLowerCase();
  if (hit(CITY, w)) return false;
  if (/\p{Script=Tamil}/u.test(w)) return STEMS.some((stem) => w.startsWith(stem) && TAMIL_ENDING.test(w.slice(stem.length)));
  return COMMON.has(w) || LISTED.has(w) || ROMAN_TAMIL.has(w) || (w.endsWith('s') && COMMON.has(w.slice(0, -1)));
}
const wordsOf = (s) => s.match(/[\p{L}\p{M}']+/gu) || [];
const CLAUSE = /[,.!?।;\n]+|(?<!\p{L})(?:but|par|lekin|पर|लेकिन)(?!\p{L})/iu;

// For what the desk types. Wider than MONEY, because a false alarm only costs one more click.
const AMOUNT = /₹|\d{2,}|(?<!\p{L})(?:rs|rupees?|rupaye|money|amount|price|charges?|shipping|cost|bill|paisa|paise|रुपय\p{M}*|रुपए|पैसा|पैसे|चार्ज|ரூபாய்|பண\p{L}*|கட்டண\p{L}*)(?!\p{L})/iu;
const BENEFIT = /(?<!\p{L})(?:off|less|back|waived?|free|half|only|credit|reduced?|cheaper|lower|extra|kam|maaf|wapas|vapas|कम|माफ|माफ़|वापस|आधा|குறை\p{L}*|குறைத்து|வாபஸ்|திருப்பி|திரும்ப|இலவச\p{L}*)(?!\p{L})/iu;
const GIVEAWAY = /(?<!\p{L})(?:waive\p{L}*|concession|complimentary|special (?:price|offer|deal)|(?:percent|%) (?:less|off)|return (?:your|the) (?:money|amount)|vouchers?|coupons?|chh?oo?t|छूट|free gift|compensat\p{L}*|discount\p{L}*|refund\p{L}*|cash ?back|free (?:shipping|delivery|of cost)|no (?:delivery |shipping )?charges?|தள்ளுபடி|இலவச\p{L}*)(?!\p{L})/iu;
export const talksMoney = (raw) => {
  const text = String(raw).normalize('NFC');
  return hit(MONEY, clean(text)) || /\d\s*(?:%|percent)/i.test(text) || GIVEAWAY.test(text) || /\d{2,} instead of/i.test(text) || (AMOUNT.test(text) && BENEFIT.test(text));
};

export function parse(raw, { awaiting = false, now = Date.now() } = {}) {
  const text = clean(raw).trim();
  const p = { lang: language(text), sure: true };
  if (STOP_ALONE.test(text)) return { ...p, stop: true };

  const { rest, ...address } = findAddress(text, awaiting);
  // "The address is right, it is the building behind DMart" only adds the landmark.
  if (address.line1 && !/\d/.test(address.line1) && hit(ADDRESS_OK, text)) delete address.line1;
  if (address.line1 || address.landmark || address.pincode || address.badPin) p.address = address;
  let s = rest.replace(/\s+/g, ' ').replace(/(?<!\p{L})(?:not|no|don't come|dont come) (?:before|earlier than)(?= \d)/giu, 'after'); // "not before 4pm" is a time, not a no
  const has = (re) => hit(re, s);
  const take = (re) => { const found = hit(re, s); if (found) s = s.replace(re, ' '); return found; }; // so later checks do not see it

  const day = findDay(s, now), slot = findSlot(s);
  s = s.replace(SLOT_DENIED, ' '); // "subah nahi" is about the morning, it is not a no to us
  if (day.value) p.date = day.value;
  if (slot.value) p.slot = slot.value;
  else if (!awaiting && /^\s*\d{1,2}\s*$/.test(day.rest) && hourSlot(day.rest)) p.slot = hourSlot(day.rest); // "10" or "tomorrow 10"
  if (day.unsure) p.dayUnsure = true;
  if (ANY_STOP.test(text)) p.noYes = true; // a message with "stop" in it is never a yes, whatever the model says
  if (day.unsure || slot.unsure || ((p.date || p.slot) && has(CONDITION))) p.sure = false;

  if (wantsStop(p.address ? s : text)) {
    // STOP is final. If the same message also asks for a delivery, we do not guess: we carry on and explain STOP.
    if (!(p.date || p.slot || p.address || has(LIMITED))) return { ...p, sure: true, stop: true };
    p.stopHint = true;
    s = s.split(/[,.!?।;\n]+/).filter((part) => !refusesMessages(part)).join(', ');
  }
  if (has(WRONG_PERSON)) return { ...p, wrongPerson: true };
  if (take(CALL_FIRST)) p.callFirst = true;
  if (has(LEAVE_WITH)) p.leaveWith = true;
  if (hit(NO_LANDMARK, text)) p.noLandmark = true;
  if (take(DUNNO)) p.dunno = true;
  const noProblem = take(NO_PROBLEM);
  if (take(ADDRESS_OK)) p.addressOk = true;
  else if (!p.address && has(ADDRESS_TALK)) p.addressTalk = true;
  if (take(MONEY) || GIVEAWAY.test(text) || /\d+ (?:rs |rupees? )?(?:off|less|kam)(?!\p{L})/iu.test(text)) p.money = true;
  if (take(KEEP)) p.want = true;

  // Online or cash? Each part of the sentence is read on its own, so "no UPI, cash tomorrow" is about cash.
  s = s.replace(/order(?:ed)? online|online order(?:ed)?/gi, ' ');
  s = s.replace(/(?<!\p{L})no,? (?=cash (?:is |hi )?(?:better|only|please|theek|sahi))/iu, ' '); // "no cash is better" means "no, cash is better"
  const cashText = s.replace(CASH_SHORT, ' ');
  for (const part of cashText.split(CLAUSE)) {
    if (!hit(PREPAID, part)) continue;
    if (hit(NOT, part)) { p.cash = true; s = s.replace(part, ' '); } else p.prepaid = true;
  }
  const willPayCash = p.date || p.slot || /ready|dunga|denge|will|only|want|rakh|have|better|instead|can i|chalega|तैयार|दूंगा|दूँगा|देंगे|தயார்|தரு/iu.test(s);
  if (hit(CASH, cashText) && !p.prepaid && willPayCash) p.cash = true;
  if (p.cash) delete p.prepaid;

  const refused = has(RTO);
  if (refused && !p.date && !p.want) p.rto = has(NOT_ORDERED) ? 'Customer says not ordered' : 'Customer does not want the order';
  if (refused && (p.date || p.want || p.prepaid)) p.sure = false;
  const family = has(FAMILY_ORDERED);
  if (family) { p.want = true; delete p.rto; } else if (!refused && has(WANT)) p.want = true;
  if (has(DAMAGED)) p.damaged = p.human = true;
  if (has(HUMAN)) p.human = true;
  if (has(ALREADY_PAID)) { p.human = p.paid = true; delete p.prepaid; }
  if (has(ABUSE)) p.abuse = true;
  if (!p.abuse && has(QUESTION)) p.question = true;

  // A yes or no counts when it opens the message or is most of it, not somewhere in a story.
  const size = wordsOf(text).length, opening = wordsOf(text).slice(0, 2).join(' ');
  const says = (re) => has(re) && (size <= 5 || hit(re, opening));
  if (says(NO) && !p.rto && !p.cash) p.no = true;
  else if ((noProblem || says(YES) || /^\s*s[\s.!]*$/i.test(text) || /^\s*(?:👍|✅|🙏|👌)+/u.test(text)) && !p.rto && !p.dunno && !family && (!has(HOLD) || p.callFirst || p.leaveWith) && !/^is .*\?\s*$/i.test(text) && !ANY_STOP.test(text)) p.yes = true;
  if (has(THANKS)) p.thanks = true;

  if (has(OFFTOPIC) && !p.slot && !p.address) { p.offtopic = true; delete p.date; p.sure = false; }
  // "today" on its own inside a longer sentence may be about anything, not the delivery.
  if (p.date && !p.slot && size > 3 && !has(DELIVER)) p.sure = false;

  const { lang, sure, yes, no, thanks, damaged, dayUnsure, noYes, ...useful } = p;
  if (!Object.values(useful).some(Boolean) && !((yes || no || thanks) && size <= 5)) p.sure = false;
  // Words we do not know mean we may have missed the point.
  const strange = wordsOf(rest).filter((w) => w.length > 1 && !isKnownWord(w)).length;
  if (!p.address && (size > 25 || strange >= 3 || strange / size > 0.4)) p.sure = false;
  return p;
}
