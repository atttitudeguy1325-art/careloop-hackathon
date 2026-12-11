import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import legacyHtml from "../main.html?raw";
import ErQrScannerModal from "./components/ErQrScannerModal";
import { QRCodeSVG } from "qrcode.react";
import { isSupabaseConfigured, supabase } from "./supabase";
import {
  getDueReminderOccurrences,
  isReminderTime
} from "../shared/medication-reminders.js";

function getErrorMessage(error) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function usernameAuthEmail(username) {
  return `${username.trim().toLowerCase()}@login.careloop.invalid`;
}

function vapidKeyToBytes(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(window.atob(base64), (character) => character.charCodeAt(0));
}

function byteArraysEqual(left, right) {
  if (!left || left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function loadAlarmSettings() {
  try {
    const saved = JSON.parse(window.localStorage.getItem("careloop-alarm-settings") || "{}");
    return {
      soundEnabled: saved.soundEnabled !== false,
      vibrationEnabled: saved.vibrationEnabled !== false,
      volume: Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : 0.7
    };
  } catch {
    return { soundEnabled: true, vibrationEnabled: true, volume: 0.7 };
  }
}

function buildErQrPayload(patient) {
  if (!patient) return "";
  const safeField = (value) => String(value ?? "Not recorded").replace(/[|\r\n]/g, " ").trim() || "Not recorded";
  const medications = Array.isArray(patient.medications)
    ? patient.medications.map((medication) => `${safeField(medication.name)} (${safeField(medication.status)})`).join("; ")
    : "";
  const allergies = Array.isArray(patient.allergies) ? patient.allergies.join(", ") : patient.allergies;
  const guideName = patient.guideName || patient.guideContact?.name || "Not recorded";
  const guidePhone = patient.guidePhone || patient.guideContact?.phone || "Not recorded";

  return [
    "CARELOOP ER PASS",
    `Patient: ${safeField(patient.name || patient.shortName || patient.fullName || patient.username)}`,
    `Blood: ${safeField(patient.bloodGroup)}`,
    `Allergies: ${safeField(allergies || "None recorded")}`,
    `Vitals: ${safeField(patient.vitals || patient.conditions)}`,
    `Meds: ${safeField(medications || "None recorded")}`,
    `Guide: ${safeField(guideName)} ${safeField(guidePhone)}`
  ].join(" | ");
}

function MedicationAlarmDialog({ alarms, onAction, busy, error }) {
  if (!alarms.length) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-darkgreen/75 p-3 sm:p-6" role="presentation">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="medication-alarm-title"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl border-4 border-emergency bg-pure p-5 shadow-2xl sm:p-7"
      >
        <p className="text-sm font-extrabold uppercase tracking-wide text-emergency">Medication alarm</p>
        <h2 id="medication-alarm-title" className="mt-1 text-2xl font-extrabold text-darkgreen">A dose is due</h2>
        <p className="mt-2 text-sm text-darkgreen/75">Acknowledge each reminder to stop the repeating alarm.</p>
        <div className="mt-5 space-y-3">
          {alarms.map((alarm) => (
            <article key={alarm.key} className="rounded-2xl border border-secondary/70 bg-cream p-4">
              <h3 className="text-lg font-extrabold text-darkgreen">{alarm.medicationName}</h3>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-darkgreen">
                <dt className="font-bold">Dosage</dt><dd>{alarm.dosage || "As prescribed"}</dd>
                <dt className="font-bold">Scheduled</dt><dd>{alarm.reminderTime}</dd>
                {alarm.instructions && <><dt className="font-bold">Instructions</dt><dd>{alarm.instructions}</dd></>}
              </dl>
              {alarm.isTest ? (
                <button type="button" onClick={() => onAction(alarm, "dismiss-test")} className="mt-4 w-full rounded-xl border-2 border-primary px-4 py-3 font-extrabold text-darkgreen">Stop test alarm</button>
              ) : (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "taken")} className="rounded-xl bg-primary px-3 py-3 font-extrabold text-pure disabled:opacity-60">
                    {busy === alarm.key ? "Saving..." : "Taken"}
                  </button>
                  <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "snooze", 5)} className="rounded-xl border-2 border-primary px-3 py-3 font-extrabold text-darkgreen disabled:opacity-60">Snooze 5 min</button>
                  <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "snooze", 10)} className="col-span-2 rounded-xl border border-secondary px-3 py-2.5 text-sm font-bold text-darkgreen disabled:opacity-60">Snooze 10 min</button>
                </div>
              )}
            </article>
          ))}
        </div>
        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm font-bold text-emergency">{error}</p>}
      </section>
    </div>
  );
}

