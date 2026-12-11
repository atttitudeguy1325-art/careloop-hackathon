# CareLoop

CareLoop is a React + Vite project that hosts the existing caregiver dashboard and its interactive workspace. Tailwind CSS is bundled with the app. The medicine-strip image scanner uses a small Express API so the Gemini API key stays on the server.

## Run locally

1. Install Node.js 20 or newer.
2. Install dependencies with `npm install`.
3. Configure the Supabase URL, publishable key, and server-only service-role secret in `.env` as described below. Set `GEMINI_API_KEY` to enable image analysis and medicine-label/prescription text scanning.
4. Run `npm run dev`, then open the Vite URL shown in the terminal.

Supabase configuration is required for sign-in and patient data. Image analysis is optional and reports a clear configuration error until its Gemini key is set.

## Medication alarms

Guides can enter one or more exact daily alarm times while adding a medicine. AI can prefill a time only when it reads an exact clock time in that medicine's prescription directions; the guide must verify and approve that suggestion. AI does not choose a medication schedule when instructions are missing or unclear. Leave the alarm blank and confirm timing with the prescriber instead.

Patients sign in on each device, choose **Enable medication alarms**, and allow browser notifications. Alarm times are interpreted in that device's saved IANA timezone. While the patient view is open, CareLoop checks due times locally, groups simultaneous medicines, and shows a repeating alarm with **Taken** and 5/10-minute **Snooze** controls. Sound and vibration preferences, volume, and a 15-second alarm test are under **Alarm settings**. Audio must be unlocked by a user gesture and vibration is browser/device dependent. The scheduler uses a short two-minute lookback to recover from brief delays; it does not replay a backlog of old doses after a long outage.

Background push requires HTTPS (localhost is allowed for development), a browser with Web Push support, Supabase migrations 004 and 005, and a continuously running Express server. The scheduler checks due reminders every 15 seconds, uses database delivery leases to avoid overlapping sends, and persists snoozes and acknowledgements in the existing delivery ledger. A push accepted by the browser service is not proof that the OS displayed it. Android Chrome and installed PWAs can receive push while closed where the browser/OS permits; delivery can be delayed or suppressed by battery settings, offline state, browser restrictions, or OS suspension. iOS Web Push requires a supported iOS version and an installed Home Screen web app; it is not a continuous audible alarm. For exact alarms guaranteed while fully closed or suspended, a native application with platform alarm scheduling is required. This is a reminder aid, not a medical device or a substitute for the prescription.

For Android installation, open CareLoop in Chrome over HTTPS and accept **Install CareLoop** when offered, or use the browser menu → **Install app** / **Add to Home Screen**. On iPhone/iPad, open the site in Safari and use **Share → Add to Home Screen**. A PWA does not bypass the operating system's notification or background-execution limits.

Generate a VAPID key pair with `npx web-push generate-vapid-keys`. Put the public key, private key, and a `mailto:` subject in the server environment as `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`. Keep the private key server-side and never use a `VITE_` prefix.

Restart `npm run dev` or `npm start` after changing `.env`; the running Express process does not reload environment values automatically.

To test the in-app sound/vibration immediately, open **Alarm settings → Test alarm**. To test push without waiting for a reminder, sign in as the patient and choose **Send test notification** in the session toolbar. A successful response means the push service accepted the request; check the device notification center to confirm it was displayed. Server logs use the `[push]` prefix and report scheduler counts and send status without printing VAPID secrets or subscription credentials.

The Elder View prefers the caregiver-uploaded photo attached to that exact medicine. If no photo is attached, it searches Openverse for a matching product image and displays it only when the medicine identity and a reusable Creative Commons/public-domain license are verified; otherwise it shows a placeholder rather than an unrelated condition diagram. Attribution, the original source, and the license are linked below the image. Uploaded strip/package photos are compressed and stored with the patient's medication data under the existing row-level security policies.

## Supabase setup

1. Copy `.env.example` to `.env`. Set `VITE_SUPABASE_URL` to the project root URL (do not include `/rest/v1`), `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key, and `SUPABASE_SERVICE_ROLE_KEY` to the project's service-role secret. The service-role secret is used only by Express; never prefix it with `VITE_`, expose it to the browser, or commit it.
2. Apply `supabase/migrations/20261211000100_careloop.sql`, `supabase/migrations/20261211000200_account_role_requests.sql`, `supabase/migrations/20261211000300_guide_managed_patient_accounts.sql`, `supabase/migrations/20261211000400_medication_push_reminders.sql`, and `supabase/migrations/20261211000500_medication_reminder_actions.sql` in order in the Supabase SQL Editor. Migration 005 adds delivery state, leases, and snooze/acknowledgement fields to the existing reminder ledger; it does not create another table. If earlier migrations are already applied, run only the remaining ones.
3. In Supabase **Authentication → Settings → User Signups**, turn off **Allow new users to sign up**. The server uses the service-role secret to create Guide and Patient Auth users; turning off public signup prevents patients from registering themselves.
4. Create a **Patient Guide** account from the app. Guide accounts are assigned the Guide role automatically.
5. Sign in as the Guide and use **Add patient**. That flow creates the patient's Auth account and database profile together. Give the patient the username and password entered there; patients cannot self-register.

Username login uses internal, non-deliverable Auth email aliases. This is a demo-oriented approach, not a production account system. Guides can manage their own patients; database row-level security continues to prevent one Guide from accessing another Guide's patients.

Patient profiles and medications are stored in Supabase and protected by row-level security. Existing browser-local demo accounts are not imported. Add Strip photo scanning and the AI RX Categorizer can read prescription photos, extract directions, and interpret clearly legible standard morning-afternoon-night notation while retaining the original text for review. Duplicate entries are filtered during scanning and checked again before saving. Verify medicine names, directions, schedule, and tablet counts against the prescription; unclear instructions must be confirmed with the prescriber. The AI does not recommend missing doses or fill in unclear directions. Use synthetic data for testing; this project is not a certified or production-ready health-record system.

## Production

Run `npm run build`, set the same environment variables on the server, and run `npm start`. The Express server serves the generated `dist` app and the `/api` endpoints.
