import "dotenv/config";
import express from "express";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import * as webpush from "web-push";
import { createClient } from "@supabase/supabase-js";
import {
  getDueReminderOccurrences,
  getExplicitClockTimes,
  getLocalDateTime,
  isReminderTime
} from "../shared/medication-reminders.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { triggerEmergencyWorkflow } from "./services/emergencyOrchestrator.js";
import {
  getCallLogsForEmergency,
  getCaretakerNotifications,
  getEmergencyRecord,
  updateEmergencyRecord
} from "./services/emergencyStore.js";
import { buildEmergencyCallScript } from "./services/aiMessageService.js";
import { buildTwimlEmergencyResponse, CALL_STATUSES, validateCaretakerPhone } from "./services/caretakerCallService.js";

const app = express();
const port = Number(process.env.PORT || 3001);
const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabasePublishableKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || "";
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || "";
const vapidSubject = process.env.VAPID_SUBJECT || "";
const pushConfigured = Boolean(vapidPublicKey && vapidPrivateKey && vapidSubject);
const pushActionTokenLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const erPassTokenLifetimeMs = 30 * 60 * 1000;
const rootDirectory = path.dirname(fileURLToPath(import.meta.url));
const medicalImageCache = new Map();
const medicalImageCacheTtlMs = 30 * 60 * 1000;
const supabaseAdmin = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    })
  : null;

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false }));

async function authenticateRequest(req, res) {
  if (!supabaseAdmin) {
    res.status(503).json({
      error: "Authentication service is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the server."
    });
    return null;
  }

  const accessToken = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) {
    res.status(401).json({ error: "Authentication token is required." });
    return null;
  }

  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(accessToken);
  if (authError || !authData?.user) {
    if (authError?.message?.toLowerCase().includes("invalid api key")) {
      console.error("Supabase rejected SUPABASE_SERVICE_ROLE_KEY for the configured project.");
      res.status(503).json({
        error: "The server Supabase key is invalid for this project. Set SUPABASE_SERVICE_ROLE_KEY to a valid service-role key, then restart the server."
      });
      return null;
    }

    console.warn("API request rejected by Supabase authentication.", {
      code: authError?.code || null,
      status: authError?.status || null
    });
    res.status(401).json({ error: "Your session is invalid. Sign in again." });
    return null;
  }

  return authData.user;
}

function getUsernameAuthEmail(username) {
  return `${username.toLowerCase()}@login.careloop.invalid`;
}

function isValidUsername(username) {
  return typeof username === "string" && /^[a-z0-9._-]{3,30}$/.test(username);
}

function isValidPassword(password) {

  return typeof password === "string" && password.length >= 6 && password.length <= 128 && password[0] > 65 && password[0] < 90 && [/^?@#$%^&*()-+$/].test(password);
}

function logGuideRegistrationError(requestId, phase, error) {
  console.error("[auth:create-guide] stage failed", {
    requestId,
    phase,
    code: error?.code || null,
    status: error?.status || null,
    message: typeof error?.message === "string"
      ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240)
      : "Unknown Supabase error."
  });
}

async function rollbackCreatedAuthUser(userId) {
  try {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (error) {
      console.error("Could not roll back Supabase Auth user:", {
        code: error.code || null,
        message: typeof error.message === "string"
          ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240)
          : "Unknown Supabase error."
      });
      return false;
    }
    return true;
  } catch (error) {
    console.error("Could not roll back Supabase Auth user:", {
      code: error?.code || null,
      message: typeof error?.message === "string"
        ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240)
        : "Unknown Supabase error."
    });
    return false;
  }
}

async function authenticatePatientAccount(email, password) {
  if (!supabaseUrl || !supabasePublishableKey) {
    throw new Error("Supabase publishable key is not configured for patient authentication.");
  }
  const authClient = createClient(supabaseUrl, supabasePublishableKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  });
  const { data, error } = await authClient.auth.signInWithPassword({
    email,
    password
  });
  return error ? null : data;
}

if (pushConfigured) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
  console.info("[push] VAPID details initialized; key values redacted.");
}

function getPushConfigurationError() {
  if (!pushConfigured) {
    return "Set VAPID_SUBJECT, VAPID_PUBLIC_KEY, and VAPID_PRIVATE_KEY in the Express server environment.";
  }
  if (!supabaseAdmin) {
    return "Set SUPABASE_SERVICE_ROLE_KEY and SUPABASE_URL (or VITE_SUPABASE_URL) in the Express server environment.";
  }
  return "";
}

console.info("[push] Startup configuration", {
  supabaseUrlConfigured: Boolean(supabaseUrl),
  serviceRoleKeyConfigured: Boolean(serviceRoleKey),
  vapidSubjectConfigured: Boolean(vapidSubject),
  vapidPublicKeyConfigured: Boolean(vapidPublicKey),
  vapidPrivateKeyConfigured: Boolean(vapidPrivateKey)
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

function isValidTimeZone(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

async function getUserFromRequest(req) {
  const accessToken = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return { error: "Sign in to enable medication reminders.", status: 401 };
  if (!supabaseAdmin) return { error: "Push notification storage is not configured.", status: 503 };

  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (error || !data?.user) return { error: "Your session is invalid. Sign in again.", status: 401 };
  return { user: data.user };
}

app.post("/api/er-pass", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!supabaseAdmin) {
    return res.status(503).json({ error: "The ER pass service is not configured on the server." });
  }
  const auth = await getUserFromRequest(req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const patientId = req.body?.patientId;
  if (
    typeof patientId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(patientId)
  ) {
    return res.status(400).json({ error: "A valid patient profile is required." });
  }

  const { data: patient, error } = await supabaseAdmin
    .from("patients")
    .select("id, owner_id, patient_user_id")
    .eq("id", patientId)
    .maybeSingle();
  if (error) {
    console.error("[ER pass] Could not verify patient ownership", { error: error.message });
    return res.status(502).json({ error: "Could not verify access to this patient profile." });
  }
  if (!patient || (patient.owner_id !== auth.user.id && patient.patient_user_id !== auth.user.id)) {
    return res.status(403).json({ error: "You do not have permission to create an ER pass for this patient." });
  }

  const { token, expiresAt } = createErPassToken(patientId);
  return res.json({
    path: `/#/er-pass?token=${encodeURIComponent(token)}`,
    expiresAt: new Date(expiresAt).toISOString()
  });
});

app.post("/api/er-pass/resolve", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!supabaseAdmin) {
    return res.status(503).json({ error: "The ER pass service is not configured on the server." });
  }
  const claims = verifyErPassToken(req.body?.token);
  if (!claims) return res.status(401).json({ error: "This ER pass is invalid or expired." });

  const { data: patient, error } = await supabaseAdmin
    .from("patients")
    .select("data")
    .eq("id", claims.patientId)
    .maybeSingle();
  if (error) {
    console.error("[ER pass] Could not load the authorized patient summary", { error: error.message });
    return res.status(502).json({ error: "The read-only patient summary is temporarily unavailable." });
  }
  if (!patient?.data || typeof patient.data !== "object") {
    return res.status(404).json({ error: "The patient summary is unavailable." });
  }
  return res.json(getErPassPatientSummary(patient.data, new Date(claims.expiresAt).toISOString()));
});

async function removePushSubscription(pushSubscription, reason, statusCode = null) {
  if (!pushSubscription?.id) return false;
  const { error } = await supabaseAdmin
    .from("medication_push_subscriptions")
    .delete()
    .eq("id", pushSubscription.id);
  if (error) {
    console.error("[push] Could not remove invalid subscription", {
      subscriptionId: pushSubscription.id,
      reason,
      statusCode,
      error: error.message
    });
    return false;
  }
  console.warn("[push] Removed invalid subscription", {
    subscriptionId: pushSubscription.id,
    reason,
    statusCode
  });
  return true;
}

async function sendPushNotification(pushSubscription, payload, context) {
  const subscription = pushSubscription?.subscription;
  const endpointIsHttps = typeof subscription?.endpoint === "string" &&
    URL.canParse(subscription.endpoint) &&
    new URL(subscription.endpoint).protocol === "https:";
  if (
    !endpointIsHttps ||
    typeof subscription?.keys?.p256dh !== "string" ||
    typeof subscription?.keys?.auth !== "string"
  ) {
    await removePushSubscription(pushSubscription, "malformed subscription");
    return { sent: false, removed: true, statusCode: 400 };
  }

  try {
    await webpush.sendNotification(subscription, payload, { TTL: 120 });
    console.info(`[push] ${context} send accepted by push service`, {
      subscriptionId: pushSubscription.id
    });
    return { sent: true, removed: false, statusCode: null };
  } catch (error) {
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : null;
    const shouldRemove = [400, 404, 410].includes(statusCode);
    if (shouldRemove) {
      await removePushSubscription(
        pushSubscription,
        statusCode === 400 ? "push service rejected subscription" : "subscription expired",
        statusCode
      );
    }
    console.error(`[push] ${context} send failed`, {
      subscriptionId: pushSubscription.id,
      statusCode,
      errorName: error?.name || "Error",
      ...(statusCode === 401 || statusCode === 403
        ? { hint: "Check that the VAPID key pair matches the key used to create this subscription." }
        : {})
    });
    return { sent: false, removed: shouldRemove, statusCode };
  }
}

function createReminderActionToken(claims) {
  const tokenId = randomUUID();
  const encodedClaims = Buffer.from(JSON.stringify({
    ...claims,
    expiresAt: Date.now() + pushActionTokenLifetimeMs,
    tokenId
  })).toString("base64url");
  const signature = createHmac("sha256", serviceRoleKey).update(encodedClaims).digest("base64url");
  return { token: `${encodedClaims}.${signature}`, tokenId };
}

