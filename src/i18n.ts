// Languages: which language a patient writes in, and the app's own fixed messages (reminders,
// review requests, payment notes...) in each language. Every fixed message is sent as the
// patient's language first and the same words in English below it, so a patient or staff
// member who reads English can always follow, and a clumsy translation is never the only text.
// The regional translations were written for this app and should be checked by a native
// speaker before a clinic switches the language on (see docs/GO-LIVE.md).

export const LANGUAGES = {
  en: "English",
  hi: "Hindi",
  te: "Telugu",
  ta: "Tamil",
  kn: "Kannada",
  ml: "Malayalam",
  mr: "Marathi",
  bn: "Bengali",
  gu: "Gujarati",
} as const;

export type Lang = keyof typeof LANGUAGES;
export const LANG_CODES = Object.keys(LANGUAGES) as [Lang, ...Lang[]];

export function isLang(x: unknown): x is Lang {
  return typeof x === "string" && x in LANGUAGES;
}

// Unicode blocks of the Indian scripts. Devanagari is Hindi or Marathi; that is settled below.
const SCRIPTS: [RegExp, Lang][] = [
  [/[\u0C00-\u0C7F]/g, "te"],
  [/[\u0B80-\u0BFF]/g, "ta"],
  [/[\u0C80-\u0CFF]/g, "kn"],
  [/[\u0D00-\u0D7F]/g, "ml"],
  [/[\u0980-\u09FF]/g, "bn"],
  [/[\u0A80-\u0AFF]/g, "gu"],
  [/[\u0900-\u097F]/g, "hi"],
];

/**
 * The language a message is written in, from its script. Text in English letters (English,
 * Hinglish, Telugu typed in English letters...) gives undefined: the receptionist decides those.
 * Devanagari counts as Marathi only for a clinic that has Marathi and not Hindi, or for a
 * patient already known to write Marathi.
 */
export function scriptLanguage(text: string, clinicLanguages: readonly Lang[], current?: string): Lang | undefined {
  let best: Lang | undefined;
  let most = 0;
  for (const [re, lang] of SCRIPTS) {
    const n = text.match(re)?.length ?? 0;
    if (n > most) { most = n; best = lang; }
  }
  if (most < 2) return undefined;
  if (best === "hi" && (current === "mr" || (clinicLanguages.includes("mr") && !clinicLanguages.includes("hi")))) return "mr";
  return best;
}

/** "te-IN" (Sarvam's language code) -> "te"; unknown codes give undefined. */
export function fromLocale(code: string | undefined): Lang | undefined {
  const l = String(code ?? "").toLowerCase().split(/[-_]/)[0];
  return isLang(l) ? l : undefined;
}

/** The language to write to a patient in: theirs if the clinic uses it, else the clinic's first. */
export function languageFor(clinicLanguages: readonly Lang[], patientLanguage: string | null | undefined): Lang {
  return isLang(patientLanguage) && clinicLanguages.includes(patientLanguage) ? patientLanguage : clinicLanguages[0];
}

// ---------- fixed messages ----------

interface Phrases {
  hello: (name: string) => string;
  reminder: (where: string, when: string, today: boolean) => string;
  confirmed: (when: string) => string;
  fallback: string;
  followUpNo: string;
  voiceFailed: string;
  media: (label: string) => string;
  review: (clinic: string) => string;
  followUp: (rule: string, clinic: string) => string;
  /** Text before and after the payment link. */
  depositHold: (minutes: number, amount: string) => [string, string];
  depositReleased: (when: string) => string;
  paidConfirmed: (amount: string, when: string) => string;
  paidTooLate: (amount: string) => string;
  buttons: { confirm: string; reschedule: string; book: string; notNow: string };
}

const en: Phrases = {
  hello: (name) => `Namaste ${name} 🙏`,
  reminder: (where, when) => `Your appointment at ${where} is on ${when}. Please confirm or reschedule.`,
  confirmed: () => "Your appointment is confirmed. See you!",
  fallback: "Thank you, the clinic team will call you shortly.",
  followUpNo: "No problem. Message us here whenever you would like to book.",
  voiceFailed: "Sorry, I could not understand that voice note. Please send a shorter one or type, or the clinic team will call you.",
  media: (label) => `I can't open ${label}s yet. Please type your question, or the clinic team will call you.`,
  review: (clinic) => `Thank you for visiting ${clinic}. Could you share your experience on Google? It takes a minute:`,
  followUp: (rule, clinic) => `Your ${rule} at ${clinic} is due. Would you like to book a time?`,
  depositHold: (minutes, amount) => [`Your slot is held for ${minutes} minutes. Please pay the ${amount} advance at the link above to confirm.`, ""],
  depositReleased: (when) => `We did not receive the advance, so the ${when} slot has been released. Message us here to book again.`,
  paidConfirmed: () => "Payment received. Your appointment is confirmed.",
  paidTooLate: () => "Payment received, but the slot had already been released. The clinic team will call you shortly.",
  buttons: { confirm: "Confirm ✅", reschedule: "Reschedule", book: "Book a time", notNow: "Not now" },
};

