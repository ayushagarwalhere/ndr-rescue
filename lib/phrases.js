// The phrases the agent knows, one list per meaning. How they are used is in parse.js.
// How to read the long patterns: each is a list of ways to say ONE thing, separated by "|".
//   W('kal|tomorrow', 'நாளை') matches "kal" or "tomorrow" as whole words, or a Tamil word starting with "நாளை".
//   (?: ... ) groups, ? means "may be missing", \\w* means "any ending", (?! ... ) means "but not if this follows".
// To teach the agent a new way to say something, add it to the right list and add the sentence to test/parse.test.js.
export const L = '\\p{L}\\p{M}\\p{N}';
// Latin and Hindi words must match whole; Tamil words take endings, so only their start is fixed.
const words = (latinHindi, tamil) => new RegExp(
  [latinHindi && `(?<![${L}])(?:${latinHindi})(?![${L}])`, tamil && `(?<![${L}])(?:${tamil})[${L}]*`].filter(Boolean).join('|'), 'giu');
export const hit = (re, s) => { re.lastIndex = 0; return re.test(s); };

export const clean = (s) => String(s).normalize('NFC').replace(/[़‌‍]/g, '').normalize('NFC')
  .replace(/[\u200b\u2060\ufeff\u00ad]/g, '').replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) // invisible and full-width characters
  .replace(/[०-९]/g, (d) => d.charCodeAt(0) - 0x966).replace(/[௦-௯]/g, (d) => d.charCodeAt(0) - 0xbe6)
  .replace(/[’‘`]/g, "'");
// Hindi patterns are written normally below and go through the same clean-up as the message.
// Line breaks inside a pattern are only there to keep the lines short.
const join = (s) => s && clean(s.replace(/\n\s*/g, ''));
export const W = (lh, ta) => words(join(lh), join(ta));


export const HINGLISH = W(`hai|hain|hu|hoon|nahi|nahin|nhi|nai|kal|parso|parson|aaj|subah|shaam|sham|dopahar|haan|han|haa|karo|kar|karna
    |bhej|bhejo|dena|mujhe|mera|meri|mere|chahiye|theek|thik|sahi|galat|wapas|ghar|tha|thi|kya|kyun|kab|bhaiya
    |bhai|aao|aa|jao|ji|paas|yaar|mat|abhi|baad|se|ko|ka|ki|ke|toh|hum|aap|tum|band|bekaar|accha|acha|paise|kaun
    |batao|raha|rahe`);
export const TANGLISH = W(`naalai|nalai|naalaiku|venum|vendum|vendam|vendaam|illa|illai|aama|aamaa|sari|kaalai|kalaila|maalai|madhiyam
    |anuppunga|vaanga|enaku|ennoda|naan|pannunga|pannala|irukku|mudiyuma|panam`);
export const ENGLISH = W(`the|is|it|it's|i|i'm|my|please|want|need|tomorrow|today|come|deliver|delivery|can|you|your|not|don't|what|who
    |when|address|yes|if|get|pay|order|parcel|why|how|will|would|this|that|ordered|only|work|then|all|have|was
    |are`);
export const CITY = W(`new delhi|navi mumbai|greater noida|noida|gurgaon|gurugram|ghaziabad|faridabad|thane|kolkata|calcutta|ahmedabad
    |surat|vadodara|rajkot|indore|bhopal|nagpur|nashik|kanpur|agra|kota|varanasi|prayagraj|allahabad|ranchi|jamshedpur
    |bhubaneswar|guwahati|chandigarh|ludhiana|amritsar|dehradun|udaipur|jodhpur|kochi|madurai|mysuru|mysore|mangalore
    |mangaluru|vizag|visakhapatnam|vijayawada|raipur|नोएडा|गुड़गांव|गुरुग्राम|गाजियाबाद|ठाणे|कोलकाता|अहमदाबाद|सूरत
    |इंदौर|भोपाल|नागपुर|कानपुर|आगरा|वाराणसी|रांची|delhi|mumbai|pune|bengaluru|bangalore|chennai|coimbatore|hyderabad
    |lucknow|jaipur|patna|दिल्ली|मुंबई|पुणे|बेंगलुरु|बैंगलोर|चेन्नई|कोयंबटूर|हैदराबाद|लखनऊ|जयपुर|पटना|சென்னை|கோயம்புத்தூர்
    |கோவை|மும்பை|பெங்களூரு|பெங்களூர்|டெல்லி|ஹைதராபாத்`);
export const NOUN = W(`flat|plot|sector|apartments?|apts?|lane|cross|road|rd|street|st|nagar|colony|extension|extn|block|floor|tower
    |wing|phase|villa|society|residency|enclave|vihar|layout|marg|chowk|gali|mohalla|bhavan|bhawan|complex|building
    |bldg|stage|main road|h\\.?no|makaan|makan|salai|theru|puram|chawl|(?:gram|gaon|gao|village|vill)(?! (?:gaya|gayi|gaye|ja|jaa|jana|me|mein|se|hu|hai|aaya|jaunga))
    |post(?=[ -]+\\p{L})(?![ -]+(?:lunch|noon|office|kar|it|me|the))|dist|district|jila|zila|tehsil|taluka?|shop(?= *(?:no|number|#)?\\.? *\\d)
    |qtr|quarter|चॉल|ग्राम|गांव|गाँव|पोस्ट|ज़िला|तहसील|फ्लैट|प्लॉट|मकान|सेक्टर|गली|रोड|नगर|कॉलोनी|मोहल्ला|मार्ग
    |अपार्टमेंट|ब्लॉक|मंजिल`, 'தெரு|வீதி|சாலை|நகர்|பிளாட்|ஃபிளாட்|அடுக்கு|மாடி|கிராம');
export const EXACT_SIDE = W("(?:ke )?(?:saamne|samne|peeche|piche)|ke bagal(?: mein)?|के (?:सामने|पीछे|बगल में)", 'எதிரில்|எதிரே|பின்னால்|பின்புறம்');
// Sentences that talk about the address without giving one: "address galat hai", "house no is missing".
export const ABOUT = W("wrong|incorrect|missing|incomplete|galat|गलत|अधूरा|kaat|update|change|adhura|tha", 'தவறு|தவறான|விடுபட்ட|மாற்ற');
export const POLITE = W(`please|pls|kindly|thanks|thank you|dhanyavaad|shukriya|bhaiya|bhai|sir|madam|sorry|hai|है|hi|hello|ok|haan
    |yes|deliver|bhejo|bhej do|aana|aao|come|deliver it|send it|is|it|and|aur|on|at|by|in|the|को|में|ko|mein|me
    |se`);
// "haan sahi hai"
export const YES = W(`yes|yess+|looks good|sounds good|all good|absolutely|great|that's right|thats right|yep|yeah|yup|ya|y|correct
    |right|ok|okay|okey|k|sure|confirm|confirmed|perfect|fine|go ahead|haan|haa|han|ha|haanji|ji|sahi|theek|thik
    |thk|hn|hnji|bilkul|done|हाँ|हां|हा|जी|सही|ठीक|बिल्कुल|ओके|aama|aamaa|aamam|sari|seri|correct ah`, 'ஆம்|ஆமா|சரி|ஓகே');
// "ok wait", "yes but not tomorrow": starts like a yes, but is not one yet
export const HOLD = W("wait|hold on|let me|but|if|ask|ruko|rukiye|lekin|par kal|puch\\w*|रुको|रुकिए|लेकिन|पूछ[\\p{L}\\p{M}]*", 'ஆனால்|ஆனா(?!\\p{L})|கேட்டு');
export const NO = W("no|nope|nah|not correct|not right|nahi|nahin|nhi|nai|wrong|incorrect|galat|नहीं|नही|गलत|illa|illai", 'இல்லை|இல்ல|தவறு|தவறான');
// "don't send it back", "wapas mat bhejo": the opposite of RTO, so it is checked first
export const KEEP = W(`(?:did not|didn't|didnt|never|haven't|have not) (?:even )?(?:refuse|reject|return|deny|denie)d?(?: (?:it|anything|any|the))?
    |(?:refused?|rejected|cancell?ed) (?:it )?by (?:mistake|accident)|(?:by mistake|accidentally|mistakenly|galti se|ghalti se) (?:i |we |maine |humne )?(?:refused?|rejected|cancell?ed|mana|cancel|reject|return)(?: it)?(?: (?:kar|ho|kiya|kar diya|ho gaya|kar di))*(?: tha| thi)?
    |(?:refuse|mana|cancel|reject|return) (?:hi |kabhi )?(?:nahi|nahin|nhi) (?:kiya|kia|kari|ki)(?: tha)?|(?:मना|रिफ्यूज|कैंसल|कैंसिल|वापस) (?:ही |कभी )?नहीं (?:किया|की)(?: था)?
    |(?:गलती|गलति) से (?:मना|कैंसल|कैंसिल|रिफ्यूज|वापस)(?: (?:कर|हो|किया|दिया|गया|था))*|(?:don't|dont|do not|never|not|no need to) (?:want (?:to |you to )?|have to )?(?:cancel|return|(?:send|take|bring) (?:it |this )?back)(?: it)?
    |why (?:return|cancel)(?: it)?|(?:cancel|stop) (?:the |my |that |this )?return|return cancel(?: kar\\w*)?|(?:wapas|vapas|return|cancel) (?:mat|nahi|nahin|nhi|na) (?:bhej\\w*|kar\\w*|kijiye|le ja\\w*|chahiye)
    |(?:वापस|कैंसल|कैंसिल|रद्द) (?:मत|नहीं|न) (?:भेज[\\p{L}\\p{M}]*|कर[\\p{L}\\p{M}]*|ले जा[\\p{L}\\p{M}]*)|(?:did not|didn't|didnt|haven't) cancel
    |cancel (?:nahi|nahin) (?:kiya|karna|karo)|cancel mat (?:karo|karna|kijiye)|(?:wapas|return) mat (?:karo|bhejo|karna)
    |रद्द मत|कैंसल मत|cancel panna(?:adhinga|dhinga)`, `வேண்டாம்\\s?(?:னு|ன்னு|என்று) (?:நான் )?சொல்ல(?:வே)?(?: இல்ல|வில்ல|ல)|தவறுதலா(?:க)? (?:வேண்டாம்|ரத்து)|(?:திருப்பி|திரும்ப) அனுப்ப வேண்டாம்
    |(?:திருப்பி|திரும்ப) அனுப்பாத|ரத்து செய்ய வேண்டாம்|ரத்து செய்யாதீர்கள்|ரிட்டர்ன் பண்ணி(?:டா|ட வேண்டா)`);
// "nobody came", "call bhi nahi aaya": a complaint about last time. They want the parcel; it is not a no, and not a request for a call.
export const COMPLAINT = W(`no (?:call|sms|message|msg)s?(?: and| or|,)? no (?:call|sms|message|msg)s?|(?:koi )?(?:call|sms|message|msg|मैसेज|मेसेज|कॉल) (?:nahi|nahin|nhi|नहीं)(?: aur| और)? (?:koi |कोई )?(?:call|sms|message|msg|मैसेज|मेसेज|कॉल) (?:nahi|nahin|nhi|नहीं)
    |(?:no ?one|nobody) (?:has |have |had |ever |even )*(?:came|come|called|rang|knocked|visited|contacted|turned up|showed up)(?: (?:me|here|home|to (?:my |the )?(?:house|door|home)))?
    |(?:did not|didn't|didnt|hasn't|haven't|never) (?:even |ever )*(?:call(?:ed)?|came|rang|ring|knock(?:ed)?|show(?:ed)? up|turn(?:ed)? up|visit(?:ed)?)(?: (?:me|us|the bell|at my door))?
    |(?:did not|didn't|didnt) (?:even |ever )*come|no call (?:came|from)|koi (?:bhi )?(?:nahi|nahin|nhi) (?:aaya|aya|aata|aayi)(?: tha)?
    |koi (?:bhi )?(?:aaya|aya) (?:hi )?(?:nahi|nahin|nhi)|(?:call|phone|fone) (?:bhi |tak |hi )*(?:nahi|nahin|nhi) (?:aaya|aya|kiya|kia|aayi)
    |(?:call|phone|fone) (?:aaya|aya|kiya) (?:hi )?(?:nahi|nahin|nhi)|yaa?rum varal\\w*|(?:call|phone) (?:varal|pannal)\\w*
    |कोई (?:भी )?नहीं आया(?: था)?|कोई (?:भी )?आया (?:ही )?नहीं|(?:कॉल|फोन) (?:भी |तक |ही )*नहीं (?:आया|किया)|(?:कॉल|फोन) (?:आया|किया) (?:ही )?नहीं`, 'யாரும் (?:வர|வந்த)(?:வே|வில்லை|ல|தே)(?: இல்ல)?|(?:கால்|போன்) (?:வர|பண்ண)(?:வே|வில்லை|ல)(?: இல்ல)?');
// Things that broke or arrived, but not the parcel: "doorbell is broken", "salary mil gaya".
export const NOT_THE_PARCEL = W(`(?:tabiyat|tabiyet|tabeeyat|health|door ?bell|bell|lift|elevator|gate|car|bike|scooter|gaadi|gadi|mood|mausam|internet|network|sim) (?:(?:bhi|is|was|thodi|thoda|bahut|has been|got|ho) )*(?:kharab|broken|damaged|toota|tooti|tuta)(?: (?:hai|tha|thi|ho gaya|ho gayi))*
    |(?:my |mera )?(?:phone|mobile|fone) (?:(?:was|had|bhi) )*(?:kharab|broken|damaged) (?:tha|then|that day|ho gaya tha)
    |my (?:phone|mobile) (?:is|was|got) (?:broken|damaged)|broken (?:leg|arm|hand|lift|bell|doorbell|phone)|(?:salary|pagar|cash|paise|paisa|chhutti|chutti|leave) mil (?:gaya|gayi|gaye|chuka|chuki)(?: hai)?
    |(?:तबियत|तबीयत|घंटी|लिफ्ट|गाड़ी) (?:बहुत |भी |थोड़ी )*खराब(?: (?:है|थी|था))?|(?:फोन|मोबाइल) खराब (?:था|हो गया था)
    |(?:सैलरी|पैसे|पैसा|कैश|छुट्टी) मिल (?:गया|गई|गए)(?: है)?`);
export const NO_BELL = W(`(?:aur |and )?(?:door ?)?bell (?:mat|na|nahi) baja\\w*|(?:and )?(?:don't|dont|do not) (?:ring|press) (?:the )?(?:door ?)?bell
    |(?:और )?घंटी (?:मत|न) बजा[\\p{L}\\p{M}]*`);
// "i don't want it", "cancel kar do", "take it back". The (?! ... ) after "wapas" lets "wapas aana" (come again) through
export const RTO = W(`(?:don't|dont|do not|didn't|no longer|not) (?:want|need|wanted)(?: it| this)?|not interested|return (?:it|this|the|order|karo|kar do)
    |send (?:it )?back|take (?:it )?back|cancel(?:led|lation)?|never ordered|(?:didn't|didnt|did not|haven't|have not|not) order(?:ed)?
    |pass on (?:this(?: one)?|it|the (?:order|parcel))|(?:mood|mann) nahi (?:hai )?(?:ise |is |order |parcel )?len[ae] ka|rehne do
    |(?:ab )?(?:is(?:ka|ki) )?(?:koi )?kaam nahi(?: hai)?|दूसरी जगह से ले लिया|अब इसका कोई काम नहीं
    |not (?:mine|my (?:order|parcel|package))|no need|not needed|vera (?:onnu |edathula )?vaang\\w*|(?:ordered )?by mistake
    |galti se|refuse|zaroorat nahi|(?:zaroorat|zarurat|jarurat) (?:nahin|nhi)|zarurat nahi|nahi (?:chahiye|chaiye|chahie|lena|mangaya|mangwaya)
    |nhi chahiye|nahin chahiye|(?:wapas|vapas|vapis)(?! (?:aa|aana|aao|aaoge|aaiye|aata|aati|aaunga|aayega|aaya|ghar|kab|kyu|kyun|gaya|gaye|chala|chale|le (?:gaya|gaye))(?!\\p{L}))
    |order (?:kiya )?(?:hi )?(?:nahi|nahin|nhi)(?: (?:kiya|kia|diya))?|रद्द|कैंसल|कैंसिल|वापस(?! (?:आ|कब|क्य|गय|गए|चल|ले गय|ले गए))
    |(?:ज़रूरत|जरूरत) नहीं|नहीं (?:चाहिए|लेना|मंगाया|मंगवाया)|(?:ऑर्डर|आर्डर) (?:ही )?नहीं|vendam|vendaam|venam
    |order pannala|thiruppi`, 'வேண்டாம்|தேவையில்லை|தேவை இல்லை|திருப்பி|திரும்ப அனுப்|ரத்து|ஆர்டர் (?:செய்ய|பண்ண)(?:வே|வில்லை|ல)|கேன்சல்|வேறு கடையில் வாங்கிவிட்டேன்|இது எனக்குப் பயன்படாது');
export const NOT_ORDERED = W(`never ordered|(?:didn't|didnt|did not|haven't|have not|not) order(?:ed)?|not (?:mine|my (?:order|parcel|package))
    |order (?:hi )?(?:nahi|nahin|nhi) (?:kiya|kia|diya)|नहीं (?:मंगाया|मंगवाया)|(?:ऑर्डर|आर्डर) (?:ही )?नहीं|order pannala`, 'ஆர்டர் (?:செய்ய|பண்ண)(?:வே|வில்லை|ல)');
export const WANT = W("(?:i |still |yes )*(?:want|need) (?:it|this|the|my)|deliver again|re-?deliver|come again|try again|chahiye|चाहिए|venum|vendum", 'வேண்டும்|வேணும்');
// "Yes, my husband ordered it" is somebody claiming the parcel, not a yes to sending it back.
export const FAMILY_ORDERED = W(`(?:husband|wife|son|daughter|brother|sister|mother|mom|father|dad|cousin|roommate|friend|bhai|behen|bahan|beta|bete|beti|papa|mummy|pati|patni|dost|भाई|बहन|बेटे|बेटी|पति|पत्नी|मम्मी|पापा) (?:ne |ने )?(?:has |had |have )?(?:ordered|bought|order kiya|mangaya|mangwaya|ऑर्डर किया|आर्डर किया|मंगाया|मँगाया|मंगवाया)`, '(?:மகன்|மகள்|மனைவி|கணவர்|தம்பி|அண்ணன்|அம்மா|அப்பா|அக்கா|தங்கச்சி) (?:தான் )?ஆர்டர் (?:பண்ணி|செய்)');
export const PREPAID = W(`online|upi|gpay|google pay|phone ?pe(?! (?:hi )?(?:baat|bolo|batao|btao|call))|paytm|prepaid|pre-paid|payment link
    |pay ?link|link|net ?banking|(?:debit|credit) card|card se|settle (?:this|it) (?:from|using|through) (?:my )?(?:phone|mobile)
    |scan (?:and |karke )?pay|pay (?:by|using) (?:a |my )?(?:phone|mobile)
    |ऑनलाइन|यूपीआई|लिंक|गूगल पे|फोन ?पे(?! (?:ही )?(?:बात|बोल|बता|कॉल))|पेटीएम`, 'ஆன்லைன|யுபிஐ|லிங்க்|ஜிபே|ஜி பே|கூகுள் பே|கூகிள் பே|போன்பே|போன் பே|ஃபோன்பே|பேடிஎம்');
export const CASH = W("cash|nakad|नकद|कैश", 'பணம்|ரொக்க');
export const MONEY = W(`discounts?|refund(?:ed)?|cash ?back|coupon|offer|(?:for |delivery )free|free (?:delivery|mein|me|gift)|muft
    |compensation|(?:kam|less) (?:karo|kar do|price)|money back|rebate|pais[ae] (?:wapas|vapas|laut\\w*)|price kam|reduce (?:the )?price|\\d+ ?% ?(?:off)?|छूट|डिस्काउंट
    |रिफंड|कम कर(?:ो| दो)?|मुफ्त|(?:पैसा|पैसे) (?:वापस|लौटा)|thallupadi`, 'தள்ளுபடி|டிஸ்கவுண்ட்|ரீஃபண்ட்|ரீபண்ட்|பணத்தை திரு|பணம் திரு|இலவச');
export const ABUSE = W(`idiots?|stupid|useless|worst|go to hell|shut up|fools?|nonsense|rubbish|pathetic|fuck\\w*|f\\*+k|shit\\w*|bastards?
    |assholes?|bloody|morons?|bekaa?r|bewa?koof (?:ho|log|hai|insaan)|pagal|paagal|gadhe?|dimaag mat|dimag mat
    |dimaag kharab|chutiy\\w*|madarchod|bhenchod|behenchod|bc|mc|saal[ae]|haram\\w*|kutt[ae]|kamin\\w*|bakwas|pareshan
    |बेकार|पागल|परेशान|बकवास|हरामी|हरामखोर|कमीने|कुत्ते|साले|मूर्ख|गधे|बेवकूफ|दिमाग मत|loosu|muttal|waste fellow`, 'பயனற்ற|தொல்லை|முட்டாள்|லூசு|பைத்திய|மோசமான|நாயே');
export const ALREADY_PAID = W("already paid|(?:have|had) paid|paid (?:already|online)|payment (?:kar diya|kar di|ho gaya|ho gayi|done)|pay kar (?:diya|chuka)");
export const HUMAN = W(`(?:talk|speak) to (?:a |an |some|the |your )?(?:human|agent|person|someone|manager|executive|supervisor)|human
    |real person|customer care|(?:phone|call) (?:pe|par|pr) (?:hi )?(?:baat|bolo|batao|btao)|call me|call back
    |call karo|phone karo|call kijiye|baat kara\\w*|baat karni|insaan|manager|(?:already|have) (?:received|got|delivered)
    |already (?:have|got) it|mil (?:gaya|chuka)|parcel (?:to |toh )?aa (?:gaya|chuka)|(?:neighbou?r|guard|watchman|security|brother|sister|wife|husband|mother|father|son|daughter) (?:has|took|got|received|collected) it
    |(?:delivered|gave|given) (?:it )?to my (?:neighbou?r|guard|watchman|brother|sister|wife|husband|mother|father)|vandhuduchu|vanthuduchu|मिल (?:गया|चुका)|(?:फोन|कॉल) पर (?:ही )?(?:बात|बताओ)
    |बात करनी|बात कराओ|कॉल करो|कॉल कीजिए`, 'பேச வேண்டும்|பேசணும்|கால் பண்ணுங்க|அழைக்கவும்|கிடைத்துவிட்டது|வந்துவிட்டது|வந்துடுச்சு|வந்திருச்சு|கிடைச்சாச்சு|கிடைச்சிடுச்சு|கிடைச்சிருச்சு|வந்தாச்சு');
export const QUESTION = W(`(?:a |chat ?)bot|robot|who (?:is this|are you)|which (?:order|product|item|company)|what (?:order|product|item|is this|is it)
    |how much|scam|fraud|fake|what do you mean|matlab kya|kaun (?:ho|bol|baat)|kaun sa|konsa|kaunsa|kitna|kitne|kitni|कौन (?:हो|हैं|सा|बोल|बात)|कौनसा|कितना|कितने
    |yaaru|evlo`, 'யார் நீங்க|எவ்வளவு|எந்த ஆர்டர்|என்ன ஆர்டர்');
export const THANKS = W("thanks?|thank you|thx|ty|dhanyavaad|dhanyawad|shukriya|great|nice|धन्यवाद|शुक्रिया|nandri|bye", 'நன்றி');
export const OFFTOPIC = W("match|cricket|score|ipl|weather|mausam|joke|movie|song|news|recommend|good phone|accha phone|acha phone|मैच|क्रिकेट|मौसम|चुटकुला|अच्छा फोन", 'மேட்ச்|கிரிக்கெட்|வானிலை|நல்ல போன்|ஜோக்');
export const DELIVER = W(`deliver\\w*|come|send|bring|aao|aa|aana|aaiye|bhej\\w*|la|lao|available|free|home|ghar|works|theek|ok|आ|आना
    |आइए|भेज|भेजो|दे|लाओ|vaanga|anuppunga|kudunga`, 'வா|அனுப்பு|கொடு|கொண்டு|டெலிவரி');
export const ADDRESS_TALK = W("address|pata|पता|location|house number|ghar ka number", 'முகவரி|விலாச');
export const ADDRESS_OK = W(`(?:address|pata|पता) (?:is |to |तो |bilkul |already |ekdum |bhi |बिल्कुल |एकदम |भी )*(?:correct|right|fine|same|ok|sahi|theek|सही|ठीक)
    |same address|wahi address|usi address`, 'முகவரி சரி');
// "no problem" and "koi dikkat nahi" are a yes; "not sure" is neither.
export const NO_PROBLEM = W(`no (?:problem|probs|issues?|changes?|worries)|nothing to change|koi (?:dikkat|dikat|problem|baat|issue) (?:nahi|nahin|nhi)
    |कोई (?:दिक्कत|समस्या|बात|परेशानी) नहीं`, 'பிரச்சனை இல்லை|பிரச்சினை இல்லை|பரவாயில்லை');
export const DUNNO = W(`not sure|unsure|not decided|(?:do not|don't|dont) know|no idea|pakka nahi|(?:mujhe )?(?:nahi pata|pata nahi)(?: hai)?
    |let me (?:think|check|see)|will (?:let you know|tell you|confirm later)|hmm+|theriyala|theriyathu|(?:मुझे )?पता नहीं
    |नहीं पता|सोच कर|सोचकर`, 'தெரியவில்லை|தெரியல|யோசித்து');
export const NOT = W("no|not|don't|dont|do not|can't|cant|cannot|won't|without|nahi|nahin|nhi|nai|mat|नहीं|मत|बिना|illa|illai|vendam|vendaam|theriyathu", 'இல்லை|வேண்டாம்|முடியாது|தெரியாது');
// "mujhe [message] [nahi] chahiye" = MESSAGE + REFUSE
export const MESSAGE = W("messages?|messaging|msgs?|msging|sms|texts?|texting|whatsapp|notifications?|contact(?:ing)?|sampark|मैसेज|मेसेज|संदेश|संपर्क|व्हाट्स ?[एऐ]प", 'வாட்ஸ் ?[அஆ]ப்|மெசேஜை|மெசேஜ்|மெஸேஜ்|மேசேஜ்|செய்தி|தொடர்பு');
export const REFUSE = W(`stop|quit|no more|no|not|never|don't|dont|do not|band|na bhej\\w*|na kar\\w*|mat|mt|nahi|nahin|nhi|बंद|मत|नहीं
    |न|vendam|vendaam|venam|venaam|panna ?(?:vendam|dhinga|dheenga|adhinga)|anupp?a(?:dhinga|dheenga|dhe|thinga)`, 'வேண்டாம்|அனுப்பாத|பண்ணாத|நிறுத்து|செய்யாத|வேணாம்');
// "The courier did not contact me" is a complaint about the past, not a request to us.
export const MISSED_MESSAGE = W(`no (?:call|sms|message|msg)s?(?: and| or|,)? no (?:call|sms|message|msg)(?!.*(?:please|pls|chahiye|again|any ?more|karo))
    |(?:koi )?(?:call|sms|message|msg|मैसेज|मेसेज|कॉल) (?:nahi|nahin|nhi|नहीं)(?: aur| और)? (?:koi |कोई )?(?:call|sms|message|msg|मैसेज|मेसेज|कॉल) (?:nahi|nahin|nhi|नहीं)(?!.*(?:chahiye|चाहिए))
    |व्हाट्स ?[एऐ]प (?:पे|पर) नहीं(?! (?:भेज|कर|चाहिए))|(?:whatsapp|message|msg|sms) (?:pe|par|pr) (?:nahi|nahin|nhi)(?! (?:bhej|kar|chahiye))|(?:did not|didn't|didnt|hasn't|haven't|has not|have not|could not|couldn't) (?:even )?(?:contact|text|message|msg|whatsapp)\\w*
    |(?:never|nobody|no one|nobody has) (?:contacted|texted|messaged)|came|contact (?:from|with|number)|not working
    |not on whatsapp|(?:while|when) driving|(?:contact|sampark|message|msg|संपर्क|मैसेज) (?:nahi|nahin|nhi|नहीं) (?:kiya|kia|ki|hua|aaya|किया|की|हुआ|आया)
    |get|got|see|saw|seen|receive|received|read|mila|mili|aaya|aayi|dekha|मिला|मिली|आया|देखा`, 'வரவில்லை|வரல|பார்க்க');
export const STOP_WORDS = W(`unsubscribe|opt me out|block my number|opt[ -]?out|stop (?:it )?(?:bhejna|karo|kar do|kijiye|all)|(?:want|wish|like) to stop (?:receiving|getting)
    |(?:not|don't|dont) (?:want|wish|like) to (?:receive|get)|cancel (?:all )?(?:the |these )?messages?|(?:i )?said stop
    |(?:do not|don't|dont|never) send (?:me )?(?:anything|any)(?: more)? (?:again|any ?more|messages?|msgs?|texts?)|remove (?:me|my number)|(?:delete|remove|hata do|delete karo) (?:my|mera) number|(?:mera )?number (?:hata do|delete kar\\w*)
    |take me off|leave me alone|dnd|(?:don't|dont|do not|stop) (?:disturb|bother|trouble)\\w*(?! (?:the|my) )|block me|(?:मेरा |मेरे )?नंबर (?:हटा|हटाओ|डिलीट)[\\p{L}\\p{M}]*
    |bas karo|(?:ye|yeh|ये|यह) (?:sab|सब) (?:band kar\\w*|बंद (?:करो|करें|कीजिए|कर दो))
    |opting out|cease (?:all )?(?:communications?|contact|messages?|messaging)|take my (?:number|name) off|number (?:list )?se (?:nikal|hata)\\w*|thondh?ara[vw]u (?:panna|seyya|venda)\\w*
    |(?<!(?:बस|मेट्रो|ऑटो|ट्राम) )स्टॉप(?! (?:के|पर|से|में|तक))`, // a bus stop in an address is not STOP
  'தொந்தரவு (?:செய்யாத|பண்ணாத|வேண்டாம்)|(?<!(?:பஸ்|பேருந்து|மெட்ரோ|ஆட்டோ) )ஸ்டாப்(?! (?:அருக|பக்க|எதிர|பின்|முன்|கிட்ட))|நம்பரை நீக்கு');
// The same words with a limit in them: "don't text me before 10", "don't message, call me".
export const LIMITED = W(`at (?:night|work|office)|raat (?:ko|me|mein)|during|रात (?:को|में)|before|until|till|se pehle|my (?:wife|husband|neighbou?r|mother|father|brother|sister|mom|dad)|call (?:me|karo|kijiye|pannunga)
    |phone karo|से पहले|कॉल करो`, 'முன்');
// Not to be mistaken for anything else, even next to a delivery day.
export const OPTS_OUT = W(`unsubscribe|opt (?:me )?out|(?:stop|quit) (?:messaging|texting|contacting|whatsapping)(?: me| us)?|(?:do not|don't|dont|never) (?:ever )?(?:message|text|msg|contact|whatsapp) (?:me|us)(?: again| any ?more| ever)?(?=\\s*(?:$|[,.!]|and ))
    |(?:message|msg|sms|मैसेज) (?:band kar\\w*|mat (?:bhejo|bhejna|karo|karna)|बंद कर[\\p{L}\\p{M}]*|मत (?:भेजो|भेजना|करो|करना))(?=\\s*(?:$|[,.!।]))`);
export const DAMAGED = W(`(?:box|packet|parcel|package|seal|dabba) (?:\\w+ ){0,2}(?:opened|khul[ai])|(?:fat|phat)[ai] (?:hua|hui|tha|thi)|wrong (?:colou?r|size)|` + "damaged?|broken|torn|leak(?:ing|ed)?|open box|toota|tuta|phata|kharab|wrong (?:item|product)|टूटा|फटा|फटी|खुला हुआ|खराब", 'உடைந்த|உடைஞ்|கிழிந்த|கிழிஞ்|சேதம்');
// "call me before coming", "aane se pehle phone karna"
export const CALL_FIRST = W(`(?:please )?call (?:me )?(?:on (?:this |my )?(?:number )?)?(?:\\S* )?(?:before|once|when|while) (?:you )?(?:coming|come|reach|reaching|delivery|delivering|arriving|you)
    |(?:aane|ane) se pehle (?:call|phone) (?:karo|karna|kar dena|kijiye)|आने से पहले (?:कॉल|फोन) (?:करो|करना|कर देना|कीजिए)`, 'வருவதற்கு முன்|வர்றதுக்கு முன்');
// "leave it with the guard", "padosi ko de dena"
export const LEAVE_WITH = W(`(?:leave|give|hand|drop)[^,.]*(?:guard|security|watchman|neighbou?r|reception)|(?:guard|watchman|padosi|padosan|security)[^,.]*(?:de|chhod|rakh) (?:dena|do|dijiye)
    |(?:गार्ड|पड़ोसी|चौकीदार)[^,.]*(?:दे|छोड़) (?:देना|दो|दीजिए)`, '(?:பக்கத்து வீட்டு|செக்யூரிட்டி|வாட்ச்மேன்)[^,.]*கொடு');
export const WRONG_PERSON = W(`(?<!(?:ka|ghar|house|flat|door|plot|pin|address) )number (?:hi )?galat|wrong (?:number|person)|galat (?:number|no)
    |not (?:my|his|her) number|गलत नंबर|(?:thappana|tappana) number`, 'தவறான எண்|தப்பான நம்பர்|ராங் நம்பர்');
export const NO_LANDMARK = W(`baa?ki (?:sab |sara )?(?:sahi|same|theek|thik|wahi)|(?:the )?(?:rest|everything else) (?:is |are )?(?:the )?(?:same|correct|right|fine|ok)
    |बाकी (?:सब )?(?:सही|ठीक|वही)|no landmark|nothing (?:\\w+ )?(?:nearby|near|around)|(?:koi|any|कोई) (?:landmark|लैंडमार्क|पहचान)[^,.]*(?:nahi|nahin|नहीं)
    |(?:don't|dont) (?:know|have) (?:any|a) landmark|(?:landmark|लैंडमार्क) (?:nahi|nahin|nhi|illa|illai|नहीं)`, 'அடையாளம் இல்லை|அடையாளம் எதுவும் இல்லை');
export const CONDITION = W("if|agar|unless|otherwise|depends|अगर|warna|वरना", 'என்றால்');
// A plain promise ("you will get a refund") as opposed to a no ("we cannot give refunds") or a doubtful case ("keep only ₹500 ready").
export const DENIES = W("no|not|never|cannot|can't|cant|won't|don't|unable|unfortunately|nahi|nahin|nhi|नहीं|इनकार", 'இல்லை|முடியாது|கிடையாது|மாட்டோம்');
