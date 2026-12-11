import crypto from "node:crypto";
import {
  EMERGENCY_STATUSES,
  createEmergencyRecord,
  findDuplicateEmergency,
  updateEmergencyRecord
} from "./emergencyStore.js";
import { CALL_STATUSES, initiateCaretakerCall } from "./caretakerCallService.js";

/**
 * Creates a demo emergency alert and places a caretaker call:
 * 1. Deduplicates repeated requests for the same patient / idempotencyKey.
 * 2. Creates an emergency record without dispatching an ambulance.
 * 3. Places the multilingual caretaker call.
 */
export async function triggerEmergencyWorkflow({
  patient,
  location = null,
  idempotencyKey = null,
  simulateCallOutcome = null
}) {
  const existing = findDuplicateEmergency(patient.id, idempotencyKey);
  if (existing) {
    return { emergency: existing, deduplicated: true };
  }

  const emergencyId = `EMG-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const now = new Date().toISOString();
  const normalizedLocation =
    location && location.authorized === true && Number.isFinite(location.latitude) && Number.isFinite(location.longitude)
      ? {
          authorized: true,
          latitude: location.latitude,
          longitude: location.longitude,
          address: typeof location.address === "string" ? location.address.trim() : null
        }
      : { authorized: false, latitude: null, longitude: null, address: null };

  const initialRecord = createEmergencyRecord({
    id: emergencyId,
    idempotencyKey: idempotencyKey || null,
    patientId: patient.id,
    ownerId: patient.ownerId || null,
    patientName: patient.shortName || patient.fullName || "Patient",
    preferredLanguage: patient.preferredLanguage || "en",
    location: normalizedLocation,
    status: EMERGENCY_STATUSES.EMERGENCY_REQUESTED,
    statusHistory: [{ status: EMERGENCY_STATUSES.EMERGENCY_REQUESTED, timestamp: now }],
    caretakerCall: {
      status: CALL_STATUSES.INITIATED,
      callId: null,
      provider: null,
      isMock: false,
      caretakerName: patient.caretakerName || "Caretaker",
      caretakerPhone: patient.caretakerPhone || null,
      languageUsed: patient.preferredLanguage || "en",
      languageLabel: null,
      fallbackLanguageUsed: false,
      messageSpoken: null,
      notificationId: null,
      error: null
    },
    requiresCaretakerConfirmation: false,
    createdAt: now,
    updatedAt: now
  });

  const callResult = await initiateCaretakerCall({
    emergencyId,
    patient,
    location: normalizedLocation,
    simulateCallOutcome
  });

  const updated = updateEmergencyRecord(emergencyId, (current) => ({
    ...current,
    caretakerCall: callResult
  }));

  return { emergency: updated || initialRecord, deduplicated: false };
}