function LoginPage({ authError, hasAuthSession, onSignIn, onSignUp, onSignOut }) {
  const [role, setRole] = useState("guide");
  const [mode, setMode] = useState("sign-in");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setSaving(true);

    try {
      if (mode === "sign-up") {
        await onSignUp(username.trim().toLowerCase(), password);
        setNotice("Patient Guide account created. Sign in with your username and password.");
        setMode("sign-in");
      } else {
        await onSignIn(username.trim().toLowerCase(), password, role);
      }
    } catch (submitError) {
      setError(getErrorMessage(submitError));
    } finally {
      setSaving(false);
    }
  }

  function changeMode(nextMode) {
    setMode(nextMode);
    setError("");
    setNotice("");
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-10">
      <section className="w-full max-w-md bg-pure rounded-3xl border border-secondary/50 shadow-soft p-6 sm:p-8">
        <div className="text-center mb-7">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-primary text-pure flex items-center justify-center text-2xl font-extrabold">C</div>
          <h1 className="text-3xl font-extrabold text-darkgreen mt-4">Welcome to CareLoop</h1>
          <p className="text-sm text-darkgreen/75 mt-2">Sign in to your care workspace</p>
        </div>

        <div>
          <p className="mb-2 text-sm font-bold text-darkgreen">
            {mode === "sign-up" ? "Create account type" : "Account type"}
          </p>
          <div className="grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-sage mb-6" role="group" aria-label="Account type">
            <button
              type="button"
              onClick={() => { setRole("guide"); setError(""); }}
              className={`rounded-xl px-3 py-3 text-sm font-extrabold transition ${role === "guide" ? "bg-primary text-pure shadow-sm" : "text-darkgreen hover:bg-pure"}`}
              aria-pressed={role === "guide"}
            >
              Patient Guide
            </button>
            <button
              type="button"
              onClick={() => { setRole("patient"); setError(""); }}
              className={`rounded-xl px-3 py-3 text-sm font-extrabold transition ${role === "patient" ? "bg-primary text-pure shadow-sm" : "text-darkgreen hover:bg-pure"}`}
              aria-pressed={role === "patient"}
            >
              Patient
            </button>
          </div>
        </div>

        {mode === "sign-up" && role === "patient" ? (
          <div className="rounded-2xl bg-sage border border-secondary/50 p-4 text-sm leading-relaxed text-darkgreen">
            Patient accounts can only be created by a Patient Guide. Ask your guide to add you from their account.
          </div>
        ) : (
        <form onSubmit={submit} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-sm font-bold text-darkgreen">Username</span>
            <input
              autoComplete="username"
              required
              minLength={3}
              maxLength={30}
              pattern="[a-zA-Z0-9._-]{3,30}"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className="w-full rounded-xl border border-secondary/60 px-4 py-3 bg-cream"
              placeholder={role === "guide" ? "Guide username" : "Patient username"}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold text-darkgreen">Password</span>
            <input
              type="password"
              autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
              required
              minLength={6}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="w-full rounded-xl border border-secondary/60 px-4 py-3 bg-cream"
              placeholder="Enter your password"
            />
          </label>

          {(error || authError) && (
            <p role="alert" className="rounded-xl bg-red-50 text-emergency px-3 py-2.5 text-sm font-bold">
              {error || authError}
            </p>
          )}
          {notice && <p role="status" className="rounded-xl bg-sage px-3 py-2.5 text-sm font-bold text-darkgreen">{notice}</p>}

          <button type="submit" disabled={saving || !isSupabaseConfigured} className="w-full rounded-xl bg-primary hover:bg-hovergreen text-pure font-extrabold py-3.5 transition disabled:opacity-60">
            {saving ? "Please wait..." : mode === "sign-up" ? "Create Patient Guide account" : `Sign in as ${role === "guide" ? "Patient Guide" : "Patient"}`}
          </button>
        </form>
        )}

        <p className="mt-5 text-center text-sm text-darkgreen/75">
          {mode === "sign-up" ? "Already have an account?" : "Need an account?"}{" "}
          <button
            type="button"
            onClick={() => changeMode(mode === "sign-up" ? "sign-in" : "sign-up")}
            className="font-extrabold text-primary underline"
          >
            {mode === "sign-up" ? "Sign in" : "Create an account"}
          </button>
        </p>
        {hasAuthSession && (
          <button type="button" onClick={onSignOut} className="mt-3 w-full rounded-xl border border-secondary px-4 py-2.5 text-sm font-bold text-darkgreen hover:bg-sage">
            Sign out of this account
          </button>
        )}
        <p className="mt-4 text-[11px] leading-relaxed text-darkgreen/60">
          Guides can create patient accounts. Patients cannot create accounts themselves.
        </p>
      </section>
    </main>
  );
}

