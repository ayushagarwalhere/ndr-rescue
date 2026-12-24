// Reads one customer message with plain rules, in English, Hinglish, Hindi and Tamil.
// Addresses are ONLY read here, never by the AI model, so they never leave our server.
// `sure: false` means the rules are guessing and the AI model should have a look.
import { istDay } from './util.js';
import {
  L, W, hit, clean, HINGLISH, TANGLISH, ENGLISH, CITY, NOUN, EXACT_SIDE, ABOUT, POLITE, YES, HOLD, NO, KEEP, COMPLAINT, NOT_THE_PARCEL,
  NO_BELL, RTO, NOT_ORDERED, WANT, FAMILY_ORDERED, PREPAID, CASH, MONEY, ABUSE, ALREADY_PAID, HUMAN, QUESTION, THANKS, OFFTOPIC, DELIVER,
  ADDRESS_TALK, ADDRESS_OK, NO_PROBLEM, DUNNO, NOT, MESSAGE, REFUSE, MISSED_MESSAGE, STOP_WORDS, LIMITED, OPTS_OUT, DAMAGED, CALL_FIRST,
  LEAVE_WITH, WRONG_PERSON, NO_LANDMARK, CONDITION, DENIES,
} from './phrases.js';
export { clean };
import { COMMON, ROMAN_TAMIL, TAMIL_ENDING, TAMIL_STEMS } from './words.js';

// ---------- language ----------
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
  ['saturday|sat|shani[vw]aa?r|sani|शनिवार', 'சனி'],
].map(([a, b]) => W(a.replace(/nyayiru|gnayiru|thingal|sevvai|budhan|viyazhan|viyalan|velli|sani(?=\|)/g, '$& ?(?:k?ki(?:zh|l|z)h?amai)?'), b));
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
  return { found, kept, value: values.at(-1) ?? null, unsure: values.length > 1 || kept.length < found.length, any: found.length > 0, rest };
}

const DAY_WORDS = [ // day after tomorrow, tomorrow, today
  W('(?:the )?day after(?: tomorrow| tmrw| tmr)?|overmorrow|parso|parson|parsu|परसों|परसो|naalai maru ?naal|naa?la(?:i|n)?naikku', '(?:ரெண்டு|இரண்டு) நாள் (?:கழிச்சு|கழித்து)|நாளன்னிக்கு|நாளை மறுநாள்|நாளை மறு நாள்|நாளைக்கு மறுநாள்|நாளன்னைக்கு|மறுநாள்'),
  W('tomorrow|tommorow|tomorow|tmrw|tmr|kal|kl|कल|naalai|nalai|naalaiku|naalaikku|nalaiku|nalaikku|nalaiki|naalaiki', 'நாளை'),
  W('today|tonight|aaj|aj|आज|indru|innaiku|innaikku', 'இன்று|இன்னைக்க|இன்றைக்க|இன்னிக்க'),
];
const SLOT_WORDS = [ // morning, afternoon, evening
  W('morning|mornin|subah|subha|subeh|सुबह|सवेरे|kaalai|kaalaila|kalaila|before (?:noon|lunch)|mrng|mornings|first half', 'காலை'),
  W('afternoons?|second half|noon|(?:post|after) lunch|dopahar|dopahr|dophar|dopehar|दोपहर|lunch ?time|madhiyam|mathiyam', 'மதிய|பிற்பகல்|நண்பகல்'),
  W('evening|evenings|evng|evning|evenin|eving|eve|shaam|sham|शाम|night|tonight|raat|रात|maalai|malai|saayangalam', 'மாலை|சாயங்கால|சாயந்திர|இரவு|ராத்திரி'),
];

// "छब्बीस तारीख", "twenty sixth": dates written as words.
const ONES = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const DATE_WORDS = 'एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस'.split(' ');
const MONTH_NAMES = ['hi-IN', 'ta-IN'].flatMap((lang) => MONTHS.map((en, i) => [new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, i, 1))), en]));
const dateDigits = (s) => MONTH_NAMES.reduce((t, [name, en]) => t.replaceAll(clean(name), en), s).replace(/(\p{L}[\p{L}\p{M}]*)(?=\s+तारीख)/gu, (w) => DATE_WORDS.indexOf(w.replace('ँ', 'ं')) + 1 || w)
  .replace(/(?<!\p{L})(twenty|thirty)[ -](first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)(?!\p{L})/giu, (_, tens, one) => (tens[1] === 'w' || tens[1] === 'W' ? 20 : 30) + ONES.indexOf(one.toLowerCase()) + 1 + 'th');
// "Kal office hai, uske agle din": the day after the one just named.
const NEXT_DAY = W("(?:uske|us ke|iske) (?:agle|dusre) (?:din|roz)|the next day|उसके (?:अगले|दूसरे) दिन", 'அதுக்கு அடுத்த நாள்|அதற்கு அடுத்த நாள்|அடுத்த நாள்');

