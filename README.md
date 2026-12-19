# EWB Vendor App

Android / iOS app (Expo + React Native) that helps Indian vendors create GST sales invoices, generate and manage e-way bills, and check GSTR-1 / 2B / 3B status. A trusted Express backend sits between the app and every provider.

The product spec is in git history under `.conversation/attached_assets/` (README + screens 01–12).

## Run locally

```bash
pnpm install
pnpm --filter @workspace/api-server run build
cp artifacts/api-server/.env.example artifacts/api-server/.env   # add your keys
pnpm --filter @workspace/api-server run start     # API on http://localhost:5000 (loads .env)
cd artifacts/ewb-vendor-app && npx expo start      # press w (web), a (Android), i (iOS)
```

The web build talks to `http://localhost:5000` automatically. On a phone, set `EXPO_PUBLIC_API_URL=http://<your-LAN-IP>:5000`. Without Firebase env vars, the sign-in screen offers **Open local preview** (test data, sandbox providers).

## Deploy

Everything runs on Firebase: Authentication, the API as a Cloud Function, Firestore for data, and Hosting for the website (`firebase deploy`), plus building/installing the Android APK. See [docs/DEPLOY.md](docs/DEPLOY.md).

## What's in the app

| Area | Screens |
|---|---|
| Access | Email + password with 6-digit email OTP at sign-up (server-enforced), Continue with Google, password reset, session restore, preview mode, business setup with GSTIN check-digit validation |
| Dashboard | Month sales, 4 tappable stats (invoices, generated, active, expired), GST strip, expiring-soon alert, recent activity, pull to refresh, offline banner |
| Invoices | Search, status chips, date filters, 6 layout templates, long-press duplicate/delete, pagination |
| Invoice editor | Collapsible sections, saved buyer/product/transporter pickers, auto CGST+SGST vs IGST, qty × rate, inline errors, autosave, sticky total, locked after EWB |
| PDF import | Pick PDF → server extracts fields with confidence tags → review in editor |
| E-way bill | Server re-validation, acknowledgement, idempotent generate, timeout reconciliation, success screen, detail with validity bar, update vehicle / extend / cancel (legal time windows), print / PDF / share |
| GST status | Per GSTIN + period, refresh (rate-limited), return details with ARN |
| Wallet | Credit balance, bills generated, cost per action, history; credits held and refunded on failure |
| Account | Profile, multiple GST registrations, saved details, plan & usage, appearance (system/light/dark), cloud sync, data export, deletion request, sign out |

## Admin panel

`/admin/` on the Hosting site: users, e-way bills, API usage and provider quota, payments, credits, reconciliation, exports and audit log, with Super / Finance / Support / Technical roles checked by the server. Setup and metric definitions: [docs/ADMIN.md](docs/ADMIN.md).

## Tests

`pnpm --filter @workspace/api-server test` runs the server unit tests: email OTP, registration grants, and the store (JSON-file backend). To also test the Firestore backend, run them inside the emulator:

```bash
firebase emulators:exec --only firestore --project demo-ewb "pnpm --filter @workspace/api-server test"
```

## Architecture

- **Mobile** (`artifacts/ewb-vendor-app`): local-first store (`state/app-store.tsx`) persists to device and syncs to the backend (last write wins per record). Domain rules: `lib/domain.ts`. API client: `lib/api.ts`. UI kit: `components/AppUI.tsx`. Dialogs/toasts: `components/Dialog.tsx`.
- **Backend** (`artifacts/api-server`): an Express app (`src/app.ts`), deployed as the Cloud Function `api` (`src/functions.ts`, built into `functions/` by `build-functions.mjs`). `lib/store.ts` keeps each workspace in Firestore (one transaction per update; large sections such as e-way bills and synced invoices are one document per record). `providers/ewb-provider.ts` and `providers/gst-provider.ts` are adapter interfaces with **sandbox** implementations; `lib/validation.ts` holds the authoritative rules; `routes/` holds e-way bills, GST, PDF, sync, subscription.
- E-way bill generation is never queued offline. Retries reuse an idempotency key, so a duplicate submission returns the existing bill instead of creating a second one.

## Environment

| Variable | Where | Purpose |
|---|---|---|
| `google-services.json` (git-ignored; EAS file variable `GOOGLE_SERVICES_JSON`) | Android app | Enables Google + email sign-in via React Native Firebase (Google web client ID is read from it) |
| `EXPO_PUBLIC_FIREBASE_API_KEY`, `_PROJECT_ID`, `_APP_ID`, `_AUTH_DOMAIN` | web app | Enables Google + email sign-in on web (preview mode is hidden) |
| `EXPO_PUBLIC_API_URL` | app | Backend URL |
| `EXPO_PUBLIC_SUPPORT_EMAIL` | app | Support / deletion requests |
| `FIREBASE_PROJECT_ID` | server | Requires and verifies Firebase ID tokens (otherwise sandbox workspace IDs are accepted) |
| `EWB_PROVIDER`, `GST_PROVIDER` | server | Provider adapter (default `sandbox`) |
| `PLANS_JSON`, `BILLING_PROVIDER` | server | Real plans / billing (defaults are labelled samples) |
| `STORE`, `DATA_DIR`, `PORT` | server | `STORE=firestore` on Cloud Functions (set automatically); otherwise JSON files in `DATA_DIR` for local development. Port (dev default 5000) |
| `GSTINAPI_KEY`, `EWB_PROVIDER=gstinapi`, `GSTINAPI_TEST_MODE` | server | GSTIN verification (cached once per GSTIN) and e-way bills via gstinapi.in. Live: `functions/.env`; local: `artifacts/api-server/.env` (see the `.env.example` files) |
| `RESEND_API_KEY`, `EMAIL_FROM`, `OTP_PEPPER`, `GOOGLE_APPLICATION_CREDENTIALS` (local only) | server | Email OTP registration: code delivery, code hashing, Firebase Admin to activate verified accounts |
| `EWB_CREDENTIALS_SECRET` | server | Encrypts each GSTIN's e-way bill portal password |
| `WALLET_START_CREDITS`, `CREDIT_COSTS_JSON` | server | Credit wallet: starting credits (default 0), cost per action (generate 5; Part-B, consolidate, cancel, extend 5). Credits are added by hand in the admin panel. |
| `CREDIT_PRICE_PAISE`, `CREDIT_PACKS_JSON`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | server | Buying credits (1 credit = ₹1) through Razorpay payment links |

## Before production (launch blockers)

1. Contract a licensed GSP and implement its adapter behind the `EwbProvider` / `GstProvider` interfaces.
2. Set `FIREBASE_PROJECT_ID` so the server rejects unauthenticated calls.
3. Rate limits are kept in memory per function instance (up to 10 instances); move them to Firestore or Redis if abuse becomes a problem. Data is already in Firestore with transactions.
4. Wire App Store / Play billing and approve real plans (no prices are final).
5. Approve PDF retention policy (currently processed in memory, not stored) and set the support email.
