import type { Workspace } from "./store";
import { clientMixOf, clientsOf, type ClientKind, type ClientMix } from "./clients";
import { planFactsOf, type PlanFacts } from "./plan-facts";

/**
 * Counters for the admin panel, so it never has to read every account.
 *
 * - Daily totals (`stats/{YYYY-MM-DD}_{shard}` and `stats/total_{shard}`, India time):
 *   bumped with `bump()` inside the same `withWorkspace` transaction as the event, so each
 *   event counts exactly once. Spread over SHARDS documents: one document takes about one
 *   write a second, and many accounts write at the same time.
 * - Per account (`workspace.counts`, copied to `user_index/{uid}` with `indexOf()`): what the
 *   Users page lists, filters and sorts, a page at a time.
 */

export const SHARDS = 10;

export const STAT_KEYS = [
  "signups", "ewbsGenerated", "ewbsCancelled", "ewbAttempts", "ewbFailed",
  "invoices", "purchaseBills", "paymentsPaid", "paidPaise", "creditsSold",
  "creditsGranted", "creditsAdjustedIn", "creditsAdjustedOut", "creditsConsumed", "creditsReturned",
] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type StatTotals = Record<StatKey, number>;

/** Per-account counts kept on the workspace (copied to the user index). */
export type AccountCounts = {
  ewbs: number;
  ewbsCancelled: number;
  invoices: number;
  purchaseBills: number;
  paidPayments: number;
  paidPaise: number;
  lastInvoiceAt: string | null;
  lastEwbAt: string | null;
  lastActivityAt: string | null;
  /** When the account's first e-way bill was generated (set live from the first bill, or by the rebuild). */
  firstEwbAt?: string | null;
};

/** The account's e-way bill portal API login, as the admin intelligence pages count it. */
export type ApiLoginState = "none" | "unchecked" | "refused" | "verified";

export type UserIndex = {
  uid: string;
  createdAt: string;
  businessName: string | null;
  gstin: string | null;
  /** Chosen on the business form; missing on rows not rewritten since it was added, null while not chosen. */
  businessType?: string | null;
  businessCategory?: string | null;
  balance: number;
  ewbTotal: number;
  ewbCancelled: number;
  invoiceCount: number;
  purchaseCount: number;
  lastInvoiceAt: string | null;
  paidPayments: number;
  paidPaise: number;
  hasPortalLogin: boolean;
  lastActivityAt: string | null;
  /*
   * Added for the admin intelligence pages (docs/admin-intelligence). Rows written before
   * this change lack them until the account is next written or the index is rebuilt;
   * readers must treat a missing field as unknown.
   */
  apiLogin?: ApiLoginState;
  firstVerifiedAt?: string | null;
  firstEwbAt?: string | null;
  firstPaidAt?: string | null;
  /** Paid purchases that are real money (not sandbox). */
  paidPurchasesReal?: number;
  /*
   * Which apps the account uses (lib/clients.ts). Accounts from before this was recorded count
   * as mobile: `signupLegacy` marks a sign-up client that was not recorded. Missing on rows not
   * rewritten since (run the rebuild); readers treat a missing field as mobile.
   */
  clients?: ClientKind[];
  clientMix?: ClientMix;
  signupClient?: ClientKind;
  signupLegacy?: boolean;
  /** When the account last used the Android app and the website (null: never, or not recorded). */
  androidLastAt?: string | null;
  webLastAt?: string | null;
  /* And its plan (lib/plan-facts.ts), missing in the same way on rows from before plans. */
} & Partial<PlanFacts>;

const PENDING = Symbol("pendingStats");
type Pending = { day: string; key: StatKey; n: number }[];

/** YYYY-MM-DD in India time. A value that is not a date counts as now (never throws). */
export const istDay = (iso: string) => {
  const ms = Date.parse(iso);
  return new Date((Number.isNaN(ms) ? Date.now() : ms) + 5.5 * 3_600_000).toISOString().slice(0, 10);
};

