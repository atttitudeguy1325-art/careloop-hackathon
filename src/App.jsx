import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, LazyMotion, MotionConfig, animate, domLayout, m, useReducedMotion } from "motion/react";
import { createPortal } from "react-dom";
import legacyHtml from "../main.html?raw";
import ErQrScannerModal from "./components/ErQrScannerModal";
import EmergencyStatusPanel from "./components/EmergencyStatusPanel";
import CareLoopLogo from "./components/CareLoopLogo";
import LandingPage from "./components/LandingPage";
import LanguageSelect from "./components/LanguageSelect";
import { modalMotion, MotionDialog, MotionDisclosure, MotionFeedback, MotionPopover, MotionSuccessPulse, ProgressSpinner } from "./components/MotionPrimitives";
import { localeForLanguage, normalizeLanguage, observeDocumentTranslations, translateText } from "./i18n/translations";
import { QRCodeSVG } from "qrcode.react";
import { isSupabaseConfigured, supabase } from "./supabase";
import {
  getDueReminderOccurrences,
  getDoseOccurrenceProgress,
  isReminderTime
} from "../shared/medication-reminders.js";

function getErrorMessage(error) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function pulseSuccessElement(element) {
  if (!element) return;
  element.classList.remove("success-pulse");
  void element.offsetWidth;
  element.classList.add("success-pulse");
  element.addEventListener("animationend", () => element.classList.remove("success-pulse"), { once: true });
}

async function parseApiResponse(response) {
  if (!response.headers.get("content-type")?.includes("application/json")) {
    if (response.status === 404) {
      throw new Error("The CareLoop API route returned 404. Check that Vercel deployed this repository's API handler from the project root.");
    }
    if (response.status === 502 || response.status === 504) {
      throw new Error(`The CareLoop API did not finish the request (HTTP ${response.status}). Please try again; if this was registration, check whether you can sign in before resubmitting.`);
    }
    throw new Error(`The server returned ${response.status}. Check that the CareLoop API is deployed.`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("The server returned an invalid API response.");
  }
}

function usernameAuthEmail(username) {
  return `${username.trim().toLowerCase()}@login.careloop.invalid`;
}

function getIncomingErPassPayload() {
  if (typeof window === "undefined" || !window.location.hash.startsWith("#/er-pass?")) return "";
  return `${window.location.origin}${window.location.pathname}${window.location.hash}`;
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
      volume: Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : 0.7,
      tone: ["classic", "gentle", "chime", "pulse"].includes(saved.tone) ? saved.tone : "pulse"
    };
  } catch {
    return { soundEnabled: true, vibrationEnabled: true, volume: 0.7, tone: "pulse" };
  }
}

const ALARM_TONES = [
  { id: "classic", label: "Classic", description: "Alternating clear two-note alarm" },
  { id: "gentle", label: "Gentle", description: "Soft, lower-pitched chime" },
  { id: "chime", label: "Chime", description: "Three rising bell-like notes" },
  { id: "pulse", label: "Gentle chimes", description: "CareLoop supplied chime recording" }
];

function normalizeAlarmSettings(value, fallback = {
  soundEnabled: true,
  vibrationEnabled: true,
  volume: 0.7,
  tone: "pulse"
}) {
  const saved = value && typeof value === "object" ? value : {};
  return {
    soundEnabled: typeof saved.soundEnabled === "boolean" ? saved.soundEnabled : fallback.soundEnabled,
    vibrationEnabled: typeof saved.vibrationEnabled === "boolean" ? saved.vibrationEnabled : fallback.vibrationEnabled,
    volume: Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : fallback.volume,
    tone: ALARM_TONES.some((tone) => tone.id === saved.tone) ? saved.tone : fallback.tone
  };
}

function playToneSequence(context, toneId, volume) {
  const sequences = {
    classic: [{ frequency: 880, duration: 0.22 }, { frequency: 660, duration: 0.22 }],
    gentle: [{ frequency: 523, duration: 0.28, type: "triangle" }, { frequency: 587, duration: 0.34, type: "triangle" }],
    chime: [{ frequency: 523, duration: 0.2, type: "triangle" }, { frequency: 659, duration: 0.2, type: "triangle" }, { frequency: 784, duration: 0.36, type: "triangle" }],
    pulse: [{ frequency: 988, duration: 0.16, type: "square" }, { frequency: 784, duration: 0.16, type: "square" }, { frequency: 988, duration: 0.16, type: "square" }]
  };
  let startAt = context.currentTime;
  for (const note of sequences[toneId] || sequences.classic) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const endAt = startAt + note.duration;
    oscillator.type = note.type || "sine";
    oscillator.frequency.setValueAtTime(note.frequency, startAt);
    gain.gain.setValueAtTime(Math.max(0.001, Math.min(0.85, volume * 0.85)), startAt);
    gain.gain.exponentialRampToValueAtTime(0.001, endAt);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(startAt);
    oscillator.stop(endAt + 0.02);
    startAt = endAt + 0.06;
  }
}

function AlarmSettingsDialog({
  settings,
  onSettingsChange,
  onPreview,
  onTest,
  onClose,
  message,
  messageIsError,
  audioSupported
}) {
  const selectedTone = ALARM_TONES.find((tone) => tone.id === settings.tone) || ALARM_TONES[0];

  return (
    <MotionDialog
      className="fixed inset-0 z-[90] flex items-center justify-center bg-darkgreen/70 p-3 sm:p-6"
      panelClassName="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-3xl bg-pure p-5 shadow-2xl sm:p-7"
      panelProps={{
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "alarm-settings-title"
      }}
    >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-extrabold uppercase tracking-wide text-primary">Personalize reminders</p>
            <h2 id="alarm-settings-title" className="mt-1 text-2xl font-extrabold text-darkgreen">Alarm settings</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close alarm settings" className="rounded-xl border border-secondary px-3 py-2 font-bold text-darkgreen">Close</button>
        </div>

        <div className="mt-5">
          <label htmlFor="alarm-default-tone" className="block text-sm font-extrabold text-darkgreen">Default alarm tone</label>
          <select
            id="alarm-default-tone"
            value={settings.tone}
            onChange={(event) => onSettingsChange({ ...settings, tone: event.target.value })}
            className="mt-2 w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3 font-bold text-darkgreen"
          >
            {ALARM_TONES.map((tone) => <option key={tone.id} value={tone.id}>{tone.label}</option>)}
          </select>
          <p className="mt-2 text-xs text-darkgreen/70">{selectedTone.description}</p>
          <button type="button" onClick={() => onPreview(settings.tone)} disabled={!audioSupported} className="mt-3 rounded-xl border border-primary px-4 py-2.5 text-sm font-bold text-darkgreen disabled:opacity-50">
            Preview selected tone
          </button>
        </div>

        <MotionDisclosure className="mt-5" summary="Sound, vibration and volume">
          <div className="mt-3 grid gap-4 rounded-2xl bg-cream p-4">
            <label className="flex items-center gap-3 text-sm font-bold text-darkgreen">
              <input type="checkbox" checked={settings.soundEnabled} onChange={(event) => onSettingsChange({ ...settings, soundEnabled: event.target.checked })} className="accent-primary" />
              Alarm sound enabled
            </label>
            <label className="flex items-center gap-3 text-sm font-bold text-darkgreen">
              <input type="checkbox" checked={settings.vibrationEnabled} onChange={(event) => onSettingsChange({ ...settings, vibrationEnabled: event.target.checked })} className="accent-primary" />
              Vibration enabled where supported
            </label>
            <label className="flex items-center gap-3 text-sm font-bold text-darkgreen">
              Volume
              <input type="range" min="0" max="1" step="0.05" value={settings.volume} onChange={(event) => onSettingsChange({ ...settings, volume: Number(event.target.value) })} aria-label="Alarm volume" className="w-full accent-primary" />
            </label>
          </div>
        </MotionDisclosure>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button type="button" onClick={onTest} className="rounded-xl bg-primary px-4 py-3 font-extrabold text-pure">Test current alarm</button>
          {!audioSupported && <p className="text-sm text-darkgreen/70">This browser does not support Web Audio. Push notification sounds are controlled by your device.</p>}
          {audioSupported && <p className="text-sm text-darkgreen/70">Volume applies to in-app alarms.</p>}
        </div>
        <AnimatePresence initial={false}>
          {message && <MotionFeedback key="alarm-settings-message" role={messageIsError ? "alert" : "status"} className={`mt-4 rounded-xl px-3 py-2.5 text-sm font-bold ${messageIsError ? "bg-red-50 text-emergency" : "bg-sage text-primary"}`}>{message}</MotionFeedback>}
        </AnimatePresence>
        <MotionDisclosure className="mt-4" summary="Device setup and playback notes">
          <div className="mt-2 space-y-2 text-xs leading-relaxed text-darkgreen/65">
            <p>The selected tone and preferences save to this patient profile. Browser or operating-system settings may override sound and vibration, especially in the background.</p>
            <p>For iPhone/iPad, use Safari Share → Add to Home Screen. On Android Chrome, use the browser menu → Install app. Installation and push require HTTPS.</p>
          </div>
        </MotionDisclosure>
    </MotionDialog>
  );
}

