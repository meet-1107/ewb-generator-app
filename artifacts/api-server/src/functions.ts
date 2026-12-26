import "./functions-env";
import { onRequest } from "firebase-functions/https";
import { onSchedule } from "firebase-functions/scheduler";
import { onDocumentWritten } from "firebase-functions/firestore";
import { defineSecret } from "firebase-functions/params";
import { runNudges } from "./lib/nudges";
import { runLoginRechecks } from "./lib/login-recheck";
import { runPlanChecks } from "./lib/account-plan";
import { onLoginRefused, onPlanLimit, runNurtureBatch, sendWelcome } from "./lib/nurture";
import { logger } from "./lib/logger";
import { nurtureMailer } from "./lib/smtp-mailer";
import app from "./app";

/** The founder's mailbox password for the onboarding emails: `firebase functions:secrets:set SMTP_PASSWORD`. */
const smtpPassword = defineSecret("SMTP_PASSWORD");

/**
 * The API as one HTTPS Cloud Function. Firebase Hosting forwards /api/** to
 * it (firebase.json), so the app and website use https://<project>.web.app.
 * Deploy with `firebase deploy`; settings and keys come from functions/.env.
 */
export const api = onRequest(
  // 300 s: an e-way bill call can take up to ~140 s (45 s timeout, retried on 429/502), which must finish before the instance is stopped.
  // Up to 100 instances × 80 requests at once (8,000 in flight) for busy hours; instances start only
  // when needed and are billed only while they run. maxInstances is also the spending cap.
  // SMTP_PASSWORD: the admin panel's "Send me a test" button.
  { region: "asia-south1", memory: "1GiB", cpu: 1, timeoutSeconds: 300, maxInstances: 100, concurrency: 80, secrets: [smtpPassword] },
  app,
);

/**
 * Every hour: subscription plans whose end has come are checked with Google Play, so a renewal gets its invoice and new
 * end date without the app being opened (lib/account-plan.ts); then the reminders for users who stopped opening the
 * app, at their usual hour (lib/nudges.ts).
 */
export const nudges = onSchedule({ schedule: "0 * * * *", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 540, maxInstances: 1 }, async () => {
  await runPlanChecks().catch((error) => logger.error({ err: (error as Error).message }, "Plan checks failed"));
  await runNudges();
});

/**
 * Every 15 minutes from 7:00 to 22:45 IST: portal API logins saved without a check (3 checks per GSTIN
 * every 15 minutes, or no answer) are checked again and the user is notified (lib/login-recheck.ts).
 */
export const recheckLogins = onSchedule({ schedule: "*/15 7-22 * * *", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 540, maxInstances: 1 }, async () => {
  await runLoginRechecks();
});

/** Every 15 minutes from 9:00 to 10:45 IST: the onboarding emails, within the daily limit (lib/nurture.ts). */
export const emailNurture = onSchedule({ schedule: "*/15 9-10 * * *", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 540, maxInstances: 1, secrets: [smtpPassword] }, async () => {
  await runNurtureBatch();
});

/**
 * On every change to an account document (workspaces/<uid>; the big sections live in subcollections and do not fire it):
 * - created: the welcome email, right after sign-up (the account's first write creates it)
 * - the last e-way bill or e-invoice of the trial or the month was used: the plan-limit email, right away (8 AM–9 PM IST)
 * - the portal refused an API login the user just tried to save (PUT /ewb-credentials, web or Android):
 *   the API login help email, right away. The route only records the attempt, so the user's answer is not slowed down.
 * 180 s: room for one send plus its one repeat after a dropped connection, even if both hit the
 * SMTP timeouts (15 s connect, 15 s greeting, 30 s silence); stopping mid-send would leave the email
 * marked as sent. Billing follows the time used, not this limit.
 */
export const emailAccountEvents = onDocumentWritten({ document: "workspaces/{workspaceId}", region: "asia-south1", memory: "512MiB", timeoutSeconds: 180, maxInstances: 10, secrets: [smtpPassword] }, async (event) => {
  const id = event.params.workspaceId;
  const before = event.data?.before;
  const after = event.data?.after;
  if (!after?.exists) return;
  try {
    if (!before?.exists) {
      await sendWelcome(id);
      return;
    }
    // Both checks run even if one fails; a failure still shows in the function's logs.
    const outcomes = await Promise.allSettled([
      onPlanLimit(id, before.get("data"), after.get("data")),
      onLoginRefused(id, before.get("data"), after.get("data")),
    ]);
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  } finally {
    // An email sent here used the pooled SMTP connection: close it, so nothing stays open after this event.
    nurtureMailer().close?.();
  }
});