// Hindi stays in Hinglish (English letters), as patients mostly type it.
const hi: Phrases = {
  hello: (name) => `Namaste ${name} 🙏`,
  reminder: (where, when, today) => `Reminder: ${where} mein aapka appointment ${today ? "aaj" : "kal"} *${when}* par hai.`,
  confirmed: (when) => `Dhanyavaad! ✅ Aapka appointment confirm hai: *${when}*.`,
  fallback: "Dhanyavaad! Doctor ki team aapko jaldi call karegi.",
  followUpNo: "Theek hai 🙏 Jab bhi zaroorat ho, yahan message karein.",
  voiceFailed: "Maaf kijiye, yeh voice note samajh nahi aaya. 🙏 Kripya chhota voice note bhejein ya type karein, ya clinic team aapko jaldi call karegi.",
  media: (label) => `Abhi main ${label} nahi dekh/sun sakti. 🙏 Kripya apna sawaal type karein, ya clinic team aapko jaldi call karegi.`,
  review: (clinic) => `${clinic} aane ke liye dhanyavaad. Kya aap Google par apna anubhav share karenge? Isse doosre patients ko sahi clinic chunne mein madad milti hai.`,
  followUp: (rule, clinic) => `${clinic} mein aapka *${rule}* ab due hai. Kya hum aapke liye time book karein?`,
  depositHold: (minutes, amount) => [`Slot ${minutes} minute ke liye hold hai ⏳ Confirm karne ke liye ${amount} advance yahan pay karein (UPI/card):`, "Payment na hone par slot release ho jayega."],
  depositReleased: (when) => `Advance payment nahi mila, isliye *${when}* ka slot release kar diya gaya hai. Dobara book karna ho to yahan message karein. 🙏`,
  paidConfirmed: (amount, when) => `${amount} mil gaye, dhanyavaad! ✅ Aapka appointment confirm hai: *${when}*.`,
  paidTooLate: (amount) => `${amount} mil gaye, dhanyavaad. Slot pehle hi release ho chuka tha, clinic team aapko jaldi call karegi. 🙏`,
  buttons: { confirm: "Confirm ✅", reschedule: "Reschedule", book: "Book a time", notNow: "Not now" },
};

