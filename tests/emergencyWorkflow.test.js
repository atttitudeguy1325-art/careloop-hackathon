import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { triggerEmergencyWorkflow } from "../server/services/emergencyOrchestrator.js";
import {
  EMERGENCY_STATUSES,
  getCallLogsForEmergency,
  getCaretakerNotifications,
  resetEmergencyStoreForTests
} from "../server/services/emergencyStore.js";
import { CALL_STATUSES } from "../server/services/caretakerCallService.js";

function makePatient(overrides = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    ownerId: "guide-uuid-1",
    shortName: "Lakshmi Devi",
    fullName: "Lakshmi Devi (74)",
    age: 74,
    preferredLanguage: "te",
    caretakerName: "Ramesh",
    caretakerPhone: "+919876543210",
    ...overrides
  };
}

describe("Demo Emergency Flow: Caretaker Call Only", () => {
  beforeEach(() => {
    resetEmergencyStoreForTests();
  });

  it("creates a demo alert and calls the caretaker without creating an ambulance booking", async () => {
    const { emergency } = await triggerEmergencyWorkflow({
      patient: makePatient(),
      location: { authorized: true, latitude: 17.385, longitude: 78.4867 }
    });

    assert.equal(emergency.status, EMERGENCY_STATUSES.EMERGENCY_REQUESTED);
    assert.equal(emergency.caretakerCall.status, CALL_STATUSES.ANSWERED);
    assert.equal(emergency.ambulance, undefined);
    assert.deepEqual(emergency.statusHistory.map((entry) => entry.status), [
      EMERGENCY_STATUSES.EMERGENCY_REQUESTED
    ]);
    assert.match(emergency.caretakerCall.messageSpoken, /డెమో కాల్/);
    assert.match(emergency.caretakerCall.messageSpoken, /అత్యవసర హెచ్చరిక/);
    assert.match(emergency.caretakerCall.messageSpoken, /వెంటనే వారిని సంప్రదించండి/);
    assert.match(emergency.caretakerCall.messageSpoken, /లొకేషన్ వివరాలు CareLoop అలర్ట్‌లో అందుబాటులో ఉన్నాయి/);
    assert.doesNotMatch(emergency.caretakerCall.messageSpoken, /17\.385|80\.4867/);
    assert.match(emergency.caretakerCall.messageSpoken, /అంబులెన్స్ బుక్ చేయలేదు/);
  });

  it("creates call notifications without ambulance booking fields", async () => {
    const { emergency } = await triggerEmergencyWorkflow({ patient: makePatient() });
    const notifications = getCaretakerNotifications({ patientId: emergency.patientId });

    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].emergencyId, emergency.id);
    assert.equal(notifications[0].ambulanceStatus, undefined);
    assert.equal(notifications[0].bookingReference, undefined);
  });

  it("uses the requested language for the call script", async () => {
    const { emergency } = await triggerEmergencyWorkflow({
      patient: makePatient({ preferredLanguage: "en" })
    });

    assert.equal(emergency.caretakerCall.languageUsed, "en");
    assert.equal(emergency.caretakerCall.languageLabel, "English");
    assert.match(emergency.caretakerCall.messageSpoken, /This is a demo call/);
    assert.match(emergency.caretakerCall.messageSpoken, /contact them immediately and confirm they are safe/);
    assert.match(emergency.caretakerCall.messageSpoken, /The patient's location was not shared/);
    assert.match(emergency.caretakerCall.messageSpoken, /has not booked an ambulance/);
  });

  it("speaks a human-readable address instead of GPS coordinates when one is available", async () => {
    const { emergency } = await triggerEmergencyWorkflow({
      patient: makePatient({ preferredLanguage: "en" }),
      location: {
        authorized: true,
        latitude: 16.5062,
        longitude: 80.648,
        address: "12 Oak Street, Vijayawada"
      }
    });

    assert.match(emergency.caretakerCall.messageSpoken, /The patient's location is 12 Oak Street, Vijayawada/);
    assert.doesNotMatch(emergency.caretakerCall.messageSpoken, /16\.5062|80\.648/);
  });

  it("reports invalid caretaker numbers without creating an ambulance booking", async () => {
    const { emergency } = await triggerEmergencyWorkflow({
      patient: makePatient({ caretakerPhone: "not-a-phone" })
    });

    assert.equal(emergency.caretakerCall.status, CALL_STATUSES.FAILED);
    assert.match(emergency.caretakerCall.error, /invalid/i);
    assert.equal(emergency.ambulance, undefined);
  });

  it("reports unavailable calling service without creating an ambulance booking", async () => {
    const { emergency } = await triggerEmergencyWorkflow({
      patient: makePatient(),
      simulateCallOutcome: "SERVICE_UNAVAILABLE"
    });

    assert.equal(emergency.caretakerCall.status, CALL_STATUSES.FAILED);
    assert.match(emergency.caretakerCall.error, /unavailable/i);
    assert.equal(emergency.ambulance, undefined);
  });

  it("deduplicates repeated button presses so they do not place duplicate calls", async () => {
    const patient = makePatient();
    const first = await triggerEmergencyWorkflow({ patient, idempotencyKey: "req-1" });
    const second = await triggerEmergencyWorkflow({ patient, idempotencyKey: "req-1" });
    const third = await triggerEmergencyWorkflow({ patient, idempotencyKey: "req-2" });

    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
    assert.equal(third.deduplicated, true);
    assert.equal(second.emergency.id, first.emergency.id);
    assert.equal(third.emergency.id, first.emergency.id);
    assert.equal(getCallLogsForEmergency(first.emergency.id).length, 1);
    assert.equal(first.emergency.ambulance, undefined);
  });
});
