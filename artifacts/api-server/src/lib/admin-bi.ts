import { maskEmail, maskGstin } from "./admin-auth";
import type { PurchaseRow, Range, Snapshot, UserRow } from "./admin-data";
import { boughtText, subscriptionRows, subscriptionSummary } from "./admin-plans";
import { apiLoginOf, firstVerifiedAtOf, istDay, isRevenuePurchase, REVENUE_PROVIDERS, type ApiLoginState } from "./metrics";
import type { LogRecord, Workspace } from "./store";
import type { UpiClaim } from "./upi";

/**
 * Admin intelligence (Phase 1, docs/admin-intelligence/01-audit-and-plan.md §6–§7):
 * pure functions over data the routes have already loaded (the shared snapshot, logs,
 * UPI claims). Nothing here reads or writes the store, so every number is testable.
 * Every result carries `range`, `builtAt`, `source` and `limitations`.
 */

export type BiData = Pick<Snapshot, "builtAt" | "users" | "ewbs" | "purchases" | "workspaces">;
export type Envelope = { range: Range; builtAt: string; source: string; limitations: string[] };

const DAY_MS = 86_400_000;
export const LIST_CAP = 200;
export const MAX_RANGE_DAYS = 400;

/* ---------- Range ---------- */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * `from` / `to` as YYYY-MM-DD (India days: from 00:00, to 23:59:59.999 IST) or full ISO
 * timestamps with a zone. Default: the last 30 days up to now.
 */
export function parseBiRange(query: { from?: unknown; to?: unknown }, now = Date.now()): { ok: true; range: Range } | { ok: false; message: string } {
  const parse = (value: unknown, end: boolean): string | null | false => {
    if (value === undefined || value === "") return null;
    if (typeof value !== "string") return false;
    const text = value.trim();
    let ms = NaN;
    if (DATE_ONLY.test(text)) ms = Date.parse(`${text}T${end ? "23:59:59.999" : "00:00:00.000"}+05:30`);
    else if (ISO.test(text)) ms = Date.parse(text);
    if (Number.isNaN(ms)) return false;
    // Rejects dates like 2026-02-31 that Date.parse rolls over.
    if (DATE_ONLY.test(text) && istDay(new Date(ms).toISOString()) !== text) return false;
    return new Date(ms).toISOString();
  };
  const to = parse(the(query.to), true);
  const from = parse(the(query.from), false);
  if (to === false || from === false) return { ok: false, message: "Dates must be YYYY-MM-DD or ISO timestamps with a time zone." };
  const end = to ?? new Date(now).toISOString();
  const start = from ?? new Date(Date.parse(end) - 30 * DAY_MS).toISOString();
  if (start > end) return { ok: false, message: "The start date is after the end date." };
  if (Date.parse(end) - Date.parse(start) > MAX_RANGE_DAYS * DAY_MS) return { ok: false, message: `Choose at most ${MAX_RANGE_DAYS} days.` };
  return { ok: true, range: { from: start, to: end } };
}
function the(value: unknown) { return Array.isArray(value) ? value[0] : value; }

/** The period of the same length just before `range`. */
export function previousRange(range: Range): Range {
  const length = Date.parse(range.to) - Date.parse(range.from);
  const to = Date.parse(range.from) - 1;
  return { from: new Date(to - length).toISOString(), to: new Date(to).toISOString() };
}

const within = (iso: string | null | undefined, range: Range) => Boolean(iso) && iso! >= range.from && iso! <= range.to;

export function daysIn(range: Range) {
  const days: string[] = [];
  const end = istDay(range.to);
  let day = istDay(range.from);
  for (let guard = 0; day <= end && guard <= MAX_RANGE_DAYS; guard++) {
    days.push(day);
    day = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  }
  return days;
}
function dailySeries(range: Range, items: { at: string; value?: number }[]) {
  const totals = new Map(daysIn(range).map((day) => [day, 0]));
  for (const item of items) {
    const day = istDay(item.at);
    if (totals.has(day)) totals.set(day, totals.get(day)! + (item.value ?? 1));
  }
  return [...totals.entries()].map(([day, value]) => ({ day, value }));
}

