import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { AnimatePresence, m } from "motion/react";
import { MotionDialog, MotionDisclosure, MotionFeedback, ProgressSpinner } from "./MotionPrimitives";

function splitItems(value) {
  if (!value || /^(none|none recorded|not recorded|no known allergies confirmed|allergy information not provided)$/i.test(value.trim())) return [];
  return value.split(/[,;]/).map((item) => item.trim()).filter(Boolean);
}

function getMedicationItems(medications) {
  if (!Array.isArray(medications)) return splitItems(medications);
  return medications
    .filter((medication) => medication && typeof medication.name === "string")
    .map((medication) => [medication.name, medication.dose].filter(Boolean).join(" — "));
}

function getGuidePhone(value) {
  const match = value.match(/\+?\d[\d\s().-]{5,}\d/);
  if (!match) return "";
  const phone = match[0].replace(/[^\d+]/g, "");
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? phone : "";
}

export default function ErQrScannerModal({ onClose, demoPayload, autoDecode = false }) {
  const videoRef = useRef(null);
  const frameCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const animationFrameRef = useRef(null);
  const cameraRequestRef = useRef(0);
  const [scanState, setScanState] = useState("idle");
  const [error, setError] = useState("");
  const [patient, setPatient] = useState(null);

  function stopCamera() {
    cameraRequestRef.current += 1;
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
  }

  async function showDecodedPayload(payload) {
    stopCamera();
    setPatient(null);
    setError("");
    setScanState("decoding");
    try {
      const url = new URL(String(payload || ""), window.location.origin);
      if (url.origin !== window.location.origin) {
        throw new Error("This QR code is not a secure CareLoop ER Pass.");
      }
      const hashParts = url.hash.slice(1).split("?");
      const isLegacyPass = url.pathname === "/api/er-pass";
      const isAppPass = url.pathname === "/" && hashParts[0] === "/er-pass";
      if (!isLegacyPass && !isAppPass) {
        throw new Error("This QR code is not a secure CareLoop ER Pass.");
      }
      const token = new URLSearchParams(isAppPass ? (hashParts[1] || "") : url.hash.slice(1)).get("token");
      if (!token) throw new Error("This ER pass does not contain a valid access token.");

      const response = await fetch("/api/er-pass/resolve", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ token }),
        cache: "no-store"
      });
      let result;
      try {
        result = await response.json();
      } catch {
        throw new Error("The ER pass response was not valid JSON.");
      }
      if (!response.ok) throw new Error(result.error || "This ER pass is invalid or expired.");
      if (
        result.readOnly !== true ||
        typeof result.patient !== "string" ||
        typeof result.allergies !== "string" ||
        !Array.isArray(result.medications) ||
        !Number.isFinite(Date.parse(result.expiresAt)) ||
        Date.parse(result.expiresAt) <= Date.now()
      ) {
        throw new Error("The ER pass summary was incomplete or expired.");
      }
      setPatient(result);
      setScanState("decoded");
    } catch (decodeError) {
      setPatient(null);
      setError(decodeError instanceof Error ? decodeError.message : "Could not read this CareLoop ER Pass.");
      setScanState("idle");
    }
  }

  async function startCamera() {
    stopCamera();
    setPatient(null);
    setError("");

    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access is not available in this browser. Upload an image instead.");
      setScanState("idle");
      return;
    }

    setScanState("starting");
    const requestId = cameraRequestRef.current;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" }
      });
      if (requestId !== cameraRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      if (requestId !== cameraRequestRef.current) return;
      setScanState("scanning");

      const scanFrame = () => {
        if (requestId !== cameraRequestRef.current) return;
        const canvas = frameCanvasRef.current;
        if (canvas && video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (context && canvas.width && canvas.height) {
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const image = context.getImageData(0, 0, canvas.width, canvas.height);
            const result = jsQR(image.data, image.width, image.height);
            if (result) {
              showDecodedPayload(result.data);
              return;
            }
          }
        }
        animationFrameRef.current = requestAnimationFrame(scanFrame);
      };
      animationFrameRef.current = requestAnimationFrame(scanFrame);
    } catch (cameraError) {
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (requestId !== cameraRequestRef.current) return;
      setError(cameraError instanceof Error ? cameraError.message : "Could not start the camera.");
      setScanState("idle");
      stopCamera();
    }
  }

  async function handleImageUpload(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;

    stopCamera();
    setPatient(null);
    setError("");
    setScanState("decoding");
    if (!file.type.startsWith("image/")) {
      setError("Choose an image file to scan.");
      setScanState("idle");
      return;
    }

    const imageUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error("Could not load the selected image."));
        image.src = imageUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Image decoding is unavailable in this browser.");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = jsQR(pixels.data, pixels.width, pixels.height);
      if (!result) throw new Error("No QR code was found in that image.");
      showDecodedPayload(result.data);
    } catch (decodeError) {
      setError(decodeError instanceof Error ? decodeError.message : "Could not decode the selected image.");
      setScanState("idle");
    } finally {
      URL.revokeObjectURL(imageUrl);
    }
  }

  function closeModal() {
    stopCamera();
    onClose();
  }

  useEffect(() => () => stopCamera(), []);

  useEffect(() => {
    if (autoDecode && demoPayload) showDecodedPayload(demoPayload);
    // Decode only when this modal is opened from a QR link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDecode, demoPayload]);

  useEffect(() => {
    function handleEscape(event) {
      if (event.key === "Escape") closeModal();
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  });

  const guidePhone = patient ? getGuidePhone(patient.guide) : "";
  const medicationItems = patient ? getMedicationItems(patient.medications) : [];
  const allergyItems = patient ? splitItems(patient.allergies) : [];
  const hasNoKnownAllergies = patient?.allergies === "No known allergies confirmed";
  const allergyInformationMissing = patient?.allergies === "Allergy information not provided";

  return (
    <MotionDialog
      className="fixed inset-0 z-[70] flex items-center justify-center overflow-hidden bg-[#26352C]/75 p-4 backdrop-blur-sm"
      overlayProps={{
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) closeModal();
        }
      }}
      panelClassName="my-auto max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-[#8EAD91]/50 bg-[#FFF9EF] p-5 shadow-2xl sm:p-7"
      panelProps={{ role: "dialog", "aria-modal": "true", "aria-labelledby": "er-qr-scanner-heading" }}
    >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#39765B]">Health Vault</p>
            <h2 id="er-qr-scanner-heading" className="mt-1 text-2xl font-extrabold text-[#26352C]">Scan ER QR Pass</h2>
            <p className="mt-1 text-sm text-[#26352C]/75">Use your camera to view a responder’s emergency pass.</p>
          </div>
          <button type="button" onClick={closeModal} aria-label="Close scanner" className="rounded-xl px-3 py-2 font-extrabold text-[#26352C] hover:bg-[#EAF2E8]">
            ✕
          </button>
        </div>

        <div className="mb-4">
          <button
            type="button"
            onClick={startCamera}
            disabled={scanState === "starting" || scanState === "scanning"}
            aria-busy={scanState === "starting" || scanState === "scanning"}
            className="w-full rounded-xl bg-[#39765B] px-4 py-3 text-sm font-extrabold text-white transition hover:bg-[#2D6049] disabled:opacity-60"
          >
            {(scanState === "starting" || scanState === "scanning") && <ProgressSpinner className="mr-2 align-[-.15em]" />}
            {scanState === "starting" ? "Starting camera…" : scanState === "scanning" ? "Camera scanning…" : "Use rear camera"}
          </button>
          <MotionDisclosure className="mt-3" summary="Other scan options">
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="cursor-pointer rounded-xl border-2 border-[#39765B] bg-white px-4 py-3 text-center text-sm font-extrabold text-[#26352C] transition hover:bg-[#EAF2E8]">
                Upload QR image
                <input type="file" accept="image/*" onChange={handleImageUpload} className="sr-only" />
              </label>
              <button
                type="button"
                onClick={() => showDecodedPayload(demoPayload)}
                disabled={!demoPayload}
                className="rounded-xl border border-[#8EAD91] bg-[#EAF2E8] px-4 py-3 text-sm font-extrabold text-[#26352C] transition hover:bg-[#dce9d9] disabled:opacity-60"
              >
                Test with active patient QR
              </button>
              {!demoPayload && <p className="text-xs leading-relaxed text-[#26352C]/70 sm:col-span-2">No active pass is available to test. Generate a pass from Medical QR tools first.</p>}
            </div>
          </MotionDisclosure>
        </div>

        <div className={`${scanState === "scanning" ? "mb-4" : "hidden"} overflow-hidden rounded-2xl border border-[#8EAD91] bg-[#26352C]`}>
          <video ref={videoRef} autoPlay muted playsInline className="max-h-72 w-full object-contain" aria-label="Live QR scanner camera view" />
        </div>
        <AnimatePresence initial={false}>
          {scanState === "starting" && <MotionFeedback key="camera-starting" role="status" aria-busy="true" className="mb-4 flex items-center gap-2 text-sm font-semibold text-[#26352C]/75"><ProgressSpinner /> Requesting camera access…</MotionFeedback>}
          {scanState === "decoding" && <MotionFeedback key="qr-decoding" role="status" aria-busy="true" className="mb-4 flex items-center gap-2 text-sm font-semibold text-[#26352C]/75"><ProgressSpinner /> Decoding image…</MotionFeedback>}
          {error && <MotionFeedback key="qr-scan-error" role="alert" className="mb-4 rounded-xl bg-[#FEE4E2] px-4 py-3 text-sm font-bold text-[#B42318]">{error}</MotionFeedback>}
        </AnimatePresence>

        {patient && (
          <m.article
            layout
            className="rounded-2xl border border-[#8EAD91]/60 bg-white p-5 shadow-sm"
            aria-live="polite"
          >
            <div className="mb-4 border-b border-[#EAF2E8] pb-4">
              <p className="text-xs font-extrabold uppercase tracking-wider text-[#39765B]">Emergency Responder Card</p>
              <h3 className="mt-1 text-2xl font-extrabold text-[#26352C]">{patient.patient}</h3>
              <p className="mt-2 text-sm font-bold text-[#26352C]">
                Blood Group: <span className="text-[#39765B]">{patient.blood}</span>
                <span className="px-2 text-[#8EAD91]">•</span>
                Vitals: <span>{patient.vitals}</span>
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <section className={`rounded-xl p-4 ${allergyItems.length || allergyInformationMissing ? "bg-[#FEE4E2]" : "bg-[#EAF2E8]"}`}>
                <h4 className={`text-sm font-extrabold ${allergyItems.length || allergyInformationMissing ? "text-[#B42318]" : "text-[#26352C]"}`}>Allergy status</h4>
                {allergyItems.length ? (
                  <ul className="mt-2 list-inside list-disc space-y-1 text-sm font-bold text-[#B42318]">
                    {allergyItems.map((allergy) => <li key={allergy}>{allergy}</li>)}
                  </ul>
                ) : hasNoKnownAllergies ? (
                  <p className="mt-2 text-sm font-bold text-[#26352C]">No known allergies confirmed</p>
                ) : (
                  <p className="mt-2 text-sm font-bold text-[#B42318]">Allergy information not provided — ask before treatment.</p>
                )}
              </section>
              <section className="rounded-xl bg-[#EAF2E8] p-4">
                <h4 className="text-sm font-extrabold text-[#26352C]">Active Medications</h4>
                {medicationItems.length ? (
                  <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-[#26352C]">
                    {medicationItems.map((medication) => <li key={medication}>{medication}</li>)}
                  </ul>
                ) : <p className="mt-2 text-sm text-[#26352C]/75">None recorded</p>}
              </section>
            </div>

            {guidePhone ? (
              <a href={`tel:${guidePhone}`} className="mt-4 flex min-h-12 items-center justify-center rounded-xl bg-[#39765B] px-4 py-3 text-center font-extrabold text-white transition hover:bg-[#2D6049]">
                Call Guide
              </a>
            ) : (
              <div className="mt-4">
                <button type="button" disabled className="min-h-12 w-full rounded-xl bg-[#39765B] px-4 py-3 font-extrabold text-white opacity-60" title="No guide phone number was included in this QR pass.">
                  Call Guide
                </button>
                <p className="mt-1 text-center text-xs text-[#26352C]/65">No guide phone number was included in this pass.</p>
              </div>
            )}
          </m.article>
        )}

        <canvas ref={frameCanvasRef} className="hidden" />
    </MotionDialog>
  );
}
