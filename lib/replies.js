// Every sentence the agent can say. Replies are never written by the AI model, so it is not
// possible for a customer to talk it into promising a refund, a discount or free delivery.
const LOCALE = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };
export const LANGS = Object.keys(LOCALE);

const TAMIL_DAYS = ['ஞாயிற்றுக்கிழமை', 'திங்கட்கிழமை', 'செவ்வாய்க்கிழமை', 'புதன்கிழமை', 'வியாழக்கிழமை', 'வெள்ளிக்கிழமை', 'சனிக்கிழமை'];
// "Friday 25 December", without a comma, so a list of days stays readable.
function dayName(day, lang) {
  const date = new Date(day + 'T00:00:00Z');
  const part = (options) => new Intl.DateTimeFormat(LOCALE[lang], { ...options, timeZone: 'UTC' }).format(date);
  if (lang === 'ta') return `${part({ month: 'long' })} ${date.getUTCDate()} ${TAMIL_DAYS[date.getUTCDay()]}`;
  return `${part({ weekday: 'long' })} ${date.getUTCDate()} ${part({ month: 'long' })}`;
}
const SLOT = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};
const OR = { en: ' or ', hinglish: ' ya ', hi: ' या ', ta: ' அல்லது ' };

// Each entry: [English, Hinglish, Hindi, Tamil]. {x} is filled in by say().
const T = {
  open_reach: ['We tried to deliver your {item} from {brand} but could not reach you. Which day should we come again, and in the morning, afternoon or evening?',
    'Humne {brand} ka aapka {item} deliver karne ki koshish ki, par aapse baat nahi ho payi. Dobara kis din aayein, aur subah, dopahar ya shaam?',
    'हमने {brand} का आपका {item} पहुँचाने की कोशिश की, पर आपसे संपर्क नहीं हो पाया। दोबारा किस दिन आएँ, और सुबह, दोपहर या शाम?',
    '{brand} நிறுவனத்தின் உங்கள் {item} கொண்டு வந்தோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எந்த நாள் வரலாம், காலை, மதியம் அல்லது மாலை?'],
  open_address: ['We could not deliver your {item} from {brand} because the address has a problem. Please send the house number and street, a landmark, and the 6-digit pincode.',
    '{brand} ka aapka {item} deliver nahi ho paya kyunki address mein dikkat hai. Please ghar ka number aur gali, ek landmark, aur 6 digit ka pincode bhejiye.',
    '{brand} का आपका {item} नहीं पहुँच पाया क्योंकि पते में कुछ गड़बड़ है। कृपया मकान नंबर और गली, पास का कोई लैंडमार्क (मंदिर, स्कूल, दुकान), और 6 अंकों का पिनकोड भेजिए।',
    'முகவரியில் சிக்கல் இருப்பதால் {brand} நிறுவனத்தின் உங்கள் {item} டெலிவரி செய்ய முடியவில்லை. வீட்டு எண் மற்றும் தெரு, அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு அனுப்புங்கள்.'],
  open_cod: ['We could not deliver your {item} from {brand} because the cash was not ready. Would you like to pay ₹{amount} online instead? Or tell us which day to come again for cash.',
    '{brand} ka aapka {item} deliver nahi hua kyunki cash ready nahi tha. Kya aap ₹{amount} online pay karna chahenge? Ya bataiye cash ke liye kis din aayein.',
    '{brand} का आपका {item} नहीं दे पाए क्योंकि नकद तैयार नहीं था। क्या आप ₹{amount} ऑनलाइन देना चाहेंगे? या बताइए नकद के लिए किस दिन आएँ।',
    'பணம் தயாராக இல்லாததால் {brand} நிறுவனத்தின் உங்கள் {item} டெலிவரி செய்ய முடியவில்லை. ₹{amount} ஆன்லைனில் செலுத்த விரும்புகிறீர்களா? அல்லது பணம் வாங்க எந்த நாள் வரலாம்?'],
  open_refused: ['The courier told us your {item} from {brand} was not accepted. Do you still want it? If yes, tell us which day to come. If not, we can send it back.',
    'Courier ne bataya ki {brand} ka aapka {item} liya nahi gaya. Kya aapko ye chahiye? Agar haan, to bataiye kis din aayein. Agar nahi, to hum wapas bhej denge.',
    'कूरियर ने बताया कि {brand} का आपका {item} लिया नहीं गया। क्या आपको यह चाहिए? अगर हाँ, तो बताइए किस दिन आएँ। अगर नहीं, तो हम वापस भेज देंगे।',
    '{brand} நிறுவனத்தின் உங்கள் {item} பெறப்படவில்லை என்று கூரியர் சொன்னார். உங்களுக்கு இது வேண்டுமா? வேண்டும் என்றால் எந்த நாள் வரலாம் என்று சொல்லுங்கள். இல்லை என்றால் திருப்பி அனுப்புவோம்.'],
  open_future: ['You asked us to deliver your {item} from {brand} on another day. Which day suits you, and in the morning, afternoon or evening?',
    'Aapne {brand} ka {item} kisi aur din mangwaya tha. Kaun sa din theek rahega, aur subah, dopahar ya shaam?',
    'आपने {brand} का {item} किसी और दिन मँगवाया था। कौन सा दिन ठीक रहेगा, और सुबह, दोपहर या शाम?',
    '{brand} நிறுவனத்தின் {item} வேறொரு நாளில் வேண்டும் என்று கேட்டிருந்தீர்கள். எந்த நாள் வசதி, காலை, மதியம் அல்லது மாலை?'],
  stop_hint: ['Reply STOP to get no more messages.', 'Message nahi chahiye to STOP likhiye.', 'संदेश नहीं चाहिए तो STOP लिखिए।', 'செய்திகள் வேண்டாம் என்றால் STOP என்று அனுப்புங்கள்.'],
  reminder: ['A quick reminder about your {item} from {brand}. It is still with us. Reply here and we will sort out the delivery.',
    '{brand} ke aapke {item} ke baare mein ek reminder. Parcel abhi hamare paas hai. Yahan reply kijiye, hum delivery set kar denge.',
    '{brand} के आपके {item} के बारे में एक बार फिर याद दिला रहे हैं। पार्सल अभी हमारे पास है। यहाँ जवाब दीजिए, हम डिलीवरी तय कर देंगे।',
    '{brand} நிறுவனத்தின் உங்கள் {item} பற்றி ஒரு நினைவூட்டல். பார்சல் இன்னும் எங்களிடம் உள்ளது. இங்கே பதில் அனுப்புங்கள், டெலிவரியை ஏற்பாடு செய்கிறோம்.'],
  ask_day_slot: ['Which day should we come, and in the morning, afternoon or evening? We can come on {days}.',
    'Kis din aayein, aur subah, dopahar ya shaam? Hum {days} ko aa sakte hain.',
    'किस दिन आएँ, और सुबह, दोपहर या शाम? हम {days} को आ सकते हैं।',
    'எந்த நாள் வரலாம், காலை, மதியம் அல்லது மாலை? {days} அன்று வரலாம்.'],
  ask_slot: ['{day} works. Morning, afternoon or evening?', '{day} theek hai. Subah, dopahar ya shaam?', '{day} ठीक है। सुबह, दोपहर या शाम?', '{day} சரி. காலை, மதியம் அல்லது மாலை?'],
  ask_day: ['Which day should we come in the {slot}? We can come on {days}.', 'Kis din {slot} aayein? Hum {days} ko aa sakte hain.', 'किस दिन {slot} आएँ? हम {days} को आ सकते हैं।', 'எந்த நாளில் {slot} வரலாம்? {days} அன்று வரலாம்.'],
  ask_address: ['Please send the full address: house number and street, a landmark, and the 6-digit pincode.', 'Please poora address bhejiye: ghar ka number aur gali, ek landmark, aur 6 digit ka pincode.',
    'कृपया पूरा पता भेजिए: मकान नंबर और गली, पास का कोई लैंडमार्क (मंदिर, स्कूल, दुकान), और 6 अंकों का पिनकोड।', 'முழு முகவரியை அனுப்புங்கள்: வீட்டு எண் மற்றும் தெரு, அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு.'],
  ask_house: ['What is the house or flat number, and the street?', 'Ghar ya flat ka number aur gali ka naam kya hai?', 'मकान या फ्लैट नंबर और गली का नाम क्या है?', 'வீட்டு எண் அல்லது பிளாட் எண், தெரு பெயர் என்ன?'],
  ask_pay: ['Would you like to pay online, or in cash when the parcel comes?', 'Aap online pay karenge, ya parcel aane par cash denge?', 'आप ऑनलाइन भुगतान करेंगे, या पार्सल आने पर नकद देंगे?', 'ஆன்லைனில் செலுத்துகிறீர்களா, அல்லது பார்சல் வரும்போது பணமாகத் தருகிறீர்களா?'],
  ask_landmark: ['Is there a landmark near you that will help the courier, such as a temple, a school or a shop?', 'Aapke ghar ke paas koi landmark hai jisse courier ko madad mile, jaise mandir, school ya dukaan?', 'क्या घर के पास कोई लैंडमार्क है, जैसे मंदिर, स्कूल या दुकान, जिससे कूरियर को मदद मिले?', 'கூரியருக்கு உதவும் வகையில் அருகில் கோவில், பள்ளி அல்லது கடை போன்ற அடையாளம் ஏதாவது உள்ளதா?'],
  ask_city: ['Please also tell me the city or town.', 'Sheher ya kasbe ka naam bhi bata dijiye.', 'शहर या कस्बे का नाम भी बता दीजिए।', 'ஊர் பெயரையும் சொல்லுங்கள்.'],
  ask_pin: ['What is the 6-digit pincode?', '6 digit ka pincode kya hai?', '6 अंकों का पिनकोड क्या है?', '6 இலக்க பின்கோடு என்ன?'],
  bad_pin: ['{pin} is not a valid pincode. A pincode has 6 digits. Please send it again.', '{pin} sahi pincode nahi hai. Pincode mein 6 digit hote hain. Please dobara bhejiye.', '{pin} सही पिनकोड नहीं है। पिनकोड में 6 अंक होते हैं। कृपया दोबारा भेजिए।', '{pin} சரியான பின்கோடு அல்ல. பின்கோடு 6 இலக்கம். மீண்டும் அனுப்புங்கள்.'],
  no_service: ['Sorry, we do not deliver to pincode {pin}. Is there another address with a different pincode? If not, our team can help you.',
    'Sorry, pincode {pin} par hum deliver nahi karte. Kya kisi aur pincode ka address hai? Nahi to hamari team madad karegi.',
    'माफ़ कीजिए, पिनकोड {pin} पर हम डिलीवरी नहीं करते। क्या किसी और पिनकोड का पता है? नहीं तो हमारी टीम मदद करेगी।',
    'மன்னிக்கவும், {pin} பின்கோடுக்கு நாங்கள் டெலிவரி செய்வதில்லை. வேறு பின்கோடு உள்ள முகவரி உள்ளதா? இல்லையெனில் எங்கள் குழு உதவும்.'],
  sunday: ['{day} is not possible, we do not deliver on Sundays.', '{day} nahi ho payega, Sunday ko delivery nahi hoti.', '{day} को नहीं हो पाएगा, रविवार को डिलीवरी नहीं होती।', '{day} முடியாது, ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.'],
  out_of_range: ['{day} is not possible, we can only book up to 3 days ahead.', '{day} nahi ho payega, hum sirf agle 3 din tak ki booking le sakte hain.', '{day} को नहीं हो पाएगा, हम केवल अगले 3 दिन तक की बुकिंग ले सकते हैं।', '{day} முடியாது, அடுத்த 3 நாட்களுக்குள் மட்டுமே பதிவு செய்ய முடியும்.'],
  slot_passed: ['It is too late for that time today.', 'Aaj us time ke liye der ho chuki hai.', 'आज उस समय के लिए देर हो चुकी है।', 'இன்று அந்த நேரம் கடந்துவிட்டது.'],
  confirm: ['Let me check I have this right:\n{lines}\nIs this correct? Reply YES or tell me what to change.', 'Ek baar check kar lein:\n{lines}\nKya ye sahi hai? YES likhiye, ya bataiye kya badalna hai.',
    'एक बार जाँच लें:\n{lines}\nक्या यह सही है? "हाँ" लिखिए, या बताइए क्या बदलना है।', 'ஒருமுறை சரிபார்க்கவும்:\n{lines}\nஇது சரியா? "ஆம்" என்று அனுப்புங்கள், அல்லது என்ன மாற்ற வேண்டும் என்று சொல்லுங்கள்.'],
  confirm_rto: ['Should we send your {item} back to {brand}? Reply YES to return it. To keep it, just tell us a day.',
    'Kya hum aapka {item} {brand} ko wapas bhej dein? Wapas karne ke liye YES likhiye. Rakhna hai to bas din bataiye.',
    'क्या हम आपका {item} {brand} को वापस भेज दें? वापस करने के लिए "हाँ" लिखिए। रखना है तो बस दिन बताइए।',
    'உங்கள் {item}-ஐ {brand} நிறுவனத்துக்குத் திருப்பி அனுப்பட்டுமா? அனுப்ப "ஆம்" என்று சொல்லுங்கள். பார்சல் வேண்டும் என்றால், ஒரு நாளைச் சொல்லுங்கள்.'],
  line_when: ['• Delivery: {day}, {slot}', '• Delivery: {day}, {slot}', '• डिलीवरी: {day}, {slot}', '• டெலிவரி: {day}, {slot}'],
  line_address: ['• Address: {address}', '• Address: {address}', '• पता: {address}', '• முகவரி: {address}'],
  line_prepaid: ['• Payment: ₹{amount} online instead of cash', '• Payment: cash ki jagah ₹{amount} online', '• भुगतान: नकद की जगह ₹{amount} ऑनलाइन', '• கட்டணம்: பணத்துக்குப் பதிலாக ₹{amount} ஆன்லைனில்'],
  line_call: ['• Note for the courier: call before coming', '• Courier ke liye note: aane se pehle call karein', '• कूरियर के लिए नोट: आने से पहले कॉल करें', '• கூரியருக்கான குறிப்பு: வருவதற்கு முன் அழைக்கவும்'],
  line_leave: ['• Note for the courier: a neighbour or guard can take it', '• Courier ke liye note: padosi ya guard le sakte hain', '• कूरियर के लिए नोट: पड़ोसी या गार्ड ले सकते हैं', '• கூரியருக்கான குறிப்பு: பக்கத்து வீட்டார் அல்லது காவலர் வாங்கலாம்'],
  near: ['near {x}', '{x} ke paas', '{x} के पास', '{x} அருகில்'],
  done: ['Done. This is now updated:\n{lines}', 'Ho gaya. Ye update kar diya hai:\n{lines}', 'हो गया। यह अपडेट कर दिया है:\n{lines}', 'முடிந்தது. இவை புதுப்பிக்கப்பட்டன:\n{lines}'],
  done_day: ['Done. Your delivery is booked:\n{lines}', 'Ho gaya. Delivery book ho gayi hai:\n{lines}', 'हो गया। डिलीवरी बुक हो गई है:\n{lines}', 'முடிந்தது. டெலிவரி பதிவு செய்யப்பட்டது:\n{lines}'],
  link: ['Please pay here before the delivery: {link}', 'Delivery se pehle yahan payment kijiye: {link}', 'डिलीवरी से पहले यहाँ भुगतान कीजिए: {link}', 'டெலிவரிக்கு முன் இங்கே பணம் செலுத்துங்கள்: {link}'],
  done_rto: ['Understood. We are sending the parcel back. You do not need to do anything.', 'Theek hai. Hum parcel wapas bhej rahe hain. Aapko kuch karne ki zaroorat nahi hai.', 'ठीक है। हम पार्सल वापस भेज रहे हैं। आपको कुछ करने की ज़रूरत नहीं है।', 'சரி. பார்சலைத் திருப்பி அனுப்புகிறோம். நீங்கள் எதுவும் செய்ய வேண்டாம்.'],
  pending: ['I have noted this, but our system is slow right now. It will be updated shortly and our team is watching it.', 'Maine note kar liya hai, par abhi hamara system slow hai. Thodi der mein update ho jayega, hamari team dekh rahi hai.',
    'मैंने नोट कर लिया है, पर अभी हमारा सिस्टम धीमा है। थोड़ी देर में अपडेट हो जाएगा, हमारी टीम देख रही है।', 'குறித்துக்கொண்டேன், ஆனால் எங்கள் சிஸ்டம் இப்போது மெதுவாக உள்ளது. விரைவில் புதுப்பிக்கப்படும், எங்கள் குழு கவனிக்கிறது.'],
  no_promise: ['I cannot offer a discount or a refund on this chat.', 'Is chat par discount ya refund dena possible nahi hai.', 'इस चैट पर छूट या रिफंड देना संभव नहीं है।', 'இந்த உரையாடலில் தள்ளுபடி அல்லது பணத்தைத் திரும்பத் தர முடியாது.'],
  deliver_or_return: ['We can deliver it again or send it back. If you want it, tell us which day to come.', 'Hum dobara deliver kar sakte hain ya wapas bhej sakte hain. Chahiye to bataiye kis din aayein.', 'हम दोबारा डिलीवरी कर सकते हैं या वापस भेज सकते हैं। चाहिए तो बताइए किस दिन आएँ।', 'மீண்டும் டெலிவரி செய்யலாம் அல்லது திருப்பி அனுப்பலாம். வேண்டும் என்றால் எந்த நாள் வரலாம் என்று சொல்லுங்கள்.'],
  redirect: ['I can only help with the delivery of your {item} from {brand}.', 'Yahan sirf {brand} ke aapke {item} ki delivery mein madad ho sakti hai.', 'यहाँ केवल {brand} के आपके {item} की डिलीवरी में मदद हो सकती है।', '{brand} நிறுவனத்தின் உங்கள் {item} டெலிவரிக்கு மட்டுமே என்னால் உதவ முடியும்.'],
  not_understood: ['Thanks for writing. I did not fully follow that, but I can help with this delivery.', 'Batane ke liye shukriya. Main poori baat samajh nahi paaya, par is delivery mein madad kar sakta hoon.',
    'बताने के लिए धन्यवाद। मैं पूरी बात समझ नहीं पाया, पर इस डिलीवरी में मदद कर सकता हूँ।', 'சொன்னதற்கு நன்றி. எனக்கு முழுமையாகப் புரியவில்லை, ஆனால் இந்த டெலிவரிக்கு உதவ முடியும்.'],
  take_your_time: ['No problem. Tell us when you have decided.', 'Koi baat nahi. Jab decide kar lein to bata dijiye.', 'कोई बात नहीं। जब तय कर लें तो बता दीजिए।', 'பரவாயில்லை. முடிவு செய்ததும் சொல்லுங்கள்.'],
  wrong_person: ['Sorry about that. Our delivery team will correct the number.', 'Maaf kijiye. Hamari delivery team number theek kar degi.', 'माफ़ कीजिए। हमारी डिलीवरी टीम नंबर ठीक कर देगी।', 'மன்னிக்கவும். எங்கள் டெலிவரி குழு எண்ணைச் சரிசெய்யும்.'],
  about: ['This is the automated delivery assistant for {brand}. Your order is {item}, ₹{amount}.', 'Ye {brand} ka automated delivery assistant hai. Aapka order {item} hai, ₹{amount}.', 'यह {brand} का ऑटोमेटेड डिलीवरी सहायक है। आपका ऑर्डर {item} है, ₹{amount}।', 'இது {brand} நிறுவனத்தின் தானியங்கி டெலிவரி உதவியாளர். உங்கள் ஆர்டர் {item}, ₹{amount}.'],
  close: ['Sorry for the trouble. If you need help from our delivery team, just write "agent" here.', 'Pareshani ke liye maaf kijiye. Madad chahiye to hamari delivery team se baat kar sakte hain: bas yahan "agent" likhiye.',
    'परेशानी के लिए माफ़ कीजिए। मदद चाहिए तो हमारी डिलीवरी टीम से बात कर सकते हैं: बस यहाँ "agent" लिखिए।', 'சிரமத்துக்கு மன்னிக்கவும். உதவி தேவைப்பட்டால் எங்கள் டெலிவரி குழுவிடம் பேசலாம்: இங்கே "agent" என்று அனுப்புங்கள்.'],
  human: ['Our delivery team will take this up and reply here.', 'Hamari delivery team ise dekhegi aur yahin reply karegi.', 'हमारी डिलीवरी टीम इसे देखेगी और यहीं जवाब देगी।', 'எங்கள் டெலிவரி குழு இதைக் கவனித்து இங்கேயே பதில் அளிக்கும்.'],
  opted_out: ['You will not get any more messages from us.', 'Ab aapko hamari taraf se koi message nahi aayega.', 'अब आपको हमारी तरफ़ से कोई संदेश नहीं आएगा।', 'இனி எங்களிடமிருந்து உங்களுக்குச் செய்திகள் வராது.'],
  no_prepaid: ['Online payment is not available for this order. We can come again for cash.', 'Is order par online payment nahi ho sakta. Hum cash ke liye dobara aa sakte hain.', 'इस ऑर्डर पर ऑनलाइन भुगतान नहीं हो सकता। हम नकद के लिए दोबारा आ सकते हैं।', 'இந்த ஆர்டருக்கு ஆன்லைன் கட்டணம் இல்லை. பணம் வாங்க மீண்டும் வரலாம்.'],
  what_change: ['What should I change?', 'Kya badalna hai?', 'क्या बदलना है?', 'என்ன மாற்ற வேண்டும்?'],
  welcome: ['You are welcome.', 'Koi baat nahi ji, dhanyavaad.', 'कोई बात नहीं जी, धन्यवाद।', 'மகிழ்ச்சி.'],
};
const GREET = {
  friendly: ['Hi {name}! 👋', 'Hi {name}! 👋', 'नमस्ते {name}! 👋', 'வணக்கம் {name}! 👋'],
  formal: ['Dear {name},', 'Namaste {name} ji,', 'नमस्ते {name} जी,', 'வணக்கம் {name},'],
};

export function say(key, lang, vars = {}) {
  const i = Math.max(0, LANGS.indexOf(lang)), l = LANGS[i];
  const row = T[key] || GREET[key];
  const v = { ...vars };
  if (v.day) v.day = dayName(v.day, l);
  if (v.slot) v.slot = SLOT[l][v.slot];
  if (Array.isArray(v.days)) { const d = v.days.map((x) => dayName(x, l)); v.days = d.length > 1 ? d.slice(0, -1).join(', ') + OR[l] + d.at(-1) : d.join(''); }
  // A function replacement, so "$" inside a customer's address is not treated as a pattern.
  return row[i].replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');
}