/** Change against the previous period; null when there is nothing to compare with. */
export function delta(current: number | null, previous: number | null) {
  if (current === null || previous === null) return { previous, change: null, pct: null };
  return { previous, change: current - previous, pct: previous === 0 ? null : (current - previous) / previous };
}

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/* ---------- Accounts ---------- */

type Business = { name?: string; gstin?: string; phone?: string };
export type AccountFacts = {
  uid: string;
  user: UserRow;
  workspace: Workspace | undefined;
  createdAt: string | null;
  businessName: string | null;
  gstin: string | null;
  phone: string | null;
  apiStarted: boolean;
  apiLogin: ApiLoginState;
  firstVerifiedAt: string | null;
  ewbCount: number;
  firstEwbAt: string | null;
  lastEwbAt: string | null;
  revenuePurchases: PurchaseRow[];
  excluded: "admin" | "suspended" | null;
};

/** One account as the intelligence pages see it (business, API login, bills, real purchases). */
export function accountFacts(data: BiData, options: { adminEmails?: Set<string> } = {}): AccountFacts[] {
  const ewbsByUid = new Map<string, string[]>();
  for (const ewb of data.ewbs) ewbsByUid.set(ewb.uid, [...(ewbsByUid.get(ewb.uid) ?? []), ewb.generatedAt]);
  const purchasesByUid = new Map<string, PurchaseRow[]>();
  for (const purchase of data.purchases) if (isRevenuePurchase(purchase)) purchasesByUid.set(purchase.uid, [...(purchasesByUid.get(purchase.uid) ?? []), purchase]);
  return data.users.map((user) => {
    const workspace = data.workspaces.get(user.uid);
    const business = workspace?.sync?.["business"]?.["profile"]?.data as Business | undefined;
    const dates = (ewbsByUid.get(user.uid) ?? []).sort();
    const isAdmin = Boolean(user.adminRole) || Boolean(user.email && options.adminEmails?.has(user.email.toLowerCase()));
    return {
      uid: user.uid,
      user,
      workspace,
      createdAt: workspace?.createdAt ?? user.createdAt,
      businessName: (user.businessName ?? workspace?.profile?.businessName ?? business?.name ?? "").trim() || null,
      gstin: (user.gstin ?? workspace?.profile?.gstin ?? business?.gstin ?? "").trim().toUpperCase() || null,
      phone: business?.phone?.trim() || null,
      apiStarted: Boolean(workspace && ((workspace.loginAttempts?.length ?? 0) > 0 || Object.keys(workspace.ewbCredentials ?? {}).length > 0)),
      apiLogin: workspace ? apiLoginOf(workspace) : "none",
      firstVerifiedAt: workspace ? firstVerifiedAtOf(workspace) : null,
      ewbCount: dates.length,
      firstEwbAt: dates[0] ?? null,
      lastEwbAt: dates.at(-1) ?? null,
      revenuePurchases: (purchasesByUid.get(user.uid) ?? []).sort((a, b) => a.paidAt!.localeCompare(b.paidAt!)),
      excluded: isAdmin ? "admin" : user.suspended || user.disabled ? "suspended" : null,
    };
  });
}

/* ---------- API login attempts and refusal reasons ---------- */

export type AttemptRow = { uid: string; at: string; gstin: string; username: string; outcome: string; special: boolean };

/** Login checks from the `login_checks` log and each account's last 40, without duplicates. */
export function collectAttempts(data: BiData, logs: LogRecord[]): AttemptRow[] {
  const seen = new Map<string, AttemptRow>();
  const add = (row: AttemptRow) => { const key = `${row.uid}|${row.at}|${row.gstin}|${row.outcome}`; if (!seen.has(key)) seen.set(key, row); };
  for (const [uid, workspace] of data.workspaces) {
    for (const attempt of workspace.loginAttempts ?? []) add({ uid, at: attempt.at, gstin: attempt.gstin, username: attempt.username ?? "", outcome: attempt.outcome, special: Boolean(attempt.password?.special) });
  }
  for (const log of logs) {
    const uid = String(log["workspaceId"] ?? "");
    if (!uid) continue;
    const password = log["password"] as { special?: boolean } | undefined;
    add({ uid, at: log.at, gstin: String(log["gstin"] ?? ""), username: String(log["username"] ?? ""), outcome: String(log["outcome"] ?? ""), special: Boolean(password?.special) });
  }
  return [...seen.values()].sort((a, b) => b.at.localeCompare(a.at));
}

