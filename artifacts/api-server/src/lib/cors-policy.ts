import type { CorsOptions } from "cors";

/**
 * Browsers may call the API only from E-Way Easy's own sites. Requests without an Origin header
 * (the Android app, webhooks, server-to-server, curl) are not browser cross-origin calls and are
 * unaffected. Extra origins (e.g. a staging site) can be added with CORS_EXTRA_ORIGINS
 * (comma-separated). Local development ports are allowed only outside production.
 */
const PRODUCTION_ORIGINS = [
  "https://ewayeasy.in",
  "https://www.ewayeasy.in",
  "https://ewayeasy-app.web.app",
  "https://ewayeasy-app.firebaseapp.com",
  "https://ewb---generator.web.app",
  "https://ewb---generator.firebaseapp.com",
];

const DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function allowedOrigin(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin) return true;
  const extra = (env["CORS_EXTRA_ORIGINS"] ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if ([...PRODUCTION_ORIGINS, ...extra].includes(origin)) return true;
  return env["NODE_ENV"] !== "production" && DEV_ORIGIN.test(origin);
}

export const corsOptions: CorsOptions = {
  origin: (origin, callback) => callback(null, allowedOrigin(origin)),
  maxAge: 600,
};