function verifyReminderActionToken(token) {
  if (typeof token !== "string") return null;
  const [encodedClaims, signature, extra] = token.split(".");
  if (!encodedClaims || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", serviceRoleKey).update(encodedClaims).digest();
  const provided = Buffer.from(signature, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  try {
    const claims = JSON.parse(Buffer.from(encodedClaims, "base64url").toString());
    if (!claims || typeof claims !== "object" || claims.expiresAt <= Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

function createErPassToken(patientId) {
  const expiresAt = Date.now() + erPassTokenLifetimeMs;
  const claims = Buffer.from(JSON.stringify({
    patientId,
    expiresAt
  })).toString("base64url");
  const signature = createHmac("sha256", serviceRoleKey).update(`er-pass:${claims}`).digest("base64url");
  return {
    token: `${claims}.${signature}`,
    expiresAt
  };
}

function verifyErPassToken(token) {
  if (typeof token !== "string" || token.length > 2048) return null;
  const [claims, signature, extra] = token.split(".");
  if (!claims || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", serviceRoleKey).update(`er-pass:${claims}`).digest();
  const provided = Buffer.from(signature, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(claims, "base64url").toString());
    if (
      typeof parsed?.patientId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.patientId) ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.expiresAt <= Date.now()
    ) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getErPassPatientSummary(data, expiresAt) {
  const allergies = Array.isArray(data?.allergies)
    ? data.allergies.filter((item) => typeof item === "string" && item.trim())
    : typeof data?.allergies === "string"
      ? data.allergies.split(",").map((item) => item.trim()).filter(Boolean)
      : [];
  const allergyStatus = allergies.length
    ? allergies.join(", ")
    : data?.allergyStatus === "none_known" || data?.noKnownAllergies === true
      ? "No known allergies confirmed"
      : "Allergy information not provided";
  const medications = Array.isArray(data?.medications)
    ? data.medications
      .filter((medication) => medication && typeof medication.name === "string" && medication.name.trim())
      .slice(0, 40)
      .map((medication) => ({
        name: medication.name.trim().slice(0, 160),
        dose: String(medication.dosage || medication.dose || medication.strength || "").trim().slice(0, 100)
      }))
    : [];
  const guideName = String(data?.guideName || data?.guideContact?.name || "").trim().slice(0, 100);
  const guidePhone = String(data?.guidePhone || data?.guideContact?.phone || "").trim().slice(0, 30);

  return {
    patient: String(data?.shortName || data?.fullName || data?.name || "Patient").trim().slice(0, 120),
    blood: String(data?.bloodGroup || "Not recorded").trim().slice(0, 30),
    allergies: allergyStatus,
    vitals: String(data?.conditions || data?.vitals || "Not recorded").trim().slice(0, 200),
    medications,
    guide: [guideName, guidePhone].filter(Boolean).join(" "),
    expiresAt,
    readOnly: true
  };
}

function isValidLocalDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function makeReminderDelivery(subscriptionId, patientId, medicationId, localDate, time, timeZone) {
  return {
    subscription_id: subscriptionId,
    patient_id: patientId,
    medication_id: medicationId,
    local_date: localDate,
    reminder_time: `${time}:00`,
    timezone: timeZone
  };
}

function getMedicationNotificationPayload({
  medication,
  delivery,
  actionToken,
  snoozed = false
}) {
  const dose = String(medication.dosage || medication.dose || medication.strength || "").trim();
  const instructions = String(medication.englishNote || medication.prescriptionDirections || "").trim();
  const detail = [
    `Due ${delivery.reminder_time.slice(0, 5)}`,
    dose ? `Dose: ${dose}` : "",
    instructions
  ].filter(Boolean).join(" · ").slice(0, 220);
  const occurrenceKey = [
    delivery.patient_id,
    delivery.medication_id,
    delivery.local_date,
    delivery.reminder_time.slice(0, 5),
    delivery.timezone
  ].join("|");
  const snoozeKey = snoozed ? `|snooze|${delivery.snoozed_until || ""}` : "";
  const tokenData = actionToken ? verifyReminderActionToken(actionToken) : null;
  return JSON.stringify({
    title: snoozed ? `Snoozed reminder: ${medication.name}` : `Medication reminder: ${medication.name}`,
    body: detail || "A scheduled medicine reminder is due.",
    tag: `careloop-${createHmac("sha256", serviceRoleKey).update(occurrenceKey + snoozeKey).digest("hex").slice(0, 40)}`,
    url: `/?medicationId=${encodeURIComponent(medication.id)}`,
    patientId: delivery.patient_id,
    medicationId: medication.id,
    medicationName: medication.name,
    dosage: dose,
    instructions,
    scheduledTime: delivery.reminder_time.slice(0, 5),
    localDate: delivery.local_date,
    timezone: delivery.timezone,
    snoozed,
    ...(snoozed ? { snoozedUntil: delivery.snoozed_until } : {}),
    actions: [
      { action: "taken", title: "Taken" },
      { action: "snooze", title: "Snooze 5m" }
    ],
    actionToken,
    occurrenceKey: `${occurrenceKey}${snoozeKey}`,
    ...(tokenData?.tokenId ? { actionTokenId: tokenData.tokenId } : {})
  });
}

async function saveReminderAction({
  userId,
  patient,
  medicationId,
  localDate,
  reminderTime,
  timeZone,
  action,
  snoozeMinutes = 5
}) {
  const medication = patient.data?.medications?.find((item) => item.id === medicationId);
  if (
    !medication ||
    medication.reminderTimesConfirmed === false ||
    !Array.isArray(medication.reminderTimes) ||
    !medication.reminderTimes.includes(reminderTime)
  ) {
    return { error: "This reminder is not part of the patient's saved medication schedule.", status: 400 };
  }

  const { data: subscriptions, error: subscriptionError } = await supabaseAdmin
    .from("medication_push_subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("timezone", timeZone);
  if (subscriptionError) {
    console.error("[push] Could not load devices for reminder action", {
      error: subscriptionError.message
    });
    return { error: "Could not save this reminder action.", status: 502 };
  }

  const now = new Date();
  const snoozedUntil = action === "snooze"
    ? new Date(now.getTime() + snoozeMinutes * 60_000).toISOString()
    : null;
  const rows = (subscriptions || []).map(({ id: subscriptionId }) => ({
    ...makeReminderDelivery(subscriptionId, patient.id, medicationId, localDate, reminderTime, timeZone),
    delivery_status: action === "taken" ? "taken" : action === "dismiss" ? "dismissed" : "snoozed",
    snoozed_until: snoozedUntil,
    acknowledged_at: action === "snooze" ? null : now.toISOString(),
    action_token_id: null,
    lease_token: null,
    lease_until: null
  }));
  if (rows.length) {
    const { error: actionError } = await supabaseAdmin
      .from("medication_reminder_deliveries")
      .upsert(rows, {
        onConflict: "subscription_id,patient_id,medication_id,local_date,reminder_time,timezone"
      });
    if (actionError) {
      console.error("[push] Could not persist reminder action", {
        action,
        error: actionError.message
      });
      return { error: "Could not save this reminder action.", status: 502 };
    }
  }

  return { snoozedUntil, deviceCount: rows.length };
}

async function updatePatientMedicationTaken(patient, claims) {
  const data = structuredClone(patient.data);
  const medication = data.medications?.find((item) => item.id === claims.medicationId);
  if (!medication) return { error: "The scheduled medicine no longer exists.", status: 404 };

  const occurrenceKey = [
    claims.medicationId,
    claims.localDate,
    claims.reminderTime,
    claims.timezone
  ].join("|");
  const takenKeys = Array.isArray(medication.takenReminderKeys)
    ? medication.takenReminderKeys.filter((key) => typeof key === "string")
    : [];
  if (!takenKeys.includes(occurrenceKey)) {
    if (Number(medication.remainingTablets) > 0) medication.remainingTablets -= 1;
    medication.takenReminderKeys = [...takenKeys.slice(-59), occurrenceKey];
  }

  const { error } = await supabaseAdmin
    .from("patients")
    .update({ data })
    .eq("id", patient.id)
    .eq("patient_user_id", patient.patient_user_id);
  if (error) {
    console.error("[push] Could not save medication as taken", {
      medicationId: claims.medicationId,
      error: error.message
    });
    return { error: "Reminder was acknowledged, but the medication record could not be updated.", status: 502 };
  }
  return { data };
}

async function claimReminderDelivery(delivery, now, actionTokenId, expectedStatus) {
  const leaseToken = randomUUID();
  let query = supabaseAdmin
    .from("medication_reminder_deliveries")
    .update({
      delivery_status: "sending",
      snoozed_until: null,
      action_token_id: actionTokenId,
      lease_token: leaseToken,
      lease_until: new Date(now.getTime() + 60_000).toISOString()
    })
    .match(delivery)
    .eq("delivery_status", expectedStatus);
  if (expectedStatus === "snoozed") {
    query = query.lte("snoozed_until", now.toISOString());
  } else if (expectedStatus === "sending") {
    query = query.lte("lease_until", now.toISOString());
  }
  const { data, error } = await query.select("lease_token").maybeSingle();
  if (error) {
    console.error("[push] Could not claim reminder delivery", {
      subscriptionId: delivery.subscription_id,
      error: error.message
    });
    return null;
  }
  return data?.lease_token || null;
}

async function sendReminderDelivery({
  patient,
  medication,
  pushSubscription,
  delivery,
  now,
  snoozed = false,
  snoozedUntil = null,
  expectedStatus = "pending",
  stats
}) {
  const reminderTime = delivery.reminder_time.slice(0, 5);
  const claims = {
    userId: patient.patient_user_id,
    patientId: patient.id,
    subscriptionId: pushSubscription.id,
    medicationId: medication.id,
    localDate: delivery.local_date,
    reminderTime,
    timezone: delivery.timezone
  };
  const { token, tokenId } = createReminderActionToken(claims);
  const leaseToken = await claimReminderDelivery(delivery, now, tokenId, expectedStatus);
  if (!leaseToken) return false;

  const payload = getMedicationNotificationPayload({
    medication,
    delivery: snoozed ? { ...delivery, snoozed_until: snoozedUntil } : delivery,
    actionToken: token,
    snoozed
  });
  const sendResult = await sendPushNotification(pushSubscription, payload, snoozed ? "snoozed" : "scheduled");
  if (sendResult.sent) {
    const { error } = await supabaseAdmin
      .from("medication_reminder_deliveries")
      .update({
        delivery_status: "sent",
        sent_at: new Date().toISOString(),
        lease_token: null,
        lease_until: null
      })
      .match(delivery)
      .eq("lease_token", leaseToken);
    if (error) {
      console.error("[push] Could not mark notification as sent", {
        subscriptionId: delivery.subscription_id,
        error: error.message
      });
    }
    stats.sent += 1;
    return true;
  }

  stats.failed += 1;
  if (!sendResult.removed) {
    const retryState = snoozed ? "snoozed" : "pending";
    const { error } = await supabaseAdmin
      .from("medication_reminder_deliveries")
      .update({
        delivery_status: retryState,
        snoozed_until: snoozed ? new Date(now.getTime() + 60_000).toISOString() : null,
        action_token_id: null,
        lease_token: null,
        lease_until: null
      })
      .match(delivery)
      .eq("lease_token", leaseToken);
    if (error) {
      console.error("[push] Could not release failed delivery for retry", {
        subscriptionId: delivery.subscription_id,
        error: error.message
      });
    }
  }
  return false;
}

async function processDueSnoozedReminders(now, stats) {
  while (true) {
    const { data: deliveries, error } = await supabaseAdmin
      .from("medication_reminder_deliveries")
      .select("subscription_id, patient_id, medication_id, local_date, reminder_time, timezone, snoozed_until")
      .eq("delivery_status", "snoozed")
      .lte("snoozed_until", now.toISOString())
      .limit(100);
    if (error) throw error;
    if (!deliveries?.length) return;

    let claimedCount = 0;
    for (const row of deliveries) {
      const delivery = makeReminderDelivery(
        row.subscription_id,
        row.patient_id,
        row.medication_id,
        row.local_date,
        row.reminder_time.slice(0, 5),
        row.timezone
      );
      const { data: patient, error: patientError } = await supabaseAdmin
        .from("patients")
        .select("id, patient_user_id, data")
        .eq("id", row.patient_id)
        .maybeSingle();
      const { data: pushSubscription, error: pushSubscriptionError } = await supabaseAdmin
        .from("medication_push_subscriptions")
        .select("id, user_id, endpoint, subscription, timezone")
        .eq("id", row.subscription_id)
        .maybeSingle();
      if (patientError || pushSubscriptionError) {
        console.error("[push] Could not load snoozed reminder destination", {
          subscriptionId: row.subscription_id,
          patientError: patientError?.message,
          subscriptionError: pushSubscriptionError?.message
        });
        continue;
      }
      const medication = patient?.data?.medications?.find((item) => item.id === row.medication_id);
      const takenOccurrenceKey = [
        row.medication_id,
        row.local_date,
        row.reminder_time.slice(0, 5),
        row.timezone
      ].join("|");
      const takenReminderKeys = Array.isArray(medication?.takenReminderKeys) ? medication.takenReminderKeys : [];
      if (
        !patient ||
        !pushSubscription ||
        patient.patient_user_id !== pushSubscription.user_id ||
        pushSubscription.timezone !== row.timezone ||
        medication?.reminderTimesConfirmed === false ||
        !medication?.reminderTimes?.includes(row.reminder_time.slice(0, 5)) ||
        takenReminderKeys.includes(takenOccurrenceKey)
      ) {
        const { error: deleteError } = await supabaseAdmin
          .from("medication_reminder_deliveries")
          .delete()
          .match(delivery);
        if (deleteError) {
          console.error("[push] Could not discard stale snoozed reminder", {
            subscriptionId: row.subscription_id,
            error: deleteError.message
          });
        }
        continue;
      }

      stats.snoozedDue += 1;
      const sent = await sendReminderDelivery({
        patient,
        medication,
        pushSubscription,
        delivery,
        now,
        snoozed: true,
        snoozedUntil: row.snoozed_until,
        expectedStatus: "snoozed",
        stats
      });
      if (sent) claimedCount += 1;
    }

    if (claimedCount === 0) return;
  }
}

app.get("/api/push/vapid-public-key", (_req, res) => {
  const configurationError = getPushConfigurationError();
  if (configurationError) {
    return res.status(503).json({ error: configurationError });
  }
  return res.json({ publicKey: vapidPublicKey });
});

app.post("/api/push/subscriptions", async (req, res) => {
  const configurationError = getPushConfigurationError();
  if (configurationError) {
    return res.status(503).json({ error: configurationError });
  }

  const auth = await getUserFromRequest(req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const { data: patient, error: patientError } = await supabaseAdmin
    .from("patients")
    .select("id")
    .eq("patient_user_id", auth.user.id)
    .maybeSingle();
  if (patientError) {
    console.error("Could not verify patient reminder subscription:", patientError.message);
    return res.status(502).json({ error: "Could not verify this patient account." });
  }
  if (!patient) return res.status(403).json({ error: "Only a linked patient account can enable medication reminders." });

  const subscription = req.body?.subscription;
  const timeZone = req.body?.timezone;
  const previousEndpoint = req.body?.previousEndpoint;
  if (
    !subscription ||
    typeof subscription.endpoint !== "string" ||
    !subscription.endpoint.startsWith("https://") ||
    typeof subscription.keys?.p256dh !== "string" ||
    typeof subscription.keys?.auth !== "string" ||
    !isValidTimeZone(timeZone) ||
    (previousEndpoint !== undefined &&
      (typeof previousEndpoint !== "string" || !previousEndpoint.startsWith("https://")))
  ) {
    return res.status(400).json({ error: "The browser push subscription or device timezone is invalid." });
  }

  const { error: saveError } = await supabaseAdmin
    .from("medication_push_subscriptions")
    .upsert({
      endpoint: subscription.endpoint,
      user_id: auth.user.id,
      timezone: timeZone,
      updated_at: new Date().toISOString(),
      subscription
    }, { onConflict: "endpoint" });
  if (saveError) {
    console.error("Could not save patient push subscription:", saveError.message);
    return res.status(502).json({ error: "Could not enable medication reminders on this device." });
  }
  if (previousEndpoint && previousEndpoint !== subscription.endpoint) {
    const { error: removeError } = await supabaseAdmin
      .from("medication_push_subscriptions")
      .delete()
      .eq("user_id", auth.user.id)
      .eq("endpoint", previousEndpoint);
    if (removeError) {
      console.error("[push] Could not remove this device's old subscription", {
        error: removeError.message
      });
    }
  }
  console.info("[push] Patient device subscription saved", { timezone: timeZone });
  return res.status(201).json({ enabled: true });
});

app.post("/api/push/test", async (req, res) => {
  const configurationError = getPushConfigurationError();
  if (configurationError) {
    return res.status(503).json({ error: configurationError });
  }

  const auth = await getUserFromRequest(req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const { data: patient, error: patientError } = await supabaseAdmin
    .from("patients")
    .select("id")
    .eq("patient_user_id", auth.user.id)
    .maybeSingle();
  if (patientError) {
    console.error("[push] Could not verify test notification patient:", patientError.message);
    return res.status(502).json({ error: "Could not verify this patient account." });
  }
  if (!patient) return res.status(403).json({ error: "Only a linked patient account can test medication reminders." });

  const { data: subscriptions, error: subscriptionError } = await supabaseAdmin
    .from("medication_push_subscriptions")
    .select("id, subscription")
    .eq("user_id", auth.user.id);
  if (subscriptionError) {
    console.error("[push] Could not load subscriptions for test notification:", subscriptionError.message);
    return res.status(502).json({ error: "Could not load this patient's notification devices." });
  }
  if (!subscriptions?.length) {
    return res.status(404).json({ error: "No notification device is registered. Enable medication alarms on this device first." });
  }

  console.info("[push] Immediate test requested", { subscriptionCount: subscriptions.length });
  const payload = JSON.stringify({
    title: "CareLoop test notification",
    body: "Push notifications are reaching this device.",
    tag: `careloop-test-${randomUUID()}`,
    url: "/"
  });
  const results = await Promise.all(
    subscriptions.map((subscription) => sendPushNotification(subscription, payload, "test"))
  );
  const sent = results.filter((result) => result.sent).length;
  const removed = results.filter((result) => result.removed).length;
  const failed = results.length - sent - removed;
  console.info("[push] Immediate test completed", {
    subscriptionCount: results.length,
    sent,
    failed,
    removed
  });
  if (!sent) {
    return res.status(502).json({
      error: "The push service did not accept a notification. Check the server logs for the failure status.",
      sent,
      failed,
      removed,
      statusCodes: results.map((result) => result.statusCode).filter(Boolean)
    });
  }
  return res.json({ sent, failed, removed });
});

app.post("/api/reminders/action", async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: "Supabase server credentials are not configured." });
  }
  const auth = await getUserFromRequest(req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });

  const { data: patient, error: patientError } = await supabaseAdmin
    .from("patients")
    .select("id, patient_user_id, data")
    .eq("patient_user_id", auth.user.id)
    .maybeSingle();
  if (patientError) {
    console.error("[push] Could not load patient for reminder action", { error: patientError.message });
    return res.status(502).json({ error: "Could not verify this patient account." });
  }
  if (!patient) return res.status(403).json({ error: "Only a linked patient can update this reminder." });

  const { medicationId, localDate, reminderTime, timezone, action } = req.body || {};
  const snoozeMinutes = req.body?.snoozeMinutes ?? 5;
  if (
    typeof medicationId !== "string" ||
    !isValidLocalDate(localDate) ||
    !isReminderTime(reminderTime) ||
    !isValidTimeZone(timezone) ||
    !["taken", "snooze", "dismiss"].includes(action) ||
    (action === "snooze" && ![5, 10, 15].includes(snoozeMinutes))
  ) {
    return res.status(400).json({ error: "The reminder action details are invalid." });
  }
  const currentLocalTime = getLocalDateTime(new Date(), timezone);
  if (
    localDate > currentLocalTime.date ||
    (localDate === currentLocalTime.date && reminderTime > currentLocalTime.time)
  ) {
    return res.status(400).json({ error: "A future medication dose cannot be confirmed as taken." });
  }

  const result = await saveReminderAction({
    userId: auth.user.id,
    patient,
    medicationId,
    localDate,
    reminderTime,
    timeZone: timezone,
    action,
    snoozeMinutes
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  let patientData;
  if (action === "taken") {
    const takenResult = await updatePatientMedicationTaken(patient, {
      medicationId,
      localDate,
      reminderTime,
      timezone
    });
    if (takenResult.error) return res.status(takenResult.status).json({ error: takenResult.error });
    patientData = takenResult.data;
  }
  return res.json({ action, ...result, ...(patientData ? { patientData } : {}) });
});

app.post("/api/push/action", async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: "Supabase server credentials are not configured." });
  }
  const action = req.body?.action;
  const snoozeMinutes = req.body?.snoozeMinutes ?? 5;
  const claims = verifyReminderActionToken(req.body?.token);
  if (
    !claims ||
    !["taken", "snooze", "dismiss"].includes(action) ||
    (action === "snooze" && ![5, 10, 15].includes(snoozeMinutes))
  ) {
    return res.status(401).json({ error: "This reminder action is invalid or expired." });
  }
  if (
    typeof claims.userId !== "string" ||
    typeof claims.patientId !== "string" ||
    typeof claims.subscriptionId !== "string" ||
    typeof claims.medicationId !== "string" ||
    !isValidLocalDate(claims.localDate) ||
    !isReminderTime(claims.reminderTime) ||
    !isValidTimeZone(claims.timezone) ||
    typeof claims.tokenId !== "string"
  ) {
    return res.status(401).json({ error: "This reminder action is invalid or expired." });
  }

  const { data: subscription, error: subscriptionError } = await supabaseAdmin
    .from("medication_push_subscriptions")
    .select("id, user_id")
    .eq("id", claims.subscriptionId)
    .maybeSingle();
  if (subscriptionError) {
    console.error("[push] Could not verify notification action subscription", {
      error: subscriptionError.message
    });
    return res.status(502).json({ error: "Could not verify this notification device." });
  }
  if (!subscription || subscription.user_id !== claims.userId) {
    return res.status(403).json({ error: "This notification is no longer linked to the patient account." });
  }

  const { data: patient, error: patientError } = await supabaseAdmin
    .from("patients")
    .select("id, patient_user_id, data")
    .eq("id", claims.patientId)
    .maybeSingle();
  if (patientError) {
    console.error("[push] Could not load patient for notification action", { error: patientError.message });
    return res.status(502).json({ error: "Could not verify this patient account." });
  }
  if (!patient || patient.patient_user_id !== claims.userId) {
    return res.status(403).json({ error: "This notification is not authorized for this patient." });
  }

  const delivery = makeReminderDelivery(
    claims.subscriptionId,
    claims.patientId,
    claims.medicationId,
    claims.localDate,
    claims.reminderTime,
    claims.timezone
  );
  const { data: currentDelivery, error: deliveryError } = await supabaseAdmin
    .from("medication_reminder_deliveries")
    .select("delivery_status, action_token_id")
    .match(delivery)
    .maybeSingle();
  if (deliveryError) {
    console.error("[push] Could not verify notification action state", { error: deliveryError.message });
    return res.status(502).json({ error: "Could not verify this reminder." });
  }
  if (
    !currentDelivery ||
    currentDelivery.action_token_id !== claims.tokenId ||
    currentDelivery.delivery_status === "taken"
  ) {
    return res.status(409).json({ error: "This reminder was already handled or has expired." });
  }

  const result = await saveReminderAction({
    userId: claims.userId,
    patient,
    medicationId: claims.medicationId,
    localDate: claims.localDate,
    reminderTime: claims.reminderTime,
    timeZone: claims.timezone,
    action,
    snoozeMinutes
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  let patientData;
  if (action === "taken") {
    const takenResult = await updatePatientMedicationTaken(patient, claims);
    if (takenResult.error) return res.status(takenResult.status).json({ error: takenResult.error });
    patientData = takenResult.data;
  }
  return res.json({ action, ...result, ...(patientData ? { patientData } : {}) });
});

let reminderSweepRunning = false;
let lastReminderSweepSummaryAt = 0;

async function runMedicationReminderSweep() {
  if (!pushConfigured || !supabaseAdmin) {
    return { error: getPushConfigurationError() };
  }
  if (reminderSweepRunning) return { skipped: "A reminder sweep is already running." };
  reminderSweepRunning = true;

  const stats = {
    patientsScanned: 0,
    medicationsWithReminders: 0,
    subscriptionsFound: 0,
    dueOccurrences: 0,
    duplicateOccurrences: 0,
    snoozedDue: 0,
    sent: 0,
    failed: 0
  };
  let stage = "query linked patients";
  let sweepError = "";
  try {
    const now = new Date();
    let start = 0;
    const pageSize = 500;
    while (true) {
      stage = "query linked patients";
      const { data: patients, error: patientsError } = await supabaseAdmin
        .from("patients")
        .select("id, patient_user_id, data")
        .not("patient_user_id", "is", null)
        .range(start, start + pageSize - 1);
      if (patientsError) throw patientsError;
      if (!Array.isArray(patients) || patients.length === 0) break;
      stats.patientsScanned += patients.length;

      const subscriptionsByUser = new Map();
      for (const patient of patients) {
        const medications = patient.data?.medications;
        if (!patient.patient_user_id || !Array.isArray(medications)) continue;

        for (const medication of medications) {
          if (
            typeof medication?.id !== "string" ||
            medication.reminderTimesConfirmed === false ||
            !Array.isArray(medication.reminderTimes)
          ) continue;
          const times = [...new Set(medication.reminderTimes.filter(isReminderTime))];
          if (!times.length) continue;
          stats.medicationsWithReminders += 1;

          if (!subscriptionsByUser.has(patient.patient_user_id)) {
            stage = "query patient subscriptions";
            const { data: subscriptions, error: subscriptionError } = await supabaseAdmin
              .from("medication_push_subscriptions")
              .select("id, user_id, endpoint, subscription, timezone")
              .eq("user_id", patient.patient_user_id);
            if (subscriptionError) throw subscriptionError;
            subscriptionsByUser.set(patient.patient_user_id, subscriptions || []);
            stats.subscriptionsFound += (subscriptions || []).length;
          }
          const subscriptions = subscriptionsByUser.get(patient.patient_user_id);
          if (!subscriptions.length) continue;

          for (const pushSubscription of subscriptions) {
            let dueOccurrences;
            try {
              dueOccurrences = getDueReminderOccurrences(now, pushSubscription.timezone, times);
            } catch (error) {
              console.error("[push] Skipping reminder due to invalid device timezone", {
                subscriptionId: pushSubscription.id,
                errorName: error?.name || "Error"
              });
              continue;
            }

            for (const { date: localDate, time } of dueOccurrences) {
              const takenOccurrenceKey = [medication.id, localDate, time, pushSubscription.timezone].join("|");
              const takenReminderKeys = Array.isArray(medication.takenReminderKeys) ? medication.takenReminderKeys : [];
              if (takenReminderKeys.includes(takenOccurrenceKey)) {
                stats.duplicateOccurrences += 1;
                continue;
              }
              stats.dueOccurrences += 1;
              const delivery = makeReminderDelivery(
                pushSubscription.id,
                patient.id,
                medication.id,
                localDate,
                time,
                pushSubscription.timezone
              );
              stage = "claim due reminder";
              const { error: insertError } = await supabaseAdmin
                .from("medication_reminder_deliveries")
                .insert({ ...delivery, delivery_status: "pending" });
              let expectedStatus = "pending";
              if (insertError?.code === "23505") {
                const { data: existing, error: existingError } = await supabaseAdmin
                  .from("medication_reminder_deliveries")
                  .select("delivery_status, lease_until")
                  .match(delivery)
                  .maybeSingle();
                if (existingError) throw existingError;
                if (!existing) {
                  stats.duplicateOccurrences += 1;
                  continue;
                }
                if (
                  existing.delivery_status === "snoozed" ||
                  existing.delivery_status === "sent" ||
                  existing.delivery_status === "taken" ||
                  existing.delivery_status === "dismissed"
                ) {
                  stats.duplicateOccurrences += 1;
                  continue;
                }
                if (existing.delivery_status === "sending") {
                  if (existing.lease_until && new Date(existing.lease_until) > now) {
                    stats.duplicateOccurrences += 1;
                    continue;
                  }
                  expectedStatus = "sending";
                } else if (existing.delivery_status !== "pending") {
                  stats.duplicateOccurrences += 1;
                  continue;
                }
              } else if (insertError) {
                throw insertError;
              }

              stage = "send scheduled push";
              await sendReminderDelivery({
                patient,
                medication,
                pushSubscription,
                delivery,
                now,
                expectedStatus,
                stats
              });
            }
          }
        }
      }

      if (patients.length < pageSize) break;
      start += pageSize;
    }
    stage = "process due snoozes";
    await processDueSnoozedReminders(now, stats);
  } catch (error) {
    sweepError = error?.message || String(error);
    console.error("[push] Reminder scheduler failed", {
      stage,
      errorName: error?.name || "Error",
      error: sweepError
    });
  } finally {
    if (stats.dueOccurrences || Date.now() - lastReminderSweepSummaryAt >= 60_000) {
      console.info("[push] Reminder sweep summary", stats);
      lastReminderSweepSummaryAt = Date.now();
    }
    reminderSweepRunning = false;
  }
  return { stats, error: sweepError };
}

app.get("/api/cron/medication-reminders", async (req, res) => {
  const expectedSecret = process.env.CRON_SECRET;
  if (!expectedSecret) {
    return res.status(503).json({ error: "Set CRON_SECRET before enabling scheduled reminders." });
  }
  const providedSecret = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  const expectedBytes = Buffer.from(expectedSecret);
  const providedBytes = Buffer.from(providedSecret);
  if (
    providedBytes.length !== expectedBytes.length ||
    !timingSafeEqual(providedBytes, expectedBytes)
  ) {
    return res.status(401).json({ error: "Unauthorized scheduled reminder request." });
  }

  const result = await runMedicationReminderSweep();
  if (result?.error) {
    return res.status(502).json({ error: "The medication reminder sweep failed." });
  }
  return res.json({
    status: result?.skipped ? "skipped" : "completed",
    ...(result?.skipped ? { message: result.skipped } : {}),
    ...(result?.stats ? { stats: result.stats } : {})
  });
});

const sendTestCallTwiml = (_req, res) => {
  res.type("text/xml").send(
    '<?xml version="1.0" encoding="UTF-8"?><Response><Say>This is a test call from CareLoop. Your Twilio phone integration is working.</Say></Response>'
  );
};
app.get("/api/test-call/twiml", sendTestCallTwiml);
app.post("/api/test-call/twiml", sendTestCallTwiml);
async function generateGeminiJson(prompt, responseSchema) {
  if (!apiKey) {
    const error = new Error("Gemini is not configured.");
    error.statusCode = 503;
    throw error;
  }

  const providerResponse = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema
        }
      })
    }
  );

  const providerData = await providerResponse.json();
  if (!providerResponse.ok) {
    console.error("Gemini request failed:", providerData.error?.message || providerResponse.statusText);
    const error = new Error("The Gemini AI provider could not process this request.");
    error.statusCode = 502;
    throw error;
  }

  const text = providerData?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== "string") {
    const error = new Error("The Gemini AI provider returned an invalid result.");
    error.statusCode = 502;
    throw error;
  }

  try {
    return JSON.parse(text);
  } catch {
    const error = new Error("The Gemini AI provider returned invalid JSON.");
    error.statusCode = 502;
    throw error;
  }
}