export const REFUSAL_REASONS = {
  no_api: "Username has no _API_",
  username_is_gstin: "Username is the GSTIN",
  email_like: "Username looks like an e-mail",
  unknown_108: "Unknown (portal code 108 only)",
} as const;
export type RefusalReason = keyof typeof REFUSAL_REASONS;
const isRefused = (outcome: string) => outcome === "refused" || outcome === "refused_again_skipped" || outcome === "blocked_input";

/** Why a refused login was probably refused: the same rules as the hints shown to the user (lib/login-checks.ts loginHints). */
export function refusalReasons(attempt: Pick<AttemptRow, "gstin" | "username">): RefusalReason[] {
  const reasons: RefusalReason[] = [];
  const username = attempt.username.trim();
  if (!/_API_/i.test(username)) reasons.push("no_api");
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/i.test(username) && username.toUpperCase() === attempt.gstin.toUpperCase()) reasons.push("username_is_gstin");
  if (/@[a-z0-9-]+\.[a-z]{2,}$/i.test(username)) reasons.push("email_like");
  return reasons.length ? reasons : ["unknown_108"];
}

/* ---------- API setup conversion ---------- */

export type ActionRow = { uid: string; businessName: string | null; gstin: string | null; email: string | null; phone: string | null; signedUpAt: string | null; lastActivityAt: string | null; lastAttemptAt: string | null; attempts: number };

