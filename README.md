# CareLoop

CareLoop is a React + Vite project that hosts the existing caregiver dashboard and its interactive workspace. Tailwind CSS is bundled with the app. The medicine-strip image scanner uses a small Express API so the Gemini API key stays on the server.

## Run locally

1. Install Node.js 20 or newer.
2. Install dependencies with `npm install`.
3. Configure the Supabase URL, publishable key, and server-only service-role secret in `.env` as described below. Set `GEMINI_API_KEY` to enable image analysis and medicine-label/prescription text scanning.
4. Run `npm run dev`, then open the Vite URL shown in the terminal.

Supabase configuration is required for sign-in and patient data. Image analysis is optional and reports a clear configuration error until its Gemini key is set.

## Medication alarms

Guides can enter one or more exact daily alarm times while adding a medicine, but must explicitly confirm every time against the prescription or prescriber instructions before saving. AI can prefill a time only when it reads an exact clock time in that medicine's directions; the guide must verify and approve that suggestion. A morning/afternoon notation is not converted into an invented clock time. Leave the alarm blank and confirm timing with the prescriber when it is unclear.

Patients sign in on each device, choose **Enable medication alarms**, and allow browser notifications. Alarm times are interpreted in that device's saved IANA timezone. While the patient view is open, CareLoop checks due times locally, groups simultaneous medicines, and shows a repeating alarm with **Taken**, **Dismiss**, and 5/10/15-minute **Snooze** controls. **Alarm settings** offers four previewable tones, including the supplied gentle-chime recording, a selected default tone, volume, vibration, and a 15-second test. These preferences are saved to the patient's existing `patients.data` JSONB using the existing authenticated `save_patient_data` RPC and load on other signed-in devices. Per-medication tone overrides are not included. Audio must be unlocked by a user gesture and vibration is browser/device dependent. The scheduler uses a short two-minute lookback to recover from brief delays; it does not replay a backlog of old doses after a long outage.

Background push requires HTTPS (localhost is allowed for development), a browser with Web Push support, Supabase migrations 004 and 005, and a continuously running Express server. The scheduler checks due reminders every 15 seconds, uses database delivery leases to avoid overlapping sends, and persists snoozes and acknowledgements in the existing delivery ledger. A push accepted by the browser service is not proof that the OS displayed it. Android Chrome and installed PWAs can receive push while closed where the browser/OS permits; delivery can be delayed or suppressed by battery settings, offline state, browser restrictions, or OS suspension. iOS Web Push requires a supported iOS version and an installed Home Screen web app; it is not a continuous audible alarm. For exact alarms guaranteed while fully closed or suspended, a native application with platform alarm scheduling is required. This is a reminder aid, not a medical device or a substitute for the prescription.

For Android installation, open CareLoop in Chrome over HTTPS and accept **Install CareLoop** when offered, or use the browser menu → **Install app** / **Add to Home Screen**. On iPhone/iPad, open the site in Safari and use **Share → Add to Home Screen**. A PWA does not bypass the operating system's notification or background-execution limits.

Generate a VAPID key pair with `npx web-push generate-vapid-keys`. Put the public key, private key, and a `mailto:` subject in the server environment as `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`. Keep the private key server-side and never use a `VITE_` prefix.

Restart `npm run dev` or `npm start` after changing `.env`; the running Express process does not reload environment values automatically.

To test the in-app sound/vibration immediately, open **Alarm settings → Test alarm**. To test push without waiting for a reminder, sign in as the patient and choose **Send test notification** in the session toolbar. A successful response means the push service accepted the request; check the device notification center to confirm it was displayed. Server logs use the `[push]` prefix and report scheduler counts and send status without printing VAPID secrets or subscription credentials.

### Android smoke test

1. Apply migrations 005 and 006, deploy over HTTPS, and ensure the Express scheduler is running.
2. In Android Chrome, sign in as the patient, open **Alarm settings**, preview/select a tone, enable vibration, and use **Test alarm**.
3. Use **Enable medication alarms**, allow notifications, then use **Send test notification** to verify push.
4. Create a test medication with a reminder time a few minutes ahead. Check the in-app alarm, Taken, Dismiss, and each snooze duration.
5. Repeat with the app backgrounded and then closed. Confirm the OS notification arrives and its supported actions work. Background sound/vibration are controlled by Android/browser notification settings, not the in-app tone selection.

The Elder View prefers the caregiver-uploaded photo attached to that exact medicine. If no photo is attached, it searches Openverse for a matching product image and displays it only when the medicine identity and a reusable Creative Commons/public-domain license are verified; otherwise it shows a placeholder rather than an unrelated condition diagram. Attribution, the original source, and the license are linked below the image. Uploaded strip/package photos are compressed and stored with the patient's medication data under the existing row-level security policies.

## Patient-safety behavior

Today's adherence is calculated from individual scheduled dose occurrences, not a medication-wide `TAKEN` flag. Dashboard confirmation requires the signed-in patient; push actions use a server-issued token tied to that patient's notification subscription. Confirmation records the occurrence in the existing patient JSON data and prevents that occurrence from being scheduled again. Medication schedules and allergy information that are missing remain explicitly unconfirmed rather than being presented as known.

The ER QR is generated on demand as a signed, read-only token that expires after 30 minutes. Patient details are fetched from the server after scanning; they are not embedded in the QR itself. Generate a fresh pass when needed and treat the active QR like a temporary access link. The Emergency button submits a caretaker-call request: real dialing requires Twilio credentials, and otherwise the call is simulated. It never contacts emergency dispatch or books an ambulance. The refill control does not send anything to a pharmacy; contact the care guide or pharmacy directly. No Supabase reset is required.