const te: Phrases = {
  hello: (name) => `నమస్కారం ${name} 🙏`,
  reminder: (where, when, today) => `గుర్తు చేస్తున్నాం: ${where}లో మీ అపాయింట్‌మెంట్ ${today ? "ఈరోజు" : "రేపు"} *${when}* సమయానికి ఉంది.`,
  confirmed: (when) => `ధన్యవాదాలు! ✅ మీ అపాయింట్‌మెంట్ ఖరారైంది: *${when}*.`,
  fallback: "ధన్యవాదాలు! క్లినిక్ సిబ్బంది త్వరలో మీకు కాల్ చేస్తారు.",
  followUpNo: "సరే 🙏 ఎప్పుడు అవసరమైనా ఇక్కడ మెసేజ్ చేయండి.",
  voiceFailed: "క్షమించండి, ఈ వాయిస్ నోట్ అర్థం కాలేదు. 🙏 దయచేసి చిన్న వాయిస్ నోట్ పంపండి లేదా టైప్ చేయండి, లేదా క్లినిక్ సిబ్బంది త్వరలో మీకు కాల్ చేస్తారు.",
  media: () => "ప్రస్తుతం నేను ఫోటోలు లేదా ఫైళ్లను తెరవలేను. 🙏 దయచేసి మీ ప్రశ్నను టైప్ చేయండి, లేదా క్లినిక్ సిబ్బంది త్వరలో మీకు కాల్ చేస్తారు.",
  review: (clinic) => `${clinic}కి వచ్చినందుకు ధన్యవాదాలు. మీ అనుభవాన్ని Googleలో పంచుకుంటారా? ఇది ఇతర రోగులకు సరైన క్లినిక్‌ను ఎంచుకోవడంలో సహాయపడుతుంది.`,
  followUp: (rule, clinic) => `${clinic}లో మీ *${rule}* సమయం వచ్చింది. మీ కోసం టైమ్ బుక్ చేయమంటారా?`,
  depositHold: (minutes, amount) => [`మీ స్లాట్ ${minutes} నిమిషాల పాటు హోల్డ్‌లో ఉంది ⏳ ఖరారు చేయడానికి ${amount} అడ్వాన్స్‌ను ఈ లింక్‌లో చెల్లించండి (UPI/కార్డ్):`, "చెల్లింపు జరగకపోతే స్లాట్ విడుదల అవుతుంది."],
  depositReleased: (when) => `అడ్వాన్స్ చెల్లింపు అందలేదు, అందుకే *${when}* స్లాట్ విడుదల చేశాం. మళ్లీ బుక్ చేయాలంటే ఇక్కడ మెసేజ్ చేయండి. 🙏`,
  paidConfirmed: (amount, when) => `${amount} అందింది, ధన్యవాదాలు! ✅ మీ అపాయింట్‌మెంట్ ఖరారైంది: *${when}*.`,
  paidTooLate: (amount) => `${amount} అందింది, ధన్యవాదాలు. కానీ స్లాట్ ఇప్పటికే విడుదలైంది, క్లినిక్ సిబ్బంది త్వరలో మీకు కాల్ చేస్తారు. 🙏`,
  buttons: { confirm: "నిర్ధారించండి ✅", reschedule: "సమయం మార్చండి", book: "టైమ్ బుక్ చేయండి", notNow: "ఇప్పుడు కాదు" },
};

const ta: Phrases = {
  hello: (name) => `வணக்கம் ${name} 🙏`,
  reminder: (where, when, today) => `நினைவூட்டல்: ${where}-இல் உங்கள் அப்பாயின்ட்மென்ட் ${today ? "இன்று" : "நாளை"} (*${when}*).`,
  confirmed: (when) => `நன்றி! ✅ உங்கள் அப்பாயின்ட்மென்ட் உறுதி செய்யப்பட்டது: *${when}*.`,
  fallback: "நன்றி! கிளினிக் குழுவினர் விரைவில் உங்களை அழைப்பார்கள்.",
  followUpNo: "சரி 🙏 தேவைப்படும்போது இங்கே மெசேஜ் செய்யுங்கள்.",
  voiceFailed: "மன்னிக்கவும், இந்த வாய்ஸ் நோட் புரியவில்லை. 🙏 தயவுசெய்து சிறிய வாய்ஸ் நோட் அனுப்புங்கள் அல்லது டைப் செய்யுங்கள், இல்லையெனில் கிளினிக் குழுவினர் விரைவில் உங்களை அழைப்பார்கள்.",
  media: () => "இப்போது என்னால் புகைப்படங்கள் அல்லது கோப்புகளைத் திறக்க முடியாது. 🙏 உங்கள் கேள்வியை டைப் செய்யுங்கள், இல்லையெனில் கிளினிக் குழுவினர் விரைவில் உங்களை அழைப்பார்கள்.",
  review: (clinic) => `${clinic}-க்கு வந்ததற்கு நன்றி. உங்கள் அனுபவத்தை Google-இல் பகிர்வீர்களா? இது மற்ற நோயாளிகள் சரியான கிளினிக்கைத் தேர்ந்தெடுக்க உதவும்.`,
  followUp: (rule, clinic) => `${clinic}-இல் உங்கள் *${rule}* நேரம் வந்துவிட்டது. உங்களுக்காக ஒரு நேரத்தை புக் செய்யலாமா?`,
  depositHold: (minutes, amount) => [`உங்கள் ஸ்லாட் ${minutes} நிமிடங்களுக்கு நிறுத்தி வைக்கப்பட்டுள்ளது ⏳ உறுதி செய்ய ${amount} முன்பணத்தை இங்கே செலுத்துங்கள் (UPI/கார்டு):`, "பணம் செலுத்தப்படாவிட்டால் ஸ்லாட் விடுவிக்கப்படும்."],
  depositReleased: (when) => `முன்பணம் கிடைக்கவில்லை, எனவே *${when}* ஸ்லாட் விடுவிக்கப்பட்டது. மீண்டும் புக் செய்ய இங்கே மெசேஜ் செய்யுங்கள். 🙏`,
  paidConfirmed: (amount, when) => `${amount} கிடைத்தது, நன்றி! ✅ உங்கள் அப்பாயின்ட்மென்ட் உறுதி செய்யப்பட்டது: *${when}*.`,
  paidTooLate: (amount) => `${amount} கிடைத்தது, நன்றி. ஆனால் ஸ்லாட் ஏற்கனவே விடுவிக்கப்பட்டது, கிளினிக் குழுவினர் விரைவில் உங்களை அழைப்பார்கள். 🙏`,
  buttons: { confirm: "உறுதி செய் ✅", reschedule: "நேரம் மாற்று", book: "நேரம் புக் செய்", notNow: "இப்போது வேண்டாம்" },
};

