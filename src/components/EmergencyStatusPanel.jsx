import { AnimatePresence, m } from "motion/react";
import { MotionDialog, MotionDisclosure, MotionFeedback, ProgressSpinner } from "./MotionPrimitives";

export default function EmergencyStatusPanel({
  emergency,
  loading,
  error,
  onClose
}) {
  if (!loading && !emergency && !error) return null;

  const call = emergency?.caretakerCall;

  return (
    <MotionDialog
      className="fixed inset-0 z-50 bg-darkgreen/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-hidden"
      panelClassName="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-3xl bg-cream border-2 border-emergency shadow-soft p-5 sm:p-7 space-y-4 my-auto"
      panelProps={{ role: "dialog", "aria-modal": "true", "aria-labelledby": "emergency-status-heading" }}
    >
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-block rounded-full bg-emergency text-pure text-xs font-extrabold uppercase tracking-wider px-3 py-1">
              Caretaker call
            </span>
            <h2 id="emergency-status-heading" className="text-2xl font-extrabold text-darkgreen mt-2">
              {loading ? "Sending call request..." : "Call request status"}
            </h2>
            <p className="text-xs text-darkgreen/75 mt-0.5">
              This requests a caretaker call. It does not dispatch emergency services or book an ambulance.
            </p>
          </div>
          {!loading && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close call status"
              className="rounded-xl px-3 py-2 font-extrabold text-darkgreen hover:bg-sage"
            >
              ✕
            </button>
          )}
        </div>

        <AnimatePresence initial={false}>
          {error && (
            <MotionFeedback key="emergency-error" role="alert" className="rounded-2xl bg-red-50 border border-emergency p-4 text-sm font-bold text-emergency">
              {error}
            </MotionFeedback>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {loading && (
            <MotionFeedback key="emergency-loading" className="flex items-center gap-2 rounded-2xl bg-pure border border-secondary/50 p-4 text-sm font-bold text-darkgreen" role="status" aria-busy="true">
              <ProgressSpinner />
              Submitting the alert and requesting a caretaker call...
            </MotionFeedback>
          )}
        </AnimatePresence>

        {emergency && (
          <m.section
            layout
            className="rounded-2xl bg-pure border border-secondary/50 p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-extrabold uppercase tracking-wider text-primary">Call alert</p>
                <p className="text-sm font-extrabold text-darkgreen mt-0.5">
                  Created for {emergency.patientName}
                </p>
                <p className="text-xs text-darkgreen/75 mt-0.5">
                  Location {emergency.location?.authorized ? "shared" : "not shared"}
                </p>
              </div>
              <span className="rounded-xl bg-sage text-primary text-xs font-extrabold px-2.5 py-1 shrink-0">
                CREATED
              </span>
            </div>

            <div className="border-t border-secondary/50 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-extrabold uppercase tracking-wider text-darkgreen">Caretaker call</p>
                <span className="rounded-xl bg-cream border border-secondary/60 text-darkgreen text-xs font-extrabold px-2.5 py-1">
                  {call?.status || "INITIATED"}
                </span>
              </div>
              <p className="mt-1 text-sm font-bold text-darkgreen">
                {call?.caretakerName || "Caretaker"}{" "}
                {call?.caretakerPhone ? `(${call.caretakerPhone})` : "(No phone recorded)"}
                {call?.isMock && (
                  <span className="ml-2 text-xs bg-amber-100 text-darkgreen border border-amber-400 px-2 py-0.5 rounded-lg">
                    Simulated — not dialed
                  </span>
                )}
              </p>
              {call?.isMock && (
                <p className="text-xs text-darkgreen/75">
                  No real call was placed. Configure Twilio server credentials to enable calls.
                </p>
              )}
              <p className="text-xs font-bold text-primary">
                Language: {call?.languageLabel || call?.languageUsed || "English"}
                {call?.fallbackLanguageUsed ? " (fallback to English)" : ""}
              </p>
              {call?.error && (
                <p className="mt-2 text-xs font-bold text-emergency">{call.error}</p>
              )}
            </div>

            <MotionDisclosure summary="Call and location details">
              <div className="mt-2 space-y-1 text-xs text-darkgreen/75">
                <p>Request ID: {emergency.id}</p>
                <p>Language: {call?.languageLabel || call?.languageUsed || "English"}{call?.fallbackLanguageUsed ? " (fallback to English)" : ""}</p>
                {call?.notificationId && <p>Caretaker notification: {call.notificationId}</p>}
                {emergency.location?.authorized && (
                  <p>Coordinates: {emergency.location.latitude.toFixed(5)}, {emergency.location.longitude.toFixed(5)}</p>
                )}
              </div>
            </MotionDisclosure>
          </m.section>
        )}

        {!loading && (
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-primary hover:bg-hovergreen text-pure px-5 py-2.5 text-sm font-extrabold"
            >
              Done
            </button>
          </div>
        )}
    </MotionDialog>
  );
}