export const emptyCounts = (): AccountCounts => ({ ewbs: 0, ewbsCancelled: 0, invoices: 0, purchaseBills: 0, paidPayments: 0, paidPaise: 0, lastInvoiceAt: null, lastEwbAt: null, lastActivityAt: null });
export const emptyTotals = (): StatTotals => Object.fromEntries(STAT_KEYS.map((key) => [key, 0])) as StatTotals;

/** Account counts touched by each event, besides the daily total. */
const ACCOUNT_FIELD: Partial<Record<StatKey, keyof Pick<AccountCounts, "ewbs" | "ewbsCancelled" | "invoices" | "purchaseBills" | "paidPayments" | "paidPaise">>> = {
  ewbsGenerated: "ewbs", ewbsCancelled: "ewbsCancelled", invoices: "invoices", purchaseBills: "purchaseBills", paymentsPaid: "paidPayments", paidPaise: "paidPaise",
};

/**
 * Counts an event (call inside `withWorkspace`). The store writes the daily and all-time
 * totals in the same transaction; a retried transaction starts again from scratch, so an
 * event is never counted twice.
 */
export function bump(workspace: Workspace, key: StatKey, n = 1, at = new Date().toISOString()) {
  if (!n) return;
  const holder = workspace as unknown as { [PENDING]?: Pending };
  (holder[PENDING] ??= []).push({ day: istDay(at), key, n });
  const counts = (workspace.counts ??= emptyCounts());
  const field = ACCOUNT_FIELD[key];
  // The account's very first bill (none counted before it); older accounts get the date from the rebuild.
  if (key === "ewbsGenerated" && n > 0 && counts.ewbs === 0 && !counts.firstEwbAt) counts.firstEwbAt = at;
  if (field) counts[field] = Math.max(0, counts[field] + n);
  if (key === "invoices" || key === "purchaseBills") counts.lastInvoiceAt = !counts.lastInvoiceAt || at > counts.lastInvoiceAt ? at : counts.lastInvoiceAt;
  if (key === "ewbsGenerated") counts.lastEwbAt = at;
  counts.lastActivityAt = !counts.lastActivityAt || at > counts.lastActivityAt ? at : counts.lastActivityAt;
}

/** A per-account count only (e.g. a deleted invoice), not a daily total. */
export function adjustAccount(workspace: Workspace, field: "invoices" | "purchaseBills", n: number) {
  const counts = (workspace.counts ??= emptyCounts());
  counts[field] = Math.max(0, counts[field] + n);
}

/** The events counted during this transaction, by document id → field → amount (taken once). */
export function takePending(workspace: Workspace): Map<string, Partial<StatTotals>> {
  const holder = workspace as unknown as { [PENDING]?: Pending };
  const pending = holder[PENDING] ?? [];
  delete holder[PENDING];
  const docs = new Map<string, Partial<StatTotals>>();
  if (!pending.length) return docs;
  // One shard per transaction (all its events land together); different accounts spread out.
  const shard = Math.floor(Math.random() * SHARDS);
  const add = (id: string, key: StatKey, n: number) => {
    const doc = docs.get(id) ?? {};
    doc[key] = (doc[key] ?? 0) + n;
    docs.set(id, doc);
  };
  for (const { day, key, n } of pending) {
    add(`${day}_${shard}`, key, n);
    add(`total_${shard}`, key, n);
  }
  return docs;
}

/** Purchases that are real revenue: paid, through a real payment provider (never sandbox). */
export const REVENUE_PROVIDERS: readonly string[] = ["razorpay", "upi", "play"];
export const isRevenuePurchase = (purchase: { status: string; provider: string; paidAt?: string }) => purchase.status === "paid" && REVENUE_PROVIDERS.includes(purchase.provider) && Boolean(purchase.paidAt);