function MedicationAlarmDialog({ alarms, onAction, busy, error }) {
  if (!alarms.length) return null;

  return (
    <MotionDialog
      className="fixed inset-0 z-[100] flex items-center justify-center bg-darkgreen/75 p-3 sm:p-6"
      panelClassName="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl border-4 border-emergency bg-pure p-5 shadow-2xl sm:p-7"
      panelProps={{
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "medication-alarm-title"
      }}
    >
        <p className="text-sm font-extrabold uppercase tracking-wide text-emergency">Medication alarm</p>
        <h2 id="medication-alarm-title" className="mt-1 text-2xl font-extrabold text-darkgreen">A dose is due</h2>
        <p className="mt-2 text-sm text-darkgreen/75">Acknowledge each reminder to stop the repeating alarm.</p>
        <div className="mt-5 divide-y divide-secondary/70">
          {alarms.map((alarm) => (
            <article key={alarm.key} className="py-4 first:pt-0">
              <h3 className="text-lg font-extrabold text-darkgreen">{alarm.medicationName}</h3>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-darkgreen">
                <dt className="font-bold">Dosage</dt><dd>{alarm.dosage || "As prescribed"}</dd>
                <dt className="font-bold">Scheduled</dt><dd>{alarm.reminderTime}</dd>
                {alarm.instructions && <><dt className="font-bold">Instructions</dt><dd>{alarm.instructions}</dd></>}
              </dl>
              {alarm.isTest ? (
                <button type="button" onClick={() => onAction(alarm, "dismiss-test")} className="mt-4 w-full rounded-xl border-2 border-primary px-4 py-3 font-extrabold text-darkgreen">Stop test alarm</button>
              ) : (
                <div className="mt-4">
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "taken")} className="rounded-xl bg-primary px-3 py-3 font-extrabold text-pure disabled:opacity-60">
                      {busy === alarm.key ? "Saving..." : "Taken"}
                    </button>
                    <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "snooze", 5)} className="rounded-xl border border-primary px-3 py-3 font-bold text-darkgreen disabled:opacity-60">Snooze 5 min</button>
                  </div>
                  {busy === alarm.key && (
                    <p className="mt-2 flex items-center gap-2 text-sm font-bold text-darkgreen" role="status" aria-busy="true">
                      <ProgressSpinner /> Saving reminder…
                    </p>
                  )}
                  <MotionDisclosure className="mt-3" summary="More options">
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "snooze", 10)} className="rounded-xl border border-secondary px-3 py-2.5 text-sm font-bold text-darkgreen disabled:opacity-60">Snooze 10 min</button>
                      <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "snooze", 15)} className="rounded-xl border border-secondary px-3 py-2.5 text-sm font-bold text-darkgreen disabled:opacity-60">Snooze 15 min</button>
                      <button type="button" disabled={busy === alarm.key} onClick={() => onAction(alarm, "dismiss")} className="col-span-2 rounded-xl border border-emergency px-3 py-2.5 text-sm font-bold text-emergency disabled:opacity-60">Dismiss this reminder</button>
                    </div>
                  </MotionDisclosure>
                </div>
              )}
            </article>
          ))}
        </div>
        <AnimatePresence initial={false}>
          {error && <MotionFeedback key="medication-alarm-error" role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm font-bold text-emergency">{error}</MotionFeedback>}
        </AnimatePresence>
    </MotionDialog>
  );
}

