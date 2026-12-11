import { resolveLanguage } from "./aiMessageService.js";

/**
 * Modular Text-to-Speech service for AI caretaker voice calls.
 * Supports Twilio <Say> voice mapping or Sarvam AI TTS when configured,
 * and falls back to mock speech metadata when external credentials are absent.
 */
export async function synthesizeCaretakerSpeech({ text, languageCode }) {
  const lang = resolveLanguage(languageCode);
  const sarvamKey = process.env.SARVAM_API_KEY;

  if (sarvamKey) {
    try {
      const response = await fetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": sarvamKey
        },
        body: JSON.stringify({
          text,
          target_language_code: lang.sarvamCode,
          speaker: "kavya",
          model: "bulbul:v3"
        })
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && Array.isArray(data?.audios) && data.audios[0]) {
        return {
          provider: "sarvam-tts",
          isMock: false,
          languageCode: lang.languageCode,
          bcp47: lang.bcp47,
          fallbackLanguageUsed: lang.fallbackLanguageUsed,
          audioReady: true
        };
      }
    } catch (error) {
      console.warn("External TTS unavailable for call, using telephony/mock speech:", error.message);
    }
  }

  return {
    provider: "mock-tts",
    isMock: true,
    languageCode: lang.languageCode,
    bcp47: lang.bcp47,
    fallbackLanguageUsed: lang.fallbackLanguageUsed,
    audioReady: true
  };
}