type AttemptLike = { at: string; outcome: string };
const attemptState = (outcome: string): ApiLoginState | null =>
  outcome === "valid" ? "verified"
    : outcome === "refused" || outcome === "refused_again_skipped" || outcome === "blocked_input" ? "refused"
      : outcome === "unchecked" || outcome === "rate_limited" ? "unchecked" : null;
type LoginHolder = { ewbCredentials?: Workspace["ewbCredentials"]; loginAttempts?: AttemptLike[] };

/**
 * The account's API login state: "verified" when any saved login is verified (or a check was
 * accepted); otherwise the state of the latest saved login or check; "none" when the account
 * never saved or checked one. Logins saved before their status was recorded count as unchecked.
 */
export function apiLoginOf(workspace: LoginHolder): ApiLoginState {
  const events: { at: string; state: ApiLoginState }[] = [];
  for (const login of Object.values(workspace.ewbCredentials ?? {})) events.push({ at: login.updatedAt ?? "", state: login.status ?? "unchecked" });
  for (const attempt of workspace.loginAttempts ?? []) {
    const state = attemptState(attempt.outcome);
    if (state) events.push({ at: attempt.at, state });
  }
  if (!events.length) return "none";
  if (events.some((event) => event.state === "verified")) return "verified";
  return events.sort((a, b) => a.at.localeCompare(b.at)).at(-1)!.state;
}

/** When the account's API login was first verified, when known (older logins carry no date). */
export function firstVerifiedAtOf(workspace: LoginHolder): string | null {
  const dates = [
    ...Object.values(workspace.ewbCredentials ?? {}).filter((login) => login.status === "verified" && login.verifiedAt).map((login) => login.verifiedAt!),
    ...(workspace.loginAttempts ?? []).filter((attempt) => attempt.outcome === "valid").map((attempt) => attempt.at),
  ].sort();
  return dates[0] ?? null;
}

/** What the Users page shows for an account. */
export function indexOf(workspace: Workspace): UserIndex {
  const counts = workspace.counts ?? emptyCounts();
  const paid = Object.values(workspace.purchases ?? {}).filter(isRevenuePurchase);
  const clients = clientsOf(workspace);
  return {
    uid: workspace.id,
    createdAt: workspace.createdAt,
    businessName: workspace.profile?.businessName ?? null,
    gstin: workspace.profile?.gstin ?? null,
    businessType: workspace.profile?.businessType ?? null,
    businessCategory: workspace.profile?.businessCategory ?? null,
    balance: workspace.wallet.balance,
    ewbTotal: counts.ewbs,
    ewbCancelled: counts.ewbsCancelled,
    invoiceCount: counts.invoices,
    purchaseCount: counts.purchaseBills,
    lastInvoiceAt: counts.lastInvoiceAt,
    paidPayments: counts.paidPayments,
    paidPaise: counts.paidPaise,
    hasPortalLogin: Object.keys(workspace.ewbCredentials ?? {}).length > 0,
    lastActivityAt: counts.lastActivityAt,
    apiLogin: apiLoginOf(workspace),
    firstVerifiedAt: firstVerifiedAtOf(workspace),
    firstEwbAt: counts.firstEwbAt ?? null,
    firstPaidAt: paid.map((purchase) => purchase.paidAt!).sort()[0] ?? null,
    paidPurchasesReal: paid.length,
    clients,
    clientMix: clientMixOf(clients),
    signupClient: workspace.signupClient ?? "android",
    signupLegacy: !workspace.signupClient,
    androidLastAt: workspace.clients?.android?.lastAt ?? null,
    webLastAt: workspace.clients?.web?.lastAt ?? null,
    ...planFactsOf(workspace),
  };
}

/** Adds shard documents into totals. */
export function sumShards(docs: Partial<StatTotals>[]): StatTotals {
  const totals = emptyTotals();
  for (const doc of docs) for (const key of STAT_KEYS) totals[key] += Number(doc[key] ?? 0);
  return totals;
}