function plainText(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function isReusableMedicalImageLicense(image) {
  const licensePaths = {
    cc0: "/publicdomain/zero/",
    pdm: "/publicdomain/mark/",
    by: "/licenses/by/",
    "by-sa": "/licenses/by-sa/"
  };
  const license = String(image?.license || "").toLowerCase();
  const expectedPath = licensePaths[license];
  if (!expectedPath) return false;

  try {
    const licenseUrl = new URL(image.license_url);
    const version = typeof image.license_version === "string" ? image.license_version.trim() : "";
    return licenseUrl.protocol === "https:" &&
      licenseUrl.hostname === "creativecommons.org" &&
      licenseUrl.pathname.startsWith(expectedPath) &&
      (!version || licenseUrl.pathname.includes(`/${version}/`));
  } catch {
    return false;
  }
}

function normalizeSearchText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function scoreMedicineImage(image, identityTerms, brandTerms) {
  const tags = Array.isArray(image.tags)
    ? image.tags.map((tag) => typeof tag?.name === "string" ? tag.name : "").filter(Boolean)
    : [];
  const text = `${image.title || ""} ${tags.join(" ")}`.toLowerCase();
  const normalizedText = ` ${normalizeSearchText(text)} `;
  const matchedTerms = identityTerms.filter((term) => normalizedText.includes(` ${term} `));
  if (!matchedTerms.length) return -1;

  const productTerms = /\b(pill|pills|capsule|capsules|tablet|tablets|medicine|medication|drug|pharmaceutical|blister|packaging|package|strip)\b/i;
  const diagramTerms = /\b(anatomy|anatomical|diagram|chart|illustration|cross section|molecular structure)\b/i;
  const hasProductTerms = productTerms.test(text);
  const normalizedTitle = ` ${normalizeSearchText(image.title)} `;
  const brandInTitle = brandTerms.some((term) => normalizedTitle.includes(` ${term} `));
  if (!brandInTitle && matchedTerms.length < 2) return -1;
  if (!hasProductTerms && (!brandInTitle || diagramTerms.test(text))) return -1;

  let score = matchedTerms.length * 5;
  if (brandInTitle) score += 10;
  if (hasProductTerms) score += 5;
  return score;
}

app.post("/api/medical-images/search", async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const genericSalt = typeof req.body?.genericSalt === "string" ? req.body.genericSalt.trim() : "";
  if (!name || name.length > 160 || genericSalt.length > 160) {
    return res.status(400).json({ error: "Provide a medicine name and an optional active ingredient." });
  }

  const topic = [name, genericSalt].filter(Boolean).join(" ");
  const cacheKey = normalizeSearchText(topic);
  const cached = medicalImageCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.result);
  }
  if (cached) medicalImageCache.delete(cacheKey);

  try {
    const searchPlan = await generateGeminiJson(
      `Find a real photo of the exact medicine product, tablet, or blister strip for this entry. Brand/name: "${name}". Active ingredient (if known): "${genericSalt}". Return searchQuery for the exact brand name plus medicine package/tablet, fallbackQuery for the exact active ingredient plus tablet/package, and keywords containing only the exact brand and active ingredient terms. Do not search for the condition, anatomy, diagrams, or a different medicine. If the exact product cannot be identified, do not broaden to unrelated products.`,
      {
        type: "OBJECT",
        properties: {
          searchQuery: { type: "STRING" },
          fallbackQuery: { type: "STRING" },
          keywords: { type: "ARRAY", items: { type: "STRING" } }
        },
        required: ["searchQuery", "fallbackQuery", "keywords"]
      }
    );

    const searchQuery = typeof searchPlan.searchQuery === "string"
      ? searchPlan.searchQuery.trim().slice(0, 160)
      : "";
    const fallbackQuery = typeof searchPlan.fallbackQuery === "string"
      ? searchPlan.fallbackQuery.trim().slice(0, 160)
      : "";
    const genericSearchTerms = new Set([
      "medical", "medicine", "medication", "drug", "drugs", "pharmacology",
      "illustration", "educational", "health", "condition", "treatment",
      "diagram", "anatomy", "anatomical", "chart", "image", "tablet",
      "tablets", "pill", "pills", "package", "packaging", "strip", "photo"
    ]);
    const keywords = Array.isArray(searchPlan.keywords)
      ? searchPlan.keywords
        .filter((keyword) => typeof keyword === "string")
        .map((keyword) => keyword.toLowerCase().replace(/[^a-z0-9 ]/g, " ").trim())
        .filter((keyword) => keyword.length >= 3 && !genericSearchTerms.has(keyword))
      : [];
    const identityTerms = [...new Set(
      [name, genericSalt]
        .flatMap((value) => normalizeSearchText(value).split(" "))
        .filter((term) => term.length >= 4 && !genericSearchTerms.has(term) && !/^\d+$/.test(term))
    )];
    const brandTerms = [...new Set(
      normalizeSearchText(name)
        .split(" ")
        .filter((term) => term.length >= 4 && !genericSearchTerms.has(term) && !/^\d+$/.test(term))
    )];
    if (!searchQuery || !identityTerms.length) {
      return res.status(502).json({ error: "AI could not create an exact medicine product search." });
    }

    const searchQueries = [...new Set([
      searchQuery,
      `${name} tablet packaging`,
      fallbackQuery,
      ...keywords.slice(0, 3)
    ].filter(Boolean))];
    const imageResults = new Map();
    for (const query of searchQueries) {
      const params = new URLSearchParams({
        q: query,
        license: "cc0,pdm,by,by-sa",
        page_size: "20"
      });
      const openverseResponse = await fetch(`https://api.openverse.org/v1/images/?${params}`, {
        headers: {
          Accept: "application/json",
          "User-Agent": "CareLoop/1.0 (educational medicine image search)"
        },
        signal: AbortSignal.timeout(20000)
      });
      if (!openverseResponse.ok) {
        throw new Error(`Openverse returned HTTP ${openverseResponse.status}.`);
      }
      const openverseData = await openverseResponse.json();
      const images = Array.isArray(openverseData?.results) ? openverseData.results : [];
      images.forEach((image) => {
        if (image?.id) imageResults.set(image.id, image);
      });

      const hasRelevantCandidate = images.some((image) => {
        return isReusableMedicalImageLicense(image) &&
          scoreMedicineImage(image, identityTerms, brandTerms) >= 10;
      });
      if (hasRelevantCandidate) break;
    }

    const relevantImages = Array.from(imageResults.values())
      .filter((image) => {
        let imageUrl;
        let sourceUrl;
        let licenseUrl;
        try {
          imageUrl = new URL(image.thumbnail);
          sourceUrl = new URL(image.foreign_landing_url);
          licenseUrl = new URL(image.license_url);
        } catch {
          return false;
        }
        return isReusableMedicalImageLicense(image) &&
          imageUrl.protocol === "https:" &&
          imageUrl.hostname === "api.openverse.org" &&
          sourceUrl.protocol === "https:" &&
          licenseUrl.protocol === "https:" &&
          licenseUrl.hostname === "creativecommons.org";
      })
      .map((image) => ({ image, score: scoreMedicineImage(image, identityTerms, brandTerms) }))
      .filter((item) => item.score >= 10)
      .sort((left, right) => right.score - left.score);
    const bestMatch = relevantImages[0]?.image;
    let result = { image: null, searchQuery };

    if (bestMatch) {
      const licenseNames = {
        cc0: "CC0",
        pdm: "Public Domain Mark",
        by: "CC BY",
        "by-sa": "CC BY-SA"
      };
      result = {
        image: {
          imageUrl: bestMatch.thumbnail,
          title: plainText(bestMatch.title) || "Medicine reference photo",
          attribution: plainText(bestMatch.creator) || "Openverse contributor",
          license: `${licenseNames[bestMatch.license]}${bestMatch.license_version ? ` ${bestMatch.license_version}` : ""}`,
          licenseUrl: bestMatch.license_url,
          sourceUrl: bestMatch.foreign_landing_url
        },
        searchQuery
      };
    }

    if (medicalImageCache.size >= 100) {
      const oldestKey = medicalImageCache.keys().next().value;
      if (oldestKey) medicalImageCache.delete(oldestKey);
    }
    medicalImageCache.set(cacheKey, { result, expiresAt: Date.now() + medicalImageCacheTtlMs });
    return res.json(result);
  } catch (error) {
    console.error("Medical image search failed:", error);
    return res.status(error.statusCode || 502).json({
      error: error.statusCode === 503
        ? "Medical image search is not configured."
        : "Could not find a verified educational medical image."
    });
  }
});