const kn: Phrases = {
  hello: (name) => `ನಮಸ್ಕಾರ ${name} 🙏`,
  reminder: (where, when, today) => `ನೆನಪಿಸುತ್ತಿದ್ದೇವೆ: ${where}ನಲ್ಲಿ ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ${today ? "ಇಂದು" : "ನಾಳೆ"} *${when}* ಸಮಯಕ್ಕೆ ಇದೆ.`,
  confirmed: (when) => `ಧನ್ಯವಾದಗಳು! ✅ ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಖಚಿತವಾಗಿದೆ: *${when}*.`,
  fallback: "ಧನ್ಯವಾದಗಳು! ಕ್ಲಿನಿಕ್ ತಂಡ ಶೀಘ್ರದಲ್ಲೇ ನಿಮಗೆ ಕರೆ ಮಾಡುತ್ತದೆ.",
  followUpNo: "ಸರಿ 🙏 ಯಾವಾಗ ಬೇಕಾದರೂ ಇಲ್ಲಿ ಮೆಸೇಜ್ ಮಾಡಿ.",
  voiceFailed: "ಕ್ಷಮಿಸಿ, ಈ ವಾಯ್ಸ್ ನೋಟ್ ಅರ್ಥವಾಗಲಿಲ್ಲ. 🙏 ದಯವಿಟ್ಟು ಚಿಕ್ಕ ವಾಯ್ಸ್ ನೋಟ್ ಕಳುಹಿಸಿ ಅಥವಾ ಟೈಪ್ ಮಾಡಿ, ಇಲ್ಲವೇ ಕ್ಲಿನಿಕ್ ತಂಡ ಶೀಘ್ರದಲ್ಲೇ ನಿಮಗೆ ಕರೆ ಮಾಡುತ್ತದೆ.",
  media: () => "ಸದ್ಯಕ್ಕೆ ನನಗೆ ಫೋಟೋಗಳು ಅಥವಾ ಫೈಲ್‌ಗಳನ್ನು ತೆರೆಯಲು ಆಗುವುದಿಲ್ಲ. 🙏 ದಯವಿಟ್ಟು ನಿಮ್ಮ ಪ್ರಶ್ನೆಯನ್ನು ಟೈಪ್ ಮಾಡಿ, ಇಲ್ಲವೇ ಕ್ಲಿನಿಕ್ ತಂಡ ಶೀಘ್ರದಲ್ಲೇ ನಿಮಗೆ ಕರೆ ಮಾಡುತ್ತದೆ.",
  review: (clinic) => `${clinic}ಗೆ ಬಂದಿದ್ದಕ್ಕೆ ಧನ್ಯವಾದಗಳು. ನಿಮ್ಮ ಅನುಭವವನ್ನು Googleನಲ್ಲಿ ಹಂಚಿಕೊಳ್ಳುತ್ತೀರಾ? ಇದು ಇತರ ರೋಗಿಗಳಿಗೆ ಸರಿಯಾದ ಕ್ಲಿನಿಕ್ ಆಯ್ಕೆ ಮಾಡಲು ಸಹಾಯ ಮಾಡುತ್ತದೆ.`,
  followUp: (rule, clinic) => `${clinic}ನಲ್ಲಿ ನಿಮ್ಮ *${rule}* ಸಮಯ ಬಂದಿದೆ. ನಿಮಗಾಗಿ ಸಮಯ ಬುಕ್ ಮಾಡಬೇಕೇ?`,
  depositHold: (minutes, amount) => [`ನಿಮ್ಮ ಸ್ಲಾಟ್ ಅನ್ನು ${minutes} ನಿಮಿಷಗಳ ಕಾಲ ಕಾಯ್ದಿರಿಸಲಾಗಿದೆ ⏳ ಖಚಿತಪಡಿಸಲು ${amount} ಮುಂಗಡವನ್ನು ಇಲ್ಲಿ ಪಾವತಿಸಿ (UPI/ಕಾರ್ಡ್):`, "ಪಾವತಿ ಆಗದಿದ್ದರೆ ಸ್ಲಾಟ್ ಬಿಡುಗಡೆಯಾಗುತ್ತದೆ."],
  depositReleased: (when) => `ಮುಂಗಡ ಪಾವತಿ ಬಂದಿಲ್ಲ, ಆದ್ದರಿಂದ *${when}* ಸ್ಲಾಟ್ ಬಿಡುಗಡೆ ಮಾಡಲಾಗಿದೆ. ಮತ್ತೆ ಬುಕ್ ಮಾಡಲು ಇಲ್ಲಿ ಮೆಸೇಜ್ ಮಾಡಿ. 🙏`,
  paidConfirmed: (amount, when) => `${amount} ಬಂದಿದೆ, ಧನ್ಯವಾದಗಳು! ✅ ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಖಚಿತವಾಗಿದೆ: *${when}*.`,
  paidTooLate: (amount) => `${amount} ಬಂದಿದೆ, ಧನ್ಯವಾದಗಳು. ಆದರೆ ಸ್ಲಾಟ್ ಈಗಾಗಲೇ ಬಿಡುಗಡೆಯಾಗಿದೆ, ಕ್ಲಿನಿಕ್ ತಂಡ ಶೀಘ್ರದಲ್ಲೇ ನಿಮಗೆ ಕರೆ ಮಾಡುತ್ತದೆ. 🙏`,
  buttons: { confirm: "ಖಚಿತಪಡಿಸಿ ✅", reschedule: "ಸಮಯ ಬದಲಿಸಿ", book: "ಸಮಯ ಬುಕ್ ಮಾಡಿ", notNow: "ಈಗ ಬೇಡ" },
};

