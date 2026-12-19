# Onboarding emails

Seven automatic emails from **Meet from E-Way Easy &lt;meet.akabari@ewayeasy.in&gt;** (Hostinger mailbox).
Code: `artifacts/api-server/src/lib/nurture.ts` (who gets what, when), `nurture-templates.ts` (the emails),
`smtp-mailer.ts` (sending), `routes/email-links.ts` (open, click, unsubscribe), `routes/admin-email.ts` and the
admin panel's **Email** page.

| Email | When | Stops when |
|---|---|---|
| Welcome | Right after sign-up | — |
| API setup | Next day, 9–11 AM | API login verified |
| API login help | Right after the portal refuses an API login someone tries to save (web or Android): wrong username or password, API user not made for or not linked to our GSP. Not when the provider is down, times out, is rate-limited or not configured | That GSTIN's login verified; at most once a day and 3 times per GSTIN |
| First invoice | Day 3, 9–11 AM | An invoice exists |
| First e-way bill | 1 day after the first invoice, 9–11 AM | An e-way bill exists |
| Add credits | Day 7, 9–11 AM: API login verified, never paid, under 15 credits | First payment |
| Low credits | Paying customers, the moment the balance drops under 15 credits (3 e-way bills), 8 AM–9 PM; otherwise the next 9 AM run | Recharged; at most once a week |

- One email at a time: at least 2 days between emails (20 h after the welcome). Low credits and API login help are not held back by that gap
  (API login help does push the next scheduled email back by 2 days).
- API login help: `PUT /ewb-credentials` (routes/ewb.ts) only records the refused attempt in the account, as before; `emailAccountEvents`
  sees the new refused attempt and sends the email (`onLoginRefused` in nurture.ts), so the user's answer is not slowed down.
  The email names the GSTIN and the likely mistake (no `_API_`, a GSTIN or e-mail as username, over 15 characters; special characters are not a mistake: every accepted login had them),
  never the username or password typed. Each send is logged with the GSTIN and reason; the admin Email page shows them under
  Who got what → Email: API login help.
- At most **daily limit** emails a day (default 50). Welcome and low-credits emails are never held back but count.
  The 9–11 AM runs (every 15 minutes) spread the rest of the day's limit over the two hours, most urgent first.
- Unsubscribe: the link in the header and footer opens one page with one button; the mail app's own
  unsubscribe button (List-Unsubscribe one-click) works too. Unsubscribed people get no more onboarding emails.
  Login codes and receipts are separate (Resend) and still arrive.
- After the receiving server refuses an address 3 times in a row (550/551/553, unknown user, mailbox unavailable),
  it gets no more emails. Bounces that arrive later land in the mailbox.
- Hostinger sometimes drops the connection ("socket disconnected before secure TLS", "Connection closed unexpectedly").
  Each run uses one SMTP connection for all its emails and closes it at the end. A dropped send is tried once more after
  5 s on a new connection; if that also fails it is logged as failed and a later run sends it (API login help: the next
  refused login). Drops, timeouts and
  login errors never count toward the 3 refusals.
- Each email's button goes through `/api/email/c/…` (click count) to `https://ewayeasy.in/open/<screen>`
  (website repo: `src/app/open/[target]`), which opens the Android app at that screen or the web app.

## Functions

- `emailNurture`: schedule `*/15 9-10 * * *` Asia/Kolkata.
- `emailAccountEvents`: Firestore `workspaces/{id}` written: welcome on create, low credits when the balance crosses 15,
  API login help when a refused login attempt is added.
- `api`: admin routes and the public email links. All three use the secret `SMTP_PASSWORD`.

## Connect the mailbox (once)

1. Hostinger hPanel → Emails → meet.akabari@ewayeasy.in: know the mailbox password (or reset it there).
2. In a terminal, in this repo (the password is typed into the prompt, never into a file or chat):
   `firebase functions:secrets:set SMTP_PASSWORD --project ewb---generator --account <your Firebase deploy account>`
3. Deploy (below). The admin panel's Email page then shows "Mailbox: Connected".

DNS for ewayeasy.in is already set for Hostinger mail (SPF, DKIM, DMARC `p=none`). After a few weeks of clean sending,
DMARC can be tightened to `p=quarantine`.

## Deploy

From `D:\github-push\ewb-generator-app` (never from an old copy), with `functions/.env` holding the real settings:

`firebase deploy --only functions:api,functions:emailNurture,functions:emailAccountEvents,hosting --project ewb---generator --account <your Firebase deploy account>`

Website (`/open` page): from the website repo, `firebase deploy --only hosting --project ewayeasy-website --account akabarimeet4@gmail.com`.

## Go live

Admin panel → Email: send yourself a test of each email, approve each one, then **Start sending**.
Nothing is sent before that.