app.post("/api/medicine/categorize", async (req, res) => {
  const medicineName = typeof req.body?.medicineName === "string"
    ? req.body.medicineName.trim()
    : "";

  if (!medicineName) {
    return res.status(400).json({ error: "Enter a medicine name." });
  }

  const prompt = `Classify this medicine name for an elderly-care medication organizer. Medicine name: "${medicineName}". Return only name, genericSalt, and category. Do not provide or infer a dose, frequency, meal instruction, medication schedule, or reminder time from the medicine name. Do not invent a strength if the name does not specify one.`;

  try {
    const result = await generateGeminiJson(prompt, {
      type: "OBJECT",
      properties: {
        name: { type: "STRING" },
        genericSalt: { type: "STRING" },
        category: { type: "STRING" }
      },
      required: ["name", "genericSalt", "category"]
    });
    if (
      typeof result.name !== "string" ||
      typeof result.genericSalt !== "string" ||
      typeof result.category !== "string"
    ) {
      return res.status(502).json({ error: "The AI provider returned an invalid medicine classification." });
    }
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 502).json({
      error: error.statusCode === 503
        ? "AI categorization is not configured."
        : "Could not categorize this medicine."
    });
  }
});

app.post("/api/prescription/analyze", async (req, res) => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text) {
    return res.status(400).json({ error: "Enter medicine names or a prescription." });
  }

  const prompt = `Analyze this prescription text for an elderly-care medication planner: "${text}". Return exactly one item per distinct medicine, never a separate item for each time slot. Remove repeated entries. Preserve the medicine names and original direction notation. Extract dose count, frequency, duration, meal instructions, and timing only when clearly stated. For a clearly written conventional three-part morning-afternoon-night schedule such as 1-0-0, 0-1-0, 0-0-1, 1-0-1, or 1-1-1, read each number as the dose count for that period and include both the original notation and its plain-language meaning in englishNote; use "Multiple times • See instructions" when more than one period has a dose. Never invent a tablet, capsule, or pill unit unless that unit is explicitly written in the prescription. For example, if 1-0-1 is clear but no unit is written, say "1 dose in the morning and 1 dose at night (source notation: 1-0-1; dose unit not specified)" rather than "1 tablet". Do not infer missing dose, frequency, duration, meal timing, or schedule from common practice. For unclear directions or ambiguous abbreviations, preserve the text and say it needs confirmation; set timeSlot to "Not specified". Otherwise timeSlot may only identify the period ("Morning", "Afternoon", or "Night"), "Multiple times • See instructions", or "Not specified"; never attach an invented clock time to a period. Set reminderTimeSuggestion to an HH:mm clock time only when an exact clock time is explicitly written for that medicine in the provided text; otherwise return an empty string. Never invent or recommend a medication time. Any returned time is only a guide-review suggestion and must be checked against the original prescription. Translate explicit directions faithfully to Telugu without adding advice. Categorize each identified medicine, but do not make diagnosis or treatment claims. Return JSON with an items array containing name, genericSalt, category, timeSlot, englishNote, teluguNote, and reminderTimeSuggestion.`;

  try {
    const result = await generateGeminiJson(prompt, {
      type: "OBJECT",
      properties: {
        items: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              name: { type: "STRING" },
              genericSalt: { type: "STRING" },
              category: { type: "STRING" },
              timeSlot: { type: "STRING" },
              englishNote: { type: "STRING" },
              teluguNote: { type: "STRING" },
              reminderTimeSuggestion: { type: "STRING" }
            },
            required: ["name", "genericSalt", "category", "timeSlot", "englishNote", "teluguNote", "reminderTimeSuggestion"]
          }
        }
      },
      required: ["items"]
    });
    if (!Array.isArray(result.items)) {
      return res.status(502).json({ error: "The AI provider returned an invalid prescription result." });
    }
    const sourceTimes = getExplicitClockTimes(text);
    const items = mergeAnalyzedPrescriptionItems(text, result.items).map((item) => ({
      ...item,
      reminderTimeSuggestion: sourceTimes.length === 1 &&
        item.reminderTimeSuggestion === sourceTimes[0] &&
        isReminderTime(item.reminderTimeSuggestion)
        ? item.reminderTimeSuggestion
        : ""
    }));
    return res.json({ items });
  } catch (error) {
    return res.status(error.statusCode || 502).json({
      error: error.statusCode === 503
        ? "Prescription AI is not configured."
        : "Could not analyze this prescription."
    });
  }
});