export function apiSetup(data: BiData, input: { range: Range; logs: LogRecord[]; now?: number; adminEmails?: Set<string>; cohort?: "all" | "range" }) {
  const now = input.now ?? Date.now();
  const range = input.range;
  const facts = accountFacts(data, { adminEmails: input.adminEmails });
  const attempts = collectAttempts(data, input.logs);
  const attemptsBy = new Map<string, AttemptRow[]>();
  for (const attempt of attempts) attemptsBy.set(attempt.uid, [...(attemptsBy.get(attempt.uid) ?? []), attempt]);

  const cohortAll = input.cohort !== "range";
  const counted = facts.filter((fact) => !fact.excluded && (cohortAll || within(fact.createdAt, range)));
  const steps: { key: string; label: string; test: (fact: AccountFacts) => boolean }[] = [
    { key: "accounts", label: "Accounts", test: () => true },
    { key: "business", label: "Business name set", test: (fact) => Boolean(fact.businessName) },
    { key: "gstin", label: "GSTIN set", test: (fact) => Boolean(fact.gstin) },
    { key: "apiStarted", label: "API login tried", test: (fact) => fact.apiStarted },
    { key: "activated", label: "API login verified (activated)", test: (fact) => fact.apiLogin === "verified" },
    { key: "firstEwb", label: "First e-way bill", test: (fact) => fact.ewbCount > 0 },
    { key: "paid", label: "Paid (a plan or credits)", test: (fact) => fact.revenuePurchases.length > 0 },
  ];
  // Cumulative: an account counts at a step only when it passed every earlier step.
  let remaining = counted;
  const funnel = steps.map((step, index) => {
    const reached = counted.filter(step.test).length;
    const before = remaining.length;
    remaining = remaining.filter(step.test);
    return { key: step.key, label: step.label, count: remaining.length, reached, fromPrevious: index === 0 ? null : before ? remaining.length / before : null, dropOff: index === 0 ? 0 : before - remaining.length };
  });

  const inRangeAttempts = attempts.filter((attempt) => within(attempt.at, range));
  const refused = inRangeAttempts.filter((attempt) => isRefused(attempt.outcome));
  const reasonMap = new Map<RefusalReason, { attempts: number; accounts: Set<string> }>();
  for (const attempt of refused) {
    for (const reason of refusalReasons(attempt)) {
      const entry = reasonMap.get(reason) ?? { attempts: 0, accounts: new Set<string>() };
      entry.attempts += 1;
      entry.accounts.add(attempt.uid);
      reasonMap.set(reason, entry);
    }
  }
  const notChecked = inRangeAttempts.filter((attempt) => attempt.outcome === "rate_limited" || attempt.outcome === "unchecked");
  const reasons = [
    ...(Object.keys(REFUSAL_REASONS) as RefusalReason[]).map((key) => ({ key, label: REFUSAL_REASONS[key], attempts: reasonMap.get(key)?.attempts ?? 0, accounts: reasonMap.get(key)?.accounts.size ?? 0 })),
    { key: "rate_limited_or_unchecked", label: "Rate limited / not checked (not a refusal)", attempts: notChecked.length, accounts: new Set(notChecked.map((attempt) => attempt.uid)).size },
  ];

  const toVerify = counted.filter((fact) => fact.firstVerifiedAt && fact.createdAt).map((fact) => (Date.parse(fact.firstVerifiedAt!) - Date.parse(fact.createdAt!)) / 3_600_000).filter((hours) => hours >= 0);
  const row = (fact: AccountFacts): ActionRow => {
    const mine = attemptsBy.get(fact.uid) ?? [];
    return { uid: fact.uid, businessName: fact.businessName, gstin: fact.gstin, email: fact.user.email, phone: fact.phone, signedUpAt: fact.createdAt, lastActivityAt: [fact.user.lastActivityAt, mine[0]?.at].filter(Boolean).sort().at(-1) ?? null, lastAttemptAt: mine[0]?.at ?? null, attempts: mine.length };
  };
  const list = (rows: ActionRow[]) => {
    const sorted = rows.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
    return { total: sorted.length, rows: sorted.slice(0, LIST_CAP), capped: sorted.length > LIST_CAP };
  };
  const cutoff = new Date(now - 48 * 3_600_000).toISOString();
  const lists = {
    gstinNoTry: list(counted.filter((fact) => fact.gstin && !fact.apiStarted).map(row)),
    refusedNotRetried: list(counted.filter((fact) => fact.apiLogin === "refused").map(row).filter((item) => !item.lastAttemptAt || item.lastAttemptAt < cutoff)),
    verifiedNoEwb: list(counted.filter((fact) => fact.apiLogin === "verified" && fact.ewbCount === 0).map(row)),
  };
  const excluded = { admins: facts.filter((fact) => fact.excluded === "admin").length, suspended: facts.filter((fact) => fact.excluded === "suspended").length };
  return {
    range,
    builtAt: data.builtAt,
    source: "snapshot + log:login_checks",
    cohort: cohortAll ? "all" : "range",
    funnel,
    excluded,
    attemptsInRange: { total: inRangeAttempts.length, refused: refused.length, accepted: inRangeAttempts.filter((attempt) => attempt.outcome === "valid").length, accounts: new Set(inRangeAttempts.map((attempt) => attempt.uid)).size },
    activatedInRange: counted.filter((fact) => within(fact.firstVerifiedAt, range)).length,
    activatedDateUnknown: counted.filter((fact) => fact.apiLogin === "verified" && !fact.firstVerifiedAt).length,
    medianHoursSignupToVerified: median(toVerify),
    reasons,
    lists,
    limitations: [
      "Funnel steps are \"as of now\" and cumulative: an account counts at a step only if it passed every earlier step (\"reached\" counts it regardless).",
      `Admin accounts (${excluded.admins}) and suspended accounts (${excluded.suspended}) are left out of the funnel and lists.`,
      "Business name and GSTIN have no date: the funnel shows whether they are set now, not when.",
      "Activated = a saved API login with status verified; unchecked and refused logins are not activated. Logins saved before the status was recorded count as unchecked.",
      "Login checks come from each account's last 40 attempts plus the login_checks log (kept 180 days).",
      "Refusal reasons are inferred from the username and password shape (the portal only says code 108); one attempt can match several reasons.",
      "Median time is sign-up to first verified login, where both dates are known; when the GSTIN was added is not recorded.",
      ...(cohortAll ? [] : ["Cohort: only accounts created in the period."]),
    ],
  };
}

