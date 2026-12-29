# Admin panel

The admin panel is a web page on Firebase Hosting at `https://<project>.web.app/admin/` (for this project, https://ewb---generator.web.app/admin/). It reads and changes data only through the API (`/api/admin/*`, `artifacts/api-server/src/routes/admin.ts`). The API checks the signed-in admin's role on every call. There is no second backend and no database access from the browser; Firestore rules still deny all client access.

## First-time setup

1. In `functions/.env`, set your own email (an EwayEasy account with a verified email, e.g. the Google account you sign in with):
   ```
   SUPER_ADMIN_EMAILS=you@example.com
   ```
2. Firebase console → Project settings → Your apps: if there is no **Web** app, add one (any nickname, no Hosting setup). The panel loads its Firebase config from Hosting's `/__/firebase/init.json`, which exists only when a web app is registered.
3. Deploy the API and the website: `npx -y firebase-tools@15.33.0 deploy --only functions,hosting`
4. Open `/admin/`, sign in with Google or email + password. Other admins: **Admins & roles → Add or change admin** (they need an account with a verified email; they sign in again afterwards).

Removing an email from `SUPER_ADMIN_EMAILS` (and deploying) removes that super admin. A role given in the panel is stored as the `admin_role` custom claim on the Firebase account and is read live (cached 60 s) on every call, so removing it takes effect within a minute.

## Roles

| Permission | Super | Finance | Support | Technical |
| --- | --- | --- | --- | --- |
| Overview, users, e-way bills, e-invoices, login checks, products, customer orders | ✓ | ✓ | ✓ | ✓ |
| Names, emails, full GSTINs, users' customers | ✓ | ✓ | ✓ | masked |
| Subscriptions, payments, old credit ledger | ✓ | ✓ | ✓ | – |
| Give a plan, adjust credits, re-check payments | ✓ | ✓ | – | – |
| Analysis (daily API cost, money received, profit), Revenue | ✓ | ✓ | – | – |
| API usage and provider quota | ✓ | – | – | ✓ |
| Reconciliation, settings and health | ✓ | ✓ | – | ✓ |
| Audit log, CSV exports | ✓ | ✓ | – | – |
| Suspend accounts, manage admins | ✓ | – | – | – |

High-risk changes (giving a plan, credit adjustments, suspensions, role changes) also need a sign-in within the last 15 minutes. The panel asks the admin to sign in again when it is older. Admin sessions end when the browser closes, or after 30 minutes without activity.

## Where each number comes from

| Metric | Source and rule |
| --- | --- |
| Users, verified, suspended, last sign-in | Firebase Authentication account list |
| New users | Account creation time, in India time |
| E-way bills generated | Provider-confirmed bill records (`workspaces/{uid}/ewbs`), by generation time. Status is the current one (expired = past valid-until). |
| Generation attempts, success rate | `ewb_generate` provider calls in the period (one per HTTP attempt) |
| API requests, failures, timeouts, response times | `api_calls` log: one record per outbound request to gstinapi.in or Google Routes (each retry is its own record). Logging started with this release; earlier traffic is not counted. |
| Provider credits left | `credits_remaining` as gstinapi.in last reported it on a response (`provider_status/gstinapi`). Shown with its report time; "Not reported" until then. Nothing is estimated. |
| Plan, start date, end date, days left | The account's plan (`workspace.plan`). "On" or "over" is worked out when the page is read; a renewing plan stays on for up to 2 days after its end while Google has not been asked yet. |
| Autopay (renews by itself) | What Google Play said when it was last asked: when the app is opened (at most once a day), and every hour from the plan's last day (`runPlanChecks`, in the `nudges` function). Someone who switches autopay off in Google Play is seen at the next check. |
| Income a month (MRR) | Paid Google Play plans with autopay on now, at our list prices; 6 months and 1 year count for one month of them. Free trials, plans given by an admin and testers' purchases are not in it. |
| Credits bought / welcome / adjusted / consumed | Wallet ledger entries in the period: `topup`, `grant`, `adjust`, and `charged` charges. Holds returned after a failed or unknown call count as "returned on failures", never as consumed. |
| Outstanding credits | Sum of current wallet balances |
| Payments, collected | Plan payments (Google Play, each renewal on its own) and older credit purchases with status `paid`, by paid time. A plan's amount is the order total Google reports, with discounts and taxes. When Google does not tell it, our list price is used and marked "our list price"; the service account then most likely lacks the Play Console permission to see orders. Gateway fees are not recorded, so this is not profit. Test purchases are excluded. |
| Products, catalogue links, customers' orders | The app's synced records (`products`, `orders`) and `workspace.catalogueLinks`, read when one of these pages is opened and kept for 5 minutes. The link itself is never shown. A catalogue PDF is made on the phone and is not known to the server. An order's value is worked out at the rates it was sent with, GST included. |
| E-invoices | `workspaces/{uid}` e-invoice records, by the time of the last answer. Counts are real IRNs only; those made in test mode are listed apart. |
| E-invoice login checks | `workspace.einvLoginAttempts` (last 40 tries of each account: saving a login, trying the e-way bill login, and logins refused or first accepted while an e-invoice was made). Older tries come from the account's audit trail, without the username. Passwords are never kept, only their length and kinds of characters. |
| Trial to Paid | Accounts whose free trial started (`workspace.plan.trial`), without admins, suspended accounts, test purchases and plans given by an admin. Paid = a real plan payment. What an account did is counted from the trial's start to its first payment or the trial's end; "opened the payment" comes from the `payment_steps` log (180 days). The final rate uses only trials whose month is over. Older accounts start a trial too, on the day they first open an app with plans: "New sign-ups" leaves them out. |
| Trial to Paid: whom to call | Trials without a payment that opened the payment in the last 14 days, used 80% of a trial limit, end within 7 days while the app was opened on 3 of the last 7 days (`app_opens`), or ended in the last 14 days after making a document. The phone number is the one in the user's business details. |
| Analysis: API credits used | Counted from `api_calls` with gstinapi.in's published prices (`API_PRICES` in `lib/admin-analysis.ts`): e-way bill, Part-B, extension, consolidated bill and e-invoice 3, cancel 2, GSTIN lookup 1, a document the portal refuses 1 (from 26 Dec 2026). Login checks, test mode, time-outs and repeats of the same e-way bill are free. A finished day's count is kept in `api_days/{day}`. If gstinapi.in changes its prices, change `API_PRICES` and raise `VERSION`. |
| Analysis: cost, money, profit | Cost = credits × `API_CREDIT_COST_PAISE` (50 = ₹0.50). Money = plan payments and older credit sales by paid time, as customers paid them: Google Play's fee and GST are not taken off. Profit = money − cost. A day whose calls are no longer in the log shows no cost and no profit, and is left out of the totals. |
| Webhook deliveries | `payment_events` log: every verified Razorpay delivery, plus refused signatures. Plan payments are logged there too (`plan.paid`), for the list of latest payments. |

Totals are built from all records at most once a minute and shared by all admin screens ("data as of" on each page). When the counters are built (Settings & health), the Overview and Users pages read the user index instead. After a release that adds fields to it (plans did), press **Rebuild counters** once; until then the Overview says how many accounts are not counted yet.

## Reconciliation checks

Each check is run per account; nothing is fixed automatically.
- **Payments and credits:**
  - a plan paid for, on an account without a plan;
  - a plan payment recorded at our list price because Google did not tell the amount (low);
  - a paid credit purchase with no credit entry;
  - a purchase credited twice;
  - credits added without a payment;
  - a top-up that points to an unknown purchase;
  - an unpaid payment link more than an hour old;
  - a webhook that credited an unknown purchase.
- **Charges and bills:**
  - a charge with no bill;
  - a bill charged twice;
  - a bill with no charge;
  - a bill number recorded twice.
- **Balances:**
  - a balance that does not equal its ledger;
  - a negative balance;
  - credits held for more than 15 minutes.

## Actions

| Action | Who | What it does |
| --- | --- | --- |
| Give a plan | Super, Finance | Puts the account on a plan without a payment, for a period or until a day. Refused while a Google Play subscription of the account renews by itself. The customer is notified; needs a reason, which is audited. |
| Adjust credits | Super, Finance | Adds or removes credits through the wallet ledger, in one transaction. It is applied once per request reference, never goes below zero, needs a reason, and is recorded in the customer's ledger, the account history and the admin audit log. |
| Re-check payment | Super, Finance | Asks Razorpay for the link's real status. If it is paid, it credits once, the same way the webhook does. A payment can never be marked paid by hand. |
| Suspend / reactivate | Super | Disables Firebase sign-in and revokes sessions. The API refuses the account within a minute. Data is kept. |
| Admins & roles | Super | Sets or removes the `admin_role` claim |

E-way bills are read-only in the panel: they are created, cancelled and changed only from the app, by the business that owns them.

## Audit log

The `admin_audit` collection is append-only. Nothing in the app updates or deletes it, and clients cannot reach Firestore. It records:
- admin sign-ins (`admin.session`);
- denied access and denied actions;
- account views (`admin.user.view`);
- plans given, and credit adjustments, with the plan or balance before and after;
- suspensions, payment re-checks and role changes;
- reconciliation runs and exports.

Each record has the admin, role, target, outcome, reason, correlation ID and IP address.

## Not available yet

| Asked for | Status | What is needed |
| --- | --- | --- |
| Refunds, chargebacks | Not tracked: a refund made in Play Console does not change the payment here | Reading voided purchases from Google Play, and Razorpay `refund.*` webhooks |
| Editable plan prices | Set in Play Console and `lib/plans.ts` together | – |
| Editable credit packages and prices | Server settings (`CREDIT_PRICE_PAISE`, `CREDIT_PACKS_JSON`, `CREDIT_COSTS_JSON`) | Versioned price records, if prices should change from the panel |
| Alerts (email on failure spikes, low quota) | Not built | A scheduled function and an email channel (Resend is already configured) |
| Admin multi-factor sign-in | Not enforced | Firebase Identity Platform (MFA); then require it in `requireAdmin` |
| Gateway fees, GST split of payments | Not recorded | Razorpay settlement data |
| API calls before this release | Not logged | Counting starts at deploy |
| Google Play's fee, ads, Firebase and Google Maps in the profit | Not in the Analysis page | Google Play's earnings reports, and the bills of the others |
| Which ad or link a user came from | Not known | The app sending Google Play's install referrer at sign-up, then a source column in Trial to Paid |
| Catalogue PDFs made in the app | Not known to the server | The app telling the server when one is made |

## Scale

Each refresh reads every workspace document and its e-way bills (about 1 read per account plus 1 per bill), at most once a minute per server instance while an admin has the panel open. API usage reads up to 20,000 log records per query; the panel says when a period hits that cap.

Past a few thousand accounts, keep per-day counters at write time instead (bills, credits, payments per day), and query those.
