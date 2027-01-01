import type { Lang } from "./i18n.js";

// Conservative routing cues only. False positives go to staff. These phrases cannot
// cover every wording, negation, transcription error or romanisation.
const cues = [
  /\b(emergency|unconscious|unresponsive|passed out|not breathing|stopped breathing|chest pain|pain in (?:my |the )?chest|(?:heavy|severe) bleeding|bleeding (?:heavily|a lot|won't stop)|poison(?:ed|ing)?|severe injury|(?:cannot|can[ '’]?t|can not|unable to|struggling to) breathe|(?:trouble|difficulty) breathing|breathing (?:trouble|difficulty|problem)|shortness of breath)\b/i,
  /\b((?:seene|sine|chh?ati) (?:mein|me) dard|saa?ns (?:nahi|lene me(?:in)? (?:takleef|dikkat))|behosh|bahut khoon)\b/i,
  /आपातकाल|इमरजेंसी|सीने में दर्द|छाती में दर्द|सांस नहीं|साँस नहीं|सांस लेने में (दिक्कत|तकलीफ)|बेहोश|बहुत खून|जहर|ज़हर/,
  /అత్యవసర|ఎమర్జెన్సీ|ఛాతి నొప్పి|ఛాతిలో నొప్పి|శ్వాస (తీసుకోలే|ఆడ)|ఊపిరి ఆడ|స్పృహ తప్ప|తీవ్ర రక్తస్రావం|విషం/,
  /அவசர|நெஞ்சு வலி|நெஞ்சுவலி|மார்பு வலி|மூச்சு விட முடிய|மூச்சுத்திணறல்|மயக்கம்|அதிக இரத்தப்போக்கு|விஷம்/,
  /ತುರ್ತು|ಎದೆ ನೋವು|ಎದೆನೋವು|ಉಸಿರಾಡಲು (ಆಗುತ್ತಿಲ್ಲ|ಕಷ್ಟ)|ಪ್ರಜ್ಞೆ ತಪ್ಪ|ತೀವ್ರ ರಕ್ತಸ್ರಾವ|ವಿಷ/,
  /അടിയന്തര|നെഞ്ചുവേദന|നെഞ്ച് വേദന|ശ്വാസം മുട്ട|ശ്വസിക്കാൻ കഴിയുന്നില്ല|ബോധം നഷ്ട|കനത്ത രക്തസ്രാവം|വിഷം/,
  /आणीबाणी|आपत्कालीन|छातीत (दुख|वेदना)|श्वास घेता येत नाही|श्वास घ्यायला त्रास|बेशुद्ध|खूप रक्त|विषबाधा/,
  /জরুরি|জরুরী|বুকে ব্যথা|শ্বাস নিতে পারছি না|শ্বাসকষ্ট|অজ্ঞান|প্রচুর রক্ত|বিষক্রিয়া/,
  /કટોકટી|ઇમરજન્સી|છાતીમાં દુખાવો|શ્વાસ લેવામાં તકલીફ|શ્વાસ નથી|બેભાન|ભારે રક્તસ્રાવ|ઝેર/,
];

export function urgentCue(text: string) {
  const cleaned = text.normalize("NFC").replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  return cues.some(re => re.test(cleaned));
}

const notices: Record<Lang, string> = {
  en: "In an emergency, call 108 now. Do not wait for a reply.",
  hi: "आपातकाल में अभी 108 पर कॉल करें। जवाब का इंतज़ार न करें।",
  te: "అత్యవసర పరిస్థితిలో వెంటనే 108కి కాల్ చేయండి. సమాధానం కోసం వేచి ఉండకండి.",
  ta: "அவசர நிலையில் உடனே 108 ஐ அழைக்கவும். பதிலுக்காகக் காத்திருக்க வேண்டாம்.",
  kn: "ತುರ್ತು ಪರಿಸ್ಥಿತಿಯಲ್ಲಿ ಈಗಲೇ 108ಕ್ಕೆ ಕರೆ ಮಾಡಿ. ಉತ್ತರಕ್ಕಾಗಿ ಕಾಯಬೇಡಿ.",
  ml: "അടിയന്തര സാഹചര്യത്തിൽ ഉടൻ 108 വിളിക്കുക. മറുപടിക്കായി കാത്തിരിക്കരുത്.",
  mr: "आपत्कालीन परिस्थितीत लगेच 108 वर कॉल करा. उत्तराची वाट पाहू नका.",
  bn: "জরুরি অবস্থায় এখনই 108 নম্বরে কল করুন। উত্তরের জন্য অপেক্ষা করবেন না।",
  gu: "કટોકટીમાં હમણાં જ 108 પર કૉલ કરો. જવાબની રાહ ન જુઓ.",
};

export function emergencyNotice(lang: Lang) {
  return lang === "en" ? notices.en : `${notices[lang]}\n\n${notices.en}`;
}
