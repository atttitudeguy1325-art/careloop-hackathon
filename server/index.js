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
const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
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

  const prompt = `Categorize this medicine for an elderly-care medication planner. Medicine name: "${medicineName}". Return one JSON object with name (the brand name supplied by the user), genericSalt (generic active ingredient with strength if known), category (short therapeutic category), timeSlot (one of "08:00 AM • Morning", "01:30 PM • Afternoon", "09:00 PM • Night"), englishNote (clear short dosing note), teluguNote (short Telugu dosing instruction). Do not invent an exact strength if the name does not specify one.`;

  try {
    const result = await generateGeminiJson(prompt, {
      type: "OBJECT",
      properties: {
        name: { type: "STRING" },
        genericSalt: { type: "STRING" },
        category: { type: "STRING" },
        timeSlot: { type: "STRING" },
        englishNote: { type: "STRING" },
        teluguNote: { type: "STRING" }
      },
      required: ["name", "genericSalt", "category", "timeSlot", "englishNote", "teluguNote"]
    });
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

  const prompt = `Analyze this prescription text for an elderly-care medication planner: "${text}". Return exactly one item per distinct medicine, never a separate item for each time slot. Remove repeated entries. Preserve the medicine names and original direction notation. Extract dose count, frequency, duration, meal instructions, and timing only when clearly stated. For a clearly written conventional three-part morning-afternoon-night schedule such as 1-0-0, 0-1-0, 0-0-1, 1-0-1, or 1-1-1, read each number as the dose count for that period and include both the original notation and its plain-language meaning in englishNote; use "Multiple times • See instructions" when more than one period has a dose. Never invent a tablet, capsule, or pill unit unless that unit is explicitly written in the prescription. For example, if 1-0-1 is clear but no unit is written, say "1 dose in the morning and 1 dose at night (source notation: 1-0-1; dose unit not specified)" rather than "1 tablet". Do not infer missing dose, frequency, duration, meal timing, or schedule from common practice. For unclear directions or ambiguous abbreviations, preserve the text and say it needs confirmation; set timeSlot to "Not specified". Otherwise timeSlot must be "08:00 AM • Morning", "01:30 PM • Afternoon", "09:00 PM • Night", "Multiple times • See instructions", or "Not specified". Translate explicit directions faithfully to Telugu without adding advice. Categorize each identified medicine, but do not make diagnosis or treatment claims. Return JSON with an items array containing name, genericSalt, category, timeSlot, englishNote, and teluguNote.`;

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
              teluguNote: { type: "STRING" }
            },
            required: ["name", "genericSalt", "category", "timeSlot", "englishNote", "teluguNote"]
          }
        }
      },
      required: ["items"]
    });
    if (!Array.isArray(result.items)) {
      return res.status(502).json({ error: "The AI provider returned an invalid prescription result." });
    }
    return res.json({
      items: mergeAnalyzedPrescriptionItems(text, result.items)
    });
  } catch (error) {
    return res.status(error.statusCode || 502).json({
      error: error.statusCode === 503
        ? "Prescription AI is not configured."
        : "Could not analyze this prescription."
    });
  }
});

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
    if (activePeriods[0] === 0) return "08:00 AM • Morning";
    if (activePeriods[0] === 1) return "01:30 PM • Afternoon";
    if (activePeriods[0] === 2) return "09:00 PM • Night";
    return "Not specified";
  }

  const explicitPeriods = [];
  if (/\bmorning\b/i.test(source)) explicitPeriods.push("08:00 AM • Morning");
  if (/\b(?:afternoon|noon)\b/i.test(source)) explicitPeriods.push("01:30 PM • Afternoon");
  if (/\b(?:evening|night)\b/i.test(source)) explicitPeriods.push("09:00 PM • Night");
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

  const prompt = "Read all text in the supplied medicine label or doctor's prescription views. Some views are enlarged overlapping crops of the same original page; combine them and never duplicate a medicine or create a separate item for each time slot. The prescription may be handwritten. Carefully inspect handwriting and printed text, including every distinct medicine line; do not stop after the first. Return the best candidate reading for each medicine name even when uncertain, with confidence reflecting legibility. Do not invent a medicine name: if no plausible candidate is visible, return an empty medicines array. Keep brand name as written. Include strength only if legible. Include active ingredient only if explicitly printed/readable; do not infer it from a brand. Preserve directions exactly in directions. For englishNote, interpret dose count, frequency, duration, meal instructions, and timing only when clearly legible. For a clearly written conventional three-part morning-afternoon-night schedule such as 1-0-0, 0-1-0, 0-0-1, 1-0-1, or 1-1-1, read each number as the dose count for that period, include the original notation and plain-language meaning, and use Multiple times • See instructions for multiple periods. Never invent a tablet, capsule, or pill unit unless explicitly written in the prescription. For example, when 1-0-1 is clear but no unit is written, say 1 dose in the morning and 1 dose at night (source notation: 1-0-1; dose unit not specified), not 1 tablet. Do not fill missing instructions from common practice. If unclear, say confirmation is needed and set timeSlot to Not specified. Otherwise use 08:00 AM • Morning, 01:30 PM • Afternoon, or 09:00 PM • Night only for a clear single slot, or Not specified. Translate only explicit instructions to Telugu without adding advice. Set directionConfidence from 0 to 100 based on legibility and interpretation certainty. Return recognizedText with visible text and exactly one medicine entry per distinct medicine, containing name, activeIngredient, strength, directions, confidence, englishNote, teluguNote, timeSlot, and directionConfidence.";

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
                      directionConfidence: { type: "NUMBER" }
                    },
                    required: [
                      "name", "activeIngredient", "strength", "directions", "confidence",
                      "englishNote", "teluguNote", "timeSlot", "directionConfidence"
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
        timeSlot: [
          "08:00 AM • Morning",
          "01:30 PM • Afternoon",
          "09:00 PM • Night",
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
      .slice(0, 12);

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
