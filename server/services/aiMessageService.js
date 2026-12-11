const HEALTHCARE_SYSTEM_NAME = "CareLoop Emergency";

export const SUPPORTED_LANGUAGES = {
  en: { code: "en", label: "English", bcp47: "en-IN", sarvamCode: "en-IN" },
  te: { code: "te", label: "Telugu", bcp47: "te-IN", sarvamCode: "te-IN" },
  hi: { code: "hi", label: "Hindi", bcp47: "hi-IN", sarvamCode: "hi-IN" },
  ta: { code: "ta", label: "Tamil", bcp47: "ta-IN", sarvamCode: "ta-IN" },
  kn: { code: "kn", label: "Kannada", bcp47: "kn-IN", sarvamCode: "kn-IN" },
  ml: { code: "ml", label: "Malayalam", bcp47: "ml-IN", sarvamCode: "ml-IN" },
  mr: { code: "mr", label: "Marathi", bcp47: "mr-IN", sarvamCode: "mr-IN" },
  bn: { code: "bn", label: "Bengali", bcp47: "bn-IN", sarvamCode: "bn-IN" }
};

export function resolveLanguage(requestedLanguage) {
  const normalized = String(requestedLanguage || "").trim().toLowerCase();
  const shortCode = normalized.split("-")[0];
  const byName = Object.values(SUPPORTED_LANGUAGES).find(
    (lang) => lang.label.toLowerCase() === normalized
  );
  const matched = SUPPORTED_LANGUAGES[normalized] || SUPPORTED_LANGUAGES[shortCode] || byName;

  if (matched) {
    return {
      requestedLanguage: requestedLanguage || matched.code,
      languageCode: matched.code,
      languageLabel: matched.label,
      bcp47: matched.bcp47,
      sarvamCode: matched.sarvamCode,
      fallbackLanguageUsed: false
    };
  }

  return {
    requestedLanguage: requestedLanguage || "unspecified",
    languageCode: "en",
    languageLabel: SUPPORTED_LANGUAGES.en.label,
    bcp47: SUPPORTED_LANGUAGES.en.bcp47,
    sarvamCode: SUPPORTED_LANGUAGES.en.sarvamCode,
    fallbackLanguageUsed: true
  };
}

const LOCATION_MESSAGES = {
  en: {
    available: "Location details are available in the CareLoop alert.",
    unavailable: "The patient's location was not shared.",
    withAddress: (address) => `The patient's location is ${address}.`
  },
  te: {
    available: "లొకేషన్ వివరాలు CareLoop అలర్ట్‌లో అందుబాటులో ఉన్నాయి.",
    unavailable: "రోగి లొకేషన్ షేర్ చేయబడలేదు.",
    withAddress: (address) => `రోగి లొకేషన్: ${address}.`
  },
  hi: {
    available: "लोकेशन की जानकारी CareLoop अलर्ट में उपलब्ध है।",
    unavailable: "मरीज की लोकेशन साझा नहीं की गई है।",
    withAddress: (address) => `मरीज की लोकेशन: ${address}।`
  },
  ta: {
    available: "இருப்பிட விவரங்கள் CareLoop எச்சரிக்கையில் உள்ளன.",
    unavailable: "நோயாளியின் இருப்பிடம் பகிரப்படவில்லை.",
    withAddress: (address) => `நோயாளியின் இருப்பிடம்: ${address}.`
  },
  kn: {
    available: "ಸ್ಥಳದ ವಿವರಗಳು CareLoop ಎಚ್ಚರಿಕೆಯಲ್ಲಿ ಲಭ್ಯವಿವೆ.",
    unavailable: "ರೋಗಿಯ ಸ್ಥಳವನ್ನು ಹಂಚಿಕೊಳ್ಳಲಾಗಿಲ್ಲ.",
    withAddress: (address) => `ರೋಗಿಯ ಸ್ಥಳ: ${address}.`
  },
  ml: {
    available: "ലൊക്കേഷൻ വിവരങ്ങൾ CareLoop അലേർട്ടിൽ ലഭ്യമാണ്.",
    unavailable: "രോഗിയുടെ ലൊക്കേഷൻ പങ്കുവച്ചിട്ടില്ല.",
    withAddress: (address) => `രോഗിയുടെ ലൊക്കേഷൻ: ${address}.`
  },
  mr: {
    available: "स्थानाची माहिती CareLoop अलर्टमध्ये उपलब्ध आहे.",
    unavailable: "रुग्णाचे स्थान शेअर केलेले नाही.",
    withAddress: (address) => `रुग्णाचे स्थान: ${address}.`
  },
  bn: {
    available: "অবস্থানের তথ্য CareLoop সতর্কবার্তায় রয়েছে।",
    unavailable: "রোগীর অবস্থান শেয়ার করা হয়নি।",
    withAddress: (address) => `রোগীর অবস্থান: ${address}।`
  }
};

function formatLocationText(location, langCode) {
  const messages = LOCATION_MESSAGES[langCode] || LOCATION_MESSAGES.en;
  const authorized = location?.authorized
    && Number.isFinite(location.latitude)
    && Number.isFinite(location.longitude);
  if (!authorized) return messages.unavailable;

  const address = typeof location.address === "string" ? location.address.trim() : "";
  const isCoordinatePair = /^-?\d{1,3}(?:\.\d+)?\s*,\s*-?\d{1,3}(?:\.\d+)?$/.test(address);
  return address && !isCoordinatePair ? messages.withAddress(address) : messages.available;
}