function LoginPage({ authError, hasAuthSession, onSignIn, onSignUp, onSignOut, onBackToLanding, showLandingLink, uiLanguage, onLanguageChange }) {
  const prefersReducedMotion = useReducedMotion();
  const [role, setRole] = useState("guide");
  const [mode, setMode] = useState("sign-in");
  const [username, setUsername] = useState("");
  const [guideUsername, setGuideUsername] = useState("");
  const [password, setPassword] = useState("");
  const [caretakerPhone, setCaretakerPhone] = useState("");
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
        await onSignUp(username.trim().toLowerCase(), password, caretakerPhone.trim());
        setNotice("Patient Guide account created. Sign in with your username and password.");
        setCaretakerPhone("");
        setMode("sign-in");
      } else {
        await onSignIn(username.trim().toLowerCase(), password, role, guideUsername.trim().toLowerCase());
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
      <div className="app-shell-editorial-panel" aria-hidden="true">
        <span className="app-shell-editorial-heading">Care, connected.</span>
        <span className="app-shell-editorial-copy">A calmer way to coordinate everyday care for the people who matter.</span>
      </div>
      <section className="login-card w-full max-w-md bg-pure rounded-3xl border border-secondary/50 shadow-soft p-6 sm:p-8">
        <div className="mb-4 flex items-center justify-between gap-3">
          {showLandingLink ? (
            <button type="button" onClick={onBackToLanding} className="login-back-link">
              <span aria-hidden="true">←</span> Back to CareLoop
            </button>
          ) : <span />}
          <LanguageSelect value={uiLanguage} onChange={onLanguageChange} />
        </div>
        <div className="login-intro text-center mb-7">
          <m.div
            className="login-brand-mark mx-auto h-20 w-20 rounded-2xl bg-sage flex items-center justify-center sm:h-24 sm:w-24"
            initial={prefersReducedMotion ? false : { clipPath: "inset(0 100% 0 0)" }}
            animate={{ clipPath: "inset(0 0% 0 0)" }}
            transition={{ duration: 0.42, ease: [0.22, 0.61, 0.36, 1] }}
          >
            <CareLoopLogo className="login-brand-logo h-16 w-16 sm:h-20 sm:w-20" />
          </m.div>
          <m.h1
            className="text-3xl font-extrabold text-darkgreen mt-4"
            initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.26, delay: 0.08 }}
          >
            Welcome to CareLoop
          </m.h1>
          <p className="text-sm text-darkgreen/75 mt-2">Sign in to your care workspace</p>
        </div>

        <div>
          <p className="mb-2 text-sm font-bold text-darkgreen">
            {mode === "sign-up" ? "Create account type" : "Account type"}
          </p>
          <LayoutGroup id="account-role-switch">
            <div className="login-role-switch grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-sage mb-6" role="group" aria-label="Account type">
              <button
                type="button"
                onClick={() => { setRole("guide"); setError(""); }}
                className={`relative isolate rounded-xl px-3 py-3 text-sm font-extrabold transition ${role === "guide" ? "text-pure" : "text-darkgreen hover:bg-pure/60"}`}
                aria-pressed={role === "guide"}
              >
                {role === "guide" && <m.span layoutId="selected-account-role" className="login-role-indicator" aria-hidden="true" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                <span className="relative z-10">Patient Guide</span>
              </button>
              <button
                type="button"
                onClick={() => { setRole("patient"); setError(""); }}
                className={`relative isolate rounded-xl px-3 py-3 text-sm font-extrabold transition ${role === "patient" ? "text-pure" : "text-darkgreen hover:bg-pure/60"}`}
                aria-pressed={role === "patient"}
              >
                {role === "patient" && <m.span layoutId="selected-account-role" className="login-role-indicator" aria-hidden="true" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                <span className="relative z-10">Patient</span>
              </button>
            </div>
          </LayoutGroup>
        </div>

        <m.div layout className="login-role-transition-container" transition={{ layout: { type: "spring", stiffness: 360, damping: 34 } }}>
          <AnimatePresence mode="wait" initial={false}>
          <m.div
            key={`${mode}-${role}`}
            className="login-role-transition"
            initial={{
              opacity: 0,
              x: prefersReducedMotion ? 0 : role === "patient" ? 12 : -12,
              filter: prefersReducedMotion ? "blur(0px)" : "blur(5px)"
            }}
            animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
            exit={{
              opacity: 0,
              x: prefersReducedMotion ? 0 : role === "patient" ? -8 : 8,
              filter: prefersReducedMotion ? "blur(0px)" : "blur(3px)"
            }}
            transition={{ duration: 0.2, ease: [0.22, 0.61, 0.36, 1] }}
          >
          {mode === "sign-up" && role === "patient" ? (
            <div className="rounded-2xl bg-sage border border-secondary/50 p-4 text-sm leading-relaxed text-darkgreen">
              Patient accounts can only be created by a Patient Guide. Ask your guide to add you from their account.
            </div>
          ) : (
          <form onSubmit={submit} className="space-y-4">
          {role === "patient" && (
            <label className="block space-y-1.5">
              <span className="text-sm font-bold text-darkgreen">Patient Guide username</span>
              <input
                autoComplete="username"
                required
                minLength={3}
                maxLength={30}
                pattern={"[a-zA-Z0-9._\\-]{3,30}"}
                value={guideUsername}
                onChange={(event) => setGuideUsername(event.target.value)}
                className="w-full rounded-xl border border-secondary/60 px-4 py-3 bg-cream"
                placeholder="The Guide who created this patient account"
              />
            </label>
          )}
          <label className="block space-y-1.5">
            <span className="text-sm font-bold text-darkgreen">{role === "guide" ? "Guide username" : "Patient username"}</span>
            <input
              autoComplete="username"
              required
              minLength={3}
              maxLength={30}
              pattern={"[a-zA-Z0-9._\\-]{3,30}"}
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
          {mode === "sign-up" && role === "guide" && (
            <label className="block space-y-1.5">
              <span className="text-sm font-bold text-darkgreen">Caretaker phone number *</span>
              <input
                type="tel"
                autoComplete="tel"
                required
                maxLength={20}
                value={caretakerPhone}
                onChange={(event) => setCaretakerPhone(event.target.value)}
                className="w-full rounded-xl border border-secondary/60 px-4 py-3 bg-cream"
                placeholder="e.g. +919876543210"
              />
              <span className="block text-[11px] text-darkgreen/65">
                Used when a patient requests a caretaker call. Calls are simulated unless Twilio is configured; no ambulance is booked.
              </span>
            </label>
          )}

          {(error || authError) && (
            <p id="loginFormError" role="alert" className="rounded-xl bg-red-50 text-emergency px-3 py-2.5 text-sm font-bold">
              {error || authError}
            </p>
          )}
          {notice && (
            <MotionSuccessPulse className="rounded-xl">
              <p role="status" className="rounded-xl bg-sage px-3 py-2.5 text-sm font-bold text-darkgreen">{notice}</p>
            </MotionSuccessPulse>
          )}

          <button type="submit" aria-busy={saving} aria-describedby={error || (!isSupabaseConfigured && authError) ? "loginFormError" : undefined} disabled={saving || !isSupabaseConfigured} className="w-full rounded-xl bg-primary hover:bg-hovergreen text-pure font-extrabold py-3.5 transition disabled:opacity-60">
            {saving && <ProgressSpinner className="mr-2 align-[-.15em]" />}
            {saving ? "Please wait..." : mode === "sign-up" ? "Create Patient Guide account" : `Sign in as ${role === "guide" ? "Patient Guide" : "Patient"}`}
          </button>
          </form>
          )}
          </m.div>
          </AnimatePresence>
        </m.div>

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
    const profileDetails = event.currentTarget.querySelector(".patient-profile-details");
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
      setError("A patient with this username already exists under your Guide account.");
      return;
    }

    const allergies = String(formData.get("allergies") || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const selectedAllergyStatus = String(formData.get("allergyStatus") || "not_provided");
    if (selectedAllergyStatus === "none_known" && allergies.length) {
      profileDetails.open = true;
      setError("Remove the listed allergies or choose the recorded-allergy status.");
      return;
    }
    if (selectedAllergyStatus === "recorded" && !allergies.length) {
      profileDetails.open = true;
      setError("Enter at least one allergy or choose another allergy status.");
      return;
    }
    const guidePhone = String(formData.get("guidePhone") || "").trim();
    if (guidePhone && !/^\+?[\d()\s.-]{7,24}$/.test(guidePhone)) {
      profileDetails.open = true;
      setError("Enter a valid guide phone number or leave it blank.");
      return;
    }

    const patient = {
      id: crypto.randomUUID(),
      username,
      fullName: `${name} (${age})`,
      shortName: name,
      teluguName: String(formData.get("teluguName") || "").trim(),
      preferredLanguage: String(formData.get("preferredLanguage") || "en").trim().toLowerCase(),
      caretakerName: String(formData.get("caretakerName") || "").trim(),
      caretakerPhone: String(formData.get("caretakerPhone") || "").trim(),
      age,
      bloodGroup: String(formData.get("bloodGroup") || "Not recorded"),
      conditions: String(formData.get("conditions") || "").trim() || "Not recorded",
      allergies,
      allergyStatus: allergies.length ? "recorded" : selectedAllergyStatus,
      guideName: String(formData.get("guideName") || "").trim(),
      guidePhone,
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
    <MotionDialog
      className="fixed inset-0 z-50 bg-darkgreen/65 backdrop-blur-sm flex items-center justify-center p-4 overflow-hidden"
      overlayProps={{ role: "presentation", onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); } }}
      panelClassName="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-cream shadow-soft p-5 sm:p-7 my-auto"
      panelProps={{ role: "dialog", "aria-modal": "true", "aria-labelledby": "add-patient-heading" }}
    >
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <p className="text-xs uppercase tracking-wider font-extrabold text-primary">Patient Guide</p>
            <h2 id="add-patient-heading" className="text-2xl font-extrabold text-darkgreen mt-1">Add a patient</h2>
            <p className="text-sm text-darkgreen/70 mt-1">Create a separate login and care profile for a patient in your Guide account.</p>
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
            <span className="text-sm font-bold">Patient username *</span>
            <input name="username" required minLength={3} maxLength={30} autoComplete="off" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Patient password *</span>
            <input name="patientPassword" type="password" required minLength={6} autoComplete="new-password" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-bold">Preferred language (for AI calls) *</span>
            <select name="preferredLanguage" defaultValue="te" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3">
              <option value="te">Telugu (తెలుగు)</option>
              <option value="en">English</option>
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="ta">Tamil (தமிழ்)</option>
              <option value="kn">Kannada (ಕನ್ನಡ)</option>
              <option value="ml">Malayalam (മലയാളം)</option>
              <option value="mr">Marathi (मराठी)</option>
              <option value="bn">Bengali (বাংলা)</option>
            </select>
          </label>
          <details className="patient-profile-details sm:col-span-2">
            <summary>Health and care details <span>Optional</span></summary>
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Blood group</span>
                <select name="bloodGroup" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3">
                  <option>Not recorded</option>
                  <option>O+ve</option><option>O-ve</option><option>A+ve</option><option>A-ve</option>
                  <option>B+ve</option><option>B-ve</option><option>AB+ve</option><option>AB-ve</option>
                </select>
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Health conditions</span>
                <input name="conditions" maxLength={160} placeholder="e.g. BP, diabetes" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Allergy information status</span>
                <select name="allergyStatus" defaultValue="not_provided" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3">
                  <option value="not_provided">Not provided / not yet confirmed</option>
                  <option value="none_known">No known allergies — confirmed with the patient</option>
                  <option value="recorded">Known allergies listed below</option>
                </select>
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Known allergies (comma-separated)</span>
                <input name="allergies" maxLength={240} placeholder="e.g. Penicillin, Ibuprofen" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Caretaker name</span>
                <input name="caretakerName" maxLength={80} placeholder="e.g. Ramesh (Son)" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Caretaker phone (for AI emergency call)</span>
                <input name="caretakerPhone" type="tel" maxLength={20} placeholder="e.g. +919876543210" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Name in Telugu (optional)</span>
                <input name="teluguName" maxLength={80} className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-bold">Guide name (optional)</span>
                <input name="guideName" maxLength={100} className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
              <label className="block space-y-1.5 sm:col-span-2">
                <span className="text-sm font-bold">Guide phone (optional)</span>
                <input name="guidePhone" type="tel" maxLength={24} autoComplete="tel" className="w-full rounded-xl border border-secondary/60 bg-pure px-4 py-3" />
              </label>
            </div>
          </details>

          <AnimatePresence initial={false}>
            {error && <MotionFeedback id="addPatientError" key="add-patient-error" role="alert" className="sm:col-span-2 rounded-xl bg-red-50 text-emergency px-3 py-2.5 text-sm font-bold">{error}</MotionFeedback>}
          </AnimatePresence>
          <div className="care-form-actions sm:col-span-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-xl border-2 border-primary px-4 py-3 font-bold text-darkgreen hover:bg-sage">Cancel</button>
            <button type="submit" aria-busy={saving} aria-describedby={error ? "addPatientError" : undefined} disabled={saving} className="rounded-xl bg-primary px-5 py-3 font-extrabold text-pure hover:bg-hovergreen disabled:opacity-60">
              {saving && <ProgressSpinner className="mr-2 align-[-.15em]" />}
              {saving ? "Saving..." : "Create patient"}
            </button>
          </div>
        </form>
    </MotionDialog>
  );
}

function DuplicateReplacementDialog({ medicineName, onCancel, onConfirm }) {
  return (
    <MotionDialog
      className="fixed inset-0 z-[140] flex items-center justify-center bg-darkgreen/65 p-3 sm:p-6"
      panelClassName="w-full max-w-md rounded-3xl border-2 border-emergency bg-pure p-5 shadow-2xl sm:p-7"
      panelProps={{
        role: "alertdialog",
        "aria-modal": "true",
        "aria-labelledby": "duplicate-replacement-heading",
        "aria-describedby": "duplicate-replacement-description"
      }}
    >
      <p className="text-xs font-extrabold uppercase tracking-wider text-emergency">Replace medicine</p>
      <h2 id="duplicate-replacement-heading" className="mt-1 text-xl font-extrabold text-darkgreen">Replace the existing schedule?</h2>
      <p id="duplicate-replacement-description" className="mt-3 text-sm leading-relaxed text-darkgreen/75">
        Replace {medicineName}&apos;s schedule, reminder times, and tablet count with the details from this strip? This cannot be undone.
      </p>
      <div className="care-form-actions mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onCancel} className="min-h-12 rounded-xl border border-secondary px-4 py-3 font-bold text-darkgreen hover:bg-sage">
          Keep current schedule
        </button>
        <button type="button" onClick={onConfirm} className="min-h-12 rounded-xl bg-emergency px-4 py-3 font-extrabold text-pure hover:opacity-90">
          Replace medicine
        </button>
      </div>
    </MotionDialog>
  );
}