const ml: Phrases = {
  hello: (name) => `നമസ്കാരം ${name} 🙏`,
  reminder: (where, when, today) => `ഓർമ്മപ്പെടുത്തൽ: ${where}-ൽ നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് ${today ? "ഇന്ന്" : "നാളെ"} *${when}*-ന് ആണ്.`,
  confirmed: (when) => `നന്ദി! ✅ നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് സ്ഥിരീകരിച്ചു: *${when}*.`,
  fallback: "നന്ദി! ക്ലിനിക് ടീം ഉടൻ നിങ്ങളെ വിളിക്കും.",
  followUpNo: "ശരി 🙏 ആവശ്യമുള്ളപ്പോൾ ഇവിടെ മെസേജ് ചെയ്യൂ.",
  voiceFailed: "ക്ഷമിക്കണം, ഈ വോയ്സ് നോട്ട് മനസ്സിലായില്ല. 🙏 ദയവായി ചെറിയ വോയ്സ് നോട്ട് അയയ്ക്കുക അല്ലെങ്കിൽ ടൈപ്പ് ചെയ്യുക, അല്ലെങ്കിൽ ക്ലിനിക് ടീം ഉടൻ നിങ്ങളെ വിളിക്കും.",
  media: () => "ഇപ്പോൾ എനിക്ക് ഫോട്ടോകളോ ഫയലുകളോ തുറക്കാൻ കഴിയില്ല. 🙏 ദയവായി നിങ്ങളുടെ ചോദ്യം ടൈപ്പ് ചെയ്യുക, അല്ലെങ്കിൽ ക്ലിനിക് ടീം ഉടൻ നിങ്ങളെ വിളിക്കും.",
  review: (clinic) => `${clinic} സന്ദർശിച്ചതിന് നന്ദി. നിങ്ങളുടെ അനുഭവം Google-ൽ പങ്കുവെക്കാമോ? ഇത് മറ്റ് രോഗികൾക്ക് ശരിയായ ക്ലിനിക് തിരഞ്ഞെടുക്കാൻ സഹായിക്കും.`,
  followUp: (rule, clinic) => `${clinic}-ൽ നിങ്ങളുടെ *${rule}* സമയമായി. നിങ്ങൾക്കായി ഒരു സമയം ബുക്ക് ചെയ്യട്ടേ?`,
  depositHold: (minutes, amount) => [`നിങ്ങളുടെ സ്ലോട്ട് ${minutes} മിനിറ്റ് നേരത്തേക്ക് മാറ്റിവെച്ചിരിക്കുന്നു ⏳ സ്ഥിരീകരിക്കാൻ ${amount} അഡ്വാൻസ് ഇവിടെ അടയ്ക്കുക (UPI/കാർഡ്):`, "പണമടച്ചില്ലെങ്കിൽ സ്ലോട്ട് റിലീസ് ചെയ്യും."],
  depositReleased: (when) => `അഡ്വാൻസ് ലഭിച്ചില്ല, അതിനാൽ *${when}* സ്ലോട്ട് റിലീസ് ചെയ്തു. വീണ്ടും ബുക്ക് ചെയ്യാൻ ഇവിടെ മെസേജ് ചെയ്യൂ. 🙏`,
  paidConfirmed: (amount, when) => `${amount} ലഭിച്ചു, നന്ദി! ✅ നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് സ്ഥിരീകരിച്ചു: *${when}*.`,
  paidTooLate: (amount) => `${amount} ലഭിച്ചു, നന്ദി. പക്ഷേ സ്ലോട്ട് നേരത്തെ റിലീസ് ചെയ്തിരുന്നു, ക്ലിനിക് ടീം ഉടൻ നിങ്ങളെ വിളിക്കും. 🙏`,
  buttons: { confirm: "സ്ഥിരീകരിക്കുക ✅", reschedule: "സമയം മാറ്റുക", book: "സമയം ബുക്ക് ചെയ്യുക", notNow: "ഇപ്പോൾ വേണ്ട" },
};

