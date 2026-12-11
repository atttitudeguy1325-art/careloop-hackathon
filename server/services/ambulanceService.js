import crypto from "node:crypto";
import { EMERGENCY_STATUSES } from "./emergencyStore.js";

const ALTERNATIVE_EMERGENCY_ASSISTANCE = {
  helplineNumbers: ["108", "112"],
  message: "Ambulance booking could not be confirmed automatically. Please call 108 (Ambulance) or 112 (National Emergency) immediately."
};

/**
 * Books an ambulance immediately without waiting for caretaker confirmation.
 * Uses AMBULANCE_API_URL when configured; otherwise runs a clearly labelled mock dispatcher.
 */
export async function bookAmbulanceImmediate({
  emergencyId,
  patient,
  location,
  simulateFailure = false
}) {
  const apiUrl = process.env.AMBULANCE_API_URL;
  const apiKey = process.env.AMBULANCE_API_KEY;
  const forceMockFailure = simulateFailure || process.env.AMBULANCE_MOCK_FAIL === "true";

  if (apiUrl) {
    try {
      const response = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify({
          emergencyId,
          patientId: patient.id,
          patientName: patient.shortName || patient.fullName,
          age: patient.age,
          bloodGroup: patient.bloodGroup,
          conditions: patient.conditions,
          allergies: patient.allergies,
          location: location || null
        })
      });

      const payload = await response.json().catch(() => ({}));
      const confirmed = response.ok && payload?.confirmed === true && typeof payload?.bookingReference === "string";

      if (!confirmed) {
        return {
          status: EMERGENCY_STATUSES.AMBULANCE_BOOKING_FAILED,
          confirmed: false,
          bookingReference: null,
          provider: "external-ambulance-api",
          isMock: false,
          etaMinutes: null,
          error: payload?.error || `Ambulance provider did not confirm booking (HTTP ${response.status}).`,
          alternativeAssistance: ALTERNATIVE_EMERGENCY_ASSISTANCE
        };
      }

      return {
        status: EMERGENCY_STATUSES.AMBULANCE_BOOKED,
        confirmed: true,
        bookingReference: payload.bookingReference,
        provider: "external-ambulance-api",
        isMock: false,
        etaMinutes: Number.isFinite(payload.etaMinutes) ? payload.etaMinutes : 12,
        error: null,
        alternativeAssistance: null
      };
    } catch (error) {
      return {
        status: EMERGENCY_STATUSES.AMBULANCE_BOOKING_FAILED,
        confirmed: false,
        bookingReference: null,
        provider: "external-ambulance-api",
        isMock: false,
        etaMinutes: null,
        error: error.message || "Network error while contacting ambulance dispatch API.",
        alternativeAssistance: ALTERNATIVE_EMERGENCY_ASSISTANCE
      };
    }
  }

  // Clearly labelled mock ambulance dispatch service when AMBULANCE_API_URL is not configured.
  if (forceMockFailure) {
    return {
      status: EMERGENCY_STATUSES.AMBULANCE_BOOKING_FAILED,
      confirmed: false,
      bookingReference: null,
      provider: "mock-ambulance-dispatch",
      isMock: true,
      etaMinutes: null,
      error: "Mock ambulance dispatch simulated a booking failure.",
      alternativeAssistance: ALTERNATIVE_EMERGENCY_ASSISTANCE
    };
  }

  const bookingReference = `AMB-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  return {
    status: EMERGENCY_STATUSES.AMBULANCE_BOOKED,
    confirmed: true,
    bookingReference,
    provider: "mock-ambulance-dispatch",
    isMock: true,
    etaMinutes: 9,
    error: null,
    alternativeAssistance: null
  };
}