/* ---------- Repeat customers ---------- */

export type CustomerRow = { uid: string; businessName: string | null; gstin: string | null; email: string | null; segment: "repeat" | "one_time"; ewbDays: number; ewbCount: number; purchases: number; paidPaise: number; lastEwbAt: string | null; lastActivityAt: string | null; daysSinceActivity: number | null };

/**
 * Repeat = ≥2 revenue purchases or successful e-way bills on ≥2 distinct India days;
 * never = no bill and no purchase; one-time = the rest. `scope` "range" counts only what
 * happened in the period, "all" counts everything ever.
 */
export function repeatCustomers(data: BiData, input: { range: Range; scope?: "range" | "all"; now?: number; adminEmails?: Set<string> }) {
  const now = input.now ?? Date.now();
  const scopeAll = input.scope === "all";
  const keep = (iso: string | null | undefined) => scopeAll || within(iso, input.range);
  const facts = accountFacts(data, { adminEmails: input.adminEmails }).filter((fact) => fact.excluded !== "admin");
  const ewbsByUid = new Map<string, string[]>();
  for (const ewb of data.ewbs) if (keep(ewb.generatedAt)) ewbsByUid.set(ewb.uid, [...(ewbsByUid.get(ewb.uid) ?? []), ewb.generatedAt]);
  const counts = { repeat: 0, oneTime: 0, never: 0, repeatByEwbDays: 0, repeatByPurchases: 0 };
  const rows: CustomerRow[] = [];
  for (const fact of facts) {
    const ewbs = (ewbsByUid.get(fact.uid) ?? []).sort();
    const purchases = fact.revenuePurchases.filter((purchase) => keep(purchase.paidAt));
    const days = new Set(ewbs.map((at) => istDay(at))).size;
    if (!ewbs.length && !purchases.length) { counts.never += 1; continue; }
    const repeat = days >= 2 || purchases.length >= 2;
    if (repeat) {
      counts.repeat += 1;
      if (days >= 2) counts.repeatByEwbDays += 1;
      if (purchases.length >= 2) counts.repeatByPurchases += 1;
    } else counts.oneTime += 1;
    const lastActivityAt = [fact.user.lastActivityAt, fact.lastEwbAt, fact.revenuePurchases.at(-1)?.paidAt].filter(Boolean).sort().at(-1) ?? null;
    rows.push({
      uid: fact.uid, businessName: fact.businessName, gstin: fact.gstin, email: fact.user.email, segment: repeat ? "repeat" : "one_time",
      ewbDays: days, ewbCount: ewbs.length, purchases: purchases.length, paidPaise: purchases.reduce((sum, purchase) => sum + purchase.amountPaise, 0),
      lastEwbAt: ewbs.at(-1) ?? null, lastActivityAt, daysSinceActivity: lastActivityAt ? Math.floor((now - Date.parse(lastActivityAt)) / DAY_MS) : null,
    });
  }
  rows.sort((a, b) => b.paidPaise - a.paidPaise || b.ewbDays - a.ewbDays || b.ewbCount - a.ewbCount || (b.lastEwbAt ?? "").localeCompare(a.lastEwbAt ?? ""));
  const active = counts.repeat + counts.oneTime;
  return {
    range: input.range,
    builtAt: data.builtAt,
    source: "snapshot",
    scope: scopeAll ? "all" : "range",
    counts: { ...counts, accounts: facts.length, repeatShare: active ? counts.repeat / active : null },
    customers: { total: rows.length, rows: rows.slice(0, LIST_CAP), capped: rows.length > LIST_CAP },
    limitations: [
      "Successful e-way bill = a bill on record (generated); rejected or unknown submissions never count. Bills cancelled later still count as generated.",
      "Distinct days are India days (IST).",
      "Purchases count only paid Razorpay, UPI (dated at admin approval) and Google Play purchases; sandbox is excluded.",
      "Last activity = latest of sign-in, bill change, credit movement, invoice or payment; app opens are not included.",
      "Admin accounts are left out.",
      scopeAll ? "Scope: everything ever, not only the selected period." : "Scope: only bills and purchases in the selected period.",
    ],
  };
}