export default function App() {
  const prefersReducedMotion = useReducedMotion();
  const workspaceRef = useRef(null);
  const uiLanguageRef = useRef("te");
  const authSessionRef = useRef(null);
  const workspaceSessionRef = useRef(null);
  const requestedRoleRef = useRef(null);
  const claimPasswordRef = useRef(null);
  const [authSession, setAuthSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [session, setSession] = useState(null);
  const [loginVisible, setLoginVisible] = useState(() => Boolean(getIncomingErPassPayload()));
  const [authError, setAuthError] = useState("");
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [showAddPatient, setShowAddPatient] = useState(false);
  const [showPermissionSetup, setShowPermissionSetup] = useState(false);
  const [locationPermissionMessage, setLocationPermissionMessage] = useState("");
  const [incomingErPassPayload, setIncomingErPassPayload] = useState(getIncomingErPassPayload);
  const [showErQrScanner, setShowErQrScanner] = useState(false);
  const [erQrPayload, setErQrPayload] = useState("");
  const [erQrReadyVersion, setErQrReadyVersion] = useState(0);
  const [erQrPassStatus, setErQrPassStatus] = useState("");
  const [erQrPassExpiresAt, setErQrPassExpiresAt] = useState("");
  const [qrCodeMounts, setQrCodeMounts] = useState({ preview: null, fullscreen: null });
  const [patientCount, setPatientCount] = useState(0);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [pushError, setPushError] = useState("");
  const [uiLanguage, setUiLanguage] = useState(() => {
    try {
      return normalizeLanguage(
        localStorage.getItem("careloopUiLanguage") ||
        localStorage.getItem("careloopElderLanguage") ||
        "te"
      );
    } catch {
      return "te";
    }
  });
  uiLanguageRef.current = uiLanguage;

  function changeUiLanguage(language) {
    const normalizedLanguage = normalizeLanguage(language);
    setUiLanguage(normalizedLanguage);
    document.documentElement.lang = normalizedLanguage;
    document.title = translateText("CareLoop — Everyday care, more connected", normalizedLanguage);
    try {
      localStorage.setItem("careloopUiLanguage", normalizedLanguage);
      localStorage.setItem("careloopElderLanguage", normalizedLanguage);
    } catch {
      // Language remains selected for this page view if storage is unavailable.
    }
  }

  useEffect(() => {
    document.documentElement.lang = uiLanguage;
    document.title = translateText("CareLoop — Everyday care, more connected", uiLanguage);
    window.CareLoop?.setLanguage?.(uiLanguage);
    document.dispatchEvent(new Event("careloop:languagechange"));
  }, [uiLanguage]);

  useEffect(() => observeDocumentTranslations(document.body, () => uiLanguageRef.current), []);

  useEffect(() => {
    if (incomingErPassPayload) setShowErQrScanner(true);
  }, [incomingErPassPayload]);

  useEffect(() => {
    if (session?.role === "patient") {
      setShowPermissionSetup(true);
      setLocationPermissionMessage("");
    } else {
      setShowPermissionSetup(false);
    }
  }, [session?.userId, session?.role]);
  const [activeAlarms, setActiveAlarms] = useState([]);
  const [alarmSettings, setAlarmSettings] = useState(loadAlarmSettings);
  const [alarmSettingsOpen, setAlarmSettingsOpen] = useState(false);
  const [alarmSettingsReadyFor, setAlarmSettingsReadyFor] = useState("");
  const [alarmSettingsDirty, setAlarmSettingsDirty] = useState(false);
  const [alarmSettingsSaveState, setAlarmSettingsSaveState] = useState("");
  const [alarmSettingsSaveError, setAlarmSettingsSaveError] = useState(false);
  const [alarmBusy, setAlarmBusy] = useState("");
  const [alarmError, setAlarmError] = useState("");
  const [alarmTestActive, setAlarmTestActive] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [duplicateReplacementName, setDuplicateReplacementName] = useState("");
  const firedOccurrencesRef = useRef(new Set());
  const localSnoozesRef = useRef([]);
  const audioContextRef = useRef(null);
  const alarmSampleBufferRef = useRef(null);
  const alarmSamplePlaybackRef = useRef(null);
  const erQrPassCacheRef = useRef(new Map());
  const erQrPassRequestsRef = useRef(new Map());
  const testAlarmTimeoutRef = useRef(null);
  const preferenceSaveSequenceRef = useRef(0);
  const preferenceSaveQueueRef = useRef(Promise.resolve());
  const duplicateReplacementResolverRef = useRef(null);
  const legacyModalAnimationsRef = useRef(new WeakMap());
  const [emergencyState, setEmergencyState] = useState({ open: false, loading: false, emergency: null, error: "" });
  const [caretakerNotifications, setCaretakerNotifications] = useState([]);
  const acknowledgedCaretakerNotificationsRef = useRef(new Set());
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  const [largeText, setLargeText] = useState(() => document.documentElement.classList.contains("large-text"));
  const emergencyInFlightRef = useRef(false);

  authSessionRef.current = authSession;
  workspaceSessionRef.current = session;

  useEffect(() => {
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return undefined;
    navigator.serviceWorker.register("/service-worker.js").catch((error) => {
      console.error("[CareLoop] Service worker registration failed:", error?.name || "Error");
    });
    return undefined;
  }, []);

  useEffect(() => {
    function handleServiceWorkerMessage(event) {
      if (event.data?.type !== "CARELOOP_MEDICATION_PUSH" || !event.data.payload) return;
      const payload = event.data.payload;
      if (session?.role !== "patient" || session.patientId !== payload.patientId) {
        navigator.serviceWorker?.ready.then((registration) => registration.showNotification(payload.title || "Medication reminder", {
          body: payload.body || "A scheduled medicine reminder is due.",
          icon: "/careloop-logo-v3.png",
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
    if (authSession?.user) return;
    erQrPassCacheRef.current.clear();
    erQrPassRequestsRef.current.clear();
    setErQrPayload("");
    setErQrPassExpiresAt("");
    setErQrPassStatus("");
  }, [authSession]);

  useEffect(() => {
    const status = workspaceRef.current?.querySelector("#qrPassStatus");
    const isBusy = erQrPassStatus.startsWith("Preparing");
    if (status) {
      status.textContent = erQrPassStatus;
      status.setAttribute("aria-busy", String(isBusy));
    }
    workspaceRef.current?.querySelector("#qrGeneratePassButton")?.setAttribute("aria-busy", String(isBusy));
  }, [erQrPassStatus]);

  useLayoutEffect(() => {
    const enlargeButton = workspaceRef.current?.querySelector("#enlargeQrButton");
    const preview = workspaceRef.current?.querySelector("#qrPassPreview");
    if (enlargeButton) enlargeButton.hidden = !erQrPayload;
    if (preview) {
      preview.hidden = !erQrPayload;
      preview.classList.toggle("hidden", !erQrPayload);
    }
  }, [erQrPayload]);

  useEffect(() => {
    if (!erQrPassExpiresAt) return undefined;
    let expired = false;
    const updateCountdown = () => {
      const remaining = Math.max(0, Date.parse(erQrPassExpiresAt) - Date.now());
      const minutes = Math.floor(remaining / 60_000);
      const seconds = Math.floor((remaining % 60_000) / 1000);
      const label = `Expires in ${minutes} minutes ${seconds} seconds.`;
      for (const id of ["qrTimerText", "qrModalTimerText"]) {
        const element = workspaceRef.current?.querySelector(`#${id}`);
        if (element) element.textContent = label;
      }
      if (remaining === 0 && !expired) {
        expired = true;
        setErQrPayload("");
        setErQrPassStatus("This pass expired. Generate a new pass before sharing it.");
        window.CareLoop?.setLegacyModalVisibility?.("qrFullscreenModal", false);
      }
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [erQrPassExpiresAt]);

  useEffect(() => {
    try {
      window.localStorage.setItem("careloop-alarm-settings", JSON.stringify(alarmSettings));
    } catch (error) {
      console.warn("[CareLoop] Could not save alarm preferences:", error?.name || "Error");
    }
  }, [alarmSettings]);

  useEffect(() => {
    if (session?.role !== "patient" || !session.patientId) {
      setAlarmSettingsReadyFor("");
      return;
    }
    const patient = window.CareLoop?.getPatients()?.[session.patientId];
    setAlarmSettings(normalizeAlarmSettings(patient?.medicationAlarmPreferences));
    setAlarmSettingsDirty(false);
    setAlarmSettingsSaveState("");
    setAlarmSettingsSaveError(false);
    setAlarmSettingsReadyFor(session.patientId);
  }, [session]);

  useEffect(() => {
    const sequence = ++preferenceSaveSequenceRef.current;
    if (
      session?.role !== "patient" ||
      !session.patientId ||
      alarmSettingsReadyFor !== session.patientId ||
      !alarmSettingsDirty
    ) return undefined;

    const timer = window.setTimeout(() => {
      const save = async () => {
        if (sequence !== preferenceSaveSequenceRef.current) return;
        const patient = window.CareLoop?.getPatients()?.[session.patientId];
        if (!patient) {
          setAlarmSettingsSaveState("Patient data is not available; alarm preferences were not saved.");
          setAlarmSettingsSaveError(true);
          return;
        }
        setAlarmSettingsSaveState("Saving preferences...");
        setAlarmSettingsSaveError(false);
        try {
          const updatedPatient = {
            ...patient,
            medicationAlarmPreferences: alarmSettings
          };
          const { error } = await supabase.rpc("save_patient_data", {
            p_patient_id: session.patientId,
            p_data: updatedPatient
          });
          if (sequence !== preferenceSaveSequenceRef.current) return;
          if (error) throw error;
          window.CareLoop?.updatePatientData(session.patientId, updatedPatient);
          setAlarmSettingsDirty(false);
          setAlarmSettingsSaveState("Preferences saved to this patient profile.");
        } catch (error) {
          if (sequence !== preferenceSaveSequenceRef.current) return;
          console.error("[CareLoop] Could not save medication alarm preferences:", error?.message || error);
          setAlarmSettingsSaveState(`Could not save preferences: ${error?.message || getErrorMessage(error)}`);
          setAlarmSettingsSaveError(true);
        }
      };
      preferenceSaveQueueRef.current = preferenceSaveQueueRef.current
        .catch((error) => {
          console.error("[CareLoop] Previous alarm preference save failed:", error?.message || error);
          setAlarmSettingsSaveState("A previous preference save failed; retry by changing a setting.");
          setAlarmSettingsSaveError(true);
        })
        .then(save);
    }, 450);
    return () => {
      window.clearTimeout(timer);
    };
  }, [alarmSettings, alarmSettingsDirty, alarmSettingsReadyFor, session]);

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
        if (medication.reminderTimesConfirmed === false) continue;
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
      return undefined;
    }

    let soundTimer;
    let vibrationTimer;
    let vibrationStarted = false;
    let active = true;
    let sampleUnavailable = false;
    let samplePending = false;
    const context = audioContextRef.current;
    function playAlarmTone() {
      if (!context || context.state !== "running" || !alarmSettings.soundEnabled) return;
      if (alarmSettings.tone === "pulse" && !sampleUnavailable) {
        if (samplePending) return;
        samplePending = true;
        loadAlarmSample(context).then((buffer) => {
          samplePending = false;
          if (active && context.state === "running") {
            playAlarmSample(context, buffer, alarmSettings.volume);
          }
        }).catch((error) => {
          samplePending = false;
          if (!active) return;
          sampleUnavailable = true;
          console.error("[CareLoop] Could not load supplied alarm recording:", error?.message || error);
          setAlarmSettingsSaveState("Could not load the chime recording; using a built-in tone instead.");
          setAlarmSettingsSaveError(true);
          playToneSequence(context, "chime", alarmSettings.volume);
        });
        return;
      }
      playToneSequence(context, sampleUnavailable ? "chime" : alarmSettings.tone, alarmSettings.volume);
    }

    if (alarmSettings.soundEnabled && context?.state === "running") {
      playAlarmTone();
      soundTimer = window.setInterval(playAlarmTone, alarmSettings.tone === "pulse" ? 4_000 : 1_400);
    }
    if (alarmSettings.vibrationEnabled && "vibrate" in navigator) {
      try {
        vibrationStarted = navigator.vibrate([300, 180, 300]) !== false;
        if (vibrationStarted) {
          vibrationTimer = window.setInterval(() => navigator.vibrate([300, 180, 300]), 1_600);
        }
      } catch (error) {
        console.warn("[CareLoop] Vibration is unavailable:", error?.name || "Error");
      }
    }

    return () => {
      active = false;
      window.clearInterval(soundTimer);
      window.clearInterval(vibrationTimer);
      stopAlarmSample();
      if (vibrationStarted && "vibrate" in navigator) navigator.vibrate(0);
    };
  }, [activeAlarms.length, alarmTestActive, alarmSettings, audioReady]);

  useEffect(() => () => {
    window.clearTimeout(testAlarmTimeoutRef.current);
    stopAlarmSample();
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

    window.CareLoop?.setLanguage?.(uiLanguageRef.current);
    window.CareLoop?.setLegacyModalAnimationHandler?.(animateLegacyModal);
    window.CareLoop?.setDuplicateReplacementConfirmationHandler?.(requestDuplicateReplacementConfirmation);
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
        return result.patient || { ...patient, id: result.patientId };
      }

      const result = await supabase.rpc("save_patient_data", {
            p_patient_id: patient.id,
            p_data: patient
          });

      if (result.error) {
        throw result.error;
      }
    });
    const qrPassHandler = async (patient) => {
      if (!patient?.id) {
        setErQrPayload("");
        setErQrPassExpiresAt("");
        setErQrPassStatus("");
        for (const id of ["qrTimerText", "qrModalTimerText"]) {
          const element = workspaceRef.current?.querySelector(`#${id}`);
          if (element) element.textContent = "Generate a pass to start the 30-minute expiry.";
        }
        window.CareLoop?.setLegacyModalVisibility?.("qrFullscreenModal", false);
        return;
      }

      const isActivePatient = () => window.CareLoop?.getActivePatient()?.id === patient.id;
      const cached = erQrPassCacheRef.current.get(patient.id);
      if (cached && Date.parse(cached.expiresAt) > Date.now() + 60_000) {
        if (isActivePatient()) {
          setErQrPayload(cached.path);
          setErQrPassExpiresAt(cached.expiresAt);
          setErQrPassStatus("Read-only pass ready. It expires automatically.");
          setErQrReadyVersion((version) => version + 1);
        }
        return;
      }

      const currentSession = authSessionRef.current;
      if (!currentSession?.access_token) {
        setErQrPassStatus("Sign in again before generating an ER pass.");
        return;
      }
      const requestedUserId = currentSession.user?.id;

      if (isActivePatient()) {
        setErQrPayload("");
        setErQrPassExpiresAt("");
        setErQrPassStatus("Preparing a secure read-only pass…");
        for (const id of ["qrTimerText", "qrModalTimerText"]) {
          const element = workspaceRef.current?.querySelector(`#${id}`);
          if (element) element.textContent = "Preparing a secure pass…";
        }
      }

      let request = erQrPassRequestsRef.current.get(patient.id);
      if (!request) {
        request = (async () => {
          const response = await fetch("/api/er-pass", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${currentSession.access_token}`
            },
            body: JSON.stringify({ patientId: patient.id })
          });
          const result = await parseApiResponse(response);
          if (!response.ok) throw new Error(result.error || "Could not create an ER pass.");
          if (!requestedUserId || authSessionRef.current?.user?.id !== requestedUserId) {
            throw new Error("Your session changed. Sign in again before generating an ER pass.");
          }
          if (typeof result.path !== "string" || !Number.isFinite(Date.parse(result.expiresAt))) {
            throw new Error("The ER pass response was invalid.");
          }
          const pass = { path: new URL(result.path, window.location.origin).toString(), expiresAt: result.expiresAt };
          erQrPassCacheRef.current.set(patient.id, pass);
          return pass;
        })();
        erQrPassRequestsRef.current.set(patient.id, request);
      }

      try {
        const pass = await request;
        if (isActivePatient() && authSessionRef.current?.user?.id === requestedUserId) {
          setErQrPayload(pass.path);
          setErQrPassExpiresAt(pass.expiresAt);
          setErQrPassStatus("Read-only pass ready. It expires automatically.");
          setErQrReadyVersion((version) => version + 1);
        }
      } catch (error) {
        if (isActivePatient() && authSessionRef.current?.user?.id === requestedUserId) {
          setErQrPayload("");
          setErQrPassExpiresAt("");
          setErQrPassStatus(error instanceof Error ? error.message : "Could not generate an ER pass.");
          for (const id of ["qrTimerText", "qrModalTimerText"]) {
            const element = workspaceRef.current?.querySelector(`#${id}`);
            if (element) element.textContent = "Pass not generated.";
          }
        }
      } finally {
        if (erQrPassRequestsRef.current.get(patient.id) === request) {
          erQrPassRequestsRef.current.delete(patient.id);
        }
      }
    };
    window.CareLoop?.setErQrPayloadHandler?.(qrPassHandler);
    window.CareLoop?.setDoseTakenHandler?.(async (patientId, medicationId, localDate, reminderTime, timezone) => {
      const currentSession = authSessionRef.current;
      const currentWorkspaceSession = workspaceSessionRef.current;
      if (
        currentWorkspaceSession?.role !== "patient" ||
        currentWorkspaceSession.patientId !== patientId ||
        !currentSession?.access_token
      ) {
        throw new Error("Only the signed-in patient can record their scheduled dose.");
      }
      const response = await fetch("/api/reminders/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentSession.access_token}`
        },
        body: JSON.stringify({
          medicationId,
          localDate,
          reminderTime,
          timezone,
          action: "taken"
        })
      });
      const result = await parseApiResponse(response);
      if (!response.ok) throw new Error(result.error || "Could not record this dose.");
      if (result.patientData) window.CareLoop?.updatePatientData(patientId, result.patientData);
    });
    window.CareLoop?.setDosePermissionHandler?.((patientId) => (
      workspaceSessionRef.current?.role === "patient" &&
      workspaceSessionRef.current.patientId === patientId
    ));
    window.CareLoop?.setDoseProgressHandler?.((medication, now) => getDoseOccurrenceProgress(
      medication,
      now,
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    ));
    window.CareLoop?.setEmergencyHandler?.((patient) => {
      triggerImmediateEmergency(patient);
    });

    return () => {
      window.CareLoop?.setLegacyModalAnimationHandler?.(null);
      window.CareLoop?.setDuplicateReplacementConfirmationHandler?.(null);
      if (duplicateReplacementResolverRef.current) {
        duplicateReplacementResolverRef.current(false);
        duplicateReplacementResolverRef.current = null;
      }
      window.CareLoop?.setEmergencyHandler?.(null);
      window.CareLoop?.setErQrPayloadHandler?.(null);
      window.CareLoop?.setDoseTakenHandler?.(null);
      window.CareLoop?.setDosePermissionHandler?.(null);
      window.CareLoop?.setDoseProgressHandler?.(null);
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

      let patientId = null;
      let patientQuery = supabase.from("patients").select("id, patient_username, data");
      if (profile.role === "guide") {
        patientQuery = patientQuery.eq("owner_id", authSession.user.id);
      } else {
        const { data: linkedPatient, error: linkedPatientError } = await supabase
          .from("patients")
          .select("id")
          .eq("patient_user_id", authSession.user.id)
          .maybeSingle();
        if (linkedPatientError) throw linkedPatientError;
        if (linkedPatient) {
          patientId = linkedPatient.id;
        } else {
          const { data: claimedPatientId, error: claimError } = await supabase.rpc("claim_careloop_patient", {
            p_invite_password: claimPasswordRef.current
          });
          if (claimError) throw claimError;
          claimPasswordRef.current = null;
          patientId = claimedPatientId;
        }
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
        throw new Error("No patient profile was found. Check the Guide and patient usernames, or ask the Guide to add this patient.");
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

  useEffect(() => {
    if (session?.role !== "guide" || !session.userId) {
      acknowledgedCaretakerNotificationsRef.current = new Set();
      return;
    }

    const storageKey = `careloop-acknowledged-caretaker-alerts-${session.userId}`;
    try {
      const savedIds = JSON.parse(localStorage.getItem(storageKey) || "[]");
      acknowledgedCaretakerNotificationsRef.current = new Set(
        Array.isArray(savedIds) ? savedIds.filter((id) => typeof id === "string") : []
      );
    } catch (error) {
      acknowledgedCaretakerNotificationsRef.current = new Set();
      console.warn("[CareLoop] Could not load acknowledged caretaker alerts:", error?.name || "Error");
    }
  }, [session?.role, session?.userId]);

  useEffect(() => {
    if (!session || session.role !== "guide") {
      setCaretakerNotifications([]);
      return undefined;
    }

    let active = true;
    async function fetchNotifications() {
      const accessToken = authSessionRef.current?.access_token;
      if (!accessToken) return;
      try {
        const response = await fetch("/api/emergencies/caretaker-notifications", {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (!response.ok || !active) return;
        const data = await response.json();
        if (active && Array.isArray(data.notifications)) {
          setCaretakerNotifications(data.notifications.filter(
            (notification) => !acknowledgedCaretakerNotificationsRef.current.has(notification.id)
          ));
        }
      } catch {
        // Non-fatal background refresh
      }
    }

    fetchNotifications();
    const timer = setInterval(fetchNotifications, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session]);

  function getOptionalLocation() {
    return new Promise((resolve) => {
      if (typeof navigator === "undefined" || !navigator.geolocation) {
        resolve({ authorized: false });
        return;
      }
      let settled = false;
      const timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ authorized: false });
        }
      }, 2500);

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          resolve({
            authorized: true,
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude
          });
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          resolve({ authorized: false });
        },
        { enableHighAccuracy: false, timeout: 2200, maximumAge: 60000 }
      );
    });
  }

  async function triggerImmediateEmergency(patient) {
    if (!patient?.id) return;
    if (emergencyInFlightRef.current) return;

    if (!supabase) {
      setEmergencyState({
        open: true,
        loading: false,
        emergency: null,
        error: "Sign-in is unavailable because Supabase is not configured."
      });
      return;
    }

    emergencyInFlightRef.current = true;
    setEmergencyState({ open: true, loading: true, emergency: null, error: "" });

    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        throw new Error("Please sign in to place a caretaker call.");
      }

      const idempotencyKey = crypto.randomUUID();
      const location = await getOptionalLocation();
      const requestBody = JSON.stringify({ patientId: patient.id, location, idempotencyKey });
      const submitEmergency = (token) => fetch("/api/emergencies", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: requestBody
      });
      let response = await submitEmergency(accessToken);

      if (response.status === 401) {
        const { data: refreshedData, error: refreshError } = await supabase.auth.refreshSession();
        const refreshedAccessToken = refreshedData.session?.access_token;
        if (refreshError || !refreshedAccessToken) {
          throw new Error("Your sign-in session expired. Sign in again before placing a call.");
        }
        response = await submitEmergency(refreshedAccessToken);
      }

      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || "Could not initiate the caretaker call.");
      }

      setEmergencyState({
        open: true,
        loading: false,
        emergency: result.emergency,
        error: ""
      });
    } catch (error) {
      setEmergencyState({
        open: true,
        loading: false,
        emergency: null,
        error: getErrorMessage(error)
      });
    } finally {
      emergencyInFlightRef.current = false;
    }
  }

  async function signIn(username, password, role, guideUsername) {
    if (!supabase) throw new Error("Supabase is not configured.");
    requestedRoleRef.current = role;
    claimPasswordRef.current = password;
    if (role === "patient") {
      try {
        const response = await fetch("/api/auth/patient-sign-in", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ guideUsername, patientUsername: username, password })
        });
        const result = await parseApiResponse(response);
        if (!response.ok) throw new Error(result.error || "Could not sign in to the patient account.");
        const { error } = await supabase.auth.setSession(result.session);
        if (error) throw error;
        return;
      } catch (error) {
        requestedRoleRef.current = null;
        claimPasswordRef.current = null;
        throw error;
      }
    }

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

  async function signUp(username, password, caretakerPhone) {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
    try {
      const response = await fetch("/api/auth/create-guide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, caretakerPhone }),
        signal: controller.signal
      });
      const result = await parseApiResponse(response);
      if (!response.ok) {
        throw new Error(result.error || "Could not create the Patient Guide account.");
      }
      return result;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error("Registration timed out. Your account may have been created; try signing in before submitting again.");
      }
      throw error;
    } finally {
      window.clearTimeout(timeoutId);
    }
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
    setLoginVisible(false);
    window.scrollTo(0, 0);
  }

  function changeAlarmSettings(nextSettings) {
    setAlarmSettingsDirty(true);
    setAlarmSettings(nextSettings);
  }

  async function loadAlarmSample(context) {
    if (!alarmSampleBufferRef.current) {
      const request = fetch("/medication-alarm.wav")
        .then((response) => {
          if (!response.ok) throw new Error(`Alarm recording request failed (${response.status}).`);
          return response.arrayBuffer();
        })
        .then((audioData) => context.decodeAudioData(audioData));
      alarmSampleBufferRef.current = request;
      request.catch(() => {
        if (alarmSampleBufferRef.current === request) alarmSampleBufferRef.current = null;
      });
    }
    return alarmSampleBufferRef.current;
  }

  function stopAlarmSample() {
    const playback = alarmSamplePlaybackRef.current;
    if (!playback) return;
    alarmSamplePlaybackRef.current = null;
    if (!playback.ended) playback.source.stop();
  }

  function playAlarmSample(context, buffer, volume) {
    stopAlarmSample();
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    gain.gain.setValueAtTime(Math.max(0.001, Math.min(1, volume * 1.4)), context.currentTime);
    source.connect(gain);
    gain.connect(context.destination);
    const playback = { source, ended: false };
    source.onended = () => {
      playback.ended = true;
      if (alarmSamplePlaybackRef.current === playback) alarmSamplePlaybackRef.current = null;
    };
    alarmSamplePlaybackRef.current = playback;
    source.start();
  }

  function unlockAlarmAudio() {
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) return false;
    try {
      if (!audioContextRef.current) audioContextRef.current = new AudioContextType();
      audioContextRef.current.resume().then(() => setAudioReady(true)).catch((error) => {
        console.warn("[CareLoop] Could not start alarm audio:", error?.name || "Error");
        setAlarmSettingsSaveState("Tap Preview or Test alarm again to allow audio playback.");
        setAlarmSettingsSaveError(true);
      });
      return true;
    } catch (error) {
      console.warn("[CareLoop] Could not create alarm audio:", error?.name || "Error");
      setAlarmSettingsSaveState("Audio playback is not available in this browser.");
      setAlarmSettingsSaveError(true);
      return false;
    }
  }

  async function previewAlarmTone(toneId) {
    if (!unlockAlarmAudio() || !audioContextRef.current) return;
    try {
      if (toneId === "pulse") {
        const buffer = await loadAlarmSample(audioContextRef.current);
        playAlarmSample(audioContextRef.current, buffer, alarmSettings.volume);
      } else {
        stopAlarmSample();
        playToneSequence(audioContextRef.current, toneId, alarmSettings.volume);
      }
      setAlarmSettingsSaveState(`Previewing ${ALARM_TONES.find((tone) => tone.id === toneId)?.label || "alarm"} tone.`);
      setAlarmSettingsSaveError(false);
    } catch (error) {
      console.error("[CareLoop] Alarm tone preview failed:", error?.message || error);
      setAlarmSettingsSaveState("Could not preview this tone. Try another tone or test again.");
      setAlarmSettingsSaveError(true);
    }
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
        reminderTime: new Date().toLocaleTimeString(localeForLanguage(uiLanguage), { hour: "2-digit", minute: "2-digit" }),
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
          ? { token: alarm.actionToken, action, snoozeMinutes }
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

      // Ask before any network awaits so the browser still recognizes the button click.
      const permission = await window.Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error("Allow notifications in your browser settings to receive medication alarms.");
      }

      const keyResponse = await fetch("/api/push/vapid-public-key");
      const keyResult = await keyResponse.json();
      if (!keyResponse.ok || typeof keyResult.publicKey !== "string") {
        throw new Error(keyResult.error || "Background alarms are not configured.");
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

  function requestLocationForEmergency() {
    if (!navigator.geolocation) {
      setLocationPermissionMessage("Location access is not available in this browser.");
      return;
    }
    setLocationPermissionMessage("Waiting for your browser’s location permission…");
    navigator.geolocation.getCurrentPosition(
      () => setLocationPermissionMessage("Location access is enabled. Your location is only requested again if you start an emergency call."),
      (error) => {
        setLocationPermissionMessage(error.code === error.PERMISSION_DENIED
          ? "Location access is blocked. You can allow it later in your browser’s site settings."
          : "Could not check location access. You can try again or allow it later in browser settings.");
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 }
    );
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
    const addedPatient = await window.CareLoop.addPatient(patient, invitePassword);
    setPatientCount(Object.keys(window.CareLoop.getPatients()).length);
    setShowAddPatient(false);
    window.CareLoop.selectPatient(addedPatient.id);
    requestAnimationFrame(() => {
      const workspace = workspaceRef.current;
      const activePatientNav = workspace?.querySelector('#patientNavList button[aria-pressed="true"]');
      const patientSelector = workspace?.querySelector("#patientSelect");
      const target = activePatientNav?.getClientRects().length ? activePatientNav : patientSelector;
      pulseSuccessElement(target);
    });
  }

  function animateLegacyModal(modal, opening) {
    if (!modal) return;
    const panel = modal.firstElementChild;
    if (!panel) return;

    const animations = legacyModalAnimationsRef.current;
    animations.get(modal)?.forEach((current) => current.stop());
    if (opening) {
      modal.classList.remove("hidden");
      modal.dataset.modalState = "open";
    } else {
      modal.dataset.modalState = "closing";
    }

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduceMotion ? 0.12 : modalMotion.panelTransition.duration;
    const transition = { duration, ease: modalMotion.panelTransition.ease };
    const overlayAnimation = animate(
      modal,
      { opacity: opening ? [0, 1] : [1, 0] },
      { duration: reduceMotion ? 0.12 : modalMotion.overlayTransition.duration, ease: modalMotion.overlayTransition.ease }
    );
    const panelAnimation = animate(
      panel,
      reduceMotion
        ? { opacity: opening ? [0, 1] : [1, 0] }
        : {
            opacity: opening ? [0, 1] : [1, 0],
            scale: opening ? [0.96, 1] : [1, 0.98],
            y: opening ? [12, 0] : [0, 6]
          },
      transition
    );
    const currentAnimations = [overlayAnimation, panelAnimation];
    animations.set(modal, currentAnimations);

    if (!opening) {
      Promise.all(currentAnimations.map((animation) => animation.finished.catch(() => undefined))).then(() => {
        if (animations.get(modal) === currentAnimations) {
          modal.classList.add("hidden");
          modal.dataset.modalState = "closed";
        }
      });
    }
  }

  function requestDuplicateReplacementConfirmation(medicineName) {
    if (duplicateReplacementResolverRef.current) return Promise.resolve(false);
    setDuplicateReplacementName(medicineName);
    return new Promise((resolve) => {
      duplicateReplacementResolverRef.current = resolve;
    });
  }

  function settleDuplicateReplacementConfirmation(confirmed) {
    const resolve = duplicateReplacementResolverRef.current;
    duplicateReplacementResolverRef.current = null;
    setDuplicateReplacementName("");
    resolve?.(confirmed);
  }

  useEffect(() => {
    if (!duplicateReplacementName) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        settleDuplicateReplacementConfirmation(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [duplicateReplacementName]);

  function closeOptionsMenu() {
    setOptionsMenuOpen(false);
  }

  function acknowledgeCaretakerAlert(notificationId) {
    if (!notificationId) return;

    const acknowledgedIds = new Set(acknowledgedCaretakerNotificationsRef.current);
    acknowledgedIds.add(notificationId);
    const retainedIds = [...acknowledgedIds].slice(-100);
    acknowledgedCaretakerNotificationsRef.current = new Set(retainedIds);
    setCaretakerNotifications((current) => current.filter((note) => note.id !== notificationId));

    if (!session?.userId) return;
    try {
      localStorage.setItem(
        `careloop-acknowledged-caretaker-alerts-${session.userId}`,
        JSON.stringify(retainedIds)
      );
    } catch (error) {
      console.warn("[CareLoop] Could not persist acknowledged caretaker alert:", error?.name || "Error");
    }
  }

  function toggleLargeText() {
    const toggleTextSize = window.CareLoop?.toggleTextSize;
    if (typeof toggleTextSize !== "function") {
      console.error("[CareLoop] Display controls are not ready.");
      return;
    }
    setLargeText(toggleTextSize());
  }

  function positionOptionsMenu(event) {
    const trigger = event.currentTarget;
    const container = trigger.parentElement;
    if (!container) return;
    requestAnimationFrame(() => {
      const panel = container.querySelector(".session-options-panel");
      if (!panel) return;
      if (window.matchMedia("(max-width: 640px)").matches) {
        const rect = trigger.getBoundingClientRect();
        const panelWidth = Math.min(288, window.innerWidth - 32);
        const left = Math.max(16, Math.min(rect.right - panelWidth, window.innerWidth - panelWidth - 16));
        panel.style.position = "fixed";
        panel.style.left = `${left}px`;
        panel.style.right = "auto";
        panel.style.top = `${rect.bottom + 8}px`;
        panel.style.width = `${panelWidth}px`;
      } else {
        panel.removeAttribute("style");
      }
    });
  }

  function toggleOptionsMenu(event) {
    if (optionsMenuOpen) {
      closeOptionsMenu();
      return;
    }
    setOptionsMenuOpen(true);
    positionOptionsMenu(event);
  }

  function closeExternalErPass() {
    setShowErQrScanner(false);
    if (!incomingErPassPayload) return;
    setIncomingErPassPayload("");
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }

  function openLogin() {
    setLoginVisible(true);
    window.scrollTo(0, 0);
  }

  return (
    <MotionConfig reducedMotion="user">
    <LazyMotion features={domLayout}>
    <div className="app-shell">
      {!authReady || loadingWorkspace ? (
        <main className="min-h-screen flex items-center justify-center gap-3 text-darkgreen font-bold" role="status" aria-busy="true">
          <ProgressSpinner />
          <span>Connecting to CareLoop...</span>
        </main>
      ) : !session ? (
        loginVisible ? (
          <LoginPage
            authError={authError}
            hasAuthSession={Boolean(authSession)}
            onSignIn={signIn}
            onSignUp={signUp}
            onSignOut={logout}
            onBackToLanding={() => setLoginVisible(false)}
            showLandingLink={!incomingErPassPayload}
            uiLanguage={uiLanguage}
            onLanguageChange={changeUiLanguage}
          />
        ) : (
          <LandingPage onGetStarted={openLogin} uiLanguage={uiLanguage} onLanguageChange={changeUiLanguage} />
        )
      ) : (
        <div className={`session-toolbar flex flex-wrap items-center justify-between gap-3 bg-white border-b border-secondary/40 px-4 sm:px-6 py-3 ${session.role === "patient" ? "patient-session-toolbar" : "guide-session-toolbar"} ${optionsMenuOpen ? "options-menu-open" : ""}`}>
          <div className="flex min-w-0 items-center gap-3 sm:gap-5">
            <CareLoopLogo className="h-12 w-12 shrink-0 sm:h-16 sm:w-16 lg:h-20 lg:w-20" />
            <div>
              <p className="text-sm font-extrabold text-darkgreen">CareLoop <span className="font-semibold text-primary">/ {session.role === "guide" ? "Patient Guide" : "Patient"}</span></p>
              <p className="text-xs text-darkgreen/70">
                {session.role === "guide" ? `${patientCount} patient profiles` : "Elder care view"}
              </p>
            </div>
          </div>
          <div className="relative">
            <button type="button" onClick={toggleOptionsMenu} aria-label={optionsMenuOpen ? "Close options menu" : "Open options menu"} aria-expanded={optionsMenuOpen} aria-controls="sessionOptionsPanel" className="flex min-h-12 items-center gap-2 rounded-xl border-2 border-primary bg-pure px-4 py-2.5 font-extrabold text-darkgreen hover:bg-sage">
                <AnimatePresence mode="wait" initial={false}>
                  <m.svg
                    key={optionsMenuOpen ? "close-menu" : "open-menu"}
                    aria-hidden="true"
                    className="h-5 w-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    initial={{
                      opacity: 0,
                      filter: prefersReducedMotion ? "blur(0px)" : "blur(4px)",
                      x: prefersReducedMotion ? 0 : -2
                    }}
                    animate={{ opacity: 1, filter: "blur(0px)", x: 0 }}
                    exit={{ opacity: 0, filter: prefersReducedMotion ? "blur(0px)" : "blur(4px)", x: prefersReducedMotion ? 0 : 2 }}
                    transition={{ duration: prefersReducedMotion ? 0.01 : 0.14, ease: "easeOut" }}
                  >
                    <path d={optionsMenuOpen ? "M6 6l12 12M18 6L6 18" : "M4 6h16M4 12h16M4 18h16"} />
                  </m.svg>
                </AnimatePresence>
                Options
            </button>
            <AnimatePresence initial={false}>
              {optionsMenuOpen && (
              <MotionPopover id="sessionOptionsPanel" key="session-options" className="session-options-panel absolute right-0 top-full z-[70] mt-2 flex max-h-[calc(100dvh-6rem)] w-72 max-w-[calc(100vw-1.5rem)] flex-col gap-2 overflow-y-auto overscroll-contain rounded-2xl border border-secondary/60 bg-pure p-3 shadow-xl">
                <label htmlFor="navLanguageSelect" className="px-1 text-sm font-extrabold text-darkgreen">Language</label>
                <LanguageSelect id="navLanguageSelect" value={uiLanguage} onChange={changeUiLanguage} className="min-h-12 w-full rounded-xl border border-secondary/60 bg-pure px-3 py-2 font-bold text-darkgreen" />
                <details className="session-display-details">
                  <summary className="session-display-summary">
                    <span className="session-display-label"><span aria-hidden="true">Aa</span><span>Display</span></span>
                    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
                      <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </summary>
                  <button type="button" onClick={toggleLargeText} className="session-option-button border border-primary text-darkgreen hover:bg-sage">
                    <span>Text size</span>
                    <span>{largeText ? "Large" : "Normal"}</span>
                  </button>
                </details>
                {session.role === "guide" ? (
                  <button type="button" onClick={(event) => { closeOptionsMenu(event); setShowAddPatient(true); }} className="session-option-button bg-primary text-pure hover:bg-hovergreen">
                    + Add patient
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={(event) => { closeOptionsMenu(event); enablePatientReminders(); }} disabled={pushBusy} className="session-option-button bg-primary text-pure hover:bg-hovergreen disabled:opacity-60">
                      {pushBusy ? "Working..." : "Enable medication alarms"}
                    </button>
                    <button type="button" onClick={(event) => { closeOptionsMenu(event); sendPatientPushTest(); }} disabled={pushBusy} className="session-option-button border border-primary text-darkgreen hover:bg-sage disabled:opacity-60">
                      Send test notification
                    </button>
                    <button type="button" onClick={(event) => { closeOptionsMenu(event); setAlarmSettingsOpen((open) => !open); }} className="session-option-button border border-primary text-darkgreen hover:bg-sage">
                      Alarm settings
                    </button>
                  </>
                )}
                <button type="button" onClick={(event) => { closeOptionsMenu(event); logout(); }} className="session-option-button border-2 border-primary text-darkgreen hover:bg-sage">
                  Sign out
                </button>
              </MotionPopover>
              )}
            </AnimatePresence>
          </div>
          {session.role === "patient" && (pushMessage || pushError) && (
            <p className={`w-full text-xs font-bold ${pushError ? "text-emergency" : "text-primary"}`} role={pushError ? "alert" : "status"}>
              {pushError || pushMessage}
            </p>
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

      {authReady && !loadingWorkspace && session?.role === "guide" && caretakerNotifications.length > 0 && (
        <section aria-label="Caretaker call notifications" className="mx-auto max-w-6xl px-4 sm:px-6 pt-3">
          <div className="rounded-2xl border-2 border-emergency bg-red-50 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-extrabold text-emergency">
                Caretaker Call Alerts ({caretakerNotifications.length})
              </p>
              <span className="text-xs font-bold text-darkgreen/75">
                Caretaker-call alerts only — no ambulance booking
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {caretakerNotifications.slice(0, 4).map((note) => (
                <div key={note.id} className="flex flex-col gap-3 rounded-xl border border-emergency/30 bg-pure p-3 text-xs sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <p className="font-extrabold text-darkgreen">
                      {note.patientName} • {note.emergencyId}
                    </p>
                    <p className="break-words text-darkgreen/80">
                      AI Call Language: {note.languageLabel || note.languageCode} • Location:{" "}
                      {note.location?.authorized
                        ? `${note.location.latitude.toFixed(4)}, ${note.location.longitude.toFixed(4)}`
                        : "Not shared"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => acknowledgeCaretakerAlert(note.id)}
                    className="inline-flex min-h-11 shrink-0 items-center justify-center self-end rounded-xl border border-secondary px-3 py-2 text-sm font-bold text-darkgreen hover:bg-sage sm:self-auto"
                  >
                    Acknowledge
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <div
        ref={workspaceRef}
        hidden={!authReady || loadingWorkspace || (session?.role === "guide" && patientCount === 0)}
        className={`legacy-workspace ${!session ? "logged-out" : session.role === "patient" ? "patient-session" : "guide-session"}`}
      />

      {erQrPayload && qrCodeMounts.preview && createPortal(
        <MotionSuccessPulse key={erQrReadyVersion} className="qr-success-pulse">
          <QRCodeSVG value={erQrPayload} size={80} fgColor="#26352C" level="M" title="Active patient ER pass QR code" />
        </MotionSuccessPulse>,
        qrCodeMounts.preview
      )}
      {erQrPayload && qrCodeMounts.fullscreen && createPortal(
        <QRCodeSVG value={erQrPayload} size={224} fgColor="#26352C" level="M" title="Active patient ER doctor scan pass QR code" />,
        qrCodeMounts.fullscreen
      )}

      <AnimatePresence initial={false}>
        {duplicateReplacementName && (
          <DuplicateReplacementDialog
            key="duplicate-replacement-confirmation"
            medicineName={duplicateReplacementName}
            onCancel={() => settleDuplicateReplacementConfirmation(false)}
            onConfirm={() => settleDuplicateReplacementConfirmation(true)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
      {showPermissionSetup && session?.role === "patient" && (
        <MotionDialog
          key="permission-setup-dialog"
          className="fixed inset-0 z-[120] flex items-center justify-center bg-darkgreen/55 p-4"
          panelClassName="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-secondary/60 bg-pure p-6 shadow-2xl"
          panelProps={{ role: "dialog", "aria-modal": "true", "aria-labelledby": "permissionSetupTitle" }}
        >
            <h2 id="permissionSetupTitle" className="text-2xl font-extrabold text-darkgreen">Set up this device</h2>
            <p className="mt-2 text-sm leading-relaxed text-darkgreen/75">Enable medication reminders on this device. Location is only requested if you place an emergency call.</p>
            <div className="mt-5 grid gap-3">
              <section className="rounded-2xl border border-secondary/50 bg-sage/50 p-4">
                <h3 className="font-extrabold text-darkgreen">Medication notifications and alarms</h3>
                <p className="mt-1 text-xs text-darkgreen/75">Your browser will ask before enabling notifications.</p>
                <button type="button" onClick={enablePatientReminders} aria-busy={pushBusy} disabled={pushBusy} className="mt-3 min-h-12 w-full rounded-xl bg-primary px-4 py-3 font-extrabold text-pure hover:bg-hovergreen disabled:opacity-60">
                  {pushBusy && <ProgressSpinner className="mr-2 align-[-.15em]" />}
                  {pushBusy ? "Setting up…" : "Enable notifications and alarms"}
                </button>
                <AnimatePresence initial={false}>
                  {pushMessage && (
                    <MotionSuccessPulse key="push-message-pulse" className="rounded-xl">
                      <MotionFeedback role="status" className="mt-2 rounded-xl text-sm font-bold text-primary">{pushMessage}</MotionFeedback>
                    </MotionSuccessPulse>
                  )}
                  {pushError && <MotionFeedback key="push-error" role="alert" className="mt-2 text-sm font-bold text-emergency">{pushError}</MotionFeedback>}
                </AnimatePresence>
              </section>
              <MotionDisclosure summary="Set up emergency location (optional)">
                <p className="mt-2 text-xs leading-relaxed text-darkgreen/70">Location is not sent or saved during setup. It is requested again only when you start an emergency call.</p>
                <button type="button" onClick={requestLocationForEmergency} className="mt-3 min-h-12 w-full rounded-xl border border-primary bg-pure px-4 py-3 font-extrabold text-darkgreen hover:bg-sage">Allow location access</button>
                <AnimatePresence initial={false}>
                  {locationPermissionMessage && <MotionFeedback key="location-permission-message" role="status" className="mt-2 text-sm text-darkgreen/80">{locationPermissionMessage}</MotionFeedback>}
                </AnimatePresence>
              </MotionDisclosure>
            </div>
            <button type="button" onClick={() => setShowPermissionSetup(false)} className="mt-5 w-full py-2 text-sm font-bold text-darkgreen/70 underline underline-offset-2">Continue without setup</button>
        </MotionDialog>
      )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {showAddPatient && session?.role === "guide" && (
          <AddPatientDialog key="add-patient-dialog" onClose={() => setShowAddPatient(false)} onPatientAdded={handlePatientAdded} />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {showErQrScanner && (session || incomingErPassPayload) && (
          <ErQrScannerModal key="er-qr-scanner" onClose={closeExternalErPass} demoPayload={incomingErPassPayload || erQrPayload} autoDecode={Boolean(incomingErPassPayload)} />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {session?.role === "patient" && alarmSettingsOpen && (
          <AlarmSettingsDialog
            key="alarm-settings-dialog"
            settings={alarmSettings}
            onSettingsChange={changeAlarmSettings}
            onPreview={previewAlarmTone}
            onTest={startAlarmTest}
            onClose={() => setAlarmSettingsOpen(false)}
            message={alarmSettingsSaveState}
            messageIsError={alarmSettingsSaveError}
            audioSupported={Boolean(window.AudioContext || window.webkitAudioContext)}
          />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {session?.role === "patient" && activeAlarms.length > 0 && (
          <MedicationAlarmDialog key="medication-alarm-dialog" alarms={activeAlarms} onAction={handleAlarmAction} busy={alarmBusy} error={alarmError} />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {emergencyState.open && (
          <EmergencyStatusPanel
            key="emergency-status-panel"
            emergency={emergencyState.emergency}
            loading={emergencyState.loading}
            error={emergencyState.error}
            onClose={() => setEmergencyState({ open: false, loading: false, emergency: null, error: "" })}
          />
        )}
      </AnimatePresence>
    </div>
    </LazyMotion>
    </MotionConfig>
  );
}