app.post("/api/auth/create-guide", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const requestId = randomUUID();
  if (!supabaseAdmin) {
    console.error("[auth:create-guide] Supabase server configuration is incomplete.", {
      requestId,
      supabaseUrlConfigured: Boolean(supabaseUrl),
      serviceRoleKeyConfigured: Boolean(serviceRoleKey)
    });
    return res.status(503).json({
      error: "Guide account creation is not configured on the server."
    });
  }

  const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
  const password = req.body?.password;
  const phoneCheck = validateCaretakerPhone(req.body?.caretakerPhone);
  if (!isValidUsername(username) || !isValidPassword(password)) {
    return res.status(400).json({ error: "Enter a valid username and a password of at least 6 characters." });
  }
  if (!phoneCheck.valid) {
    return res.status(400).json({ error: phoneCheck.reason });
  }

  let createdUserId = null;
  try {
    console.info("[auth:create-guide] registration started", { requestId });
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: getUsernameAuthEmail(username),
      password,
      email_confirm: true,
      user_metadata: {
        username,
        requested_role: "guide",
        caretaker_phone: phoneCheck.normalized
      }
    });
    if (error || !data.user) {
      const duplicateAuthUser = error?.code === "user_already_exists" ||
        error?.code === "email_exists" ||
        error?.code === "23505" ||
        /already (?:been )?(?:registered|exists)/i.test(error?.message || "") ||
        /profiles_username_key/i.test(error?.message || "");

      if (duplicateAuthUser) {
        const { data: existingProfile, error: profileLookupError } = await supabaseAdmin
          .from("profiles")
          .select("id, role, requested_role")
          .eq("username", username)
          .maybeSingle();

        if (profileLookupError) {
          logGuideRegistrationError(requestId, "duplicate-profile-lookup", profileLookupError);
          return res.status(502).json({
            error: "Could not verify the existing account. Try signing in or contact support.",
            requestId
          });
        }

        if (
          existingProfile &&
          (existingProfile.role === "guide" || existingProfile.requested_role === "guide")
        ) {
          const existingAuth = await authenticatePatientAccount(getUsernameAuthEmail(username), password);
          if (existingAuth?.session) {
            if (existingProfile.role !== "guide") {
              const { data: recoveredProfile, error: recoveryError } = await supabaseAdmin
                .from("profiles")
                .update({ role: "guide", requested_role: "guide" })
                .eq("id", existingProfile.id)
                .eq("requested_role", "guide")
                .select("id")
                .maybeSingle();

              if (recoveryError || !recoveredProfile) {
                logGuideRegistrationError(
                  requestId,
                  "duplicate-profile-recovery",
                  recoveryError || new Error("Guide profile was not updated.")
                );
                return res.status(502).json({
                  error: "The account exists, but its Guide setup could not be confirmed. Try signing in before retrying.",
                  requestId
                });
              }
            }

            console.info("[auth:create-guide] existing registration confirmed", { requestId });
            return res.status(200).json({ message: "Patient Guide account created." });
          }
        }

        logGuideRegistrationError(requestId, "auth-user-conflict", error);
        return res.status(409).json({ error: "That username is already in use." });
      }
      logGuideRegistrationError(
        requestId,
        "auth-user-create",
        error || new Error("Supabase returned no user.")
      );
      return res.status(502).json({
        error: "Could not create the Patient Guide account.",
        requestId
      });
    }
    createdUserId = data.user.id;
    console.info("[auth:create-guide] Auth account created", { requestId });

    const { error: profileError } = await supabaseAdmin
      .from("profiles")
      .update({ role: "guide", requested_role: "guide" })
      .eq("id", data.user.id)
      .select("id")
      .single();

    if (profileError) {
      logGuideRegistrationError(requestId, "profile-role-assignment", profileError);
      const rolledBack = await rollbackCreatedAuthUser(data.user.id);
      createdUserId = null;
      return res.status(502).json({
        error: rolledBack
          ? "Guide setup failed and the incomplete account was removed. Please try again."
          : "Guide setup could not be confirmed. Try signing in before submitting again.",
        requestId
      });
    }

    createdUserId = null;
    console.info("[auth:create-guide] registration completed", { requestId });
    return res.status(201).json({ message: "Patient Guide account created." });
  } catch (error) {
    logGuideRegistrationError(requestId, "unexpected", error);
    const rolledBack = createdUserId ? await rollbackCreatedAuthUser(createdUserId) : false;
    return res.status(502).json({
      error: rolledBack
        ? "Guide setup failed and the incomplete account was removed. Please try again."
        : "Could not confirm account creation. Try signing in before submitting again.",
      requestId
    });
  }
});

