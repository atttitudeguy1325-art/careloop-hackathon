import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serviceDir = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(serviceDir, "../data");
const storeFilePath = path.join(dataDir, "emergencies.json");

export const EMERGENCY_STATUSES = {
  EMERGENCY_REQUESTED: "EMERGENCY_REQUESTED",
  AMBULANCE_BOOKING_PENDING: "AMBULANCE_BOOKING_PENDING",
  AMBULANCE_BOOKED: "AMBULANCE_BOOKED",
  AMBULANCE_BOOKING_FAILED: "AMBULANCE_BOOKING_FAILED",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED"
};

const emergencies = new Map();
const idempotencyIndex = new Map();
const caretakerNotifications = [];
const callLogs = [];

function loadPersistedStore() {
  try {
    if (!fs.existsSync(storeFilePath)) return;
    const raw = fs.readFileSync(storeFilePath, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.emergencies)) {
      for (const item of parsed.emergencies) {
        if (item?.id) {
          emergencies.set(item.id, item);
          if (item.idempotencyKey) {
            idempotencyIndex.set(`${item.patientId}:${item.idempotencyKey}`, item.id);
          }
        }
      }
    }
    if (Array.isArray(parsed.caretakerNotifications)) {
      caretakerNotifications.push(...parsed.caretakerNotifications);
    }
    if (Array.isArray(parsed.callLogs)) {
      callLogs.push(...parsed.callLogs);
    }
  } catch (error) {
    console.warn("Could not load emergency store:", error.message);
  }
}

function persistStore() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      storeFilePath,
      JSON.stringify(
        {
          emergencies: Array.from(emergencies.values()),
          caretakerNotifications,
          callLogs
        },
        null,
        2
      ),
      "utf8"
    );
  } catch (error) {
    console.warn("Could not persist emergency store:", error.message);
  }
}

loadPersistedStore();

const ACTIVE_DEDUP_WINDOW_MS = 30_000;

export function findDuplicateEmergency(patientId, idempotencyKey) {
  if (idempotencyKey) {
    const existingId = idempotencyIndex.get(`${patientId}:${idempotencyKey}`);
    if (existingId && emergencies.has(existingId)) {
      return emergencies.get(existingId);
    }
  }

  const now = Date.now();
  for (const record of emergencies.values()) {
    if (record.patientId !== patientId) continue;
    if (
      record.status === EMERGENCY_STATUSES.COMPLETED ||
      record.status === EMERGENCY_STATUSES.CANCELLED
    ) {
      continue;
    }
    const createdAtMs = Date.parse(record.createdAt);
    if (Number.isFinite(createdAtMs) && now - createdAtMs < ACTIVE_DEDUP_WINDOW_MS) {
      return record;
    }
  }
  return null;
}

export function createEmergencyRecord(record) {
  emergencies.set(record.id, record);
  if (record.idempotencyKey) {
    idempotencyIndex.set(`${record.patientId}:${record.idempotencyKey}`, record.id);
  }
  persistStore();
  return record;
}

export function getEmergencyRecord(emergencyId) {
  return emergencies.get(emergencyId) || null;
}

export function updateEmergencyRecord(emergencyId, updater) {
  const existing = emergencies.get(emergencyId);
  if (!existing) return null;
  const updated = typeof updater === "function" ? updater(existing) : { ...existing, ...updater };
  updated.updatedAt = new Date().toISOString();
  emergencies.set(emergencyId, updated);
  persistStore();
  return updated;
}

export function addCallLog(logEntry) {
  callLogs.unshift({
    ...logEntry,
    loggedAt: new Date().toISOString()
  });
  if (callLogs.length > 200) callLogs.length = 200;
  persistStore();
}

export function addCaretakerNotification(notification) {
  const entry = {
    ...notification,
    createdAt: new Date().toISOString()
  };
  caretakerNotifications.unshift(entry);
  if (caretakerNotifications.length > 100) caretakerNotifications.length = 100;
  persistStore();
  return entry;
}

export function getCaretakerNotifications({ ownerId, patientId } = {}) {
  return caretakerNotifications.filter((item) => {
    if (ownerId && item.ownerId && item.ownerId !== ownerId) return false;
    if (patientId && item.patientId !== patientId) return false;
    return true;
  });
}

export function getCallLogsForEmergency(emergencyId) {
  return callLogs.filter((entry) => entry.emergencyId === emergencyId);
}

export function resetEmergencyStoreForTests() {
  emergencies.clear();
  idempotencyIndex.clear();
  caretakerNotifications.length = 0;
  callLogs.length = 0;
}
