import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { withDoc } from "./store";

/**
 * Google Play Billing: subscription plans (lib/account-plan.ts; no setting needed but the first one below), and credit
 * packs sold as consumable one-time products in Android apps from before plans.
 * The app buys through Google Play and sends the purchase token here; the server checks it with
 * the Google Play Developer API (as the function's own service account, Application Default
 * Credentials) and credits the pack once.
 *
 * PLAY_BILLING_ENABLED=true turns it on (and hides UPI: Play policy does not allow paying the owner
 * directly inside a Play app). PLAY_PRODUCTS_JSON maps product id → credits, e.g.
 * {"credits_50":50,"credits_100":100}. PLAY_PACKAGE_NAME defaults to com.ewayeasy.app.
 */
export const playBillingEnabled = process.env["PLAY_BILLING_ENABLED"]?.trim().toLowerCase() === "true";
export const playPackageName = process.env["PLAY_PACKAGE_NAME"]?.trim() || "com.ewayeasy.app";

function parseProducts(): Record<string, number> {
  try {
    const raw = JSON.parse(process.env["PLAY_PRODUCTS_JSON"]?.trim() || "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && (entry[1] as number) > 0));
  } catch {
    return {};
  }
}
export const playProducts: Record<string, number> = parseProducts();

/** What the app needs to show the packs (prices come from Google Play on the phone). */
export function playBillingPricing(): { products: { id: string; credits: number }[] } | null {
  if (!playBillingEnabled) return null;
  return { products: Object.entries(playProducts).map(([id, credits]) => ({ id, credits })).sort((a, b) => a.credits - b.credits) };
}

/** purchases.products resource of the Android Publisher API (the fields used here). */
export type PlayProductPurchase = {
  /** 0 purchased, 1 cancelled, 2 pending. */
  purchaseState?: number;
  /** 0 yet to be consumed, 1 consumed. */
  consumptionState?: number;
  /** 0 yet to be acknowledged, 1 acknowledged. */
  acknowledgementState?: number;
  orderId?: string;
  purchaseTimeMillis?: string;
  /** 0 test (licence tester), 1 promo, 2 rewarded; missing for a real purchase. */
  purchaseType?: number;
};

/** purchases.subscriptionsv2 resource (the fields used here). */
export type PlaySubscription = {
  /** SUBSCRIPTION_STATE_PENDING, _ACTIVE, _PAUSED, _IN_GRACE_PERIOD, _ON_HOLD, _CANCELED (open until it expires) or _EXPIRED. */
  subscriptionState?: string;
  startTime?: string;
  latestOrderId?: string;
  acknowledgementState?: string;
  /** Present only for a licence tester's purchase. */
  testPurchase?: object;
  /** The account the app named when buying (its workspace id). */
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  lineItems?: {
    productId?: string;
    expiryTime?: string;
    latestSuccessfulOrderId?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
    offerDetails?: { basePlanId?: string };
  }[];
};

export type PlayApi = {
  getProductPurchase(packageName: string, productId: string, token: string): Promise<PlayProductPurchase>;
  consume(packageName: string, productId: string, token: string): Promise<void>;
  getSubscription(packageName: string, token: string): Promise<PlaySubscription>;
  acknowledgeSubscription(packageName: string, productId: string, token: string): Promise<void>;
};

const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

type GoogleAuthLike = { getAccessToken(): Promise<string | null | undefined> };
let auth: GoogleAuthLike | null = null;

/**
 * google-auth-library comes with firebase-admin (it is not a direct dependency), so it is loaded
 * from firebase-admin's own folder: that works in the pnpm workspace and in functions/node_modules.
 */
function googleAuth(): GoogleAuthLike {
  if (auth) return auth;
  const here = createRequire(import.meta.url);
  const fromAdmin = createRequire(here.resolve("firebase-admin"));
  const { GoogleAuth } = fromAdmin("google-auth-library") as { GoogleAuth: new (options: { scopes: string[] }) => GoogleAuthLike };
  auth = new GoogleAuth({ scopes: [SCOPE] });
  return auth;
}

async function call(method: "GET" | "POST", url: string) {
  const token = await googleAuth().getAccessToken();
  if (!token) throw new Error("No Google access token (Application Default Credentials).");
  const response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, ...(method === "POST" ? { "content-length": "0" } : {}) }, signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  if (!response.ok) throw Object.assign(new Error(`Google Play API ${response.status}: ${text.slice(0, 300)}`), { status: response.status });
  return text ? (JSON.parse(text) as unknown) : {};
}

const googlePlayApi: PlayApi = {
  async getProductPurchase(packageName, productId, token) {
    return (await call("GET", `${BASE}/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`)) as PlayProductPurchase;
  },
  async consume(packageName, productId, token) {
    await call("POST", `${BASE}/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:consume`);
  },
  async getSubscription(packageName, token) {
    return (await call("GET", `${BASE}/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`)) as PlaySubscription;
  },
  async acknowledgeSubscription(packageName, productId, token) {
    await call("POST", `${BASE}/${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:acknowledge`);
  },
};

let api: PlayApi = googlePlayApi;
/** Tests replace the Google Play API (null restores the real one). */
export function setPlayApi(next: PlayApi | null) {
  api = next ?? googlePlayApi;
}
export function playApi() {
  return api;
}

/** Short stable hash of a purchase token (tokens are long; used for ids). */
export function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

/** One credited Play purchase, kept by its token so a token is credited only once. */
export type PlayClaim = {
  purchaseToken: string;
  uid: string;
  productId: string;
  orderId: string | null;
  credits: number;
  purchaseId: string;
  createdAt: string;
};

/**
 * Records the claim of a token (doc play_purchases/<sha256 of the token>: tokens are too long for
 * a file name). Returns the claim that holds the token: the new one, or the earlier one.
 */
export async function claimPlayPurchase(claim: PlayClaim): Promise<{ fresh: boolean; claim: PlayClaim }> {
  return withDoc<PlayClaim, { fresh: boolean; claim: PlayClaim }>("play_purchases", createHash("sha256").update(claim.purchaseToken).digest("hex"), (current) =>
    current ? { next: current, result: { fresh: false, claim: current } } : { next: claim, result: { fresh: true, claim } });
}