app.post("/api/auth/patient-sign-in", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!supabaseAdmin || !supabasePublishableKey) {
    return res.status(503).json({ error: "Patient sign-in is not configured on the server." });
  }

  const guideUsername = typeof req.body?.guideUsername === "string"
    ? req.body.guideUsername.trim().toLowerCase()
    : "";
  const patientUsername = typeof req.body?.patientUsername === "string"
    ? req.body.patientUsername.trim().toLowerCase()
    : "";
  const password = req.body?.password;
  if (!isValidUsername(guideUsername) || !isValidUsername(patientUsername) || !isValidPassword(password)) {
    return res.status(400).json({ error: "Enter the Guide username, patient username, and password." });
  }

  try {
    const { data: guideProfile, error: guideError } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("username", guideUsername)
      .eq("role", "guide")
      .maybeSingle();
    if (guideError) {
      console.error("Could not look up Guide for patient sign-in:", guideError.message);
      return res.status(502).json({ error: "Could not verify the Guide account." });
    }

    const { data: patient, error: patientError } = guideProfile
      ? await supabaseAdmin
        .from("patients")
        .select("id, patient_user_id")
        .eq("owner_id", guideProfile.id)
        .eq("patient_username", patientUsername)
        .maybeSingle()
      : { data: null, error: null };
    if (patientError) {
      console.error("Could not look up patient for sign-in:", patientError.message);
      return res.status(502).json({ error: "Could not verify the patient account." });
    }
    if (!patient) {
      return res.status(401).json({ error: "The Guide, patient username, or password is incorrect." });
    }

    let patientUserId = patient.patient_user_id;
    if (!patientUserId) {
      const { data: legacyProfile, error: legacyProfileError } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("username", patientUsername)
        .eq("role", "patient")
        .maybeSingle();
      if (legacyProfileError) {
        console.error("Could not look up legacy patient login:", legacyProfileError.message);
        return res.status(502).json({ error: "Could not verify the patient account." });
      }
      patientUserId = legacyProfile?.id;
    }
    if (!patientUserId) {
      return res.status(401).json({ error: "The Guide, patient username, or password is incorrect." });
    }

    const { data: patientProfile, error: patientProfileError } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", patientUserId)
      .maybeSingle();
    if (patientProfileError) {
      console.error("Could not verify patient account role:", patientProfileError.message);
      return res.status(502).json({ error: "Could not verify the patient account." });
    }
    if (patientProfile?.role !== "patient") {
      return res.status(401).json({ error: "The Guide, patient username, or password is incorrect." });
    }

    const { data: authUserData, error: authUserError } = await supabaseAdmin.auth.admin.getUserById(patientUserId);
    if (authUserError || !authUserData?.user?.email) {
      if (authUserError) console.error("Could not load patient Auth account:", authUserError.message);
      return res.status(401).json({ error: "The Guide, patient username, or password is incorrect." });
    }

    const authResult = await authenticatePatientAccount(authUserData.user.email, password);
    if (!authResult?.session) {
      return res.status(401).json({ error: "The Guide, patient username, or password is incorrect." });
    }

    if (!patient.patient_user_id) {
      const { data: claimedPatient, error: claimError } = await supabaseAdmin
        .from("patients")
        .update({ patient_user_id: patientUserId, invite_password_hash: null })
        .eq("id", patient.id)
        .is("patient_user_id", null)
        .select("patient_user_id")
        .maybeSingle();
      if (claimError) {
        console.error("Could not finish patient account association:", claimError.message);
        return res.status(502).json({ error: "Could not finish signing in to this patient account." });
      }
      if (!claimedPatient) {
        const { data: latestPatient, error: latestPatientError } = await supabaseAdmin
          .from("patients")
          .select("patient_user_id")
          .eq("id", patient.id)
          .maybeSingle();
        if (latestPatientError) {
          console.error("Could not verify patient account association:", latestPatientError.message);
          return res.status(502).json({ error: "Could not finish signing in to this patient account." });
        }
        if (latestPatient?.patient_user_id !== patientUserId) {
          return res.status(409).json({ error: "This patient profile is already assigned to another account." });
        }
      }
    }

    return res.json({
      session: {
        access_token: authResult.session.access_token,
        refresh_token: authResult.session.refresh_token
      }
    });
  } catch (error) {
    console.error("Patient sign-in failed:", error?.message || error);
    return res.status(502).json({ error: "Could not sign in to the patient account." });
  }
});

app.post("/api/patients", async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({
      error: "Patient account creation is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the server."
    });
  }

  const accessToken = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) {
    return res.status(401).json({ error: "Sign in as a Patient Guide to create patient accounts." });
  }

  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(accessToken);
  const guide = authData?.user;
  if (authError || !guide) {
    return res.status(401).json({ error: "Your session is invalid. Sign in again." });
  }

  const { data: guideProfile, error: profileError } = await supabaseAdmin
    .from("profiles")
    .select("role")
    .eq("id", guide.id)
    .single();
  if (profileError) {
    console.error("Could not verify Patient Guide role:", profileError.message);
    return res.status(502).json({ error: "Could not verify your account permissions." });
  }
  if (guideProfile.role !== "guide") {
    return res.status(403).json({ error: "Only Patient Guides can create patient accounts." });
  }

  const patient = req.body?.patient;
  const username = typeof patient?.username === "string" ? patient.username.trim().toLowerCase() : "";
  const password = req.body?.password;
  const age = patient?.age;
  const allergyStatus = patient?.allergyStatus || "not_provided";
  const allergies = Array.isArray(patient?.allergies)
    ? patient.allergies.map((allergy) => typeof allergy === "string" ? allergy.trim() : "")
    : [];
  const guidePhone = typeof patient?.guidePhone === "string" ? patient.guidePhone.trim() : "";
  if (
    !isValidUsername(username) ||
    !isValidPassword(password) ||
    typeof patient?.id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(patient.id) ||
    typeof patient?.shortName !== "string" ||
    !patient.shortName.trim() ||
    !Number.isInteger(age) ||
    age < 1 ||
    age > 120 ||
    !Array.isArray(patient?.allergies) ||
    patient.allergies.some((allergy) => typeof allergy !== "string") ||
    !["not_provided", "none_known", "recorded"].includes(allergyStatus) ||
    (allergyStatus === "none_known" && allergies.some(Boolean)) ||
    (allergyStatus === "recorded" && !allergies.some(Boolean)) ||
    (guidePhone && !/^\+?[\d()\s.-]{7,24}$/.test(guidePhone))
  ) {
    return res.status(400).json({ error: "Patient details are invalid." });
  }

  const patientData = {
    id: patient.id,
    username,
    fullName: `${patient.shortName.trim()} (${age})`,
    shortName: patient.shortName.trim(),
    teluguName: typeof patient.teluguName === "string" ? patient.teluguName.trim() : "",
    preferredLanguage: typeof patient.preferredLanguage === "string" && patient.preferredLanguage.trim()
      ? patient.preferredLanguage.trim().toLowerCase()
      : "en",
    caretakerName: typeof patient.caretakerName === "string" && patient.caretakerName.trim()
      ? patient.caretakerName.trim()
      : guide.user_metadata?.username || "",
    caretakerPhone: typeof patient.caretakerPhone === "string" && patient.caretakerPhone.trim()
      ? patient.caretakerPhone.trim()
      : guide.user_metadata?.caretaker_phone || "",
    age,
    bloodGroup: typeof patient.bloodGroup === "string" ? patient.bloodGroup : "Not recorded",
    conditions: typeof patient.conditions === "string" ? patient.conditions : "Not recorded",
    allergies: allergies.filter(Boolean),
    allergyStatus: allergies.some(Boolean) ? "recorded" : allergyStatus,
    guideName: typeof patient.guideName === "string" ? patient.guideName.trim().slice(0, 100) : "",
    guidePhone,
    medications: []
  };

  try {
    const patientAuthAlias = `p_${randomUUID().replace(/-/g, "").slice(0, 26)}`;
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: getUsernameAuthEmail(patientAuthAlias),
      password,
      email_confirm: true,
      user_metadata: { username: patientAuthAlias, requested_role: "patient" }
    });
    if (error || !data.user) {
      console.error("Could not create patient Auth account:", error?.message || "Supabase returned no user.");
      return res.status(502).json({ error: "Could not create the patient account." });
    }

    const { error: patientError } = await supabaseAdmin.from("patients").insert({
      id: patientData.id,
      owner_id: guide.id,
      patient_user_id: data.user.id,
      patient_username: username,
      invite_password_hash: null,
      data: patientData
    });

    if (patientError) {
      await rollbackCreatedAuthUser(data.user.id);
      if (patientError.code === "23505") {
        return res.status(409).json({ error: "That patient username already has a profile." });
      }
      console.error("Could not save patient profile:", patientError.message);
      return res.status(502).json({ error: "The account was created but its patient profile could not be saved." });
    }

    return res.status(201).json({ patientId: patientData.id, patient: patientData });
  } catch (error) {
    console.error("Patient account creation failed:", error);
    return res.status(502).json({ error: "Could not create the patient account." });
  }
});

function normalizeMedicineIdentity(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu)\b/g, "")
    .replace(/\b(?:tablet|tablets|tab|tabs|capsule|capsules|cap|caps)\b/g, " ")
    .replace(/[^a-z0-9+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+\d+(?:\.\d+)?$/, "");
}

function isDuplicateScannedMedicine(candidate, existing) {
  const candidateIngredient = normalizeMedicineIdentity(candidate.activeIngredient);
  const existingIngredient = normalizeMedicineIdentity(existing.activeIngredient);
  const sameIngredient = candidateIngredient && existingIngredient &&
    candidateIngredient === existingIngredient;
  const candidateName = normalizeMedicineIdentity(candidate.name);
  const existingName = normalizeMedicineIdentity(existing.name);
  return sameIngredient || Boolean(candidateName && existingName && candidateName === existingName);
}

function getPrescriptionSourceSegment(text, medicine, medicines) {
  const segments = String(text || "").split(/[\n;,]+/).map((segment) => segment.trim()).filter(Boolean);
  const medicineName = normalizeMedicineIdentity(medicine.name);
  const start = segments.findIndex((segment) =>
    medicineName && normalizeMedicineIdentity(segment).includes(medicineName)
  );
  if (start === -1) return medicines.length === 1 ? String(text || "").trim() : "";

  const nextMedicineIndexes = medicines
    .filter((other) => other !== medicine)
    .map((other) => normalizeMedicineIdentity(other.name))
    .filter(Boolean)
    .map((otherName) => segments.findIndex((segment, index) =>
      index > start && normalizeMedicineIdentity(segment).includes(otherName)
    ))
    .filter((index) => index > start);
  const end = nextMedicineIndexes.length ? Math.min(...nextMedicineIndexes) : segments.length;
  return segments.slice(start, end).join("; ");
}

function getExplicitPrescriptionTimeSlot(source) {
  const schedule = String(source || "").match(/\b(\d+)\s*[-–]\s*(\d+)\s*[-–]\s*(\d+)\b/);
  if (schedule) {
    const periods = schedule.slice(1).map(Number);
    const activePeriods = periods.map((dose, index) => dose > 0 ? index : -1).filter((index) => index >= 0);
    if (activePeriods.length > 1) return "Multiple times • See instructions";
    if (activePeriods[0] === 0) return "Morning";
    if (activePeriods[0] === 1) return "Afternoon";
    if (activePeriods[0] === 2) return "Night";
    return "Not specified";
  }

  const explicitPeriods = [];
  if (/\bmorning\b/i.test(source)) explicitPeriods.push("Morning");
  if (/\b(?:afternoon|noon)\b/i.test(source)) explicitPeriods.push("Afternoon");
  if (/\b(?:evening|night)\b/i.test(source)) explicitPeriods.push("Night");
  if (explicitPeriods.length > 1) return "Multiple times • See instructions";
  return explicitPeriods[0] || "Not specified";
}

