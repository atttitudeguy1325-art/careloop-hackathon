# CareLoop

CareLoop is a React + Vite project that hosts the existing caregiver dashboard and its interactive workspace. Tailwind CSS is bundled with the app. The medicine-strip image scanner uses a small Express API so the Gemini API key stays on the server.

## Run locally

1. Install Node.js 20 or newer.
2. Install dependencies with `npm install`.
3. Configure the Supabase URL, publishable key, and server-only service-role secret in `.env` as described below. Set `GEMINI_API_KEY` to enable image analysis and medicine-label/prescription text scanning.
4. Run `npm run dev`, then open the Vite URL shown in the terminal.

Supabase configuration is required for sign-in and patient data. Image analysis is optional and reports a clear configuration error until its Gemini key is set.

The Elder View prefers the caregiver-uploaded photo attached to that exact medicine. If no photo is attached, it searches Openverse for a matching product image and displays it only when the medicine identity and a reusable Creative Commons/public-domain license are verified; otherwise it shows a placeholder rather than an unrelated condition diagram. Attribution, the original source, and the license are linked below the image. Uploaded strip/package photos are compressed and stored with the patient's medication data under the existing row-level security policies.

## Supabase setup

1. Copy `.env.example` to `.env`. Set `VITE_SUPABASE_URL` to the project root URL (do not include `/rest/v1`), `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key, and `SUPABASE_SERVICE_ROLE_KEY` to the project's service-role secret. The service-role secret is used only by Express; never prefix it with `VITE_`, expose it to the browser, or commit it.
2. Apply `supabase/migrations/20261211000100_careloop.sql`, `supabase/migrations/20261211000200_account_role_requests.sql`, and `supabase/migrations/20261211000300_guide_managed_patient_accounts.sql` in order in the Supabase SQL Editor. If the first two have already been applied, run only the third.
3. In Supabase **Authentication → Settings → User Signups**, turn off **Allow new users to sign up**. The server uses the service-role secret to create Guide and Patient Auth users; turning off public signup prevents patients from registering themselves.
4. Create a **Patient Guide** account from the app. Guide accounts are assigned the Guide role automatically.
5. Sign in as the Guide and use **Add patient**. That flow creates the patient's Auth account and database profile together. Give the patient the username and password entered there; patients cannot self-register.

Username login uses internal, non-deliverable Auth email aliases. This is a demo-oriented approach, not a production account system. Guides can manage their own patients; database row-level security continues to prevent one Guide from accessing another Guide's patients.

Patient profiles and medications are stored in Supabase and protected by row-level security. Existing browser-local demo accounts are not imported. Add Strip photo scanning and the AI RX Categorizer can read prescription photos, extract directions, and interpret clearly legible standard morning-afternoon-night notation while retaining the original text for review. Duplicate entries are filtered during scanning and checked again before saving. Verify medicine names, directions, schedule, and tablet counts against the prescription; unclear instructions must be confirmed with the prescriber. The AI does not recommend missing doses or fill in unclear directions. Use synthetic data for testing; this project is not a certified or production-ready health-record system.

## Optional Twilio test calls

Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and `PUBLIC_BASE_URL` in the server-only `.env` file. `PUBLIC_BASE_URL` must be an HTTPS URL that reaches the Express server; for local development, use a tunnel such as ngrok. The Vite API proxy follows `PORT` (default `3001`). The `/api/test-call/twiml` callback serves a fixed CareLoop test message over GET or POST. Never expose the Twilio auth token to the browser or commit `.env`.

The red Emergency button is demo-only: it creates a demo alert and calls the caretaker, but does not book or contact an ambulance.

Twilio Trial accounts require the destination number to be verified in the Twilio Console before calling it. Outbound calling to the destination country may also need to be enabled in Voice Geo Permissions.

## Production

Run `npm run build`, set the same environment variables on the server, and run `npm start`. The Express server serves the generated `dist` app and the `/api` endpoints.