const mr: Phrases = {
  hello: (name) => `नमस्कार ${name} 🙏`,
  reminder: (where, when, today) => `आठवण: ${where} येथे तुमची अपॉइंटमेंट ${today ? "आज" : "उद्या"} *${when}* ला आहे.`,
  confirmed: (when) => `धन्यवाद! ✅ तुमची अपॉइंटमेंट निश्चित झाली आहे: *${when}*.`,
  fallback: "धन्यवाद! क्लिनिकची टीम तुम्हाला लवकरच फोन करेल.",
  followUpNo: "ठीक आहे 🙏 कधीही गरज असेल तेव्हा इथे मेसेज करा.",
  voiceFailed: "माफ करा, हा व्हॉइस नोट समजला नाही. 🙏 कृपया छोटा व्हॉइस नोट पाठवा किंवा टाइप करा, किंवा क्लिनिकची टीम तुम्हाला लवकरच फोन करेल.",
  media: () => "सध्या मी फोटो किंवा फाइल्स उघडू शकत नाही. 🙏 कृपया तुमचा प्रश्न टाइप करा, किंवा क्लिनिकची टीम तुम्हाला लवकरच फोन करेल.",
  review: (clinic) => `${clinic} ला भेट दिल्याबद्दल धन्यवाद. तुमचा अनुभव Google वर शेअर कराल का? यामुळे इतर रुग्णांना योग्य क्लिनिक निवडायला मदत होते.`,
  followUp: (rule, clinic) => `${clinic} येथे तुमचे *${rule}* आता करायचे आहे. तुमच्यासाठी वेळ बुक करू का?`,
  depositHold: (minutes, amount) => [`तुमचा स्लॉट ${minutes} मिनिटांसाठी राखून ठेवला आहे ⏳ निश्चित करण्यासाठी ${amount} आगाऊ रक्कम इथे भरा (UPI/कार्ड):`, "पैसे न भरल्यास स्लॉट सोडला जाईल."],
  depositReleased: (when) => `आगाऊ रक्कम मिळाली नाही, म्हणून *${when}* चा स्लॉट सोडला आहे. पुन्हा बुक करायचे असल्यास इथे मेसेज करा. 🙏`,
  paidConfirmed: (amount, when) => `${amount} मिळाले, धन्यवाद! ✅ तुमची अपॉइंटमेंट निश्चित झाली आहे: *${when}*.`,
  paidTooLate: (amount) => `${amount} मिळाले, धन्यवाद. पण स्लॉट आधीच सोडला गेला होता, क्लिनिकची टीम तुम्हाला लवकरच फोन करेल. 🙏`,
  buttons: { confirm: "निश्चित करा ✅", reschedule: "वेळ बदला", book: "वेळ बुक करा", notNow: "आत्ता नको" },
};