function sanitizePrescriptionAnalysisItem(text, item, medicines) {
  const source = getPrescriptionSourceSegment(text, item, medicines);
  const hasExplicitUnit = /\b(?:tablets?|tabs?|capsules?|caps?|pills?)\b/i.test(source);
  const hasDoseCue =
    /\b\d+\s*[-–]\s*\d+\s*[-–]\s*\d+\b/.test(source) ||
    hasExplicitUnit ||
    /\b(?:once|twice|thrice|daily|every\s+\d+|take\s+(?:\d+|one|two|three|half)|\d+\s+(?:times|doses?))\b/i.test(source);
  let englishNote = String(item.englishNote || "").trim();
  let teluguNote = String(item.teluguNote || "").trim();

  if (!hasDoseCue) {
    englishNote = source
      ? `Prescription text: ${source}. Dose count or frequency is unclear; confirm with the prescriber.`
      : "Dose count and frequency are unclear. Confirm with the prescriber.";
    teluguNote = "మోతాదు లేదా తరచుదనం స్పష్టంగా లేదు. వైద్యుడిని నిర్ధారించండి.";
  } else if (!hasExplicitUnit) {
    englishNote = englishNote
      .replace(/\b(?:tablets?|tabs?|capsules?|caps?|pills?)\b/gi, "dose");
    if (!/dose unit not specified/i.test(englishNote)) {
      englishNote += " (dose unit not specified in the prescription; confirm).";
    }
    if (/\b(?:tablet|capsule|pill|మాత్ర)\b/i.test(teluguNote)) {
      teluguNote = "మోతాదు యూనిట్ ప్రిస్క్రిప్షన్‌లో స్పష్టంగా లేదు. వైద్యుడిని నిర్ధారించండి.";
    }
  }

  return {
    ...item,
    englishNote: englishNote || "Directions are unclear. Confirm with the prescriber.",
    teluguNote: teluguNote || "సూచనలు స్పష్టంగా లేవు. వైద్యుడిని నిర్ధారించండి.",
    timeSlot: getExplicitPrescriptionTimeSlot(source)
  };
}

function mergeAnalyzedPrescriptionItems(text, items) {
  const sanitizedItems = items.map((item) => sanitizePrescriptionAnalysisItem(text, item, items));
  return sanitizedItems.reduce((uniqueItems, item) => {
    const itemIngredient = normalizeMedicineIdentity(item.genericSalt);
    const duplicate = uniqueItems.find((existing) => {
      const existingIngredient = normalizeMedicineIdentity(existing.genericSalt);
      return (itemIngredient && existingIngredient && itemIngredient === existingIngredient) ||
        isDuplicateScannedMedicine(item, existing);
    });
    if (!duplicate) {
      uniqueItems.push(item);
      return uniqueItems;
    }

    const existingSlot = getScannedTimeSlotPeriod(duplicate.timeSlot);
    const incomingSlot = getScannedTimeSlotPeriod(item.timeSlot);
    const notesMatch = normalizeMedicineIdentity(duplicate.englishNote) ===
      normalizeMedicineIdentity(item.englishNote);
    if (existingSlot && incomingSlot && existingSlot !== incomingSlot) {
      duplicate.timeSlot = "Multiple times • See instructions";
      duplicate.englishNote = `${existingSlot}: ${duplicate.englishNote}; ${incomingSlot}: ${item.englishNote}`;
      if (duplicate.teluguNote !== item.teluguNote) {
        duplicate.teluguNote = `${duplicate.teluguNote} • ${item.teluguNote}`;
      }
    } else if (
      duplicate.timeSlot === "Multiple times • See instructions" ||
      item.timeSlot === "Multiple times • See instructions"
    ) {
      duplicate.timeSlot = "Multiple times • See instructions";
      if (!notesMatch) duplicate.englishNote = `${duplicate.englishNote}; ${item.englishNote}`;
      if (duplicate.teluguNote !== item.teluguNote) {
        duplicate.teluguNote = `${duplicate.teluguNote} • ${item.teluguNote}`;
      }
    } else if (!notesMatch) {
      duplicate.timeSlot = "Not specified";
      duplicate.englishNote =
        `Conflicting prescription directions; confirm before use. ${duplicate.englishNote}; ${item.englishNote}`;
    }
    return uniqueItems;
  }, []);
}

function getScannedTimeSlotPeriod(slot) {
  if (slot.includes("Morning")) return "Morning";
  if (slot.includes("Afternoon")) return "Afternoon";
  if (slot.includes("Night")) return "Night";
  return "";
}

function mergeScannedMedicineInstructions(existing, incoming) {
  const existingSlot = getScannedTimeSlotPeriod(existing.timeSlot || "");
  const incomingSlot = getScannedTimeSlotPeriod(incoming.timeSlot || "");
  const existingDirections = existing.directions || "";
  const incomingDirections = incoming.directions || "";
  const sameDirections = normalizeMedicineIdentity(existingDirections) ===
    normalizeMedicineIdentity(incomingDirections);

  if (
    existing.timeSlot === "Multiple times • See instructions" ||
    incoming.timeSlot === "Multiple times • See instructions" ||
    (existingSlot && incomingSlot && existingSlot !== incomingSlot)
  ) {
    existing.timeSlot = "Multiple times • See instructions";
    const existingNote = existingSlot ? `${existingSlot}: ${existing.englishNote}` : existing.englishNote;
    const incomingNote = incomingSlot ? `${incomingSlot}: ${incoming.englishNote}` : incoming.englishNote;
    if (normalizeMedicineIdentity(existingNote) !== normalizeMedicineIdentity(incomingNote)) {
      existing.englishNote = `${existingNote}; ${incomingNote}`;
    }
    if (existing.teluguNote !== incoming.teluguNote) {
      existing.teluguNote = `${existing.teluguNote} • ${incoming.teluguNote}`;
    }
    if (!sameDirections) existing.directions = `${existingDirections}; ${incomingDirections}`;
  } else if (existingSlot === incomingSlot && !sameDirections) {
    existing.timeSlot = "Not specified";
    existing.englishNote =
      `Conflicting prescription directions; confirm before use. Original readings: ${existing.englishNote} / ${incoming.englishNote}`;
    existing.directions = `${existingDirections}; ${incomingDirections}`;
  } else if (!sameDirections && incoming.directionConfidence > existing.directionConfidence) {
    existing.directions = incoming.directions;
    existing.englishNote = incoming.englishNote;
    existing.teluguNote = incoming.teluguNote;
    existing.timeSlot = incoming.timeSlot;
    existing.directionConfidence = incoming.directionConfidence;
  }
}

app.post("/api/medicine/read-label", async (req, res) => {
  const images = Array.isArray(req.body?.images)
    ? req.body.images
    : [{ base64Data: req.body?.base64Data, mimeType: req.body?.mimeType }];

  if (!apiKey) {
    return res.status(503).json({ error: "Image text scanning is not configured. Add GEMINI_API_KEY to the server environment." });
  }

  if (
    !images.length ||
    images.length > 4 ||
    images.some(({ base64Data, mimeType }) =>
      typeof base64Data !== "string" ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Data) ||
      typeof mimeType !== "string" ||
      !["image/jpeg", "image/png", "image/webp"].includes(mimeType)
    )
  ) {
    return res.status(400).json({ error: "Upload one to four valid JPEG, PNG, or WebP image views." });
  }

  const totalImageBytes = images.reduce(
    (total, image) => total + Buffer.byteLength(image.base64Data, "base64"),
    0
  );
  if (totalImageBytes > 7 * 1024 * 1024) {
    return res.status(413).json({ error: "The photo is too large. Please use an image under 7 MB." });
  }

  const prompt = "Read all text in the supplied medicine label or doctor's prescription views. Some views are enlarged overlapping crops of the same original page; combine them and never duplicate a medicine or create a separate item for each time slot. The prescription may be handwritten. Carefully inspect handwriting and printed text, including every distinct medicine line; do not stop after the first. Return the best candidate reading for each medicine name even when uncertain, with confidence reflecting legibility. Do not invent a medicine name: if no plausible candidate is visible, return an empty medicines array. Keep brand name as written. Include strength only if legible. Include active ingredient only if explicitly printed/readable; do not infer it from a brand. Preserve directions exactly in directions. For englishNote, interpret dose count, frequency, duration, meal instructions, and timing only when clearly legible. For a clearly written conventional three-part morning-afternoon-night schedule such as 1-0-0, 0-1-0, 0-0-1, 1-0-1, or 1-1-1, read each number as the dose count for that period, include the original notation and plain-language meaning, and use Multiple times • See instructions for multiple periods. Never invent a tablet, capsule, or pill unit unless explicitly written in the prescription. For example, when 1-0-1 is clear but no unit is written, say 1 dose in the morning and 1 dose at night (source notation: 1-0-1; dose unit not specified), not 1 tablet. Do not fill missing instructions from common practice. If unclear, say confirmation is needed and set timeSlot to Not specified. Otherwise use only Morning, Afternoon, Night, Multiple times • See instructions, or Not specified; do not attach an invented clock time to a period. Set reminderTimeSuggestion to HH:mm only when that exact clock time is legible in this medicine's own original directions; otherwise use an empty string. Never invent or recommend a medication time. Every suggested time will require guide confirmation against the original. Translate only explicit instructions to Telugu without adding advice. Set directionConfidence from 0 to 100 based on legibility and interpretation certainty. Return recognizedText with visible text and exactly one medicine entry per distinct medicine, containing name, activeIngredient, strength, directions, confidence, englishNote, teluguNote, timeSlot, reminderTimeSuggestion, and directionConfidence.";

  try {
    const providerResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              { text: prompt },
              ...images.map(({ base64Data, mimeType }) => ({
                inlineData: { mimeType, data: base64Data }
              }))
            ]
          }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                recognizedText: { type: "STRING" },
                medicines: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      name: { type: "STRING" },
                      activeIngredient: { type: "STRING" },
                      strength: { type: "STRING" },
                      directions: { type: "STRING" },
                      confidence: { type: "NUMBER" },
                      englishNote: { type: "STRING" },
                      teluguNote: { type: "STRING" },
                      timeSlot: { type: "STRING" },
                      reminderTimeSuggestion: { type: "STRING" },
                      directionConfidence: { type: "NUMBER" }
                    },
                    required: [
                      "name", "activeIngredient", "strength", "directions", "confidence",
                      "englishNote", "teluguNote", "timeSlot", "reminderTimeSuggestion", "directionConfidence"
                    ]
                  }
                }
              },
              required: ["recognizedText", "medicines"]
            }
          }
        })
      }
    );

    const providerData = await providerResponse.json();
    if (!providerResponse.ok) {
      console.error("Gemini medicine text scan failed:", providerData.error?.message || providerResponse.statusText);
      return res.status(502).json({ error: "The image text service could not read this photo." });
    }

    const text = providerData?.candidates?.[0]?.content?.parts?.[0]?.text;
    const result = typeof text === "string" ? JSON.parse(text) : null;
    if (
      !result ||
      typeof result.recognizedText !== "string" ||
      !Array.isArray(result.medicines)
    ) {
      return res.status(502).json({ error: "The image text service returned an invalid scan result." });
    }

    const recognizedText = result.recognizedText.trim().slice(0, 6000);
    const prescriptionSourceText = recognizedText || result.medicines
      .map((medicine) => `${medicine?.name || ""} ${medicine?.strength || ""} ${medicine?.directions || ""}`)
      .join("\n");
    const medicines = result.medicines
      .filter((medicine) =>
        medicine &&
        typeof medicine.name === "string" &&
        typeof medicine.activeIngredient === "string" &&
        typeof medicine.strength === "string" &&
        typeof medicine.directions === "string" &&
        typeof medicine.confidence === "number" &&
        medicine.confidence >= 0 &&
        medicine.confidence <= 100 &&
        typeof medicine.englishNote === "string" &&
        typeof medicine.teluguNote === "string" &&
        typeof medicine.timeSlot === "string" &&
        typeof medicine.reminderTimeSuggestion === "string" &&
        typeof medicine.directionConfidence === "number" &&
        medicine.directionConfidence >= 0 &&
        medicine.directionConfidence <= 100
      )
      .slice(0, 12)
      .map((medicine) => ({
        name: medicine.name.trim().slice(0, 160),
        activeIngredient: medicine.activeIngredient.trim().slice(0, 160),
        strength: medicine.strength.trim().slice(0, 80),
        directions: medicine.directions.trim().slice(0, 500),
        confidence: medicine.confidence,
        englishNote: medicine.englishNote.trim().slice(0, 500),
        teluguNote: medicine.teluguNote.trim().slice(0, 500),
        reminderTimeSuggestion: medicine.reminderTimeSuggestion.trim().slice(0, 5),
        timeSlot: [
          "Morning",
          "Afternoon",
          "Night",
          "Multiple times • See instructions",
          "Not specified"
        ].includes(medicine.timeSlot) ? medicine.timeSlot : "Not specified",
        directionConfidence: medicine.directionConfidence
      }))
      .filter((medicine) => medicine.name && medicine.confidence > 0)
      .map((medicine, _index, allMedicines) =>
        sanitizePrescriptionAnalysisItem(prescriptionSourceText, medicine, allMedicines)
      )
      .sort((a, b) => b.confidence - a.confidence)
      .reduce((uniqueMedicines, medicine) => {
        const duplicate = uniqueMedicines.find((existing) =>
          isDuplicateScannedMedicine(medicine, existing)
        );
        if (!duplicate) uniqueMedicines.push(medicine);
        else mergeScannedMedicineInstructions(duplicate, medicine);
        return uniqueMedicines;
      }, [])
      .slice(0, 12)
      .map((medicine) => {
        const suggestedTime = medicine.reminderTimeSuggestion;
        const directionTimes = getExplicitClockTimes(medicine.directions);
        const recognizedTimes = getExplicitClockTimes(recognizedText);
        return {
          ...medicine,
          reminderTimeSuggestion: isReminderTime(suggestedTime) &&
            directionTimes.includes(suggestedTime) &&
            recognizedTimes.includes(suggestedTime)
            ? suggestedTime
            : ""
        };
      });

    return res.json({
      recognizedText,
      medicines
    });
  } catch (error) {
    console.error("Medicine label scan failed:", error);
    return res.status(502).json({ error: "Could not read the medicine photo. Please try a clearer image." });
  }
});