const TEMPLATES = {
  en: ({ patientName, locationText }) =>
    `Urgent warning: ${HEALTHCARE_SYSTEM_NAME} has received an emergency alert for patient ${patientName}. Please contact them immediately and confirm they are safe. ${locationText} This is a demo call; CareLoop has not booked an ambulance.`,
  te: ({ patientName, locationText }) =>
    `అత్యవసర హెచ్చరిక: రోగి ${patientName} కోసం ${HEALTHCARE_SYSTEM_NAME} అత్యవసర అలర్ట్ అందుకుంది. వారు సురక్షితంగా ఉన్నారో నిర్ధారించడానికి వెంటనే వారిని సంప్రదించండి. ${locationText} ఇది డెమో కాల్; CareLoop ద్వారా అంబులెన్స్ బుక్ చేయలేదు.`,
  hi: ({ patientName, locationText }) =>
    `चेतावनी: ${HEALTHCARE_SYSTEM_NAME} को मरीज ${patientName} के लिए आपातकालीन अलर्ट मिला है। कृपया तुरंत उनसे संपर्क करके उनकी सुरक्षा की पुष्टि करें। ${locationText} यह डेमो कॉल है; CareLoop ने एम्बुलेंस बुक नहीं की है।`,
  ta: ({ patientName, locationText }) =>
    `அவசர எச்சரிக்கை: நோயாளி ${patientName} க்காக ${HEALTHCARE_SYSTEM_NAME}-க்கு அவசர எச்சரிக்கை வந்துள்ளது. அவர் பாதுகாப்பாக உள்ளாரா என்பதை உறுதிப்படுத்த உடனடியாகத் தொடர்புகொள்ளவும். ${locationText} இது டெமோ அழைப்பு; CareLoop ஆம்புலன்ஸ் எதையும் முன்பதிவு செய்யவில்லை.`,
  kn: ({ patientName, locationText }) =>
    `ತುರ್ತು ಎಚ್ಚರಿಕೆ: ರೋಗಿ ${patientName} ಗಾಗಿ ${HEALTHCARE_SYSTEM_NAME} ತುರ್ತು ಎಚ್ಚರಿಕೆಯನ್ನು ಸ್ವೀಕರಿಸಿದೆ. ರೋಗಿ ಸುರಕ್ಷಿತವಾಗಿದ್ದಾರೆಯೇ ಎಂದು ಖಚಿತಪಡಿಸಿಕೊಳ್ಳಲು ದಯವಿಟ್ಟು ತಕ್ಷಣ ಅವರನ್ನು ಸಂಪರ್ಕಿಸಿ. ${locationText} ಇದು ಡೆಮೋ ಕರೆ; CareLoop ಯಾವುದೇ ಆಂಬ್ಯುಲೆನ್ಸ್ ಬುಕ್ ಮಾಡಿಲ್ಲ.`,
  ml: ({ patientName, locationText }) =>
    `അടിയന്തര മുന്നറിയിപ്പ്: രോഗി ${patientName} നായി ${HEALTHCARE_SYSTEM_NAME}-ന് അടിയന്തര അലേർട്ട് ലഭിച്ചു. രോഗി സുരക്ഷിതനാണെന്ന് ഉറപ്പാക്കാൻ ഉടൻ ബന്ധപ്പെടുക. ${locationText} ഇതൊരു ഡെമോ കോളാണ്; CareLoop ആംബുലൻസ് ബുക്ക് ചെയ്തിട്ടില്ല.`,
  mr: ({ patientName, locationText }) =>
    `तातडीचा इशारा: रुग्ण ${patientName} साठी ${HEALTHCARE_SYSTEM_NAME} ला आपत्कालीन अलर्ट मिळाला आहे. रुग्ण सुरक्षित आहे याची खात्री करण्यासाठी कृपया त्यांच्याशी त्वरित संपर्क साधा. ${locationText} हा डेमो कॉल आहे; CareLoop ने रुग्णवाहिका बुक केलेली नाही.`,
  bn: ({ patientName, locationText }) =>
    `জরুরি সতর্কতা: রোগী ${patientName}-এর জন্য ${HEALTHCARE_SYSTEM_NAME} একটি জরুরি সতর্কতা পেয়েছে। রোগী নিরাপদ আছেন কি না নিশ্চিত করতে দয়া করে এখনই তাঁর সঙ্গে যোগাযোগ করুন। ${locationText} এটি একটি ডেমো কল; CareLoop কোনো অ্যাম্বুলেন্স বুক করেনি।`
};

/**
 * Builds the multilingual AI caretaker emergency script and repeat prompt.
 */
export function buildEmergencyCallScript({
  patientName,
  requestedLanguage,
  location
}) {
  const lang = resolveLanguage(requestedLanguage);
  const locationText = formatLocationText(location, lang.languageCode);

  const builder = TEMPLATES[lang.languageCode] || TEMPLATES.en;
  const message = builder({
    patientName: patientName || "Patient",
    locationText
  });

  return {
    ...lang,
    message,
    repeatPrompt: lang.languageCode === "te"
      ? "ఈ సమాచారాన్ని మళ్ళీ వినడానికి 1 నొక్కండి."
      : "Press 1 to repeat this emergency information."
  };
}
