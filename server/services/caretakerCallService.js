import crypto from "node:crypto";
import { buildEmergencyCallScript } from "./aiMessageService.js";
import { synthesizeCaretakerSpeech } from "./ttsService.js";
import { addCallLog, addCaretakerNotification } from "./emergencyStore.js";

export const CALL_STATUSES = {
  INITIATED: "INITIATED",
  ANSWERED: "ANSWERED",
  UNANSWERED: "UNANSWERED",
  FAILED: "FAILED"
};

/**
 * Validates and normalizes a caretaker phone number to E.164-like format.
 * Accepts 10-digit Indian numbers (normalized to +91...) or +<country><digits>.
 */
export function validateCaretakerPhone(rawPhone) {
  const trimmed = String(rawPhone || "").trim();
  if (!trimmed) {
    return { valid: false, normalized: null, reason: "Caretaker phone number is missing." };
  }

  const stripped = trimmed.replace(/[\s()-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(stripped)) {
    return { valid: true, normalized: stripped, reason: null };
  }
  if (/^[6-9]\d{9}$/.test(stripped)) {
    return { valid: true, normalized: `+91${stripped}`, reason: null };
  }
  return {
    valid: false,
    normalized: null,
    reason: "Caretaker phone number is invalid. Use E.164 format (e.g. +919876543210)."
  };
}

function escapeXml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildTwimlEmergencyResponse(script, repeatUrl) {
  const safeMessage = escapeXml(script.message);
  const safeRepeatPrompt = escapeXml(script.repeatPrompt);
  const safeLang = escapeXml(script.bcp47);

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather numDigits="1" action="${escapeXml(repeatUrl)}" method="POST" timeout="6">
    <Say language="${safeLang}">${safeMessage} ${safeRepeatPrompt}</Say>
  </Gather>
  <Say language="${safeLang}">${safeMessage}</Say>
</Response>`;
}

/**
 * Initiates an automated multilingual AI voice call and records a caretaker notification.
 * Never throws; returns a structured call status even on invalid phone or provider outage.
 */
export async function initiateCaretakerCall({
  emergencyId,
  patient,
  location,
  simulateCallOutcome = null
}) {
  const patientName = patient.shortName || patient.fullName || "Patient";
  const caretakerName = patient.caretakerName || "Caretaker";
  const phoneCheck = validateCaretakerPhone(patient.caretakerPhone);
  const script = buildEmergencyCallScript({
    patientName,
    requestedLanguage: patient.preferredLanguage,
    location
  });

  // Always create the caretaker emergency notification regardless of phone call outcome.
  const notification = addCaretakerNotification({
    id: `NTF-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    emergencyId,
    ownerId: patient.ownerId || null,
    patientId: patient.id,
    patientName,
    caretakerName,
    caretakerPhone: phoneCheck.normalized || patient.caretakerPhone || null,
    languageCode: script.languageCode,
    languageLabel: script.languageLabel,
    location: location?.authorized ? location : null,
    message: script.message
  });

  if (!phoneCheck.valid) {
    const failedResult = {
      callId: null,
      status: CALL_STATUSES.FAILED,
      provider: "validation",
      isMock: false,
      caretakerName,
      caretakerPhone: patient.caretakerPhone || null,
      languageUsed: script.languageCode,
      languageLabel: script.languageLabel,
      fallbackLanguageUsed: script.fallbackLanguageUsed,
      messageSpoken: script.message,
      ttsProvider: null,
      notificationId: notification.id,
      error: phoneCheck.reason
    };
    addCallLog({ emergencyId, ...failedResult });
    return failedResult;
  }

  if (simulateCallOutcome === "SERVICE_UNAVAILABLE" || process.env.CALL_SERVICE_UNAVAILABLE === "true") {
    const unavailableResult = {
      callId: null,
      status: CALL_STATUSES.FAILED,
      provider: "telephony-unavailable",
      isMock: true,
      caretakerName,
      caretakerPhone: phoneCheck.normalized,
      languageUsed: script.languageCode,
      languageLabel: script.languageLabel,
      fallbackLanguageUsed: script.fallbackLanguageUsed,
      messageSpoken: script.message,
      ttsProvider: null,
      notificationId: notification.id,
      error: "AI calling service is currently unavailable."
    };
    addCallLog({ emergencyId, ...unavailableResult });
    return unavailableResult;
  }

  const ttsResult = await synthesizeCaretakerSpeech({
    text: script.message,
    languageCode: script.languageCode
  });

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_FROM_NUMBER;
  const publicBaseUrl = process.env.PUBLIC_BASE_URL;

  if (accountSid && authToken && fromNumber && publicBaseUrl) {
    try {
      const twimlUrl = `${publicBaseUrl.replace(/\/$/, "")}/api/emergencies/${encodeURIComponent(emergencyId)}/twiml`;
      const statusCallbackUrl = `${publicBaseUrl.replace(/\/$/, "")}/api/emergencies/${encodeURIComponent(emergencyId)}/call-status`;
      const params = new URLSearchParams();
      params.set("To", phoneCheck.normalized);
      params.set("From", fromNumber);
      params.set("Url", twimlUrl);
      params.set("StatusCallback", statusCallbackUrl);
      for (const event of ["initiated", "ringing", "answered", "completed"]) {
        params.append("StatusCallbackEvent", event);
      }

      const twilioResponse = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: params.toString()
        }
      );

      const twilioData = await twilioResponse.json().catch(() => ({}));
      if (!twilioResponse.ok) {
        const providerError = twilioData?.message || `Twilio call failed (HTTP ${twilioResponse.status}).`;
        const failedResult = {
          callId: null,
          status: CALL_STATUSES.FAILED,
          provider: "twilio",
          isMock: false,
          caretakerName,
          caretakerPhone: phoneCheck.normalized,
          languageUsed: script.languageCode,
          languageLabel: script.languageLabel,
          fallbackLanguageUsed: script.fallbackLanguageUsed,
          messageSpoken: script.message,
          ttsProvider: ttsResult.provider,
          notificationId: notification.id,
          error: twilioData?.code ? `${providerError} (Twilio error ${twilioData.code})` : providerError
        };
        addCallLog({ emergencyId, ...failedResult });
        return failedResult;
      }

      const initiatedResult = {
        callId: twilioData.sid,
        status: CALL_STATUSES.INITIATED,
        provider: "twilio",
        isMock: false,
        caretakerName,
        caretakerPhone: phoneCheck.normalized,
        languageUsed: script.languageCode,
        languageLabel: script.languageLabel,
        fallbackLanguageUsed: script.fallbackLanguageUsed,
        messageSpoken: script.message,
        ttsProvider: ttsResult.provider,
        notificationId: notification.id,
        error: null
      };
      addCallLog({ emergencyId, ...initiatedResult });
      return initiatedResult;
    } catch (error) {
      const failedResult = {
        callId: null,
        status: CALL_STATUSES.FAILED,
        provider: "twilio",
        isMock: false,
        caretakerName,
        caretakerPhone: phoneCheck.normalized,
        languageUsed: script.languageCode,
        languageLabel: script.languageLabel,
        fallbackLanguageUsed: script.fallbackLanguageUsed,
        messageSpoken: script.message,
        ttsProvider: ttsResult.provider,
        notificationId: notification.id,
        error: error.message || "Network error contacting Twilio."
      };
      addCallLog({ emergencyId, ...failedResult });
      return failedResult;
    }
  }

  // Clearly labelled mock calling service when Twilio credentials are not configured.
  const mockStatus =
    simulateCallOutcome === CALL_STATUSES.UNANSWERED
      ? CALL_STATUSES.UNANSWERED
      : simulateCallOutcome === CALL_STATUSES.FAILED
        ? CALL_STATUSES.FAILED
        : CALL_STATUSES.ANSWERED;

  const mockResult = {
    callId: `MOCK-CALL-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    status: mockStatus,
    provider: "mock-telephony",
    isMock: true,
    caretakerName,
    caretakerPhone: phoneCheck.normalized,
    languageUsed: script.languageCode,
    languageLabel: script.languageLabel,
    fallbackLanguageUsed: script.fallbackLanguageUsed,
    messageSpoken: script.message,
    ttsProvider: ttsResult.provider,
    notificationId: notification.id,
    error: mockStatus === CALL_STATUSES.UNANSWERED
      ? "Caretaker did not answer the call (simulated)."
      : mockStatus === CALL_STATUSES.FAILED
        ? "Simulated call failure."
        : null
  };
  addCallLog({ emergencyId, ...mockResult });
  return mockResult;
}