const bn: Phrases = {
  hello: (name) => `নমস্কার ${name} 🙏`,
  reminder: (where, when, today) => `মনে করিয়ে দিচ্ছি: ${where}-এ আপনার অ্যাপয়েন্টমেন্ট ${today ? "আজ" : "আগামীকাল"} *${when}*-এ।`,
  confirmed: (when) => `ধন্যবাদ! ✅ আপনার অ্যাপয়েন্টমেন্ট নিশ্চিত হয়েছে: *${when}*।`,
  fallback: "ধন্যবাদ! ক্লিনিকের টিম শীঘ্রই আপনাকে ফোন করবে।",
  followUpNo: "ঠিক আছে 🙏 যখনই দরকার, এখানে মেসেজ করুন।",
  voiceFailed: "দুঃখিত, এই ভয়েস নোটটি বোঝা যায়নি। 🙏 অনুগ্রহ করে ছোট ভয়েস নোট পাঠান বা টাইপ করুন, অথবা ক্লিনিকের টিম শীঘ্রই আপনাকে ফোন করবে।",
  media: () => "এখন আমি ছবি বা ফাইল খুলতে পারি না। 🙏 অনুগ্রহ করে আপনার প্রশ্ন টাইপ করুন, অথবা ক্লিনিকের টিম শীঘ্রই আপনাকে ফোন করবে।",
  review: (clinic) => `${clinic}-এ আসার জন্য ধন্যবাদ। আপনার অভিজ্ঞতা কি Google-এ শেয়ার করবেন? এতে অন্য রোগীরা সঠিক ক্লিনিক বেছে নিতে সাহায্য পান।`,
  followUp: (rule, clinic) => `${clinic}-এ আপনার *${rule}*-এর সময় হয়েছে। আপনার জন্য একটি সময় বুক করব কি?`,
  depositHold: (minutes, amount) => [`আপনার স্লট ${minutes} মিনিটের জন্য ধরে রাখা হয়েছে ⏳ নিশ্চিত করতে ${amount} অগ্রিম এখানে পেমেন্ট করুন (UPI/কার্ড):`, "পেমেন্ট না হলে স্লটটি ছেড়ে দেওয়া হবে।"],
  depositReleased: (when) => `অগ্রিম পেমেন্ট পাওয়া যায়নি, তাই *${when}*-এর স্লটটি ছেড়ে দেওয়া হয়েছে। আবার বুক করতে এখানে মেসেজ করুন। 🙏`,
  paidConfirmed: (amount, when) => `${amount} পেয়েছি, ধন্যবাদ! ✅ আপনার অ্যাপয়েন্টমেন্ট নিশ্চিত হয়েছে: *${when}*।`,
  paidTooLate: (amount) => `${amount} পেয়েছি, ধন্যবাদ। কিন্তু স্লটটি আগেই ছেড়ে দেওয়া হয়েছিল, ক্লিনিকের টিম শীঘ্রই আপনাকে ফোন করবে। 🙏`,
  buttons: { confirm: "নিশ্চিত করুন ✅", reschedule: "সময় বদলান", book: "সময় বুক করুন", notNow: "এখন নয়" },
};

