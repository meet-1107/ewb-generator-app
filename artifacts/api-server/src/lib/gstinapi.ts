/**
 * gstinapi.in client (https://www.gstinapi.in/docs).
 *
 * - Auth: `x-api-key: <GSTINAPI_KEY>` on every request. The key is a server
 *   secret and never reaches the app.
 * - GSTIN lookup: GET /v1/gstin/{gstin} → { success, gstin, data, credits_remaining }.
 * - E-way bills: POST /v1/ewaybill[/…] with { gstin, gstin_username, password,
 *   …fields, test_mode }. `gstin_username` / `password` are the taxpayer's
 *   e-way bill portal API credentials, not the gstinapi key. Failures carry
 *   { success: false, error, error_code }.
 * - Status codes: 400 invalid, 401 bad key, 402 out of credits, 403
 *   deactivated, 404 not found, 429 rate limited (60/min), 502 provider down.
 */

import { outcomeFor, recordApiCall, recordProviderQuota } from "./api-log";

const baseUrl = (process.env["GSTINAPI_BASE_URL"] ?? "https://www.gstinapi.in").replace(/\/+$/, "");
const apiKey = (process.env["GSTINAPI_KEY"] ?? "").replace(/^["'\s]+|["'\s]+$/g, "");
/** Until GSTINAPI_TEST_MODE=false, e-way bill calls are validated but never sent to NIC. */
const flag = (name: string) => (process.env[name] ?? "").replace(/\s+#.*$/, "").replace(/^["'\s]+|["'\s]+$/g, "").toLowerCase();
export const gstinApiTestMode = flag("GSTINAPI_TEST_MODE") !== "false";
/**
 * E-invoices have their own switch, so e-way bills can be live while e-invoices are still tried out:
 * until EINVOICE_TEST_MODE=false, gstinapi.in returns a sample IRN, files nothing and charges nothing.
 */
export const einvoiceTestMode = () => flag("EINVOICE_TEST_MODE") !== "false";
export const gstinApiConfigured = Boolean(apiKey);

export class GstinApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly body: unknown = null,
  ) {
    super(message);
  }
}

const CODES: Record<number, string> = {
  400: "INVALID_FORMAT",
  401: "UNAUTHORIZED",
  402: "INSUFFICIENT_CREDITS",
  403: "ACCOUNT_DEACTIVATED",
  404: "NOT_FOUND",
  429: "RATE_LIMITED",
  502: "PROVIDER_UNAVAILABLE",
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ATTEMPTS = Symbol("attempts");
/** How many tries a successful gstinapi.in answer took (1 unless it was automatically repeated). */
export function attemptsOf(body: unknown): number {
  const attempts = body && typeof body === "object" ? (body as Record<symbol, number | undefined>)[ATTEMPTS] : undefined;
  return attempts ?? 1;
}

/** The operation a gstinapi.in path stands for, as the admin panel counts it. */
function operationOf(path: string) {
  if (path.startsWith("/v1/gstin/")) return "gstin_lookup";
  if (path.startsWith("/v1/einvoice")) return `einv_${path.replace(/^\/v1\/einvoice\/?/, "").replace(/\W+/g, "_") || "generate"}`;
  const sub = path.replace(/^\/v1\/ewaybill/, "");
  return ({ "": "ewb_generate", "/cancel": "ewb_cancel", "/update-vehicle": "ewb_part_b", "/extend-validity": "ewb_extend", "/consolidated": "ewb_consolidate", "/credentials/test": "credentials_test" } as Record<string, string>)[sub] ?? sub.replace(/\W+/g, "_");
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, { timeoutMs = 20_000, retries = 2 } = {}): Promise<T> {
  if (!apiKey) throw new GstinApiError("GSTINAPI_KEY is not set on the server.", 503, "NOT_CONFIGURED");
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    const testMode = Boolean((body as { test_mode?: boolean } | undefined)?.test_mode);
    let remaining: unknown;
    const log = (httpStatus: number, outcome: ReturnType<typeof outcomeFor>, errorCode?: string, ewbNumber?: string, errorMessage?: string) =>
      recordApiCall({ provider: "gstinapi", operation: operationOf(path), outcome, httpStatus, durationMs: Date.now() - started, attempt: attempt + 1, ...(testMode ? { testMode } : {}), ...(errorCode ? { errorCode } : {}), ...(ewbNumber ? { ewbNumber } : {}), ...(typeof remaining === "number" ? { creditsRemaining: remaining } : {}), ...(errorMessage ? { errorMessage: errorMessage.slice(0, 300) } : {}) });
    let response: Response;
    let json: Record<string, unknown> = {};
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { "x-api-key": apiKey, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    } catch (error) {
      const timedOut = (error as Error).name === "AbortError";
      await log(0, timedOut ? "timeout" : "network");
      throw new GstinApiError(timedOut ? "gstinapi.in did not respond in time." : "Could not reach gstinapi.in.", 0, timedOut ? "TIMEOUT" : "NETWORK");
    } finally {
      clearTimeout(timer);
    }
    // gstinapi.in reports the account's remaining API credits on some responses.
    remaining = json["credits_remaining"] ?? (json["data"] as Record<string, unknown> | undefined)?.["credits_remaining"];
    if (typeof remaining === "number") await recordProviderQuota("gstinapi", remaining, operationOf(path));
    const providerCode = json["error_code"] !== undefined ? String(json["error_code"]) : undefined;
    if (response.ok && json["success"] !== false) {
      const data = (json["data"] ?? json) as Record<string, unknown>;
      const number = data["ewaybill_no"] ?? data["consolidated_ewaybill_no"];
      // A login check answers 200 either way; `valid: false` means the portal refused the login.
      const invalidLogin = json["valid"] === false || data["valid"] === false;
      // A refused login: keep the provider's own words (and code) so support can see why (wrong GSP, typo, password…).
      const said = invalidLogin ? [json["message"], data["message"], json["error"], data["error"], json["error_code"] ?? data["error_code"]].filter((part) => typeof part === "string" || typeof part === "number").map(String).join(" · ") : undefined;
      await log(response.status, invalidLogin ? "rejected" : "ok", invalidLogin ? "INVALID_LOGIN" : undefined, number ? String(number) : undefined, said || undefined);
      // Tells the caller this answer came from an automatic repeat (see attemptsOf).
      if (attempt > 0) Object.defineProperty(json, ATTEMPTS, { value: attempt + 1, enumerable: false });
      return json as T;
    }
    const said = typeof json["error"] === "string" ? json["error"] : typeof json["message"] === "string" ? json["message"] : undefined;
    await log(response.status, response.ok ? "rejected" : outcomeFor(response.status), providerCode, undefined, said);
    // Only 429 and 502 are worth repeating; a 402 or 404 will not change.
    if ((response.status === 429 || response.status === 502) && attempt < retries) {
      await sleep(2 ** attempt * 500);
      continue;
    }
    const reason = typeof json["error"] === "string" ? json["error"] : typeof json["message"] === "string" ? json["message"] : `gstinapi.in request failed (${response.status}).`;
    const message = json["error_code"] ? `${reason} (code ${String(json["error_code"])})` : reason;
    throw new GstinApiError(message, response.status, CODES[response.status] ?? (response.ok ? "REJECTED" : "HTTP_ERROR"), json);
  }
}

export type GstinApiTaxpayer = {
  gstin: string | null;
  legal_name: string | null;
  trade_name: string | null;
  status: string | null;
  taxpayer_type: string | null;
  registration_date: string | null;
  cancellation_date: string | null;
  state_code: string | null;
  address: string | null;
  city?: string | null;
  address_details?: { building_number: string | null; building_name: string | null; floor: string | null; street: string | null; locality: string | null; pincode: string | null } | null;
  pincode: string | null;
  block_status: string | null;
};

export function lookupGstin(gstin: string) {
  return call<{ success: true; gstin: string; data: GstinApiTaxpayer; credits_remaining?: number }>("GET", `/v1/gstin/${encodeURIComponent(gstin)}`);
}

export type EwbCredentials = { gstin: string; username: string; password: string };

/**
 * POST an e-way bill operation. `path` is relative to /v1/ewaybill; `fields`
 * are sent at the top level next to the credentials (generate puts the NIC
 * JSON under `payload`). Retried only when the caller says it is safe.
 */
export function ewaybillCall<T = Record<string, unknown>>(path: string, credentials: EwbCredentials, fields: Record<string, unknown>, options: { retries?: number; testMode?: boolean; timeoutMs?: number } = {}) {
  const testMode = options.testMode ?? gstinApiTestMode;
  return call<T>("POST", `/v1/ewaybill${path}`, {
    gstin: credentials.gstin,
    gstin_username: credentials.username,
    password: credentials.password,
    ...fields,
    ...(testMode ? { test_mode: true } : {}),
  }, { timeoutMs: options.timeoutMs ?? 45_000, retries: options.retries ?? 0 });
}

/**
 * POST an e-invoice operation (IRN). `path` is relative to /v1/einvoice. The login (einv_username) is
 * the GSTIN's API user for our GSP: usually the e-way bill API login, else one made on the e-invoice portal.
 * Retried only when the caller says it is safe (a repeated generate returns the IRN already made).
 */
export function einvoiceCall<T = Record<string, unknown>>(path: string, credentials: EwbCredentials, fields: Record<string, unknown>, options: { retries?: number; testMode?: boolean; timeoutMs?: number } = {}) {
  const testMode = options.testMode ?? einvoiceTestMode();
  return call<T>("POST", `/v1/einvoice${path}`, {
    gstin: credentials.gstin,
    einv_username: credentials.username,
    password: credentials.password,
    ...fields,
    ...(testMode ? { test_mode: true } : {}),
  }, { timeoutMs: options.timeoutMs ?? 60_000, retries: options.retries ?? 0 });
}