function AddPatientDialog({ onClose, onPatientAdded }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");

    const formData = new FormData(event.currentTarget);
    const name = String(formData.get("name") || "").trim();
    const age = Number(formData.get("age"));
    const username = String(formData.get("username") || "").trim().toLowerCase();
    const patientPassword = String(formData.get("patientPassword") || "");
    const existingPatients = Object.values(window.CareLoop?.getPatients() || {});

    if (!name || !Number.isInteger(age) || age < 1 || age > 120) {
      setError("Enter a patient name and a valid age (1–120).");
      return;
    }
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      setError("Use 3–30 lowercase letters, numbers, dots, underscores, or hyphens for the username.");
      return;
    }
    if (patientPassword.length < 6) {
      setError("The patient password must be at least 6 characters.");
      return;
    }
    if (existingPatients.some((item) => item.username?.toLowerCase() === username)) {
      setError("That username is already linked to a patient.");
      return;
    }

    const patient = {
      id: crypto.randomUUID(),
      username,
      fullName: `${name} (${age})`,
      shortName: name,
      teluguName: String(formData.get("teluguName") || "").trim(),
      age,
      bloodGroup: String(formData.get("bloodGroup") || "Not recorded"),
      conditions: String(formData.get("conditions") || "").trim() || "Not recorded",
      allergies: String(formData.get("allergies") || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      medications: []
    };

    setSaving(true);
    try {
      await onPatientAdded(patient, patientPassword);
    } catch (saveError) {
      console.error("Could not add patient:", saveError);
      setError(getErrorMessage(saveError));
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-darkgreen/65 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="add-patient-heading" className="w-full max-w-2xl rounded-3xl bg-cream shadow-soft p-5 sm:p-7 my-auto">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <p className="text-xs uppercase tracking-wider font-extrabold text-primary">Patient Guide</p>
            <h2 id="add-patient-heading" className="text-2xl font-extrabold text-darkgreen mt-1">Add a patient</h2>
            <p className="text-sm text-darkgreen/70 mt-1">This creates the patient account and profile. Share their sign-in details securely.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-xl px-3 py-2 font-extrabold hover:bg-sage">✕</button>
        </div>

        <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block space-y-1.5 sm:col-span-2">
            <span className="text-sm font-bold">Patient name *</span>
            <input name="name" required maxLength={80} className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Age *</span>
            <input name="age" type="number" min="1" max="120" step="1" required className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Blood group</span>
            <select name="bloodGroup" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3">
              <option>Not recorded</option>
              <option>O+ve</option><option>O-ve</option><option>A+ve</option><option>A-ve</option>
              <option>B+ve</option><option>B-ve</option><option>AB+ve</option><option>AB-ve</option>
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Patient username *</span>
            <input name="username" required minLength={3} maxLength={30} autoComplete="off" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Patient password *</span>
            <input name="patientPassword" type="password" required minLength={6} autoComplete="new-password" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Name in Telugu (optional)</span>
            <input name="teluguName" maxLength={80} className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Health conditions</span>
            <input name="conditions" maxLength={160} placeholder="e.g. BP, diabetes" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5 sm:col-span-2">
            <span className="text-sm font-bold">Allergies (comma-separated)</span>
            <input name="allergies" maxLength={240} placeholder="e.g. Penicillin, Ibuprofen" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>

          {error && <p role="alert" className="sm:col-span-2 rounded-xl bg-red-50 text-emergency px-3 py-2.5 text-sm font-bold">{error}</p>}
          <div className="sm:col-span-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="rounded-xl border-2 border-primary px-4 py-3 font-bold text-darkgreen hover:bg-sage">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-primary px-5 py-3 font-extrabold text-pure hover:bg-hovergreen disabled:opacity-60">
              {saving ? "Saving..." : "Create patient"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export default function App() {
  const workspaceRef = useRef(null);
  const authSessionRef = useRef(null);
  const requestedRoleRef = useRef(null);
  const claimPasswordRef = useRef(null);
  const [authSession, setAuthSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [session, setSession] = useState(null);
  const [authError, setAuthError] = useState("");
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [showAddPatient, setShowAddPatient] = useState(false);
  const [showErQrScanner, setShowErQrScanner] = useState(false);
  const [erQrPayload, setErQrPayload] = useState("");
  const [qrCodeMounts, setQrCodeMounts] = useState({ preview: null, fullscreen: null });
  const [patientCount, setPatientCount] = useState(0);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [pushError, setPushError] = useState("");
  const [activeAlarms, setActiveAlarms] = useState([]);
  const [alarmSettings, setAlarmSettings] = useState(loadAlarmSettings);
  const [alarmSettingsOpen, setAlarmSettingsOpen] = useState(false);
  const [alarmBusy, setAlarmBusy] = useState("");
  const [alarmError, setAlarmError] = useState("");
  const [alarmTestActive, setAlarmTestActive] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installMessage, setInstallMessage] = useState("");
  const firedOccurrencesRef = useRef(new Set());
  const localSnoozesRef = useRef([]);
  const audioContextRef = useRef(null);
  const testAlarmTimeoutRef = useRef(null);

  authSessionRef.current = authSession;

  useEffect(() => {
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return undefined;
    navigator.serviceWorker.register("/service-worker.js").catch((error) => {
      console.error("[CareLoop] Service worker registration failed:", error?.name || "Error");
    });
    return undefined;
  }, []);

  useEffect(() => {
    function handleInstallPrompt(event) {
      event.preventDefault();
      setInstallPrompt(event);
    }
    function handleInstalled() {
      setInstallPrompt(null);
      setInstallMessage("CareLoop has been installed on this device.");
    }
    window.addEventListener("beforeinstallprompt", handleInstallPrompt);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleInstallPrompt);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  useEffect(() => {
    function handleServiceWorkerMessage(event) {
      if (event.data?.type !== "CARELOOP_MEDICATION_PUSH" || !event.data.payload) return;
      const payload = event.data.payload;
      if (session?.role !== "patient" || session.patientId !== payload.patientId) {
        navigator.serviceWorker?.ready.then((registration) => registration.showNotification(payload.title || "Medication reminder", {
          body: payload.body || "A scheduled medicine reminder is due.",
          icon: "/careloop-icon-192.png",
          tag: payload.tag,
          actions: payload.actions,
          data: { url: payload.url || "/", actionToken: payload.actionToken || "" }
        })).catch((error) => console.error("[CareLoop] Could not display push notification:", error?.name || "Error"));
        return;
      }
      const baseKey = `${payload.medicationId}|${payload.localDate}|${payload.scheduledTime}|${payload.timezone}`;
      const snoozedAt = Date.parse(payload.snoozedUntil);
      const key = payload.snoozed
        ? `${baseKey}|snooze|${Number.isFinite(snoozedAt) ? snoozedAt : payload.snoozedUntil || ""}`
        : baseKey;
      firedOccurrencesRef.current.add(key);
      setActiveAlarms((current) => current.some((alarm) => alarm.key === key)
        ? current
        : [...current, {
            key,
            medicationId: payload.medicationId,
            medicationName: payload.medicationName || "Medication",
            dosage: payload.dosage || "",
            instructions: payload.instructions || "",
            reminderTime: payload.scheduledTime || "",
            localDate: payload.localDate,
            timezone: payload.timezone,
            actionToken: payload.actionToken || null
          }]);
    }
    navigator.serviceWorker?.addEventListener("message", handleServiceWorkerMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", handleServiceWorkerMessage);
  }, [session]);

  useEffect(() => {
    try {
      window.localStorage.setItem("careloop-alarm-settings", JSON.stringify(alarmSettings));
    } catch (error) {
      console.warn("[CareLoop] Could not save alarm preferences:", error?.name || "Error");
    }
  }, [alarmSettings]);

  useEffect(() => {
    if (session?.role !== "patient" || !session.patientId) {
      setActiveAlarms([]);
      localSnoozesRef.current = [];
      return undefined;
    }

    setActiveAlarms([]);
    localSnoozesRef.current = [];
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const storageKey = `careloop-reminder-fires-${session.userId}`;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(storageKey) || "[]");
      firedOccurrencesRef.current = new Set(Array.isArray(saved) ? saved : []);
    } catch {
      firedOccurrencesRef.current = new Set();
    }

    function checkReminders() {
      const patient = window.CareLoop?.getPatients()?.[session.patientId];
      if (!patient || !Array.isArray(patient.medications)) return;
      const now = new Date();
      const newlyDue = [];

      for (const medication of patient.medications) {
        const times = Array.isArray(medication.reminderTimes)
          ? [...new Set(medication.reminderTimes.filter(isReminderTime))]
          : [];
        for (const occurrence of getDueReminderOccurrences(now, timeZone, times)) {
          const key = `${medication.id}|${occurrence.date}|${occurrence.time}|${timeZone}`;
          if (medication.takenReminderKeys?.includes(key)) {
            firedOccurrencesRef.current.add(key);
            continue;
          }
          if (firedOccurrencesRef.current.has(key)) continue;
          firedOccurrencesRef.current.add(key);
          newlyDue.push({
            key,
            medicationId: medication.id,
            medicationName: medication.name || "Medication",
            dosage: medication.dosage || medication.dose || medication.strength || "",
            instructions: medication.englishNote || medication.prescriptionDirections || "",
            reminderTime: occurrence.time,
            localDate: occurrence.date,
            timezone: timeZone
          });
        }
      }

      if (newlyDue.length) {
        const recentKeys = [...firedOccurrencesRef.current].slice(-150);
        firedOccurrencesRef.current = new Set(recentKeys);
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify(recentKeys));
        } catch (error) {
          console.warn("[CareLoop] Could not persist reminder de-duplication state:", error?.name || "Error");
        }
        setActiveAlarms((current) => {
          const existingKeys = new Set(current.map((alarm) => alarm.key));
          return [...current, ...newlyDue.filter((alarm) => !existingKeys.has(alarm.key))];
        });
      }

      const readySnoozes = [];
      localSnoozesRef.current = localSnoozesRef.current.filter((item) => {
        if (item.dueAt <= now.getTime()) {
          readySnoozes.push(item.alarm);
          return false;
        }
        return true;
      });
      if (readySnoozes.length) {
        setActiveAlarms((current) => {
          const existingKeys = new Set(current.map((alarm) => alarm.key));
          return [...current, ...readySnoozes.filter((alarm) => !existingKeys.has(alarm.key))];
        });
      }
    }

    checkReminders();
    const timer = window.setInterval(checkReminders, 5_000);
    return () => window.clearInterval(timer);
  }, [session]);

  useEffect(() => {
    if (!activeAlarms.length && !alarmTestActive) {
      if ("vibrate" in navigator) navigator.vibrate(0);
      return undefined;
    }

    let soundTimer;
    let vibrationTimer;
    const context = audioContextRef.current;
    function playAlarmTone() {
      if (!context || context.state !== "running" || !alarmSettings.soundEnabled) return;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(880, context.currentTime);
      oscillator.frequency.setValueAtTime(660, context.currentTime + 0.18);
      gain.gain.setValueAtTime(Math.max(0.001, alarmSettings.volume * 0.18), context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.55);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.56);
    }

    if (alarmSettings.soundEnabled && context?.state === "running") {
      playAlarmTone();
      soundTimer = window.setInterval(playAlarmTone, 1_200);
    }
    if (alarmSettings.vibrationEnabled && "vibrate" in navigator) {
      navigator.vibrate([300, 180, 300]);
      vibrationTimer = window.setInterval(() => navigator.vibrate([300, 180, 300]), 1_600);
    }

    return () => {
      window.clearInterval(soundTimer);
      window.clearInterval(vibrationTimer);
      if ("vibrate" in navigator) navigator.vibrate(0);
    };
  }, [activeAlarms.length, alarmTestActive, alarmSettings, audioReady]);

  useEffect(() => () => {
    window.clearTimeout(testAlarmTimeoutRef.current);
    if ("vibrate" in navigator) navigator.vibrate(0);
    audioContextRef.current?.close();
  }, []);

  useLayoutEffect(() => {
    const source = new DOMParser().parseFromString(legacyHtml, "text/html");
    const stateScript = source.body.querySelector("script");

    source.body.querySelectorAll("script").forEach((script) => script.remove());
    workspaceRef.current.innerHTML = source.body.innerHTML;
    setQrCodeMounts({
      preview: workspaceRef.current.querySelector("#qrCodePreviewMount"),
      fullscreen: workspaceRef.current.querySelector("#qrCodeFullscreenMount")
    });
    const openErQrScanner = () => setShowErQrScanner(true);
    const scannerButtons = workspaceRef.current.querySelectorAll("[data-open-er-qr-scanner]");
    scannerButtons.forEach((button) => button.addEventListener("click", openErQrScanner));

    if (stateScript && !window.CareLoop) {
      const script = document.createElement("script");
      script.id = "careloop-workspace-script";
      script.textContent = stateScript.textContent;
      document.body.appendChild(script);
    }

    window.CareLoop?.setPersistenceHandler(async (patient, create = false, invitePassword = null) => {
      const currentSession = authSessionRef.current;
      if (!supabase || !currentSession?.user?.id) {
        throw new Error("Sign in before saving patient data.");
      }

      if (create) {
        const response = await fetch("/api/patients", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${currentSession.access_token}`
          },
          body: JSON.stringify({ patient, password: invitePassword })
        });
        const result = await response.json();
        if (!response.ok) {
          throw new Error(result.error || "Could not create this patient account.");
        }
        return;
      }

      const result = await supabase.rpc("save_patient_data", {
            p_patient_id: patient.id,
            p_data: patient
          });

      if (result.error) {
        throw result.error;
      }
    });
    window.CareLoop?.setErQrPayloadHandler?.((patient) => setErQrPayload(buildErQrPayload(patient)));

    return () => {
      window.CareLoop?.setErQrPayloadHandler?.(null);
      scannerButtons.forEach((button) => button.removeEventListener("click", openErQrScanner));
      workspaceRef.current?.replaceChildren();
    };
  }, []);

  useEffect(() => {
    if (!supabase) {
      setAuthError("Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.");
      setAuthReady(true);
      return undefined;
    }

    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (active) {
        setAuthSession(nextSession);
        setAuthReady(true);
        setAuthError("");
      }
    });

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setAuthError(getErrorMessage(error));
      }
      setAuthSession(data.session);
      setAuthReady(true);
    }).catch((error) => {
      if (active) {
        setAuthError(getErrorMessage(error));
        setAuthReady(true);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!authReady) return undefined;
    if (!authSession || !supabase) {
      setSession(null);
      setPatientCount(0);
      window.CareLoop?.hydratePatients([]);
      return undefined;
    }

    let active = true;
    setLoadingWorkspace(true);
    setAuthError("");

    async function loadWorkspace() {
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role, requested_role, username")
        .eq("id", authSession.user.id)
        .single();

      if (profileError) throw profileError;
      const expectedRole = requestedRoleRef.current;
      requestedRoleRef.current = null;
      if (expectedRole && expectedRole !== profile.role) {
        throw new Error(`This username is registered as a ${profile.role === "guide" ? "Patient Guide" : "Patient"} account.`);
      }
      if (profile.role !== "guide" && profile.role !== "patient") {
        throw new Error("This account does not have a CareLoop role.");
      }
      if (profile.role === "guide") {
        claimPasswordRef.current = null;
      }

      let patientQuery = supabase.from("patients").select("id, patient_username, data");
      let patientId = null;
      if (profile.role === "guide") {
        patientQuery = patientQuery.eq("owner_id", authSession.user.id);
      } else {
        const { data: claimedPatientId, error: claimError } = await supabase.rpc("claim_careloop_patient", {
          p_invite_password: claimPasswordRef.current
        });
        if (claimError) throw claimError;
        claimPasswordRef.current = null;
        patientId = claimedPatientId;
        patientQuery = patientQuery.eq("patient_user_id", authSession.user.id);
      }

      const { data: rows, error: patientsError } = await patientQuery.order("created_at", { ascending: true });
      if (patientsError) throw patientsError;
      if (!Array.isArray(rows)) throw new Error("The patient records response was invalid.");

      const patients = rows.map((row) => {
        if (!row.data || typeof row.data !== "object" || !Array.isArray(row.data.medications)) {
          throw new Error(`Patient profile ${row.id} has invalid data. Please contact your guide.`);
        }
        return {
          ...row.data,
          id: row.id,
          username: row.patient_username
        };
      });

      if (profile.role === "patient" && patients.length === 0) {
        throw new Error("No patient profile is linked to this username. Ask your guide to add this exact username.");
      }
      if (!active) return;

      window.CareLoop?.hydratePatients(patients);
      setPatientCount(patients.length);
      setSession({
        role: profile.role,
        userId: authSession.user.id,
        username: profile.username,
        patientId: profile.role === "patient" ? patientId : null
      });
    }

    loadWorkspace().catch((error) => {
      if (active) {
        claimPasswordRef.current = null;
        console.error("Could not load CareLoop data:", error);
        setAuthError(getErrorMessage(error));
        setSession(null);
      }
    }).finally(() => {
      if (active) setLoadingWorkspace(false);
    });

    return () => {
      active = false;
    };
  }, [authReady, authSession]);

  useEffect(() => {
    if (!session) return;
    const patients = window.CareLoop?.getPatients() || {};
    const selectedPatientId = session.role === "patient"
      ? session.patientId
      : Object.keys(patients)[0];

    if (selectedPatientId) {
      window.CareLoop?.selectPatient(selectedPatientId);
      if (session.role === "patient") {
        const patient = patients[selectedPatientId];
        const medicationId = new URLSearchParams(window.location.search).get("medicationId");
        const medicationIndex = patient?.medications?.findIndex((item) => item.id === medicationId) ?? -1;
        window.openElderFocusLayout?.(medicationIndex >= 0 ? medicationIndex : 0);
      }
    }
  }, [session]);

  async function signIn(username, password, role) {
    if (!supabase) throw new Error("Supabase is not configured.");
    requestedRoleRef.current = role;
    claimPasswordRef.current = password;
    const { error } = await supabase.auth.signInWithPassword({
      email: usernameAuthEmail(username),
      password
    });
    if (error) {
      requestedRoleRef.current = null;
      claimPasswordRef.current = null;
      throw error;
    }
  }

  async function signUp(username, password) {
    const response = await fetch("/api/auth/create-guide", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Could not create the Patient Guide account.");
    }
    return result;
  }

  async function logout() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) {
      setAuthError(getErrorMessage(error));
      return;
    }
    claimPasswordRef.current = null;
    requestedRoleRef.current = null;
    window.closeElderFocusLayout?.();
    setShowAddPatient(false);
    setShowErQrScanner(false);
    setSession(null);
  }

  function unlockAlarmAudio() {
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) return;
    if (!audioContextRef.current) audioContextRef.current = new AudioContextType();
    audioContextRef.current.resume().then(() => setAudioReady(true)).catch((error) => {
      console.warn("[CareLoop] Could not start alarm audio:", error?.name || "Error");
    });
  }

  function startAlarmTest() {
    unlockAlarmAudio();
    window.clearTimeout(testAlarmTimeoutRef.current);
    setAlarmError("");
    setAlarmTestActive(true);
    setActiveAlarms((current) => [
      ...current.filter((alarm) => !alarm.isTest),
      {
        key: "careloop-alarm-test",
        isTest: true,
        medicationName: "Alarm sound test",
        dosage: "Preferences preview",
        reminderTime: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        instructions: "This is a test. No medication record will be changed."
      }
    ]);
    testAlarmTimeoutRef.current = window.setTimeout(() => {
      setAlarmTestActive(false);
      setActiveAlarms((current) => current.filter((alarm) => !alarm.isTest));
    }, 15_000);
  }

  async function handleAlarmAction(alarm, action, snoozeMinutes = 5) {
    if (action === "dismiss-test") {
      window.clearTimeout(testAlarmTimeoutRef.current);
      setAlarmTestActive(false);
      setActiveAlarms((current) => current.filter((item) => item.key !== alarm.key));
      return;
    }

    setAlarmBusy(alarm.key);
    setAlarmError("");
    try {
      const signedPushAction = Boolean(alarm.actionToken);
      const response = await fetch(signedPushAction ? "/api/push/action" : "/api/reminders/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(signedPushAction ? {} : { Authorization: `Bearer ${authSession.access_token}` })
        },
        body: JSON.stringify(signedPushAction
          ? { token: alarm.actionToken, action }
          : {
              medicationId: alarm.medicationId,
              localDate: alarm.localDate,
              reminderTime: alarm.reminderTime,
              timezone: alarm.timezone,
              action,
              snoozeMinutes
            })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update this medication reminder.");
      if (result.patientData) window.CareLoop?.updatePatientData(session.patientId, result.patientData);
      if (action === "snooze") {
        const dueAt = Date.now() + snoozeMinutes * 60_000;
        const snoozedUntil = result.snoozedUntil || new Date(dueAt).toISOString();
        const snoozedAt = Date.parse(snoozedUntil);
        localSnoozesRef.current.push({
          dueAt,
          alarm: {
            ...alarm,
            key: `${alarm.medicationId}|${alarm.localDate}|${alarm.reminderTime}|${alarm.timezone}|snooze|${Number.isFinite(snoozedAt) ? snoozedAt : snoozedUntil}`,
            actionToken: null
          }
        });
      }
      setActiveAlarms((current) => current.filter((item) => item.key !== alarm.key));
    } catch (error) {
      setAlarmError(getErrorMessage(error));
    } finally {
      setAlarmBusy("");
    }
  }

  async function installCareLoop() {
    if (!installPrompt) {
      setInstallMessage(/iPhone|iPad|iPod/i.test(navigator.userAgent)
        ? "In Safari, tap Share, then Add to Home Screen."
        : "Open your browser menu and choose Install app or Add to Home Screen.");
      return;
    }
    try {
      await installPrompt.prompt();
      const result = await installPrompt.userChoice;
      setInstallMessage(result.outcome === "accepted" ? "CareLoop is being installed." : "Installation was not completed.");
      setInstallPrompt(null);
    } catch (error) {
      setInstallMessage(`Could not start installation: ${getErrorMessage(error)}`);
    }
  }

  async function enablePatientReminders() {
    unlockAlarmAudio();
    setPushBusy(true);
    setPushMessage("");
    setPushError("");
    try {
      if (!authSession?.access_token) {
        throw new Error("Sign in as the patient before enabling alarms.");
      }
      if (
        !window.isSecureContext ||
        !("Notification" in window) ||
        !("serviceWorker" in navigator) ||
        !("PushManager" in window)
      ) {
        throw new Error("Background alarms are not supported by this browser or connection.");
      }

      const keyResponse = await fetch("/api/push/vapid-public-key");
      const keyResult = await keyResponse.json();
      if (!keyResponse.ok || typeof keyResult.publicKey !== "string") {
        throw new Error(keyResult.error || "Background alarms are not configured.");
      }

      const permission = await window.Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error("Allow notifications in your browser settings to receive medication alarms.");
      }

      const registration = await navigator.serviceWorker.register("/service-worker.js");
      await navigator.serviceWorker.ready;
      const applicationServerKey = vapidKeyToBytes(keyResult.publicKey);
      let subscription = await registration.pushManager.getSubscription();
      let previousEndpoint = "";
      if (subscription) {
        const existingKey = subscription.options.applicationServerKey;
        const existingKeyBytes = existingKey ? new Uint8Array(existingKey) : null;
        if (!byteArraysEqual(existingKeyBytes, applicationServerKey)) {
          previousEndpoint = subscription.endpoint;
          if (!await subscription.unsubscribe()) {
            throw new Error("Could not replace the old notification subscription. Please try again.");
          }
          subscription = null;
        }
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey
        });
      }
      const saveResponse = await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSession.access_token}`
        },
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          ...(previousEndpoint ? { previousEndpoint } : {})
        })
      });
      const saveResult = await saveResponse.json();
      if (!saveResponse.ok) {
        throw new Error(saveResult.error || "Could not enable reminders on this device.");
      }
      setPushMessage("Medication alarms are enabled on this device.");
    } catch (error) {
      setPushError(getErrorMessage(error));
    } finally {
      setPushBusy(false);
    }
  }

  async function sendPatientPushTest() {
    setPushBusy(true);
    setPushMessage("");
    setPushError("");
    try {
      if (!authSession?.access_token) {
        throw new Error("Sign in as the patient before testing notifications.");
      }
      const response = await fetch("/api/push/test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authSession.access_token}`
        }
      });
      const result = await response.json();
      if (!response.ok) {
        const statusCodes = Array.isArray(result.statusCodes) && result.statusCodes.length
          ? ` Push service status: ${result.statusCodes.join(", ")}.`
          : "";
        throw new Error(`${result.error || "Could not send a test notification."}${statusCodes}`);
      }
      setPushMessage(
        `Test push accepted for ${result.sent} device${result.sent === 1 ? "" : "s"}. Check this device's notification center.`
      );
      if (result.failed || result.removed) {
        setPushMessage((message) => `${message} ${result.failed} failed; ${result.removed} expired device(s) removed.`);
      }
    } catch (error) {
      setPushError(getErrorMessage(error));
    } finally {
      setPushBusy(false);
    }
  }

  async function handlePatientAdded(patient, invitePassword) {
    await window.CareLoop.addPatient(patient, invitePassword);
    setPatientCount(Object.keys(window.CareLoop.getPatients()).length);
    setShowAddPatient(false);
    window.CareLoop.selectPatient(patient.id);
  }

  return (
    <div className="app-shell">
      {!authReady || loadingWorkspace ? (
        <main className="min-h-screen flex items-center justify-center text-darkgreen font-bold" role="status">
          Connecting to CareLoop...
        </main>
      ) : !session ? (
        <LoginPage
          authError={authError}
          hasAuthSession={Boolean(authSession)}
          onSignIn={signIn}
          onSignUp={signUp}
          onSignOut={logout}
        />
      ) : (
        <div className="session-toolbar flex flex-wrap items-center justify-between gap-3 bg-white border-b border-secondary/40 px-4 sm:px-6 py-3">
          <div>
            <p className="text-sm font-extrabold text-darkgreen">CareLoop <span className="font-semibold text-primary">/ {session.role === "guide" ? "Patient Guide" : "Patient"}</span></p>
            <p className="text-xs text-darkgreen/70">
              {session.role === "guide" ? `${patientCount} patient profiles` : "Elder care view"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {session.role === "guide" && (
              <button type="button" onClick={() => setShowAddPatient(true)} className="rounded-xl bg-primary hover:bg-hovergreen text-pure px-4 py-2.5 text-sm font-extrabold">
                + Add patient
              </button>
            )}
            {session.role === "patient" && (
              <>
                <button type="button" onClick={enablePatientReminders} disabled={pushBusy} className="rounded-xl bg-primary hover:bg-hovergreen text-pure px-4 py-2.5 text-sm font-extrabold disabled:opacity-60">
                  {pushBusy ? "Working..." : "Enable medication alarms"}
                </button>
                <button type="button" onClick={sendPatientPushTest} disabled={pushBusy} className="rounded-xl border border-primary px-3 py-2.5 text-xs font-extrabold text-darkgreen disabled:opacity-60">
                  Send test notification
                </button>
                <button type="button" onClick={() => setAlarmSettingsOpen((open) => !open)} className="rounded-xl border border-primary px-3 py-2.5 text-xs font-extrabold text-darkgreen">
                  Alarm settings
                </button>
                <button type="button" onClick={installCareLoop} className="rounded-xl border border-secondary px-3 py-2.5 text-xs font-extrabold text-darkgreen">
                  {installPrompt ? "Install CareLoop" : "Install help"}
                </button>
              </>
            )}
            <button type="button" onClick={logout} className="rounded-xl border-2 border-primary hover:bg-sage text-darkgreen px-4 py-2.5 text-sm font-bold">
              Sign out
            </button>
          </div>
          {session.role === "patient" && (pushMessage || pushError) && (
            <p className={`w-full text-xs font-bold ${pushError ? "text-emergency" : "text-primary"}`} role={pushError ? "alert" : "status"}>
              {pushError || pushMessage}
            </p>
          )}
          {session.role === "patient" && alarmSettingsOpen && (
            <section className="w-full rounded-2xl border border-secondary/60 bg-cream p-4" aria-label="Medication alarm settings">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex items-center gap-2 text-sm font-bold text-darkgreen">
                  <input type="checkbox" checked={alarmSettings.soundEnabled} onChange={(event) => setAlarmSettings((settings) => ({ ...settings, soundEnabled: event.target.checked }))} />
                  Alarm sound enabled
                </label>
                <label className="flex items-center gap-2 text-sm font-bold text-darkgreen">
                  <input type="checkbox" checked={alarmSettings.vibrationEnabled} onChange={(event) => setAlarmSettings((settings) => ({ ...settings, vibrationEnabled: event.target.checked }))} />
                  Vibration enabled (if supported)
                </label>
                <label className="flex items-center gap-3 text-sm font-bold text-darkgreen sm:col-span-2">
                  Volume
                  <input type="range" min="0" max="1" step="0.05" value={alarmSettings.volume} onChange={(event) => setAlarmSettings((settings) => ({ ...settings, volume: Number(event.target.value) }))} aria-label="Alarm volume" className="w-full accent-primary" />
                </label>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button type="button" onClick={startAlarmTest} className="rounded-xl bg-primary px-4 py-2.5 text-sm font-extrabold text-pure">Test alarm</button>
                <p className="text-xs text-darkgreen/75">Tap to unlock audio; the test stops automatically after 15 seconds.</p>
              </div>
              {installMessage && <p className="mt-3 text-xs font-bold text-primary" role="status">{installMessage}</p>}
              <p className="mt-2 text-xs leading-relaxed text-darkgreen/70">For iPhone/iPad, use Safari Share → Add to Home Screen. On Android Chrome, use the browser menu → Install app. Installation and push require HTTPS.</p>
            </section>
          )}
        </div>
      )}

      {authReady && !loadingWorkspace && session?.role === "guide" && patientCount === 0 && (
        <main className="mx-auto max-w-xl px-4 py-16 text-center">
          <section className="rounded-3xl border border-secondary/50 bg-pure p-8 shadow-soft">
            <h1 className="text-2xl font-extrabold text-darkgreen">No patient profiles yet</h1>
            <p className="mt-2 text-sm text-darkgreen/75">Add a patient and use the username they will use to create their account.</p>
            <button type="button" onClick={() => setShowAddPatient(true)} className="mt-5 rounded-xl bg-primary px-5 py-3 font-extrabold text-pure hover:bg-hovergreen">
              + Add patient
            </button>
          </section>
        </main>
      )}

      <div
        ref={workspaceRef}
        hidden={!authReady || loadingWorkspace || (session?.role === "guide" && patientCount === 0)}
        className={`legacy-workspace ${!session ? "logged-out" : session.role === "patient" ? "patient-session" : "guide-session"}`}
      />

      {erQrPayload && qrCodeMounts.preview && createPortal(
        <QRCodeSVG value={erQrPayload} size={80} fgColor="#26352C" level="M" title="Active patient ER pass QR code" />,
        qrCodeMounts.preview
      )}
      {erQrPayload && qrCodeMounts.fullscreen && createPortal(
        <QRCodeSVG value={erQrPayload} size={224} fgColor="#26352C" level="M" title="Active patient ER doctor scan pass QR code" />,
        qrCodeMounts.fullscreen
      )}

      {showAddPatient && session?.role === "guide" && (
        <AddPatientDialog
          onClose={() => setShowAddPatient(false)}
          onPatientAdded={handlePatientAdded}
        />
      )}
      {showErQrScanner && session && (
        <ErQrScannerModal
          onClose={() => setShowErQrScanner(false)}
          demoPayload={erQrPayload}
        />
      )}
      {session?.role === "patient" && (
        <MedicationAlarmDialog
          alarms={activeAlarms}
          onAction={handleAlarmAction}
          busy={alarmBusy}
          error={alarmError}
        />
      )}
    </div>
  );
}
