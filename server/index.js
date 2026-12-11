import "dotenv/config";
import express from "express";
import { createClient } from "@supabase/supabase-js";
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
const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const rootDirectory = path.dirname(fileURLToPath(import.meta.url));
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
  return typeof password === "string" && password.length >= 6 && password.length <= 128;
}

function rollbackCreatedAuthUser(userId) {
  return supabaseAdmin.auth.admin.deleteUser(userId).then(({ error }) => {
    if (error) {
      console.error("Could not roll back Supabase Auth user:", error.message);
    }
  });
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

const sendTestCallTwiml = (_req, res) => {
  res.type("text/xml").send(
    '<?xml version="1.0" encoding="UTF-8"?><Response><Say>This is a test call from CareLoop. Your Twilio phone integration is working.</Say></Response>'
  );
};
app.get("/api/test-call/twiml", sendTestCallTwiml);
app.post("/api/test-call/twiml", sendTestCallTwiml);

app.post("/api/auth/create-guide", async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({
      error: "Guide account creation is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the server."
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

  try {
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
      if (error?.code === "user_already_exists" || error?.message?.toLowerCase().includes("already been registered")) {
        return res.status(409).json({ error: "That username is already in use." });
      }
      console.error("Could not create Patient Guide account:", error?.message || "Supabase returned no user.");
      return res.status(502).json({ error: "Could not create the Patient Guide account." });
    }

    const { error: profileError } = await supabaseAdmin
      .from("profiles")
      .update({ role: "guide", requested_role: "guide" })
      .eq("id", data.user.id)
      .select("id")
      .single();

    if (profileError) {
      await rollbackCreatedAuthUser(data.user.id);
      console.error("Could not assign Patient Guide role:", profileError.message);
      return res.status(502).json({ error: "The account was created but its Guide role could not be assigned." });
    }

    return res.status(201).json({ message: "Patient Guide account created." });
  } catch (error) {
    console.error("Patient Guide account creation failed:", error);
    return res.status(502).json({ error: "Could not create the Patient Guide account." });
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
    patient.allergies.some((allergy) => typeof allergy !== "string")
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
    allergies: patient.allergies.map((allergy) => allergy.trim()).filter(Boolean),
    medications: []
  };

  try {
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: getUsernameAuthEmail(username),
      password,
      email_confirm: true,
      user_metadata: { username, requested_role: "patient" }
    });
    if (error || !data.user) {
      if (error?.code === "user_already_exists" || error?.message?.toLowerCase().includes("already been registered")) {
        return res.status(409).json({ error: "That patient username already has an account." });
      }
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

    return res.status(201).json({ patientId: patientData.id });
  } catch (error) {
    console.error("Patient account creation failed:", error);
    return res.status(502).json({ error: "Could not create the patient account." });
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

app.use(express.static(path.resolve(rootDirectory, "../dist")));
app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "API endpoint not found." });
  }
  res.sendFile(path.resolve(rootDirectory, "../dist/index.html"));
});

app.listen(port, () => {
  console.log(`CareLoop API listening on http://localhost:${port}`);
});