/* ---------- Business overview ---------- */

type RequestRow = { state: string; at: string; code: string | null };
function requestsOf(data: BiData): RequestRow[] {
  const rows: RequestRow[] = [];
  for (const workspace of data.workspaces.values()) {
    for (const request of Object.values(workspace.requests ?? {})) rows.push({ state: request.state, at: request.completedAt ?? request.createdAt, code: request.safeErrorCode ?? null });
  }
  return rows;
}

function periodMetrics(data: BiData, facts: AccountFacts[], requests: RequestRow[], range: Range) {
  const generated = data.ewbs.filter((ewb) => within(ewb.generatedAt, range)).length;
  const terminal = requests.filter((request) => within(request.at, range));
  const reqGenerated = terminal.filter((request) => request.state === "generated").length;
  const rejected = terminal.filter((request) => request.state === "rejected").length;
  const unknown = terminal.filter((request) => request.state === "unknown").length;
  const paid = data.purchases.filter((purchase) => isRevenuePurchase(purchase) && within(purchase.paidAt, range));
  return {
    newAccounts: facts.filter((fact) => fact.workspace && within(fact.workspace.createdAt, range)).length,
    activated: facts.filter((fact) => within(fact.firstVerifiedAt, range)).length,
    ewbsGenerated: generated,
    requests: { generated: reqGenerated, rejected, unknown },
    successRate: reqGenerated + rejected + unknown ? reqGenerated / (reqGenerated + rejected + unknown) : null,
    payingCustomers: new Set(paid.map((purchase) => purchase.uid)).size,
    revenuePaise: paid.reduce((sum, purchase) => sum + purchase.amountPaise, 0),
    paidCount: paid.length,
  };
}