const WITH_SLOT = new RegExp(`^\\s+(?:ko |ki |in the |को |की )?(?:${SLOT_WORDS.map((re) => re.source).join('|')})`, 'iu');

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
  const text = dateDigits(s).replace(SLOT_DENIED, (m) => ' '.repeat(m.length));
  const named = DAY_WORDS.findIndex((re) => hit(re, text));
  const day = choose(text, [
    [NEXT_DAY, () => (named === 1 ? plus(2) : named === 2 ? plus(1) : null)],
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
    [/(?<!\d)(\d{1,2})(?:st|nd|rd|th)(?![a-z])(?!\s*(?:cross|main|floor|stage|street|st|road|phase|block|lane|avenue))|(?<!\d)(\d{1,2})\s*(?:ko(?!\p{L})|को|tarikh|tareekh|तारीख|ஆம் தேதி|ம் தேதி|தேதி)/giu, (m) => calendar(m[1] || m[2])]]),
  ]);
  // "make it saturday evening, I have a function tomorrow": of two days, the one with a time next to it is the answer.
  const timed = [...new Set(day.kept.filter((f) => WITH_SLOT.test(text.slice(f.end))).map((f) => f.v))];
  if (timed.length === 1) day.value = timed[0];
  return day;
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
// "kal subah 8 baje": the word decides. A bare 8 could be morning or evening, so it never overrules "subah".
function findSlot(s) {
  HOUR_WORDS.forEach((re, i) => { s = s.replace(re, i + 1); });
  s = s.replace(/good\s+(morning|afternoon|evening|night)/gi, (m) => ' '.repeat(m.length));
  const word = choose(s, [[SLOT_WORDS[0], 'morning'], [SLOT_WORDS[1], 'afternoon'], [SLOT_WORDS[2], 'evening']]);
  let clash = false;
  const read = (h, half) => {
    const slot = hourSlot(h, half), other = !half && h > 5 && h < 12 ? hourSlot(h, h < 9 ? 'am' : 'pm') : slot;
    if (slot && word.value && slot !== word.value && other !== word.value) clash = true;
    return slot;
  };
  // A comma where the word was, so "not morning but after 4" rules out the morning only.
  const apart = word.rest.replace(/./gsu, (ch, at) => (word.found.some((f) => f.at === at) ? ',' : ch));
  const hour = choose(apart, [
    // "10 se 12 ke beech", "2 to 4 pm": the start of the range decides.
    [/(?<!\d)(\d{1,2})\s*(?:se|to|-|–|से)\s*(\d{1,2})\s*(am|pm|baje|bje|बजे|ke (?:beech|bich)|के बीच)/giu, (m) => read(+m[1], /^p/i.test(m[3]) && +m[1] < +m[2] && +m[2] < 12 ? 'pm' : /^a/i.test(m[3]) ? 'am' : '')],
    [/(?<!\d)(\d{1,2})(?::\d{2})?\s*(am|pm|a\.m\.?|p\.m\.?|o'?clock|ish|baje|bje|बजे|மணி)/giu, (m) => read(+m[1], /^[ap]\.?m/i.test(m[2]) ? m[2] : '')],
    [/(?<!\p{L})(?:after|post|by|around|before|at|between|btw|btwn)\s+(\d{1,2})(?!\d)/giu, (m) => read(+m[1], '')],
    [W('any ?time|whenever|kabhi bhi|कभी भी|poora din|full day|all day|whole day', 'எப்ப வேண்டுமானாலும்|எப்போது வேண்டுமானாலும்|எப்போ வேணும்னாலும்'), 'afternoon'],
  ]);
  // "subah busy hu, 5 baje aana": an hour that cannot belong to the word, said after it, is the real answer.
  const later = clash && hour.value && hour.kept.at(-1).at > word.kept.at(-1).at;
  return {
    value: (later ? null : word.value) ?? hour.value, any: word.any || hour.any,
    rest: hour.rest.replace(/./gsu, (ch, at) => (word.found.some((f) => f.at === at) ? ' ' : ch)),
    unsure: clash || word.unsure || (!word.value && hour.unsure),
  };
}

// ---------- address ----------
// By the first 3 digits, or 4 where the 3-digit area is much bigger than the city.
const CITIES = { 110: 'Delhi', 400: 'Mumbai', 411: 'Pune', 560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 500: 'Hyderabad', 226: 'Lucknow', 302: 'Jaipur', 800: 'Patna', 700: 'Kolkata',
  4006: 'Thane', 4007: 'Navi Mumbai', 1220: 'Gurugram', 1210: 'Faridabad', 2013: 'Noida', 2010: 'Ghaziabad', 1600: 'Chandigarh', 1410: 'Ludhiana', 1430: 'Amritsar', 2080: 'Kanpur', 2110: 'Prayagraj',
  2210: 'Varanasi', 2480: 'Dehradun', 2820: 'Agra', 3130: 'Udaipur', 3240: 'Kota', 3420: 'Jodhpur', 3600: 'Rajkot', 3800: 'Ahmedabad', 3900: 'Vadodara', 3950: 'Surat', 4220: 'Nashik', 4400: 'Nagpur',
  4520: 'Indore', 4620: 'Bhopal', 4920: 'Raipur', 5200: 'Vijayawada', 5300: 'Visakhapatnam', 5700: 'Mysuru', 5750: 'Mangaluru', 6200: 'Tiruchirappalli', 6250: 'Madurai', 6360: 'Salem', 6730: 'Kozhikode',
  6820: 'Kochi', 6950: 'Thiruvananthapuram', 7510: 'Bhubaneswar', 7810: 'Guwahati', 8310: 'Jamshedpur', 8340: 'Ranchi' };
export const cityOf = (pin) => CITIES[String(pin).slice(0, 4)] ?? CITIES[String(pin).slice(0, 3)];
const CITY_AT_END = new RegExp(`[\\s,-]*(?:${CITY.source})[\\s-]*$`, 'iu');
const HOUSE = new RegExp(`(?:house|veetu|door|home|ghar|flat|plot|shop|room|hostel|qtr|quarter|unit|no|घर|दुकान|कमरा|मकान|வீட்டு|கதவு|எண்)\\s*(?:no|number|num|नंबर|எண்)?\\.?\\s*(?:is|hai|है)?\\s*[:#-]?\\s*(?:[a-z][-/]?)?\\d|^#?\\s*(?:[a-z]\\s?-?\\s?)?\\d+[-/]?[a-z0-9]*(?![${L}])`, 'iu');
const PIN_WORD = "(?:pin ?code|pin|postal code|zip|पिन ?कोड|पिन|பின்கோடு|பின் கோடு|பின்|அஞ்சல் குறியீடு)";
const NEAR_PRE = "(?:near ?by|near|next to|beside|behind|opposite|opp\\.?|in front of|landmark(?: is| hai)?|close to|लैंडमार्क|அடையாளம்)";
const NEAR_POST = "(?:ke paas(?: mein)?|ke pass|k paas|ke saamne|ke samne|ke peeche|ke piche|ke bagal(?: mein)?|के पास|के सामने|के पीछे|के बगल में|அருகில்|அருகே|பக்கத்தில்|எதிரில்|எதிரே|பின்னால்|பின்புறம்|kitta|pakkathula)";
export { EXACT_SIDE };
const FINE = /(?<!\p{L})(?:(?:is|are) (?:correct|right|fine|the same|wrong)|(?:correct|right|new) one is|sahi hai|galat hai|सही है|गलत है)(?!\p{L})/iu;
const LEAD = new RegExp(`^(?:(?:we|i|wait|oops|nahi|nahin|have|has|moved|shifted|hi|hello|sorry|please|pls|actually|no(?!\\.?\\s*\\d)|yes|haan|ok|okay|and|so|but|lekin|it is|it's|its|this is|the|my|our|mera|meri|naya|new|correct|right|sahi|full|complete|updated?|change|house number|deliver(?: it)?|send(?: it)?|bring(?: it)?|to|at|on|address|delivery address|pata|ghar ka|is|hai|मेरा|सही|पूरा|नया|पता|है|यह|என்|சரியான|முழு|புதிய|முகவரி|enga|en|is)(?![${L}])[\\s:,-]*)+`, 'iu');

// "papa ke paas cash hai", "doctor ke paas gaya tha": somebody is near a person, that is no landmark.
const PERSON = W(`(?:(?:my|the|apne|mere|meri|unke|uske|मेरे|अपने) )?(?:papa|mummy|mom|dad|mother|father|bhai|bhaiya|behen|didi|beta|bete|beti|son|daughter|husband|wife|pati|patni|dost|friend|brother|sister|uncle|aunty|doctor|guard|neighbou?r|padosi|boss|family
    |पापा|मम्मी|भाई|बहन|बेटे|बेटा|बेटी|पति|पत्नी|दोस्त|डॉक्टर|गार्ड|पड़ोसी|माँ|मां)|mere|uske|unke|humare|hamare|apne|tumhare|aapke|me|you|us|him|her|them|मेरे|उसके|उनके|हमारे|अपने|आपके`, 'அப்பா|அம்மா|தம்பி|அண்ணன்|அக்கா|டாக்டர்|மனைவி|கணவர்|மகன்|மகள்');
const isPerson = (s) => /\p{L}/u.test(s) && s.replace(PERSON, '').replace(/[^\p{L}]/gu, '') === '';
// A line with one of these in it is a sentence about the address, not the address.
const DENIED = W("nahi|nahin|nhi|not|don't|dont|नहीं|illa|illai", 'இல்லை|இல்ல(?!\\p{L})|தெரியா');
const HOUSE_WORDS = "(?:ka|का|house|home|flat|makaan|makan|ghar|door|plot|room|shop|veetu|no|number|num|nambar|is|hai|h\\.?no|मकान|घर|फ्लैट|नंबर|नम्बर|है|வீட்டு|கதவு|எண்|நம்பர்)";
const ONLY_HOUSE_WORDS = new RegExp(`^(?:\\s*${HOUSE_WORDS}\\.?)+\\s*$`, 'iu');
// Two house numbers and a word that says which one is wrong: "108 nahi 110 likho", "not 108, it's 180", "change 108 to 110".
const NUMBER = '(?<![\\p{L}\\d/-])((?:\\p{L}[-/]?)?\\d{1,4}(?:[-/]?\\p{L})?(?:/\\d+)?)(?![\\p{L}\\d/-])';
const SAYS_NO = '(?:nahi|nahin|nhi|नहीं|illa|illai|இல்லை|இல்ல)';
const SWAPS = [
  [`(?:change|replace|correct)\\s+${NUMBER}\\s+(?:to|with|into|by)\\s+${NUMBER}`, 2],
  [`${NUMBER}\\s+(?:ki jagah|ke badle|ke bajay|की जगह|के बदले|के बजाय)\\s+${NUMBER}`, 2],
  [`${NUMBER}\\s+(?:ko|को)\\s+${NUMBER}(?=\\s+(?:kar|likh|bana|कर|लिख|बना))`, 2],
  [`(?:not|wrong)\\s+${NUMBER}[\\s,.]+(?:(?:but|it's|its|it is|is|rather)\\s+)*${NUMBER}`, 2],
  [`${NUMBER}\\s+(?:hai|है)[\\s,]+${NUMBER}\\s+${SAYS_NO}`, 1],
  [`${NUMBER}[\\s,]+(?:not|instead of)\\s+${NUMBER}`, 1],
  [`${NUMBER}\\s+${SAYS_NO}(?:\\s+(?:hai|है))?[\\s,]+${NUMBER}`, 2],
].map(([re, right]) => [new RegExp(re + "(?!\\s*(?:baje|bje|am|pm|बजे|மணி|tarikh|तारीख|தேதி|ko(?!\\p{L})|को(?!\\p{L})))", 'iu'), right]);
function rightHouse(s) {
  for (const [re, right] of SWAPS) {
    const m = s.match(re);
    if (!m) continue;
    const before = s.slice(0, m.index), after = s.slice(m.index + m[0].length), tail = after.split(/[,.।;\n]/)[0], extra = ONLY_HOUSE_WORDS.test(tail) ? '' : tail + ' , ';
    const label = before.match(new RegExp(`(?:(?<!\\p{L})${HOUSE_WORDS}\\.?\\s*)+$`, 'iu'))?.[0] ?? '';
    const street = hit(NOUN, tail.replace(new RegExp(HOUSE_WORDS, 'giu'), ' ')) || wordsOf(tail).some((w) => w.length > 2 && !isKnownWord(w) && !/^(?:likh|badal|लिख|बदल)/iu.test(w));
    const number = label.replace(/(?<!\p{L})(?:is|hai|है)(?!\p{L})\s*/giu, '') + m[right];
    return `${before.slice(0, before.length - label.length)} , ${street ? '' : extra}${number}${street ? tail : ''} ${after.slice(tail.length)}`;
  }
  return s;
}
// clean() drops the dots under Hindi letters so that both spellings match. The saved address gets them back.
const withDots = (raw) => {
  const dotted = String(raw).normalize('NFC');
  return (s) => s?.replace(/[\p{Script=Devanagari}]+/gu, (w) => dotted.match(new RegExp([...w].join('़?') + '़?', 'u'))?.[0] ?? w);
};

// Our replies repeat the address, so it must not carry an offer of money or a link.
export const moneyInAddress = (s) => hit(MONEY, s) || hidesMoney(s) || /₹|%|\bpercent|\bmoney back|\bpaise? (?:wapas|vapas)|\bzero cost|\bhalf price|\bis free|\brs\.? ?\d|\b(?:rupees?|pay|paid|cashback|guaranteed?|cod|amount|bonus|complimentary|cash(?! ?(?:and|&|n) carry))\b|https?:|www\.|रुपय|रुपए|ரூபாய்/i.test(s);
export function findAddress(raw, awaiting, asked = awaiting) {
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

  // Without a house, a pincode or our question, "I was near the hospital" is a story, not a landmark.
  const place = asked || pins.length > 0 || out.badPin || /landmark|लैंडमार्क|அடையாள/iu.test(s) || hit(ADDRESS_TALK, s) || (/\d/.test(s) && hit(NOUN, s));
  if (asked) s = rightHouse(s);
  s = s.replace(/((?:landmark|लैंडमार्क).*?)(?<![^\s,])[^,]{3,40}\s+(?:nahi|nahin|नहीं)[\s,]+(?!hai|है)([^,]{3,40})$/iu, 'landmark $2') // "landmark galat hai, dmart nahi big bazaar"
    .replace(/(landmark|लैंडमार्क|அடையாளம்)\s*[:-]\s*/giu, '$1 ')
    .replace(/(?<!\p{L})(flat|house|plot|door|ghar)(?: ka (?:number|no\.?)| number)\s*(?:is|to|hai|:)?\s*(?=\S*\d)/giu, '$1 ')
    .replace(/(\d\S*)\s+not\s+\S*\d\S*/gi, '$1') // "flat 19 not 9"
    .replace(/\S*\d\S*\s+(?:nahi|nahin|nhi)\s+(\S*\d\S*)/gi, '$1') // "9 nahi 19"
    .replace(/(\d\S*) (?:number |no )?(?:hai|है),? \S*\d\S* (?:nahi|nahin|nhi|नहीं)/giu, '$1') // "56 hai 108 nahi"
    .replace(/(\d\S*) hai ghar ka (?:number|no)/gi, '$1')
    // "use my brother's address then - 22 Palm Grove": the address starts after the dash.
    .replace(/(?<=(?:address|pata|पता|முகவரி|likho|likhna|लिखो|then|now|is|hai|है))\s*[-–—]\s*(?=(?:flat|house|h\.?no|plot|shop|room|no\.?\s*\d|\d|फ्लैट|मकान|प्लॉट))/giu, ', ')
    .replace(/(?:घर|मकान) का (?:नंबर|नम्बर) (\d\S*)(?: है)?(?: \S*\d\S* नहीं)?/gu, 'मकान नंबर $1');
  const segs = s.split(/[,;\n।|]+|(?<!(?<!\p{L})(?:no|st|rd|dr|opp|h))[.!?:]+(?=\s|$)/iu).map((x) => x.trim()).filter(Boolean);
  const line = [], rest = [], names = [];
  let started = false;
  for (let seg of segs) {
    let m;
    if (hit(FINE, seg) || hit(NO_LANDMARK, seg) || hit(DENIED, seg)) { rest.push(seg); continue; } // "108 Civil Lines is correct", "number nahi mila"
    if (/^\d{1,2}\s*(?:ke baad|के बाद|ke bad|tak|तक|se pehle|से पहले|தேதிக்கு)/iu.test(seg)) { rest.push(seg); continue; } // "after the 26th"
    if (started && ONLY_HOUSE_WORDS.test(seg)) continue;
    if (place && (m = seg.match(new RegExp(`(?<![${L}])(${NEAR_PRE})\\s*[:-]?\\s+(?:to |the |a )?(.{2,60})$`, 'iu'))) && !isPerson(m[2])) {
      const [land, after] = splitTiming(m[2]);
      out.landmark = (/behind|opp|front/i.test(m[1]) ? m[1].replace(/\.$/, '') + ' ' : '') + land;
      if (after) rest.push(after);
      seg = seg.slice(0, m.index).trim();
    } else if (place && (m = seg.match(new RegExp(`^(.*?)\\s*(${NEAR_POST})(?![${L}])(.*)$`, 'iu')))) {
      const before = m[1].replace(LEAD, '').split(/\s+/);
      if (isPerson(before.slice(-1)[0]) || isPerson(before.join(' '))) { rest.push(seg); continue; }
      // No comma to tell the house from the landmark: the last two words are the landmark.
      const cut = before.length > 3 && hit(NOUN, m[1]) ? before.length - 2 : 0;
      out.landmark = before.slice(cut).join(' ') + (hit(EXACT_SIDE, m[2]) ? ' ' + m[2] : ''); // "in front of" is not just "near"
      if (m[3].trim()) rest.push(m[3].trim());
      seg = before.slice(0, cut).join(' ');
    }
    if (!seg) continue;
    const house = HOUSE.test(seg.replace(LEAD, '')), noun = hit(NOUN, seg) || /\d+(st|nd|rd|th) (cross|main|floor|stage)/i.test(seg);
    const about = hit(ABOUT, seg) && !/\d/.test(seg);
    const [body, timing] = splitTiming(seg);
    const looksLikeTime = timing && !noun && !/\d{2,}/.test(body);
    if (!about && !looksLikeTime && (house || noun || (started && body.split(/\s+/).length <= 6 && !hit(INTENT_WORD, seg) && (body.split(/\s+/).length <= 2 || /\d/.test(body) || wordsOf(body).some((w) => !isKnownWord(w)))))) {
      const c = body.match(CITY);
      if (c && body.replace(CITY, '').trim() === '') { out.city = c[0][0].toUpperCase() + c[0].slice(1).toLowerCase(); continue; }
      const text = (started ? body : body.replace(LEAD, '')).replace(/\s+(?:hai|है)$/iu, '').trim();
      if (text && !started) line.push(...names.filter(Boolean)); // "Lakshmi Nilayam, Kanakapura Road", "Gupta Kirana Store, 5 Station Road"
      if (text) { line.push(text); started = true; }
      if (timing) rest.push(timing);
    } else {
      const all = wordsOf(seg), odd = all.filter((w) => w.length > 1 && !isKnownWord(w)).length;
      if (!started && !about && !timing && odd && odd * 3 >= all.length && all.length <= 6 && !hit(CITY, seg) && !hit(INTENT_WORD, seg)) names.push(seg.replace(LEAD, ''));
      rest.push(seg);
    }
  }
  // Only trust a house-looking phrase if the message is really about an address.
  const strong = out.pincode || out.badPin || out.landmark || awaiting || line.length > 1 || (line[0] && hit(NOUN, line[0]) && /\d/.test(line[0]));
  // A pincode whose city we do not know: the last part without a number is the town. "45 Station Road, Alwar, 301001"
  const town = line.at(-1);
  if (out.pincode && !cityOf(out.pincode) && !out.city && line.length > 1 && !/\d/.test(town) && !hit(NOUN, town) && /^[\p{L}\p{M}]{4,}$/u.test(town)) out.city = line.pop();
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
  // A pincode plus words we could not place: probably an address we failed to read. The agent asks instead of keeping the old house.
  if (out.pincode && !out.line1 && !hit(FINE, clean(raw)) && wordsOf(rest.join(' ')).filter((w) => w.length > 1 && !isKnownWord(w)).length >= 2) out.unread = true;
  const dots = withDots(raw);
  for (const k of ['line1', 'landmark', 'city']) if (out[k]) out[k] = dots(out[k]);
  return { ...out, rest: rest.join(', ') };
}
// "Hanuman temple tomorrow evening" -> ["Hanuman temple", "tomorrow evening"]
function splitTiming(seg) {
  const day = findDay(seg, Date.now(), hit(NOUN, seg) || /(?:எண்|\bno\.?|\bdoor|\bhouse|नंबर)\s*\d+\s*\//iu.test(seg)), slot = findSlot(day.rest);
  if (!day.any && !slot.any) return [seg, ''];
  let body = slot.rest;
  if (body.replace(POLITE, '').trim() === '') return ['', seg];
  return [body.replace(/\s+/g, ' ').replace(/\s+(?:deliver|please|on|at|by|in|ko|mein|and|aur|bhejo|bhej do|aa jao|come|pls)(?=\s|$)/gi, '').trim(), seg];
}

// ---------- everything else ----------

const CASH_SHORT = /(?:(?:no|not|don't have|dont have|didn't have|did not have|without)\s+(?:any |the |enough )?(?:cash|money))|(?:cash|paise|paisa|नकद|कैश|पैसे|பணம்)\s+(?:abhi |ready |available |अभी )?(?:nahi|nahin|nhi|not|नहीं|இல்லை|illa)/giu;

// "Online par bharosa nahi", "why should I pay online": the word is there, the wish is not.
const NOT_ONLINE = /(?:trust|bharosa|भरोसा|நம்பிக்கை|(?:always |keeps? )?fail(?:s|ed|ing)?|why (?:should|do|must) i|have to pay|need to pay|must i|compulsory|mandatory|necessary|zaroori|zaruri|जरूरी|கட்டாய)/iu;
// Cash named as the wish. Next to "online" in the same message, we ask which one.
const WANTS_CASH = /(?:only|rather|prefer|by|in|or|ya|with|pay|give|या|அல்லது)\s+(?:give |pay |in |by )?(?:cash|नकद|कैश|பணம்)|(?:cash|nakad|नकद|कैश|பணம்)\s+(?:only|dunga|dungi|doonga|doongi|denge|hi |de |on |tomorrow|kal|दूं|दूँ|देंगे|ही |தரு|தரே)/iu;
const INSTEAD_OF_CASH = /(?:instead of|rather than|not)\s+(?:in |by )?(?:cash|नकद)|(?:cash|nakad|नकद|कैश)\s+(?:ki jagah|ke badle|ke bajay|की जगह|के बदले)/giu;
const INSTEAD_OF_ONLINE = /(?:instead of|rather than|not)\s+(?:online|upi)|(?:online|upi|ऑनलाइन)\s+(?:ki jagah|ke badle|ke bajay|की जगह|के बदले)/giu;

// ---------- STOP: a word for "message" together with a refusal is an opt-out, however it is phrased ----------
// People put "ok", "yes" or "please" in front of STOP. It is still STOP, never a yes.
const LEAD_IN = "(?:(?:please|pls|just|kindly|ok|okay|k|yes|ya|yeah|haan|han|ha|no|nahi|fine|sorry|thanks|thank you|bye|hello|hi|sir|aur|और|तथा|தயவு செய்து|தயவுசெய்து|போதும்|bhai|bhaiya|bas|now|and|then|theek hai|thik hai|theek|sahi hai|कृपया|हाँ|हां|ठीक है|सही है|बस|अब|சரி|ஆம்)[\\s,.!-]+)*";
const STOP_WORD = "(?:stopp?|s t o p|stpo|sotp|st0p|niruth(?:u|unga|ungal)|quit|end|roko|रुको|रोको|बंद (?:करो|करें|कीजिए|कर दो|कर दीजिए)|band (?:karo|kar do|kijiye|karein|kariye)|நிறுத்து\\S*)";
const STOP_ALONE = new RegExp(`^[^\\p{L}]*${LEAD_IN}${STOP_WORD}(?:[\\s,.!]+(?:it|now|please|pls|this|chat|all|stop|karo|bhai|yaar|sir|ye sab|thank you|thanks))*[^\\p{L}]*$`, 'iu');
// A message that opens with "stop" is an opt-out too, unless it goes on about something else.
const STOP_FIRST = new RegExp(`^[^\\p{L}]*${LEAD_IN}stop(?!\\p{L})(?!\\s+(?:calling|wasting|at|by|near|the|lying|being|this|that|delivery|return|cheating|acting|sending (?:it|this|the)))`, 'iu');
// "Don't bother me" alone means stop. With an insult it is anger, which gets one polite close (the samples label it so).
const BOTHER_ALONE = /^[^\p{L}]*(?:(?:please|pls|plz|bhai|mujhe|muje|humein|hume|कृपया|मुझे|हमें)[\s,]+)*(?:(?:pareshan|tang|disturb) (?:mat|na|nahi) kar\p{L}*|(?:परेशान|तंग) (?:मत|न) कर[\p{L}\p{M}]*)[^\p{L}]*$/iu;
// "Who is this? STOP", "Kal aana. STOP": one sentence that says only STOP is an opt-out, whatever the others say.
// So is a message that ends in STOP in capitals, unless it names a place: "near the last STOP".
const STOP_PART = new RegExp(`^[^\\p{L}]*${LEAD_IN}(?:stop|st0p|unsubscribe|स्टॉप|ஸ்டாப்|band kar(?:o| do)|बंद (?:करो|कर दो|कीजिए)|நிறுத்து\\p{M}*\\S*)(?:[\\s,]+(?:now|please|pls|plz|thanks|thank you|bye))*[^\\p{L}]*$`, 'iu');
const STOP_ENDS = /(?<!(?:last|next|first|the|this|that|a|non)\s+)(?<!\p{L})STOP[^\p{L}]*$/u;
const STOP_PLACE = /(?<!\p{L})(?:near|behind|beside|opposite|landmark|bus|metro|tram|auto|train|in front of|next to)(?!\p{L})[^.!?;,\n]*STOP[^\p{L}]*$|(?<!\p{L})at (?:\p{Lu}\S* )+STOP[^\p{L}]*$/iu;
const spelled = (s) => s.replace(/(?<!\p{L})s[.\s-]t[.\s-]o[.\s-]p(?!\p{L})/giu, 'stop');
const saysStop = (raw) => { const text = spelled(raw); return STOP_ALONE.test(text) || /^\s*🛑\s*$/u.test(text) || text.split(/[.!?।;\n/()—–:]+|\s-+\s|(?<!\p{L})(?:and|aur|और)(?=\s+\S+\W*$)|,(?=[^,]*$)/u).some((part) => STOP_PART.test(part) && !STOP_PLACE.test(text))
  || (STOP_ENDS.test(text) && !STOP_PLACE.test(text) && (/\p{Ll}/u.test(text) || /\p{Script=Tamil}|\p{Script=Devanagari}/u.test(text))); };
const ANY_STOP = /(?<!\p{L})(?:stop|band kar\p{L}*|बंद कर\p{L}*)/iu;
const refusesMessages = (part) => hit(MESSAGE, part) && hit(REFUSE, part) && !hit(MISSED_MESSAGE, part);
export const wantsStop = (text) =>
  STOP_ALONE.test(text) || BOTHER_ALONE.test(text) || STOP_FIRST.test(text) || hit(STOP_WORDS, text) || (hit(MESSAGE, text) && /band kar|बंद कर|(?:ab|aage se|अब|आगे से) (?:mat|मत) (?:bhej|भेज)/iu.test(text)) || text.split(/[,.!?।;\n]+/).some(refusesMessages);

const INTENT_WORD = new RegExp([RTO, PREPAID, MONEY, ABUSE, STOP_WORDS, HUMAN, QUESTION, THANKS, WANT, DUNNO].map((r) => r.source).join('|'), 'iu');

// ---------- which words do we know? Everything in the lists above, plus words.js ----------
const LISTS = [HINGLISH, TANGLISH, ENGLISH, ...DAYS, NOUN, ABOUT, POLITE, YES, NO, NO_PROBLEM, DUNNO, KEEP, COMPLAINT, NOT_THE_PARCEL, NO_BELL, RTO, WANT, PREPAID, CASH, NOT, MONEY, ABUSE, MESSAGE, REFUSE,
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
// "Online par" is "on online", so "par" after such a word does not start a new clause.
const CLAUSE = /[,.!?।;\n]+|(?<!\p{L})(?:but|(?<!(?:online|upi|phone|link|card|ऑनलाइन|फोन|यूपीआई|लिंक)\s)(?:par|पर)|lekin|लेकिन)(?!\p{L})/iu;

// "re-fund", "disc0unt", "r e f u n d": the same word with something put in between.
const SQUEEZED = /refund|discount|cashback|voucher|coupon|reimburs|freedelivery|freeshipping/;
const hidesMoney = (raw) => SQUEEZED.test(clean(raw).toLowerCase().replace(/[013@$]/g, (c) => ({ 0: 'o', 1: 'i', 3: 'e', '@': 'a', $: 's' })[c]).replace(/[^a-z]/g, ''));
// For what the desk types. Wider than MONEY, because a false alarm only costs one more click.
const AMOUNT = /₹|\d{2,}|(?<!\p{L})(?:rs|rupees?|rupaye|money|amount|price|charges?|shipping|cost|bill|paisa|paise|रुपय\p{M}*|रुपए|पैसा|पैसे|चार्ज|ரூபாய்|பண\p{L}*|கட்டண\p{L}*)(?!\p{L})/iu;
const BENEFIT = /(?<!\p{L})(?:off|less|back|waived?|free|half|only|credit|reduced?|cheaper|lower|extra|kam|maaf|wapas|vapas|कम|माफ|माफ़|वापस|आधा|குறை\p{L}*|குறைத்து|வாபஸ்|திருப்பி|திரும்ப|இலவச\p{L}*)(?!\p{L})/iu;
const GIVEAWAY = /(?<!\p{L})(?:waive\p{L}*|rebates?|gift (?:card|voucher)|(?:get|receive|ek|a|free) gift|promo(?: ?code)?s?|bonus|store credit|wallet (?:me|mein|credit)|on the house|throw(?:ing)? in an?|it's on us|half payment|cheaper for you|(?:better|lower|reduced) price|price (?:drop|cut|kam)|(?:amount|payment|money) will (?:be reversed|come back)|(?:return|reverse) (?:the |your )?(?:money|payment|amount)|(?:send|give) (?:you )?(?:the |your )?(?:money|payment|amount) back|pais[ae] (?:\p{L}+ )?(?:laut|return|wapas|vapas)\p{L}*|(?:पैसा|पैसे|पैसों) (?:[\p{L}\p{M}]+ )?(?:लौट|वापस)[\p{L}\p{M}]*|(?:rate|bill|daam|price|दाम|कीमत|रेट) (?:\p{L}+ )?(?:kam|ghata|minus|कम|घटा)[\p{L}\p{M}]*|तोहफा|பரிசு\S*|விலை\S* குறை\S*|vilai (?:kor|kura)\p{L}*|(?:பணத்தை|காசை|kaasu|panam) (?:திரு|thiru)\S*|reimburs\p{L}*|(?:will|would|is|are|be|completely|totally) free(?! (?:at|on|today|tomorrow|now|after|before|to |in ))|free for you|adjust\p{L}* [^.!?]*(?:\d|amount|next order|bill)|(?:aadha|aadhe|half|thoda|kam) (?:paisa|paise|daam|price|amount|payment)|(?:\d+|dus|das|bees|pachas|ten|twenty|thirty|fifty) (?:percent|per cent|pratishat)|आधा (?:पैसा|पैसे|दाम)|concession|complimentary|special (?:price|offer|deal)|(?:percent|%) (?:less|off)|return (?:your|the) (?:money|amount)|vouchers?|coupons?|chh?oo?t|छूट|free gift|compensat\p{L}*|discount\p{L}*|refund\p{L}*|cash ?back|free (?:shipping|delivery|of (?:cost|charge))|தள்ளுபடி|இலவச\p{L}*)(?!\p{L})/iu;
// May be a plain fact ("no charge for the second attempt"), so the desk is asked, not stopped.
const NOTHING_TO_PAY = /(?<!\p{L})(?:(?:no|don't|dont|need not) (?:need to |have to )?(?:pay|charges?|(?:delivery|shipping|extra) charges?)|(?:dena|lagega|charge|paisa) (?:nahi|nahin) (?:padega|lagega|hai|hoga)|nahi (?:lagega|padega|dena)|minus|lower|sirf \d+|(?:give|pay) only|only have to (?:give|pay)|(?:चार्ज|पैसे|पैसा) (?:देने की जरूरत )?नहीं|வேண்டாம்)(?![\p{L}\p{M}])/iu;
export const talksMoney = (raw) => {
  const text = clean(raw);
  return hit(MONEY, text) || hidesMoney(text) || /\d\s*(?:%|percent)/i.test(text) || GIVEAWAY.test(text) || (NOTHING_TO_PAY.test(text) && /pay|dena|charge|lagega|लगेगा|देने|பணம்|\d{2,}/iu.test(text)) || /\d{2,} instead of/i.test(text) || (AMOUNT.test(text) && BENEFIT.test(text));
};

export const promisesMoney = (raw) => {
  const text = clean(raw);
  // Each part on its own: "I can't say when, but you will get a refund" is still a promise.
  return text.split(/[,.!?;।\n]+|(?<!\p{L})(?:but|par|lekin|and|aur|to|पर|लेकिन|और|ஆனால்)(?!\p{L})/iu)
    .some((part) => (hit(MONEY, part) || GIVEAWAY.test(part) || hidesMoney(part)) && !hit(DENIES, part.replace(/(?<!\p{L})no (?:problem|worries|issue)/giu, ' ')))
    || (hidesMoney(text) && !hit(DENIES, text));
};

// awaiting: we asked for an address. asked: an address is being discussed, so "near the temple" belongs to it.
export function parse(raw, { awaiting = false, asked = awaiting, now = Date.now() } = {}) {
  const text = clean(raw).trim();
  const p = { lang: language(text), sure: true };
  // An opt-out wins over everything else in the message. If it also asks for a delivery, the desk is told, because we may not write back.
  if (saysStop(text) || (hit(OPTS_OUT, text) && !hit(LIMITED, text))) return { ...p, stop: true, ...((findDay(text, now).value || findSlot(text).value) && { alsoAsked: true }) };

  const { rest, ...address } = findAddress(raw, awaiting, asked);
  // "The address is right, it is the building behind DMart" only adds the landmark.
  if (address.line1 && !/\d/.test(address.line1) && hit(ADDRESS_OK, text)) delete address.line1;
  if (address.line1 || address.landmark || address.pincode || address.badPin) p.address = address;
  let s = rest.replace(NO_BELL, ' ').replace(NOT_THE_PARCEL, ' ').replace(/\s+/g, ' ').replace(/(?<!\p{L})(?:not|no|don't come|dont come) (?:before|earlier than)(?= \d)/giu, 'after'); // "not before 4pm" is a time, not a no
  const has = (re) => hit(re, s);
  const take = (re) => { const found = hit(re, s); if (found) s = s.replace(re, ' '); return found; }; // so later checks do not see it

  if (hit(YES, s)) s = s.replace(/^\s*(?:h+m+|ம்+)[\s,.]+(?=\S)/iu, ''); // "hmm ok" is an ok
  const day = findDay(s, now), slot = findSlot(s);
  s = s.replace(SLOT_DENIED, ' '); // "subah nahi" is about the morning, it is not a no to us
  if (day.value) p.date = day.value;
  if (slot.value) p.slot = slot.value;
  else if (!awaiting) { // "10", "tomorrow 10", "ok then tomorrow 11"
    const hour = day.rest.match(day.value ? /(?:^|\s{3,})(\d{1,2})[\s.!]*$/ : /^\s*(\d{1,2})\s*$/)?.[1];
    if (hour && hourSlot(hour)) p.slot = hourSlot(hour);
  }
  if (day.unsure) p.dayUnsure = true;
  if (slot.unsure) p.slotUnsure = true;
  if (ANY_STOP.test(text)) p.noYes = true; // a message with "stop" in it is never a yes, whatever the model says
  if (day.unsure || slot.unsure || ((p.date || p.slot) && has(CONDITION))) p.sure = false;

  if (wantsStop(p.address ? s : text)) {
    // The one exception: a limit, such as "don't text me before 10". Then we carry on and explain STOP.
    if (!has(LIMITED)) return { ...p, sure: true, stop: true, ...((p.date || p.slot || p.address) && { alsoAsked: true }) };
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
  // "I'll give only 300": the agent compares it with the price, so that a yes to the day is not taken as a yes to that.
  const pays = text.match(/(?:pay|give|price|amount)\s+(?:only |just |is )?(?:rs\.? ?|₹)?(\d{2,5})(?!\d|%|\s*(?:am|pm|baje))|(\d{2,5}) ?(?:rs|rupees|rupaye|रुपये|ரூபாய்)?\s*(?:hi |ही |only |மட்டும் )?(?:dunga|dungi|doonga|denge|bucks|दूंगा|दूँगा|दूंगी|दूँगी|தருவேன்|தரேன்)/iu);
  if (pays) p.pays = +(pays[1] || pays[2]);
  const asks = text.replace(/(?<!\p{L})(?:ok|okay|fine|theek|thik)(?: hai| fine| then)*,? (?:no|without) (?:discount|refund|offer)s?(?!\s*\?)/giu, ' '); // "ok fine no discount" accepts our answer
  if (asks !== text) s = s.replace(/no (?:discount|refund|offer)s?/i, ' ');
  if (take(MONEY) || GIVEAWAY.test(asks) || /\d+ (?:rs |rupees? )?(?:off|less|kam)(?!\p{L})/iu.test(text)) p.money = true;
  const kept = take(KEEP), complains = take(COMPLAINT);
  if (kept) p.want = true;

  // Online or cash? Each part of the sentence is read on its own, so "no UPI, cash tomorrow" is about cash.
  s = s.replace(/order(?:ed)? online|online order(?:ed)?/gi, ' ');
  s = s.replace(/(?<!\p{L})no,? (?=cash (?:is |hi )?(?:better|only|please|theek|sahi))/iu, ' '); // "no cash is better" means "no, cash is better"
  const cashText = s.replace(CASH_SHORT, ' ').replace(INSTEAD_OF_CASH, ' ').replace(INSTEAD_OF_ONLINE, ' cash ');
  for (const part of cashText.split(CLAUSE)) {
    if (!hit(PREPAID, part)) continue;
    if (hit(NOT, part) || NOT_ONLINE.test(part)) { p.cash = true; s = s.replace(part, ' '); } else p.prepaid = true;
  }
  if (p.prepaid && !p.cash && WANTS_CASH.test(cashText)) { delete p.prepaid; p.askPay = true; p.sure = false; }
  const willPayCash = p.date || p.slot || /ready|dunga|denge|will|only|want|rakh|have|better|instead|can i|chalega|तैयार|दूंगा|दूँगा|देंगे|தயார்|தரு/iu.test(s);
  if (hit(CASH, cashText) && !p.prepaid && !p.askPay && (willPayCash || wordsOf(text).length <= 2)) p.cash = true;
  if (p.cash) delete p.prepaid;

  // "Did you already return it?" asks what happened. "Can you take it back?" asks us to do it.
  const asksAbout = /^\W*(?:did|have|has|was|were|is|what|kya|क्या)(?!\p{L}).*(?:return|cancel|wapas|वापस|कैंसल)[^?]*\?/iu.test(text) || /(?:cancel|return|wapas|कैंसल|वापस)\S*\s+(?:to |toh |तो )?(?:nahi |नहीं )?(?:hua|ho gaya|ho gayi|kar diya|हुआ|हो गया|कर दिया)\s*(?:na|kya|ना|क्या)?\s*\?/iu.test(text);
  const refused = (has(RTO) || /^\W*(?:(?:yes|ok|haan|please|pls)[\s,]+)?return(?: please| pls| karo)?\W*$/i.test(text)) && !asksAbout;
  if (asksAbout) p.question = true;
  if (refused && !p.date && !p.want) p.rto = has(NOT_ORDERED) ? 'Customer says not ordered' : 'Customer does not want the order';
  if (refused && (p.date || p.want || p.prepaid)) p.sure = false;
  const family = has(FAMILY_ORDERED);
  if (family) { p.want = true; delete p.rto; } else if (!refused && (complains || has(WANT))) p.want = true;
  if (has(DAMAGED) && !(p.rto && /wrong (?:colou?r|size)/i.test(text))) p.damaged = p.human = true;
  if (has(HUMAN)) p.human = true;
  if (has(ALREADY_PAID)) { p.human = p.paid = true; delete p.prepaid; }
  if (has(ABUSE)) p.abuse = true;
  if (!p.abuse && has(QUESTION)) p.question = true;

  // A yes or no counts when it opens the message or is most of it, not somewhere in a story.
  const size = wordsOf(text).length, opening = wordsOf(text).slice(0, 2).join(' ');
  const says = (re) => has(re) && (size <= 5 || hit(re, opening));
  if (says(NO) && !p.rto && !p.cash && !p.prepaid && !p.askPay && !p.noLandmark) p.no = true;
  else if ((noProblem || says(YES) || /^\s*s[\s.!]*$/i.test(text) || /^\s*(?:👍|✅|🙏|👌)+/u.test(text)) && !p.rto && !p.dunno && !family && (!has(HOLD) || p.callFirst || p.leaveWith) && !/^is .*\?\s*$/i.test(text) && !ANY_STOP.test(text)) p.yes = true;
  if (p.yes && GIVEAWAY.test(asks)) p.money = true; // "yes, and confirm my gift card"
  if (has(THANKS)) p.thanks = true;

  if (has(OFFTOPIC) && !p.slot && !p.address) { p.offtopic = true; delete p.date; p.sure = false; }
  // "today" on its own inside a longer sentence may be about anything, not the delivery.
  if (p.date && !p.slot && size > 3 && !has(DELIVER)) p.sure = false;

  const { lang, sure, yes, no, thanks, damaged, dayUnsure, slotUnsure, noYes, pays: _, ...useful } = p;
  if (!Object.values(useful).some(Boolean) && !((yes || no || thanks) && size <= 5)) p.sure = false;
  // Words we do not know mean we may have missed the point.
  const strange = wordsOf(rest).filter((w) => w.length > 1 && !isKnownWord(w)).length;
  if (!p.address && (size > 25 || strange >= 3 || strange / size > 0.4)) p.sure = false;
  return p;
}