## Supabase setup

1. Copy `.env.example` to `.env`. Set `VITE_SUPABASE_URL` to the project root URL (do not include `/rest/v1`), `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key, and `SUPABASE_SERVICE_ROLE_KEY` to the project's service-role secret. The service-role secret is used only by Express; never prefix it with `VITE_`, expose it to the browser, or commit it.
2. Apply `supabase/migrations/20261211000100_careloop.sql`, `supabase/migrations/20261211000200_account_role_requests.sql`, `supabase/migrations/20261211000300_guide_managed_patient_accounts.sql`, `supabase/migrations/20261211000400_medication_push_reminders.sql`, `supabase/migrations/20261211000500_medication_reminder_actions.sql`, `supabase/migrations/20261211000600_medication_alarm_preferences_and_dismiss.sql`, `supabase/migrations/20261211000700_guide_scoped_patient_usernames.sql`, and `supabase/migrations/20261211000800_emergency_requests.sql` in order in the Supabase SQL Editor. Migration 005 adds delivery state, leases, and snooze/acknowledgement fields to the existing reminder ledger. Migration 006 adds persisted dismissal state; preferences use the existing patient-data RPC and no new table. Migration 007 allows different Guides to create separate patient profiles using the same patient username while preventing duplicates within a Guide. Migration 008 creates the additive emergency-call records and call-log tables. If earlier migrations are already applied, run only the remaining ones.
3. In Supabase **Authentication → Settings → User Signups**, turn off **Allow new users to sign up**. The server uses the service-role secret to create Guide and Patient Auth users; turning off public signup prevents patients from registering themselves.
4. Create a **Patient Guide** account from the app. Guide accounts are assigned the Guide role automatically.
5. Sign in as a Guide and use **Add patient** to create a separate patient account and profile. Different Guides can each create a patient named `amma` or `nanna`; those profiles and passwords are independent. Patient sign-in requires the creating Guide's username, the patient's username, and the patient's password.

Username login uses internal, non-deliverable Auth email aliases. This is a demo-oriented approach, not a production account system. Guides can manage only their own patient profiles; database row-level security prevents one Guide from accessing another Guide's patients.

Patient profiles and medications are stored in Supabase and protected by row-level security. Patient usernames are unique within each Guide's records, while Auth login identities remain distinct per patient profile. Existing browser-local demo accounts are not imported. Add Strip photo scanning and the AI RX Categorizer can read prescription photos, extract directions, and interpret clearly legible standard morning-afternoon-night notation while retaining the original text for review. Duplicate entries are filtered during scanning and checked again before saving. Verify medicine names, directions, schedule, and tablet counts against the prescription; unclear instructions must be confirmed with the prescriber. The AI does not recommend missing doses or fill in unclear directions. Use synthetic data for testing; this project is not a certified or production-ready health-record system.

## Optional Twilio test calls

Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and `PUBLIC_BASE_URL` in the server-only `.env` file. `PUBLIC_BASE_URL` must be an HTTPS URL that reaches the Express server; for local development, use a tunnel such as ngrok. The Vite API proxy follows `PORT` (default `3001`). The `/api/test-call/twiml` callback serves a fixed CareLoop test message over GET or POST. Never expose the Twilio auth token to the browser or commit `.env`.

The red Emergency button creates an alert and requests a caretaker call. Twilio credentials are required for an actual call; without them, the request is simulated. CareLoop does not book or contact an ambulance service.

Twilio Trial accounts require the destination number to be verified in the Twilio Console before calling it. Outbound calling to the destination country may also need to be enabled in Voice Geo Permissions.

## Production

Run `npm run build`, set the same environment variables on the server, and run `npm start`. The Express server serves the generated `dist` app and the `/api` endpoints.

### Deploying the API with Vercel

The root `vercel.json` builds the Vite app to `dist` and rewrites `/api/*` requests to the shared `api/handler.js` function, which forwards them to the existing Express app in `server/index.js`. Set the Vercel project root directory to the repository root. Add the environment variables from `.env.example` in Vercel Project Settings; `.env` is ignored and is not deployed. Guide registration requires the frontend Supabase URL and publishable key, plus the server-only `SUPABASE_SERVICE_ROLE_KEY`; never set the service-role key as a `VITE_` variable. Apply migrations 001 and 002 before registering Guide accounts. The API function allows up to 30 seconds, and `GET /api/health` can be used to verify that the deployed API function is reachable.

If a Guide registration request times out, check whether the account can sign in before trying again. Repeated registration requests cannot create a second account with the same username; if an existing Guide account is confirmed with the submitted password, the API reports registration success.

Vercel functions do not keep the Express process or its 15-second reminder interval running between requests. The protected `GET /api/cron/medication-reminders` endpoint can run a sweep when invoked with `Authorization: Bearer <CRON_SECRET>`. Configure an external scheduler to call it, or use Vercel Cron on a plan that supports a one-minute schedule. Vercel Hobby Cron is limited to once per day, which is not suitable for medication reminders. For the existing 15-second schedule, run Express as a persistent Node service instead.

Vercel's default function request-body limit is 4.5 MB, while CareLoop's image endpoints allow larger uploads. On an eligible Pro/Enterprise project, Vercel documents a 20 MiB request-body option that requires Fluid Compute, Performance 4 GB memory, and the `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1` project environment variable. Otherwise, requests exceeding Vercel's limit can fail before reaching Express.