export function businessOverview(data: BiData, input: { range: Range; withRevenue: boolean; creditPricePaise: number; adminEmails?: Set<string> }) {
  const { range } = input;
  const facts = accountFacts(data, { adminEmails: input.adminEmails });
  const requests = requestsOf(data);
  const current = periodMetrics(data, facts, requests, range);
  const previous = periodMetrics(data, facts, requests, previousRange(range));
  const errors = new Map<string, number>();
  for (const request of requests) if ((request.state === "rejected" || request.state === "unknown") && within(request.at, range)) errors.set(request.code ?? request.state, (errors.get(request.code ?? request.state) ?? 0) + 1);
  const plans = subscriptionSummary(subscriptionRows(data), data.users);
  const revenueKpi = input.withRevenue ? { value: current.revenuePaise, paidCount: current.paidCount, ...delta(current.revenuePaise, previous.revenuePaise) } : undefined;
  return {
    range,
    previousRange: previousRange(range),
    builtAt: data.builtAt,
    source: "snapshot",
    kpis: {
      newAccounts: { value: current.newAccounts, ...delta(current.newAccounts, previous.newAccounts) },
      activated: { value: current.activated, total: facts.filter((fact) => fact.apiLogin === "verified").length, ...delta(current.activated, previous.activated) },
      ewbsGenerated: { value: current.ewbsGenerated, ...delta(current.ewbsGenerated, previous.ewbsGenerated) },
      successRate: { value: current.successRate, ...current.requests, ...delta(current.successRate, previous.successRate) },
      payingCustomers: { value: current.payingCustomers, ever: facts.filter((fact) => fact.revenuePurchases.length > 0).length, ...delta(current.payingCustomers, previous.payingCustomers) },
      ...(revenueKpi ? { revenue: revenueKpi } : {}),
      activePlans: { value: plans.views.paid, autopay: plans.autopay, trial: plans.views.trial, ...(input.withRevenue ? { monthlyPaise: plans.monthlyPaise } : {}) },
    },
    topErrors: [...errors.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    series: {
      newAccounts: dailySeries(range, facts.filter((fact) => fact.workspace).map((fact) => ({ at: fact.workspace!.createdAt }))),
      activated: dailySeries(range, facts.filter((fact) => fact.firstVerifiedAt).map((fact) => ({ at: fact.firstVerifiedAt! }))),
      ewbsGenerated: dailySeries(range, data.ewbs.map((ewb) => ({ at: ewb.generatedAt }))),
      ...(input.withRevenue ? { revenue: dailySeries(range, data.purchases.filter(isRevenuePurchase).map((purchase) => ({ at: purchase.paidAt!, value: purchase.amountPaise }))) } : {}),
    },
    limitations: [
      "Deltas compare with the period of the same length just before.",
      "New accounts = workspaces created in the period; sign-ins that never opened the app (no workspace) are not counted.",
      "Activated = first verified API login in the period; logins verified before dates were recorded have no date and are not in the period counts.",
      "E-way bills generated = bills on record; success rate = generated ÷ (generated + rejected + unknown) submissions in the period. Rejected and unknown never count as generated.",
      "Revenue and paying customers count paid Google Play plans (the amount Google charged, before its fee), and older credit purchases through Razorpay, UPI (dated at admin approval) and Google Play; test purchases are excluded.",
      "Plans and free trials are the ones on now, not for the period.",
      ...(input.withRevenue ? [] : ["Revenue is hidden for your role."]),
    ],
  };
}

/* ---------- Revenue intelligence ---------- */

export function revenueIntelligence(data: BiData, input: { range: Range; claims: UpiClaim[]; creditPricePaise: number; now?: number }) {
  const now = input.now ?? Date.now();
  const { range } = input;
  const prev = previousRange(range);
  const revenue = data.purchases.filter(isRevenuePurchase);
  const firstByUid = new Map<string, string>();
  for (const purchase of [...revenue].sort((a, b) => a.paidAt!.localeCompare(b.paidAt!))) if (!firstByUid.has(purchase.uid)) firstByUid.set(purchase.uid, purchase.id);
  const summarize = (period: Range) => {
    const paid = revenue.filter((purchase) => within(purchase.paidAt, period));
    const paise = paid.reduce((sum, purchase) => sum + purchase.amountPaise, 0);
    const payers = new Set(paid.map((purchase) => purchase.uid)).size;
    return { paid, paise, count: paid.length, payers, arppu: payers ? Math.round(paise / payers) : null };
  };
  const current = summarize(range);
  const before = summarize(prev);
  const byProvider = REVENUE_PROVIDERS.map((provider) => {
    const rows = current.paid.filter((purchase) => purchase.provider === provider);
    return { provider, paise: rows.reduce((sum, purchase) => sum + purchase.amountPaise, 0), count: rows.length, credits: rows.reduce((sum, purchase) => sum + purchase.credits, 0), listPriceCount: rows.filter((purchase) => purchase.amountSource === "list").length };
  });
  // Each plan and period on its own; credit packs (from before plans) after them.
  const sold = new Map<string, { label: string; plan: boolean; count: number; paise: number }>();
  for (const purchase of current.paid) {
    const label = boughtText(purchase);
    const entry = sold.get(label) ?? { label, plan: Boolean(purchase.plan), count: 0, paise: 0 };
    entry.count += 1;
    entry.paise += purchase.amountPaise;
    sold.set(label, entry);
  }
  const planPaid = current.paid.filter((purchase) => purchase.plan);
  const plans = subscriptionSummary(subscriptionRows(data, now), data.users, now);
  const first = current.paid.filter((purchase) => firstByUid.get(purchase.uid) === purchase.id);
  const repeat = current.paid.filter((purchase) => firstByUid.get(purchase.uid) !== purchase.id);
  const pending = input.claims.filter((claim) => claim.status === "pending");
  const oldest = pending.map((claim) => claim.createdAt).sort()[0] ?? null;
  const links = data.purchases.filter((purchase) => purchase.provider === "razorpay" && within(purchase.createdAt, range));
  const sandbox = data.purchases.filter((purchase) => purchase.provider === "sandbox" && purchase.status === "paid" && within(purchase.paidAt, range));
  const outstanding = [...data.workspaces.values()].reduce((sum, workspace) => sum + (workspace.wallet.balance ?? 0), 0);
  const trailingFrom = new Date(now - 30 * DAY_MS).toISOString();
  const trailing30 = revenue.filter((purchase) => purchase.paidAt! >= trailingFrom).reduce((sum, purchase) => sum + purchase.amountPaise, 0);
  const providerSeries = Object.fromEntries(REVENUE_PROVIDERS.map((provider) => [provider, dailySeries(range, current.paid.filter((purchase) => purchase.provider === provider).map((purchase) => ({ at: purchase.paidAt!, value: purchase.amountPaise })))]));
  return {
    range,
    previousRange: prev,
    builtAt: data.builtAt,
    source: "snapshot + upi_claims",
    kpis: {
      revenue: { value: current.paise, ...delta(current.paise, before.paise) },
      paidCount: { value: current.count, ...delta(current.count, before.count) },
      payingCustomers: { value: current.payers, ...delta(current.payers, before.payers) },
      arppu: { value: current.arppu, ...delta(current.arppu, before.arppu) },
      planRevenue: { value: planPaid.reduce((sum, purchase) => sum + purchase.amountPaise, 0), count: planPaid.length },
    },
    byProvider,
    firstPurchase: { count: first.length, paise: first.reduce((sum, purchase) => sum + purchase.amountPaise, 0) },
    repeatPurchase: { count: repeat.length, paise: repeat.reduce((sum, purchase) => sum + purchase.amountPaise, 0) },
    soldMix: [...sold.values()].sort((a, b) => Number(b.plan) - Number(a.plan) || b.paise - a.paise),
    pendingUpi: { count: pending.length, paise: pending.reduce((sum, claim) => sum + claim.amountPaise, 0), oldestAt: oldest, oldestAgeHours: oldest ? Math.round((now - Date.parse(oldest)) / 3_600_000) : null },
    razorpayLinks: { created: links.length, paid: links.filter((purchase) => purchase.status === "paid").length, expired: links.filter((purchase) => purchase.status === "expired").length, cancelled: links.filter((purchase) => purchase.status === "cancelled").length, open: links.filter((purchase) => purchase.status === "created").length },
    sandboxExcluded: { count: sandbox.length, paise: sandbox.reduce((sum, purchase) => sum + purchase.amountPaise, 0) },
    liability: { credits: outstanding, paise: outstanding * input.creditPricePaise, creditPricePaise: input.creditPricePaise },
    trailing30Paise: trailing30,
    /** What the plans on autopay bring in a month (6 months and 1 year spread over their months), now. */
    mrr: { paise: plans.monthlyPaise, autopay: plans.autopay, active: plans.views.paid },
    due30: plans.due30,
    series: { total: dailySeries(range, current.paid.map((purchase) => ({ at: purchase.paidAt!, value: purchase.amountPaise }))), byProvider: providerSeries },
    limitations: [
      "Revenue = plans paid in Google Play, and older credit purchases (Razorpay, UPI, Google Play), by payment date; test purchases are excluded (shown apart).",
      "UPI is dated when an admin approved it, not when the customer paid. Pending UPI claims are not revenue.",
      "A plan's amount is what Google says the customer paid, before Google's fee. When Google did not tell it, and for credits bought in Google Play, it is our list price (marked).",
      "Gross amounts including GST; gateway fees are not recorded. Refunds are not tracked (no refund flow exists).",
      "Old credits = credits still in wallets × the credit price, including free/welcome credits.",
      "MRR = plans with autopay on now, at our list prices; a 6-month or 1-year plan counts for one month of it. Plans given by an admin, testers and free trials are not in it.",
    ],
  };
}

/* ---------- Personal data ---------- */

const maskName = (name: string | null) => (name ? `${name.slice(0, 1)}•••` : null);

/** What an admin without `pii` sees of a listed account: masked business name, GSTIN and e-mail, no phone. */
export function piiView<T extends { businessName?: string | null; gstin?: string | null; email?: string | null; phone?: string | null }>(row: T, pii: boolean): T {
  if (pii) return row;
  return { ...row, businessName: maskName(row.businessName ?? null), gstin: maskGstin(row.gstin ?? null), ...("email" in row ? { email: maskEmail(row.email ?? null) } : {}), ...("phone" in row ? { phone: null } : {}) };
}
