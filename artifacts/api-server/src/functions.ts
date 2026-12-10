import "./functions-env";
import { onRequest } from "firebase-functions/https";
import { onSchedule } from "firebase-functions/scheduler";
import { runNudges } from "./lib/nudges";
import app from "./app";

/**
 * The API as one HTTPS Cloud Function. Firebase Hosting forwards /api/** to
 * it (firebase.json), so the app and website use https://<project>.web.app.
 * Deploy with `firebase deploy`; settings and keys come from functions/.env.
 */
export const api = onRequest(
  // 300 s: an e-way bill call can take up to ~140 s (45 s timeout, retried on 429/502), which must finish before the instance is stopped.
  // Up to 100 instances × 80 requests at once (8,000 in flight) for busy hours; instances start only
  // when needed and are billed only while they run. maxInstances is also the spending cap.
  { region: "asia-south1", memory: "1GiB", cpu: 1, timeoutSeconds: 300, maxInstances: 100, concurrency: 80 },
  app,
);

/** Every hour: reminders for users who stopped opening the app, at their usual hour (lib/nudges.ts). */
export const nudges = onSchedule({ schedule: "0 * * * *", timeZone: "Asia/Kolkata", region: "asia-south1", memory: "512MiB", timeoutSeconds: 540, maxInstances: 1 }, async () => {
  await runNudges();
});