const gu: Phrases = {
  hello: (name) => `નમસ્તે ${name} 🙏`,
  reminder: (where, when, today) => `યાદ અપાવીએ છીએ: ${where} માં તમારી એપોઇન્ટમેન્ટ ${today ? "આજે" : "આવતીકાલે"} *${when}* એ છે.`,
  confirmed: (when) => `આભાર! ✅ તમારી એપોઇન્ટમેન્ટ કન્ફર્મ થઈ ગઈ છે: *${when}*.`,
  fallback: "આભાર! ક્લિનિકની ટીમ તમને જલ્દી ફોન કરશે.",
  followUpNo: "ઠીક છે 🙏 જ્યારે પણ જરૂર હોય ત્યારે અહીં મેસેજ કરો.",
  voiceFailed: "માફ કરશો, આ વૉઇસ નોટ સમજાઈ નહીં. 🙏 કૃપા કરીને નાની વૉઇસ નોટ મોકલો અથવા ટાઇપ કરો, અથવા ક્લિનિકની ટીમ તમને જલ્દી ફોન કરશે.",
  media: () => "હમણાં હું ફોટા કે ફાઇલો ખોલી શકતી નથી. 🙏 કૃપા કરીને તમારો પ્રશ્ન ટાઇપ કરો, અથવા ક્લિનિકની ટીમ તમને જલ્દી ફોન કરશે.",
  review: (clinic) => `${clinic} ની મુલાકાત લેવા બદલ આભાર. શું તમે Google પર તમારો અનુભવ શેર કરશો? તેનાથી બીજા દર્દીઓને સાચું ક્લિનિક પસંદ કરવામાં મદદ મળે છે.`,
  followUp: (rule, clinic) => `${clinic} માં તમારું *${rule}* હવે કરાવવાનું છે. શું અમે તમારા માટે સમય બુક કરીએ?`,
  depositHold: (minutes, amount) => [`તમારો સ્લોટ ${minutes} મિનિટ માટે રાખવામાં આવ્યો છે ⏳ કન્ફર્મ કરવા ${amount} એડવાન્સ અહીં ચૂકવો (UPI/કાર્ડ):`, "ચુકવણી નહીં થાય તો સ્લોટ છોડી દેવામાં આવશે."],
  depositReleased: (when) => `એડવાન્સ ચુકવણી મળી નથી, તેથી *${when}* નો સ્લોટ છોડી દેવામાં આવ્યો છે. ફરી બુક કરવા અહીં મેસેજ કરો. 🙏`,
  paidConfirmed: (amount, when) => `${amount} મળી ગયા, આભાર! ✅ તમારી એપોઇન્ટમેન્ટ કન્ફર્મ થઈ ગઈ છે: *${when}*.`,
  paidTooLate: (amount) => `${amount} મળી ગયા, આભાર. પણ સ્લોટ પહેલેથી છોડી દેવાયો હતો, ક્લિનિકની ટીમ તમને જલ્દી ફોન કરશે. 🙏`,
  buttons: { confirm: "કન્ફર્મ કરો ✅", reschedule: "સમય બદલો", book: "સમય બુક કરો", notNow: "હમણાં નહીં" },
};

export const PHRASES: Record<Lang, Phrases> = { en, hi, te, ta, kn, ml, mr, bn, gu };

/** The patient's language, then English below it (English alone for English). */
function both(lang: Lang, pick: (p: Phrases) => string): string {
  const local = pick(PHRASES[lang]);
  const english = pick(en);
  return lang === "en" || !local ? english : `${local}\n${english}`;
}

const greet = (lang: Lang, name: string) => PHRASES[lang].hello(name);

/** Every fixed message the app sends to patients, in one language. */
export function messages(lang: Lang) {
  return {
    reminder: (name: string, where: string, when: string, today: boolean) =>
      `${greet(lang, name)}\n${both(lang, (p) => p.reminder(where, when, today))}`,
    confirmed: (when: string) => both(lang, (p) => p.confirmed(when)),
    fallback: both(lang, (p) => p.fallback),
    followUpNo: both(lang, (p) => p.followUpNo),
    voiceFailed: both(lang, (p) => p.voiceFailed),
    media: (label: string) => both(lang, (p) => p.media(label)),
    review: (name: string, clinic: string, link: string) => `${greet(lang, name)}\n${both(lang, (p) => p.review(clinic))}\n${link}`,
    followUp: (name: string, rule: string, clinic: string) => `${greet(lang, name)}\n${both(lang, (p) => p.followUp(rule, clinic))}`,
    depositHold: (minutes: number, amount: string, link: string, note: string) => {
      const [before, after] = PHRASES[lang].depositHold(minutes, amount);
      const english = `${en.depositHold(minutes, amount)[0]} ${note}`.trim();
      if (lang === "en") return `Your slot is held for ${minutes} minutes ⏳ Please pay the ${amount} advance here to confirm (UPI/card):\n${link}\nThe slot is released if it is not paid. ${note}`.trim();
      return `${before}\n${link}\n${after}\n\n${english}`;
    },
    depositReleased: (when: string) => both(lang, (p) => p.depositReleased(when)),
    paidConfirmed: (amount: string, when: string) => both(lang, (p) => p.paidConfirmed(amount, when)),
    paidTooLate: (amount: string) => both(lang, (p) => p.paidTooLate(amount)),
    /** Button titles; WhatsApp allows 20 characters, so a longer one falls back to English. */
    button: (key: keyof Phrases["buttons"]) => {
      const t = PHRASES[lang].buttons[key];
      return t.length <= 20 ? t : en.buttons[key];
    },
  };
}

/** The template language for a patient: theirs if the clinic's templates are approved in it. */
export function templateLanguage(templates: { language: string; languages: string[] }, lang: Lang): string {
  const match = [templates.language, ...templates.languages].find((t) => t.split("_")[0] === lang);
  return match ?? templates.language;
}