app.post("/api/medicine/scan", async (req, res) => {
  const { base64Data, mimeType, scheduledMedicine } = req.body ?? {};

  if (!apiKey) {
    return res.status(503).json({
      error: "Image analysis is not configured. Add GEMINI_API_KEY to your environment."
    });
  }

  if (
    typeof base64Data !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Data) ||
    typeof mimeType !== "string" ||
    !["image/jpeg", "image/png", "image/webp"].includes(mimeType) ||
    !scheduledMedicine ||
    typeof scheduledMedicine.name !== "string" ||
    !scheduledMedicine.name.trim()
  ) {
    return res.status(400).json({ error: "A valid image and scheduled medicine are required." });
  }

  if (Buffer.byteLength(base64Data, "base64") > 7 * 1024 * 1024) {
    return res.status(413).json({ error: "The image is too large. Please use an image under 7 MB." });
  }

  const prompt = `An elderly patient in India is holding a medicine tablet strip up to the camera. Their scheduled medicine right now is "${scheduledMedicine.name}" (active salt: "${scheduledMedicine.genericSalt || scheduledMedicine.name}", category: "${scheduledMedicine.category || "General"}"). Identify the tablet strip in the image, state its therapeutic category, and determine if it matches the scheduled medicine (either exact brand or same active generic salt). Return JSON with detectedBrand, detectedSalt, detectedCategory, isMatch (boolean), and teluguVerdict (a short, clear Telugu sentence telling the elder whether this is the right tablet to take right now or the wrong tablet).`;

  try {
    const providerResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              { text: prompt },
              { inlineData: { mimeType, data: base64Data } }
            ]
          }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                detectedBrand: { type: "STRING" },
                detectedSalt: { type: "STRING" },
                detectedCategory: { type: "STRING" },
                isMatch: { type: "BOOLEAN" },
                teluguVerdict: { type: "STRING" }
              },
              required: ["detectedBrand", "detectedSalt", "detectedCategory", "isMatch", "teluguVerdict"]
            }
          }
        })
      }
    );

    const providerData = await providerResponse.json();
    if (!providerResponse.ok) {
      console.error("Gemini image analysis failed:", providerData.error?.message || providerResponse.statusText);
      return res.status(502).json({ error: "The image analysis provider could not analyze this image." });
    }

    const text = providerData?.candidates?.[0]?.content?.parts?.[0]?.text;
    const verdict = typeof text === "string" ? JSON.parse(text) : null;
    if (
      !verdict ||
      typeof verdict.detectedBrand !== "string" ||
      typeof verdict.detectedSalt !== "string" ||
      typeof verdict.detectedCategory !== "string" ||
      typeof verdict.isMatch !== "boolean" ||
      typeof verdict.teluguVerdict !== "string"
    ) {
      return res.status(502).json({ error: "The image analysis provider returned an invalid result." });
    }

    return res.json(verdict);
  } catch (error) {
    console.error("Medicine image analysis request failed:", error);
    return res.status(502).json({ error: "Medicine image analysis failed. Please try again." });
  }
});

const isVercelRuntime = process.env.VERCEL === "1";

app.post("/api/emergencies", async (req, res) => {
  const user = await authenticateRequest(req, res);
  if (!user) return;

  const { patientId, location, idempotencyKey } = req.body ?? {};
  if (typeof patientId !== "string" || !patientId.trim()) {
    return res.status(400).json({ error: "A valid patientId is required." });
  }

  const { data: patientRow, error: patientError } = await supabaseAdmin
    .from("patients")
    .select("id, owner_id, patient_user_id, data")
    .eq("id", patientId.trim())
    .single();

  if (patientError || !patientRow) {
    return res.status(404).json({ error: "Patient profile not found." });
  }

  if (patientRow.patient_user_id !== user.id && patientRow.owner_id !== user.id) {
    return res.status(403).json({ error: "You do not have permission to trigger an emergency for this patient." });
  }

  let guidePhone = "";
  let guideName = "";
  if (patientRow.owner_id) {
    const { data: guideLookup } = await supabaseAdmin.auth.admin.getUserById(patientRow.owner_id);
    guidePhone = guideLookup?.user?.user_metadata?.caretaker_phone || "";
    guideName = guideLookup?.user?.user_metadata?.username || "";
  }

  const patientData = {
    ...(patientRow.data || {}),
    id: patientRow.id,
    ownerId: patientRow.owner_id,
    caretakerPhone: guidePhone || patientRow.data?.caretakerPhone || "",
    caretakerName: patientRow.data?.caretakerName || guideName || "Caretaker"
  };

  try {
    const result = await triggerEmergencyWorkflow({
      patient: patientData,
      location: location || null,
      idempotencyKey: typeof idempotencyKey === "string" ? idempotencyKey.trim() : null
    });

    return res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (error) {
    console.error("Emergency workflow failed:", error);
    return res.status(502).json({ error: "Could not initiate the caretaker call." });
  }
});

app.get("/api/emergencies/caretaker-notifications", async (req, res) => {
  const user = await authenticateRequest(req, res);
  if (!user) return;

  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role === "guide") {
    return res.json({ notifications: getCaretakerNotifications({ ownerId: user.id }) });
  }

  const { data: patientRows } = await supabaseAdmin
    .from("patients")
    .select("id")
    .eq("patient_user_id", user.id);

  const patientIds = new Set((patientRows || []).map((row) => row.id));
  const notifications = getCaretakerNotifications().filter((item) => patientIds.has(item.patientId));
  return res.json({ notifications });
});

app.get("/api/emergencies/:emergencyId", async (req, res) => {
  const user = await authenticateRequest(req, res);
  if (!user) return;

  const record = getEmergencyRecord(req.params.emergencyId);
  if (!record) {
    return res.status(404).json({ error: "Emergency request not found." });
  }

  const { data: patientRow } = await supabaseAdmin
    .from("patients")
    .select("owner_id, patient_user_id")
    .eq("id", record.patientId)
    .single();

  if (!patientRow || (patientRow.patient_user_id !== user.id && patientRow.owner_id !== user.id)) {
    return res.status(403).json({ error: "You do not have permission to view this emergency." });
  }

  return res.json({
    emergency: record,
    callLogs: getCallLogsForEmergency(record.id)
  });
});

const sendEmergencyTwiml = (req, res) => {
  const record = getEmergencyRecord(req.params.emergencyId);
  if (!record) {
    return res.status(404).type("text/xml").send("<Response><Say>Emergency record not found.</Say></Response>");
  }

  const script = buildEmergencyCallScript({
    patientName: record.patientName,
    requestedLanguage: record.preferredLanguage,
    location: record.location
  });
  const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  const repeatPath = `/api/emergencies/${encodeURIComponent(record.id)}/twiml`;
  const repeatUrl = publicBaseUrl ? `${publicBaseUrl}${repeatPath}` : repeatPath;
  return res.type("text/xml").send(buildTwimlEmergencyResponse(script, repeatUrl));
};
app.get("/api/emergencies/:emergencyId/twiml", sendEmergencyTwiml);
app.post("/api/emergencies/:emergencyId/twiml", sendEmergencyTwiml);

app.post("/api/emergencies/:emergencyId/call-status", (req, res) => {
  const record = getEmergencyRecord(req.params.emergencyId);
  if (!record) {
    return res.status(404).json({ error: "Emergency request not found." });
  }

  const twilioStatus = String(req.body?.CallStatus || "").toLowerCase();
  const mappedStatus =
    twilioStatus === "in-progress" || twilioStatus === "answered" || twilioStatus === "completed"
      ? CALL_STATUSES.ANSWERED
      : twilioStatus === "no-answer" || twilioStatus === "busy"
        ? CALL_STATUSES.UNANSWERED
        : twilioStatus === "failed" || twilioStatus === "canceled"
          ? CALL_STATUSES.FAILED
          : CALL_STATUSES.INITIATED;

  updateEmergencyRecord(record.id, (current) => ({
    ...current,
    caretakerCall: {
      ...current.caretakerCall,
      status: mappedStatus
    }
  }));

  return res.status(204).end();
});

if (!isVercelRuntime) {
  app.use(express.static(path.resolve(rootDirectory, "../dist")));
}

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "API endpoint not found." });
  }
  if (isVercelRuntime) {
    return res.status(404).json({ error: "API endpoint not found." });
  }
  res.sendFile(path.resolve(rootDirectory, "../dist/index.html"));
});

if (!isVercelRuntime) {
  app.listen(port, () => {
    console.log(`CareLoop API listening on http://localhost:${port}`);
    if (pushConfigured && supabaseAdmin) {
      console.info("[push] Reminder scheduler started", {
        intervalMs: 15_000,
        reminderTimeZone: "each saved device subscription"
      });
      void runMedicationReminderSweep();
      setInterval(() => {
        void runMedicationReminderSweep();
      }, 15_000).unref();
    } else {
      console.warn(getPushConfigurationError());
    }
  });
}

export default app;
