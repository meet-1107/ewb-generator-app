import { randomUUID } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { adminAudit, ADMIN_ROLES, allow, bootstrapEmails, can, forgetRole, maskEmail, maskGstin, PERMISSIONS, recentSignIn, requireAdmin, ROLE_LABELS, type AdminIdentity } from "../lib/admin-auth";
import { activity, dailyDocuments, rowFor, apiCalls, inRange, invalidateSnapshot, OPENS_LOG_CAP, overview, paymentJourneys, paymentOutcome, providerQuota, reconcile, snapshot, summarizeApi, type EwbRow, type PaymentStepRow, type PurchaseRow, type Range, type UserRow } from "../lib/admin-data";
import { directory } from "../lib/admin-directory";
import { accountsFor, daysOf, indexQueryOf, metricsReady, overviewFromCounters, setMetricsReady, usersPage } from "../lib/admin-counters";
import { rebuildPage } from "../lib/metrics-rebuild";
import { clientSplitFromIndex, clientSplitFromRows } from "../lib/admin-clients";
import { istDay } from "../lib/metrics";
import { suspendedAccounts } from "../lib/suspensions";
import { authMode } from "../lib/auth";
import { distanceConfigured } from "../lib/distance";
import { gstinApiConfigured, gstinApiTestMode } from "../lib/gstinapi";
import { creditPacks, creditPricePaise, fetchPaymentLink, razorpayConfigured } from "../lib/payments";
import { givePlan, planView } from "../lib/account-plan";
import { analysis, API_PRICES } from "../lib/admin-analysis";
import { einvoiceLoginsOf, einvoiceRows, einvoicesOf, einvoiceSummary, einvoiceTriesOf, type EinvoiceLoginRow, type EinvoiceRow, type EinvoiceTryRow } from "../lib/admin-einvoices";
import { OPEN_DAYS, trialOrders, trialsToPaid } from "../lib/admin-trials";
import { ordersOf, productsOf, shopData, shopRowOf, shopSummary, type OrderRow, type ShopRow } from "../lib/admin-shop";
import { boughtText, filterSubscriptions, planPaymentsOf, subscriptionRows, subscriptionSummary, type SubscriptionRow } from "../lib/admin-plans";
import { planState } from "../lib/plan-facts";
import { playBillingEnabled } from "../lib/play-billing";
import { PERIOD_NAMES, planById, PLANS, TRIAL } from "../lib/plans";
import { rateLimit } from "../lib/rate-limit";
import { peekWorkspace, queryLogs, readDoc, withWorkspace } from "../lib/store";
import { verdictFor, type LoginAttempt } from "../lib/login-checks";
import { addAdminReply, ADMIN_MESSAGES_PER_DAY, adminMessagesToday, listThreads, readThread, setThreadStatus, TOPIC_LABELS, type SupportThread, type Who } from "../lib/support";
import { setSuspended } from "../lib/suspensions";
import { adjustCredits, creditCosts, walletSummary } from "../lib/wallet";
import { ewbProvider, ewbProviderSetting } from "../providers/ewb-provider";
import { settlePurchase } from "./wallet";
import { noticeCreditsChanged, noticeSupportReply, pushNotices } from "../lib/notify";
import { billingInvoiceHtml, issueBillingInvoice, type BillingInvoice } from "../lib/billing";
import { decideClaim, listClaims } from "../lib/upi";
import { addNotice } from "../lib/notify";
import { appVersionSetting, PLAY_STORE_URL, setAppVersionSetting } from "../lib/app-version";
import { apiSetup, businessOverview, parseBiRange, piiView, repeatCustomers, revenueIntelligence } from "../lib/admin-bi";
import adminEmailRouter from "./admin-email";

/**
 * Admin panel API, under /api/admin (the panel itself is /admin on Hosting).
 * Every route needs a signed-in admin (requireAdmin) and the permission named
 * on it (allow). Reads come from the shared snapshot; changes go through the
 * same ledger and transactions as the app, and each one is audited.
 */
const router: IRouter = Router();
router.use(rateLimit({ windowMs: 60_000, max: 300 }));
router.use(requireAdmin);
const sensitive = rateLimit({ windowMs: 10 * 60_000, max: 30, by: "workspace" });

/* ---------- Helpers ---------- */

function rangeOf(req: Request): Range {
  const parse = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
  const to = parse(req.query["to"]) ?? new Date().toISOString();
  const from = parse(req.query["from"]) ?? new Date(Date.parse(to) - 30 * 86_400_000).toISOString();
  return { from, to };
}

function page<T>(req: Request, items: T[]) {
  const size = Math.min(100, Math.max(1, Number(req.query["pageSize"] ?? 25) || 25));
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(pages, Math.max(1, Number(req.query["page"] ?? 1) || 1));
  return { items: items.slice((current - 1) * size, current * size), page: current, pageSize: size, total, pages };
}

/** A route parameter as one string. */
const param = (req: Request, key: string) => String(req.params[key] ?? "");

const text = (req: Request, key: string) => (typeof req.query[key] === "string" ? (req.query[key] as string).trim() : "");

function sortBy<T>(items: T[], key: (item: T) => string | number | null, dir: "asc" | "desc") {
  return [...items].sort((a, b) => {
    const x = key(a) ?? "";
    const y = key(b) ?? "";
    return (x < y ? -1 : x > y ? 1 : 0) * (dir === "asc" ? 1 : -1);
  });
}

/** What an admin without the `pii` permission sees of a person. */
function userView(admin: AdminIdentity, user: UserRow) {
  if (can(admin, "pii")) return user;
  return { ...user, email: maskEmail(user.email), name: user.name ? `${user.name.slice(0, 1)}•••` : null, gstin: maskGstin(user.gstin) };
}

function ewbView(admin: AdminIdentity, ewb: EwbRow, users: Map<string, UserRow>) {
  const user = users.get(ewb.uid);
  const pii = can(admin, "pii");
  return { ...ewb, userEmail: pii ? user?.email ?? null : maskEmail(user?.email ?? null), businessName: user?.businessName ?? null, sellerGstin: pii ? ewb.sellerGstin : maskGstin(ewb.sellerGstin), buyerName: pii ? ewb.buyerName : "•••" };
}

function subscriptionView(admin: AdminIdentity, row: SubscriptionRow): SubscriptionRow {
  if (can(admin, "pii")) return row;
  return { ...row, email: maskEmail(row.email), name: row.name ? `${row.name.slice(0, 1)}•••` : null, gstin: maskGstin(row.gstin) };
}

function purchaseView(purchase: PurchaseRow, users: Map<string, UserRow>) {
  const user = users.get(purchase.uid);
  return { ...purchase, shortUrl: undefined, userEmail: user?.email ?? null, userName: user?.name ?? null };
}

function csv(res: Response, name: string, rows: Record<string, unknown>[]) {
  const columns = rows.length ? Object.keys(rows[0]!) : [];
  // Cells that start like a formula are prefixed so spreadsheets do not run them.
  const cell = (value: unknown) => {
    let out = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (/^[=+\-@\t\r]/.test(out)) out = `'${out}`;
    return /[",\n\r]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
  };
  res.setHeader("content-type", "text/csv; charset=utf-8");
  res.setHeader("content-disposition", `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send([columns.join(","), ...rows.map((row) => columns.map((column) => cell(row[column])).join(","))].join("\r\n"));
}

const userIndex = (users: UserRow[]) => new Map(users.map((user) => [user.uid, user]));

/* ---------- Session ---------- */

router.get("/me", async (req, res) => {
  const admin = req.admin!;
  await adminAudit(req, { action: "admin.session", outcome: "ok" });
  res.json({ uid: admin.uid, email: admin.email, role: admin.role, roleLabel: ROLE_LABELS[admin.role], bootstrap: admin.bootstrap, permissions: admin.permissions, authTime: admin.authTime, features: { bi: biEnabled() } });
});

/* ---------- Admin intelligence (docs/admin-intelligence) ---------- */

/** ADMIN_BI_ENABLED=false hides the intelligence pages (404); unset or anything else = on. Read per request. */
const biEnabled = () => (process.env["ADMIN_BI_ENABLED"] ?? "").trim().toLowerCase() !== "false";

router.use("/bi", (req, res, next) => (biEnabled() ? next() : res.status(404).json({ error: "not_found", message: "Unknown admin route." })));

const BI_TTL_MS = 5 * 60_000;
const biCache = new Map<string, { at: number; value: unknown }>();
/** BI results are cached 5 minutes per server instance (they read every account); ?fresh=1 rebuilds. */
async function biCached<T>(req: Request, key: string, build: () => Promise<T>): Promise<T> {
  const hit = biCache.get(key);
  if (hit && req.query["fresh"] !== "1" && Date.now() - hit.at < BI_TTL_MS) return hit.value as T;
  const value = await build();
  if (biCache.size > 100) biCache.clear();
  biCache.set(key, { at: Date.now(), value });
  return value;
}
function biRange(req: Request, res: Response): Range | null {
  const parsed = parseBiRange({ from: req.query["from"], to: req.query["to"] });
  if (parsed.ok) return parsed.range;
  res.status(400).json({ error: "bad_range", message: parsed.message });
  return null;
}
const biData = async (req: Request) => snapshot(req.query["fresh"] === "1");

router.get("/bi/overview", allow("bi"), async (req, res) => {
  const range = biRange(req, res);
  if (!range) return;
  const withRevenue = can(req.admin!, "payments") && can(req.admin!, "bi.revenue");
  const data = await biCached(req, `overview|${range.from}|${range.to}|${withRevenue}`, async () => businessOverview(await biData(req), { range, withRevenue, creditPricePaise, adminEmails: bootstrapEmails }));
  res.json(data);
});

router.get("/bi/api-setup", allow("bi"), async (req, res) => {
  const range = biRange(req, res);
  if (!range) return;
  const cohort = text(req, "cohort") === "range" ? "range" : "all";
  const pii = can(req.admin!, "pii");
  const data = await biCached(req, `api-setup|${range.from}|${range.to}|${cohort}`, async () => {
    const [snap, logs] = await Promise.all([biData(req), queryLogs("login_checks", { from: new Date(Date.now() - 180 * 86_400_000).toISOString(), limit: 20_000 })]);
    return apiSetup(snap, { range, logs, cohort, adminEmails: bootstrapEmails });
  });
  const view = (list: typeof data.lists.gstinNoTry) => ({ ...list, rows: list.rows.map((row) => piiView(row, pii)) });
  res.json({ ...data, pii, lists: { gstinNoTry: view(data.lists.gstinNoTry), refusedNotRetried: view(data.lists.refusedNotRetried), verifiedNoEwb: view(data.lists.verifiedNoEwb) } });
});

/** Free trials that became a paid plan, where the others stop, and whom to call today. */
router.get("/bi/trials", allow("bi"), async (req, res) => {
  const range = biRange(req, res);
  if (!range) return;
  const cohort = text(req, "cohort") === "range" ? "range" : "all";
  const who = (["new", "old"] as const).find((value) => value === text(req, "who")) ?? "all";
  const pii = can(req.admin!, "pii");
  const withMoney = can(req.admin!, "payments") && can(req.admin!, "bi.revenue");
  const data = await biCached(req, `trials|${cohort === "range" ? `${range.from}|${range.to}` : "all"}|${who}|${withMoney}`, async () => {
    const snap = await biData(req);
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const [steps, opens, orders] = await Promise.all([queryLogs("payment_steps", { from: ago(180), limit: 20_000 }), queryLogs("app_opens", { from: ago(OPEN_DAYS), limit: OPENS_LOG_CAP }), trialOrders(snap)]);
    return trialsToPaid(snap, { range, cohort, who, steps, opens, orders, withMoney, adminEmails: bootstrapEmails });
  });
  res.json({ ...data, pii, calls: { ...data.calls, rows: data.calls.rows.map((row) => piiView(row, pii)) } });
});

router.get("/bi/repeat-customers", allow("bi"), async (req, res) => {
  const range = biRange(req, res);
  if (!range) return;
  const scope = text(req, "scope") === "all" ? "all" : "range";
  const pii = can(req.admin!, "pii");
  const money = can(req.admin!, "payments");
  const data = await biCached(req, `repeat|${range.from}|${range.to}|${scope}`, async () => repeatCustomers(await biData(req), { range, scope, adminEmails: bootstrapEmails }));
  res.json({ ...data, pii, customers: { ...data.customers, rows: data.customers.rows.map((row) => ({ ...piiView(row, pii), paidPaise: money ? row.paidPaise : null })) } });
});

router.get("/bi/revenue", allow("bi"), allow("payments"), allow("bi.revenue"), async (req, res) => {
  const range = biRange(req, res);
  if (!range) return;
  const data = await biCached(req, `revenue|${range.from}|${range.to}`, async () => {
    const [snap, claims] = await Promise.all([biData(req), listClaims()]);
    return revenueIntelligence(snap, { range, claims, creditPricePaise });
  });
  res.json(data);
});

/* ---------- Overview ---------- */

router.get("/overview", allow("overview"), async (req, res) => {
  const admin = req.admin!;
  if (await metricsReady()) {
    // From the daily counters: a few hundred small documents, whatever the number of accounts.
    const range = rangeOf(req);
    const [{ records, capped }, quota] = await Promise.all([apiCalls(range), providerQuota()]);
    const perDay = new Map<string, number>();
    for (const record of records) perDay.set(istDay(record.at), (perDay.get(istDay(record.at)) ?? 0) + 1);
    const apiSeries = daysOf(range).map((day) => ({ day, value: perDay.get(day) ?? 0 }));
    const [data, clients] = await Promise.all([overviewFromCounters(range, { api: { ...summarizeApi(records), capped, series: apiSeries }, quota }), clientSplitFromIndex(range)]);
    const accounts = await accountsFor([...new Set([...data.recent.ewbs, ...data.recent.payments].map((row) => row.uid).filter(Boolean))]);
    const email = (uid: string) => { const value = accounts.get(uid)?.email ?? null; return can(admin, "pii") ? value : maskEmail(value); };
    return res.json({
      ...data,
      clients,
      api: can(admin, "api") ? data.api : null,
      quota: can(admin, "api") || can(admin, "health") ? data.quota : null,
      payments: can(admin, "payments") ? data.payments : null,
      credits: can(admin, "credits") ? data.credits : null,
      recent: {
        payments: can(admin, "payments") ? data.recent.payments.map((row) => ({ ...row, userEmail: email(row.uid) })) : [],
        ewbs: data.recent.ewbs.map((row) => ({ ...row, userEmail: email(row.uid) })),
        admin: can(admin, "audit") ? data.recent.admin : [],
      },
    });
  }
  const data = await overview(rangeOf(req));
  const allUsers = (await snapshot()).users;
  const users = userIndex(allUsers);
  const clients = await clientSplitFromRows(allUsers, data.range);
  return res.json({
    ...data,
    clients,
    api: can(admin, "api") ? data.api : null,
    quota: can(admin, "api") || can(admin, "health") ? data.quota : null,
    payments: can(admin, "payments") ? data.payments : null,
    credits: can(admin, "credits") ? data.credits : null,
    recent: {
      payments: can(admin, "payments") ? data.recent.payments.map((purchase) => purchaseView(purchase as PurchaseRow, users)) : [],
      ewbs: data.recent.ewbs.map((ewb) => ewbView(admin, ewb, users)),
      admin: can(admin, "audit") ? data.recent.admin : [],
    },
  });
});

/* ---------- App activity ---------- */

router.get("/activity", allow("users"), async (req, res) => {
  const range = rangeOf(req);
  const [data, journeys, snap] = await Promise.all([activity(range), paymentJourneys(range), snapshot()]);
  const accounts = userIndex(snap.users);
  const pii = can(req.admin!, "pii");
  res.json({
    ...data,
    // Each active account's payments (all time) and its latest step buying credits (in the period).
    users: data.users.map((row) => {
      const account = accounts.get(row.uid);
      const journey = journeys.byUser.get(row.uid);
      const user = {
        ...row,
        paidPayments: account?.paidPayments ?? 0, paidPaise: account?.paidPaise ?? 0, purchasedCredits: account?.purchasedCredits ?? 0, pendingPayments: account?.pendingPayments ?? 0, balance: account?.balance ?? 0,
        planId: account?.planId ?? "none", planState: account?.planState ?? "none", planEndsAt: account?.planEndsAt ?? null, planRenews: account?.planRenews ?? false,
        lastPaymentStep: journey?.lastStep ?? null, lastPaymentStepAt: journey?.lastStepAt ?? null, cameBackUnpaid: journey?.cameBackUnpaid ?? 0, closedAtCheckout: journey?.closedAtCheckout ?? 0,
      };
      return pii ? user : { ...user, email: maskEmail(user.email), name: user.name ? `${user.name.slice(0, 1)}•••` : null, gstin: maskGstin(user.gstin) };
    }),
  });
});

/* ---------- Documents made each day, and by whom ---------- */

router.get("/daily-documents", allow("users"), async (req, res) => {
  const data = dailyDocuments(rangeOf(req), await snapshot());
  const pii = can(req.admin!, "pii");
  res.json({
    ...data,
    users: pii ? data.users : data.users.map((row) => ({ ...row, email: maskEmail(row.email), name: row.name ? `${row.name.slice(0, 1)}•••` : null, gstin: maskGstin(row.gstin) })),
  });
});

/* ---------- Buying credits, step by step (the app's payment log) ---------- */

router.get("/payment-log", allow("payments"), async (req, res) => {
  const journeys = await paymentJourneys(rangeOf(req));
  const pii = can(req.admin!, "pii");
  const step = text(req, "step");
  const q = text(req, "q").toLowerCase();
  const rows = journeys.steps.filter((row) => (!step || row.step === step) && (!q || [row.uid, row.email, row.name, row.purchaseId].some((value) => value?.toLowerCase().includes(q))));
  const result = page(req, rows);
  res.json({
    ...result,
    items: result.items.map((row: PaymentStepRow) => (pii ? row : { ...row, email: maskEmail(row.email), name: row.name ? `${row.name.slice(0, 1)}•••` : null })),
    summary: journeys.summary,
    capped: journeys.capped,
  });
});

/* ---------- Users ---------- */

function filterUsers(req: Request, users: UserRow[]) {
  const q = text(req, "q").toLowerCase();
  const status = text(req, "status");
  const verified = text(req, "verified");
  const paid = text(req, "paid");
  const bills = text(req, "bills");
  const invoices = text(req, "invoices");
  const credits = text(req, "credits");
  const client = text(req, "client");
  const plan = text(req, "plan");
  const range = text(req, "from") || text(req, "to") ? rangeOf(req) : null;
  return users.filter((user) => {
    if (q && ![user.uid, user.email, user.name, user.businessName, user.gstin, user.businessType, user.businessCategory].some((value) => value?.toLowerCase().includes(q))) return false;
    if (status === "active" && (user.suspended || user.disabled)) return false;
    if (status === "suspended" && !(user.suspended || user.disabled)) return false;
    if (verified === "yes" && !user.emailVerified) return false;
    if (verified === "no" && user.emailVerified) return false;
    if (paid === "yes" && !user.paidPayments) return false;
    if (paid === "no" && user.paidPayments) return false;
    if (bills === "yes" && !user.ewbTotal) return false;
    if (bills === "no" && user.ewbTotal) return false;
    if (invoices === "yes" && !user.invoiceCount) return false;
    if (invoices === "no" && user.invoiceCount) return false;
    if (invoices === "recent" && !user.invoicesLast30) return false;
    if (credits === "low" && user.balance > creditCosts.generate * 2) return false;
    if (credits === "zero" && user.balance > 0) return false;
    if (plan === "paid" ? user.planState !== "active" : plan === "on_trial" ? user.planState !== "trial" : plan === "over" ? user.planState !== "ended" : plan && user.planId !== plan) return false;
    // Mobile app only / website only / both (accounts from before the website count as mobile).
    if ((client === "mobile" || client === "web" || client === "both") && user.clientMix !== client) return false;
    if (range && !inRange(user.createdAt, range)) return false;
    return true;
  });
}

const USER_SORT: Record<string, (user: UserRow) => string | number | null> = {
  createdAt: (user) => user.createdAt,
  lastSignInAt: (user) => user.lastSignInAt,
  balance: (user) => user.balance,
  ewbTotal: (user) => user.ewbTotal,
  invoiceCount: (user) => user.invoiceCount,
  lastInvoiceAt: (user) => user.lastInvoiceAt,
  paidPaise: (user) => user.paidPaise,
  email: (user) => user.email,
};

router.get("/users", allow("users"), async (req, res) => {
  if (await metricsReady()) {
    // A page of the user index (50 small documents) instead of every account.
    const q = text(req, "q");
    const params = Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, typeof value === "string" ? value : ""]));
    let result: Awaited<ReturnType<typeof usersPage>>;
    if (q) {
      // Exact search: user ID, email (Firebase Authentication) or GSTIN.
      const byEmail = q.includes("@") ? await directory().getByEmail(q.toLowerCase()).catch(() => null) : null;
      const uid = byEmail?.uid ?? (/^[A-Za-z0-9_-]{16,80}$/.test(q) && !/^\d{2}[A-Z]{5}/i.test(q) ? q : null);
      result = uid
        ? await usersPage({ where: { field: "uid", op: "==", value: uid }, orderBy: "uid", direction: "asc", limit: 50 })
        : await usersPage({ where: { field: "gstin", op: "==", value: q.toUpperCase() }, orderBy: "gstin", direction: "asc", limit: 50 });
    } else {
      result = await usersPage(indexQueryOf(params));
    }
    return res.json({ items: result.items.map((user) => userView(req.admin!, user as unknown as UserRow)), total: result.total, next: result.next, paged: "cursor" });
  }
  const snap = await snapshot(req.query["fresh"] === "1");
  let users = filterUsers(req, snap.users);
  // Searching by an e-way bill number or payment reference finds its owner.
  const q = text(req, "q");
  if (q && can(req.admin!, "pii")) {
    const owners = new Set([...snap.ewbs.filter((ewb) => ewb.ewbNumber === q).map((ewb) => ewb.uid), ...snap.purchases.filter((purchase) => purchase.id === q || purchase.paymentId === q).map((purchase) => purchase.uid)]);
    if (owners.size) users = snap.users.filter((user) => owners.has(user.uid));
  }
  const key = USER_SORT[text(req, "sort")] ?? USER_SORT["createdAt"]!;
  const sorted = sortBy(users, key, text(req, "dir") === "asc" ? "asc" : "desc");
  const result = page(req, sorted);
  return res.json({ ...result, items: result.items.map((user) => userView(req.admin!, user)), builtAt: snap.builtAt });
});

router.get("/users/:uid", allow("users"), async (req, res) => {
  const admin = req.admin!;
  let user!: UserRow;
  let workspace: Awaited<ReturnType<typeof peekWorkspace>>;
  let snap: { users: UserRow[]; ewbs: EwbRow[] };
  if (await metricsReady()) {
    // Only this account: its row is built from its own data.
    const uid = param(req, "uid");
    const [account, loaded, suspended] = await Promise.all([directory().get(uid).catch(() => null), peekWorkspace(uid, { ewbs: true, requests: true, einvoices: true, syncKeys: ["business/profile"], syncNames: ["invoices"] }), suspendedAccounts()]);
    if (!account && !loaded) return res.status(404).json({ error: "not_found", message: "No such user." });
    const result = rowFor(uid, account ?? undefined, loaded ?? undefined, suspended);
    user = result.row;
    workspace = loaded;
    snap = { users: [user], ewbs: result.ewbs };
  } else {
    const full = await snapshot(req.query["fresh"] === "1");
    const found = full.users.find((item) => item.uid === param(req, "uid"));
    if (!found) return res.status(404).json({ error: "not_found", message: "No such user." });
    user = found;
    workspace = await peekWorkspace(user.uid, { ewbs: true, requests: true, einvoices: true, syncKeys: ["business/profile"] });
    snap = full;
  }
  const calls = can(admin, "api") ? (await queryLogs("api_calls", { from: new Date(Date.now() - 90 * 86_400_000).toISOString(), limit: 20_000 })).filter((call) => call["workspaceId"] === user.uid) : null;
  const users = userIndex(snap.users);
  // Document locks share the requests section; only real submissions are counted.
  const requests = Object.values(workspace?.requests ?? {}).filter((request) => !request.idempotencyKey.startsWith("doc|") && workspace?.requests[request.idempotencyKey] === request);
  await adminAudit(req, { action: "admin.user.view", target: user.uid, outcome: "ok" });
  return res.json({
    user: userView(admin, user),
    business: can(admin, "pii") ? workspace?.sync["business"]?.["profile"]?.data ?? null : null,
    plan: workspace?.plan ? {
      ...planView(workspace),
      // What the money side of the plan is, for the roles that see payments.
      ...(can(admin, "payments") ? { payments: planPaymentsOf(workspace).map(({ id, paidAt, amountPaise, amountSource, paymentId, invoiceNumber, plan }) => ({ id, paidAt, amountPaise, amountSource, paymentId, invoiceNumber, plan })) } : { history: undefined }),
      play: workspace.plan.play ? { orderId: workspace.plan.play.orderId, checkedAt: workspace.plan.play.checkedAt, test: workspace.plan.play.test ?? false } : null,
    } : null,
    // When the account first and last used each app (analytics only; null before it was recorded).
    clientsSeen: workspace?.clients ?? null,
    deletionRequest: workspace?.deletionRequest ? { at: workspace.deletionRequest.at, reason: workspace.deletionRequest.reason ?? null, email: can(admin, "pii") ? workspace.deletionRequest.email ?? null : null } : null,
    wallet: can(admin, "credits") && workspace ? { ...walletSummary(workspace), ledger: [...workspace.wallet.ledger].reverse() } : null,
    purchases: can(admin, "payments") ? Object.values(workspace?.purchases ?? {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((purchase) => purchaseView({ ...purchase, uid: user.uid }, users)) : null,
    ewbs: snap.ewbs.filter((ewb) => ewb.uid === user.uid).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)).map((ewb) => ewbView(admin, ewb, users)),
    attempts: {
      generated: requests.filter((request) => request.state === "generated").length,
      rejected: requests.filter((request) => request.state === "rejected").length,
      unknown: requests.filter((request) => request.state === "unknown").length,
      pending: requests.filter((request) => request.state === "pending").length,
    },
    api: calls ? { ...summarizeApi(calls), recent: calls.slice(0, 50) } : null,
    portalLogins: Object.values(workspace?.ewbCredentials ?? {}).map((credential) => ({ gstin: can(admin, "pii") ? credential.gstin : maskGstin(credential.gstin), updatedAt: credential.updatedAt })),
    loginAttempts: attemptsView(admin, workspace?.loginAttempts ?? []),
    einvoices: workspace ? einvoicesOf(user.uid, workspace).map((row) => einvoiceView(admin, row, users)) : [],
    einvoiceLogins: workspace ? einvoiceLoginsOf(user.uid, workspace).map((row) => einvoiceLoginView(admin, row, users)) : [],
    einvoiceTries: workspace ? einvoiceTriesOf(user.uid, workspace).map((row) => einvoiceLoginView(admin, row, users)) : [],
    audit: can(admin, "audit") ? { workspace: [...(workspace?.audit ?? [])].reverse().slice(0, 100), admin: (await queryLogs("admin_audit", { limit: 5000 })).filter((event) => event["target"] === user.uid).slice(0, 100) } : null,
  });
});

const adjustSchema = z.object({
  credits: z.number().int().min(-100_000).max(100_000).refine((value) => value !== 0, "Enter a non-zero amount."),
  reason: z.string().trim().min(5).max(200),
  reference: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
});

/** Login checks newest first, each refusal with the field a later accepted login shows was wrong. */
function attemptsView(admin: AdminIdentity, attempts: LoginAttempt[]) {
  const pii = can(admin, "pii");
  return [...attempts].reverse().map((attempt) => ({
    at: attempt.at,
    gstin: pii ? attempt.gstin : maskGstin(attempt.gstin),
    username: pii ? attempt.username : `${attempt.username.slice(0, 2)}•••`,
    password: attempt.password,
    outcome: attempt.outcome,
    portal: attempt.portal ?? null,
    changed: attempt.changed ?? null,
    verdict: verdictFor(attempt, attempts),
  }));
}

/** Recent login checks of all accounts (from the log), with each account's verdicts. */
router.get("/login-checks", allow("users"), async (req, res) => {
  const admin = req.admin!;
  const days = Math.min(90, Math.max(1, Number(req.query["days"]) || 14));
  const logged = await queryLogs("login_checks", { from: new Date(Date.now() - days * 86_400_000).toISOString(), limit: 2000 });
  const uids = [...new Set(logged.map((row) => String(row["workspaceId"] ?? "")).filter(Boolean))].slice(0, 100);
  const rows = (await Promise.all(uids.map(async (uid) => {
    const workspace = await peekWorkspace(uid, {}).catch(() => null);
    return attemptsView(admin, workspace?.loginAttempts ?? []).map((row) => ({ ...row, uid, businessName: workspace?.profile?.businessName ?? null }));
  }))).flat().filter((row) => row.at >= new Date(Date.now() - days * 86_400_000).toISOString()).sort((a, b) => b.at.localeCompare(a.at));
  return res.json({ rows, days });
});

router.post("/users/:uid/credits", allow("credits.adjust"), recentSignIn(), sensitive, async (req, res) => {
  const parsed = adjustSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Enter a whole, non-zero number of credits and a reason (at least 5 characters)." });
  const uid = param(req, "uid");
  const exists = (await directory().get(uid)) || (await peekWorkspace(uid));
  if (!exists) return res.status(404).json({ error: "not_found", message: "No such user." });
  const admin = req.admin!;
  const result = await withWorkspace(uid, (workspace) => {
    const before = workspace.wallet.balance;
    const outcome = adjustCredits(workspace, { ...parsed.data, actor: `${admin.email} (${admin.uid})` });
    if (outcome.ok && !outcome.replay) {
      workspace.audit.push({ at: new Date().toISOString(), actor: `admin:${admin.uid}`, action: "wallet.adjust", targetId: outcome.entry.id, outcome: String(parsed.data.credits) });
      noticeCreditsChanged(workspace, parsed.data.credits, parsed.data.credits > 0 ? "Added by EwayEasy support" : "Adjusted by EwayEasy support");
    }
    return { ...outcome, before };
  });
  if (!result.ok) {
    await adminAudit(req, { action: "admin.credits.adjust", target: uid, outcome: "refused_negative", reason: parsed.data.reason, before: { balance: result.balance }, after: { credits: parsed.data.credits } });
    return res.status(409).json({ error: "negative_balance", message: `This would take the balance below zero (it is ${result.balance}).` });
  }
  if (!result.replay) {
    await pushNotices(uid);
    await adminAudit(req, { action: "admin.credits.adjust", target: uid, outcome: "ok", reason: parsed.data.reason, before: { balance: result.before }, after: { balance: result.balance, entryId: result.entry.id, credits: parsed.data.credits } });
    invalidateSnapshot();
  }
  return res.json({ entry: result.entry, balance: result.balance, replay: result.replay });
});

/** Puts an account on a plan without a payment (paid another way, a partner, the owner's own account). `until` ends it early or late. */
router.post("/users/:uid/plan", allow("credits.adjust"), recentSignIn(), sensitive, async (req, res) => {
  const parsed = z.object({
    planId: z.enum(["basic", "basic_plus", "standard", "pro", "enterprise"]),
    period: z.enum(["month", "half", "year"]),
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    reason: z.string().trim().min(5).max(200),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Choose a plan and its period, and give a reason (at least 5 characters)." });
  const { planId, period, until, reason } = parsed.data;
  // The whole of the last day, in India.
  const endsAt = until ? new Date(`${until}T23:59:59+05:30`) : null;
  if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt.getTime() < Date.now())) return res.status(400).json({ error: "bad_request", message: "The last day must be today or later." });
  const uid = param(req, "uid");
  const exists = (await directory().get(uid)) || (await peekWorkspace(uid));
  if (!exists) return res.status(404).json({ error: "not_found", message: "No such user." });
  const admin = req.admin!;
  const result = await withWorkspace(uid, (workspace) => {
    // Google goes on charging a renewing subscription, and its next check would put that plan back.
    if (workspace.plan?.play?.renews && planState(workspace.plan) !== "ended") return null;
    const before = workspace.plan ? { planId: workspace.plan.id, endsAt: workspace.plan.endsAt } : null;
    const record = givePlan(workspace, planId, period, "admin", `ADMIN-${randomUUID().slice(0, 8).toUpperCase()}`, endsAt?.toISOString());
    workspace.audit.push({ at: new Date().toISOString(), actor: `admin:${admin.uid}`, action: "plan.give", targetId: planId, outcome: record.endsAt });
    addNotice(workspace, { kind: "payment", route: "wallet", title: `${planById(planId)!.name} plan is on`, body: `Given by EwayEasy support (${PERIOD_NAMES[period]}).` });
    return { before, view: planView(workspace) };
  });
  if (!result) return res.status(409).json({ error: "play_subscription", message: "This account pays for a plan in Google Play, which renews by itself. It has to be cancelled in Google Play first." });
  await pushNotices(uid);
  await adminAudit(req, { action: "admin.plan.give", target: uid, outcome: "ok", reason, before: result.before ?? {}, after: { planId, period, endsAt: result.view.endsAt } });
  invalidateSnapshot();
  return res.json({ plan: { ...result.view, history: undefined } });
});

router.post("/users/:uid/suspension", allow("users.suspend"), recentSignIn(), sensitive, async (req, res) => {
  const parsed = z.object({ suspended: z.boolean(), reason: z.string().trim().min(5).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Give a reason (at least 5 characters)." });
  const uid = param(req, "uid");
  if (uid === req.admin!.uid) return res.status(409).json({ error: "self", message: "You cannot suspend your own account." });
  const account = await directory().get(uid);
  if (!account) return res.status(404).json({ error: "not_found", message: "No such account." });
  if (account.email && bootstrapEmails.has(account.email.toLowerCase())) return res.status(409).json({ error: "protected", message: "A bootstrap super admin cannot be suspended here." });
  await setSuspended(uid, parsed.data.suspended, req.admin!.uid, parsed.data.reason);
  await directory().setDisabled(uid, parsed.data.suspended);
  await adminAudit(req, { action: parsed.data.suspended ? "admin.user.suspend" : "admin.user.reactivate", target: uid, outcome: "ok", reason: parsed.data.reason, before: { disabled: account.disabled }, after: { disabled: parsed.data.suspended } });
  invalidateSnapshot();
  return res.json({ uid, suspended: parsed.data.suspended });
});

/* ---------- E-way bills ---------- */

function filterEwbs(req: Request, ewbs: EwbRow[], users: Map<string, UserRow>) {
  const q = text(req, "q").toLowerCase();
  const status = text(req, "status");
  const uid = text(req, "uid");
  const provider = text(req, "provider");
  const range = text(req, "from") || text(req, "to") ? rangeOf(req) : null;
  return ewbs.filter((ewb) => {
    if (uid && ewb.uid !== uid) return false;
    if (provider && ewb.provider !== provider) return false;
    if (status && ewb.status !== status) return false;
    if (range && !inRange(ewb.generatedAt, range)) return false;
    if (q) {
      const user = users.get(ewb.uid);
      if (![ewb.ewbNumber, ewb.invoiceNumber, ewb.buyerName, ewb.sellerGstin, user?.email, user?.businessName].some((value) => value?.toLowerCase().includes(q))) return false;
    }
    return true;
  });
}

router.get("/ewbs", allow("ewbs"), async (req, res) => {
  const snap = await snapshot(req.query["fresh"] === "1");
  const users = userIndex(snap.users);
  const rows = sortBy(filterEwbs(req, snap.ewbs, users), (ewb) => ewb.generatedAt, "desc");
  const result = page(req, rows);
  res.json({ ...result, items: result.items.map((ewb) => ewbView(req.admin!, ewb, users)), builtAt: snap.builtAt });
});

router.get("/ewbs/:uid/:id", allow("ewbs"), async (req, res) => {
  const admin = req.admin!;
  const workspace = await peekWorkspace(param(req, "uid"), { ewbs: true, requests: true });
  const ewb = workspace?.ewbs[param(req, "id")];
  if (!workspace || !ewb) return res.status(404).json({ error: "not_found", message: "No such e-way bill." });
  const pii = can(admin, "pii");
  const calls = can(admin, "api") ? (await queryLogs("api_calls", { from: new Date(Date.parse(ewb.generatedAt) - 86_400_000).toISOString(), limit: 20_000 })).filter((call) => call["workspaceId"] === param(req, "uid") && (call["invoiceId"] === ewb.invoiceId || call["ewbNumber"] === ewb.ewbNumber)) : null;
  return res.json({
    ewb: pii ? ewb : { ...ewb, buyerName: "•••", buyerGstin: maskGstin(ewb.buyerGstin), sellerGstin: maskGstin(ewb.sellerGstin), lines: [], transport: { ...ewb.transport, vehicleNumber: "•••" } },
    requests: Object.values(workspace.requests).filter((request) => request.invoiceId === ewb.invoiceId && !request.idempotencyKey.startsWith("doc|")),
    ledger: can(admin, "credits") ? workspace.wallet.ledger.filter((entry) => entry.targetId === ewb.id || entry.ewbNumber === ewb.ewbNumber) : null,
    apiCalls: calls,
  });
});

/* ---------- E-invoices (IRN) and their API logins ---------- */

/** Who the account is, for lists of its records. */
function ownerOf(admin: AdminIdentity, uid: string, users: Map<string, UserRow>) {
  const user = users.get(uid);
  return { userEmail: can(admin, "pii") ? user?.email ?? null : maskEmail(user?.email ?? null), businessName: user?.businessName ?? null };
}

function einvoiceView(admin: AdminIdentity, row: EinvoiceRow, users: Map<string, UserRow>) {
  const owner = ownerOf(admin, row.uid, users);
  if (can(admin, "pii")) return { ...row, ...owner };
  return { ...row, ...owner, sellerGstin: maskGstin(row.sellerGstin), buyerGstin: maskGstin(row.buyerGstin), buyerName: "•••" };
}

function einvoiceLoginView<T extends EinvoiceLoginRow | EinvoiceTryRow>(admin: AdminIdentity, row: T, users: Map<string, UserRow>) {
  const owner = ownerOf(admin, row.uid, users);
  if (can(admin, "pii")) return { ...row, ...owner };
  return { ...row, ...owner, gstin: maskGstin(row.gstin), username: row.username ? `${row.username.slice(0, 2)}•••` : null };
}

function filterEinvoices(req: Request, rows: EinvoiceRow[], users: Map<string, UserRow>) {
  const q = text(req, "q").toLowerCase();
  const state = text(req, "state");
  const kind = text(req, "kind");
  const range = rangeOf(req);
  return rows.filter((row) => {
    if (!inRange(row.at, range)) return false;
    if (kind === "real" ? row.testMode : kind === "test" ? !row.testMode : false) return false;
    if (state && row.state !== state) return false;
    if (!q) return true;
    const user = users.get(row.uid);
    return [row.irn, row.ackNo, row.ewbNumber, row.invoiceNumber, row.buyerName, row.buyerGstin, row.sellerGstin, user?.email, user?.businessName].some((value) => value?.toLowerCase().includes(q));
  });
}

router.get("/einvoices", allow("ewbs"), async (req, res) => {
  const snap = await snapshot(req.query["fresh"] === "1");
  const users = userIndex(snap.users);
  const all = einvoiceRows(snap);
  const result = page(req, filterEinvoices(req, all, users));
  res.json({ ...result, items: result.items.map((row) => einvoiceView(req.admin!, row, users)), summary: einvoiceSummary(all, rangeOf(req)), builtAt: snap.builtAt });
});

router.get("/einvoices/:uid/:id", allow("ewbs"), async (req, res) => {
  const admin = req.admin!;
  const uid = param(req, "uid");
  const [workspace, account] = await Promise.all([peekWorkspace(uid, { einvoices: true, ewbs: true }), directory().get(uid).catch(() => null)]);
  const row = workspace ? einvoicesOf(uid, workspace).find((item) => item.id === param(req, "id")) : undefined;
  if (!workspace || !row) return res.status(404).json({ error: "not_found", message: "No such e-invoice." });
  const day = Date.parse(row.at) - 86_400_000;
  const calls = can(admin, "api") ? (await queryLogs("api_calls", { from: new Date(day).toISOString(), limit: 20_000 })).filter((call) => call["workspaceId"] === uid && call["invoiceId"] === row.invoiceId && String(call["operation"]).startsWith("einv_")) : null;
  const pii = can(admin, "pii");
  return res.json({
    einvoice: { ...einvoiceView(admin, row, new Map()), userEmail: pii ? account?.email ?? null : maskEmail(account?.email ?? null), businessName: workspace.profile?.businessName ?? null },
    // The e-way bill made with it, when it is one of the account's bills.
    ewbId: row.ewbNumber ? Object.values(workspace.ewbs).find((ewb) => ewb.ewbNumber === row.ewbNumber)?.id ?? null : null,
    ledger: can(admin, "credits") ? workspace.wallet.ledger.filter((entry) => entry.targetId === row.invoiceId && (entry.kind === "einvoice" || entry.kind === "einvoice_cancel")) : null,
    apiCalls: calls,
  });
});

/** Each account's e-invoice API login now, and every try of one in the last `days`. */
router.get("/einvoice-logins", allow("users"), async (req, res) => {
  const admin = req.admin!;
  const days = Math.min(180, Math.max(1, Number(req.query["days"]) || 30));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const snap = await snapshot(req.query["fresh"] === "1");
  const users = userIndex(snap.users);
  const accounts = [...snap.workspaces].map(([uid, workspace]) => ({ logins: einvoiceLoginsOf(uid, workspace), tries: einvoiceTriesOf(uid, workspace) }));
  const tries = accounts.flatMap((account) => account.tries).filter((row) => row.at >= since).sort((a, b) => b.at.localeCompare(a.at));
  const refused = (row: EinvoiceTryRow) => row.outcome.startsWith("refused");
  const logins = accounts.flatMap(({ logins, tries: all }) => logins.map((login) => {
    const own = all.filter((row) => row.gstin === login.gstin);
    return { ...login, tries: own.length, refused: own.filter(refused).length, lastTryAt: own[0]?.at ?? null };
  })).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const working = new Set(logins.filter((login) => login.status === "verified").map((login) => login.uid));
  // Tried, and has no login that works.
  const stuck = new Set([...tries.filter(refused), ...logins.filter((login) => login.status === "refused")].map((row) => row.uid).filter((uid) => !working.has(uid)));
  res.json({
    days,
    summary: { working: working.size, own: logins.filter((login) => login.status === "verified" && login.source === "einvoice").length, shared: logins.filter((login) => login.status === "verified" && login.source === "ewb").length, stuck: stuck.size, tries: tries.length, refused: tries.filter(refused).length },
    logins: logins.map((row) => einvoiceLoginView(admin, row, users)),
    rows: tries.slice(0, 1000).map((row) => einvoiceLoginView(admin, row, users)),
    builtAt: snap.builtAt,
  });
});

/* ---------- Products, catalogue links and customers' orders ---------- */

function shopView(admin: AdminIdentity, row: ShopRow, users: Map<string, UserRow>) {
  const user = users.get(row.uid);
  const pii = can(admin, "pii");
  return { ...row, ...ownerOf(admin, row.uid, users), name: pii ? user?.name ?? null : user?.name ? `${user.name.slice(0, 1)}•••` : null, links: pii ? row.links : row.links.map((link) => ({ ...link, firmGstin: maskGstin(link.firmGstin) })) };
}

function orderView(admin: AdminIdentity, row: OrderRow, users: Map<string, UserRow>) {
  const owner = ownerOf(admin, row.uid, users);
  if (can(admin, "pii")) return { ...row, ...owner };
  return { ...row, ...owner, firmGstin: maskGstin(row.firmGstin), customerName: "•••", customerFirm: "", customerMobile: "•••", customerGstin: maskGstin(row.customerGstin), customerPlace: "", note: "" };
}

const SHOP_SORT: Record<string, (row: ShopRow) => string | number | null> = {
  products: (row) => row.products + row.services, orders: (row) => row.orders, value: (row) => row.ordersPaise, lastOrderAt: (row) => row.lastOrderAt, lastProductAt: (row) => row.lastProductAt, firstLinkAt: (row) => row.firstLinkAt,
};

function filterShops(req: Request, rows: ShopRow[], users: Map<string, UserRow>) {
  const q = text(req, "q").toLowerCase();
  const has = text(req, "has");
  const kept = rows.filter((row) => {
    if (has === "products" ? !(row.products + row.services) : has === "link" ? !row.links.length : has === "nolink" ? row.links.length || !(row.products + row.services) : has === "orders" ? !row.orders : false) return false;
    const user = users.get(row.uid);
    return !q || [row.uid, user?.email, user?.name, user?.businessName, user?.gstin].some((value) => value?.toLowerCase().includes(q));
  });
  return sortBy(kept, SHOP_SORT[text(req, "sort")] ?? SHOP_SORT["products"]!, "desc");
}

router.get("/catalogues", allow("users"), async (req, res) => {
  const [data, snap] = await Promise.all([shopData(req.query["fresh"] === "1"), snapshot()]);
  const users = userIndex(snap.users);
  const result = page(req, filterShops(req, data.rows, users));
  res.json({ ...result, items: result.items.map((row) => shopView(req.admin!, row, users)), summary: shopSummary(data, snap.users), builtAt: data.builtAt });
});

function filterOrders(req: Request, rows: OrderRow[], users: Map<string, UserRow>) {
  const q = text(req, "q").toLowerCase();
  const status = text(req, "status");
  const range = rangeOf(req);
  return rows.filter((row) => {
    if (!inRange(row.createdAt, range) || (status && row.status !== status)) return false;
    const user = users.get(row.uid);
    return !q || [`#${row.number}`, row.customerName, row.customerFirm, row.customerMobile, row.customerGstin, user?.email, user?.businessName, ...row.lines.map((line) => line.name)].some((value) => value?.toLowerCase().includes(q));
  });
}

router.get("/orders", allow("users"), async (req, res) => {
  const [data, snap] = await Promise.all([shopData(req.query["fresh"] === "1"), snapshot()]);
  const users = userIndex(snap.users);
  const rows = filterOrders(req, data.orders, users);
  const result = page(req, rows);
  const kept = rows.filter((row) => row.status !== "rejected");
  res.json({
    ...result,
    items: result.items.map((row) => ({ ...orderView(req.admin!, row, users), lines: undefined })),
    summary: { orders: rows.length, sellers: new Set(rows.map((row) => row.uid)).size, valuePaise: kept.reduce((sum, row) => sum + row.totalPaise, 0), new: rows.filter((row) => row.status === "new").length, converted: rows.filter((row) => row.status === "converted").length, rejected: rows.length - kept.length },
    builtAt: data.builtAt,
  });
});

router.get("/orders/:uid/:id", allow("users"), async (req, res) => {
  const uid = param(req, "uid");
  const id = param(req, "id");
  const [workspace, account] = await Promise.all([/^[\w-]{1,100}$/.test(id) ? peekWorkspace(uid, { syncKeys: [`orders/${id}`] }) : null, directory().get(uid).catch(() => null)]);
  const order = workspace ? ordersOf(uid, workspace).find((row) => row.id === id) : undefined;
  if (!workspace || !order) return res.status(404).json({ error: "not_found", message: "No such order." });
  const pii = can(req.admin!, "pii");
  return res.json({ order: { ...orderView(req.admin!, order, new Map()), userEmail: pii ? account?.email ?? null : maskEmail(account?.email ?? null), businessName: workspace.profile?.businessName ?? null } });
});

/** One account's products, links and orders (its page's own tab, read when it is opened). */
router.get("/users/:uid/shop", allow("users"), async (req, res) => {
  const uid = param(req, "uid");
  const workspace = await peekWorkspace(uid, { syncNames: ["products", "orders"] });
  const none = new Map<string, UserRow>();
  if (!workspace) return res.json({ shop: null, products: [], orders: [] });
  return res.json({ shop: shopView(req.admin!, shopRowOf(uid, workspace), none), products: productsOf(workspace), orders: ordersOf(uid, workspace).map((row) => ({ ...orderView(req.admin!, row, none), lines: undefined })) });
});

/* ---------- Analysis: API credits used, money received and profit, day by day ---------- */

router.get("/analysis", allow("payments"), allow("bi.revenue"), async (req, res) => {
  const range = rangeOf(req);
  const [data, quota] = await Promise.all([snapshot(req.query["fresh"] === "1").then((snap) => analysis(range, snap)), providerQuota()]);
  res.json({ range, ...data, prices: API_PRICES, quota });
});

/* ---------- API usage ---------- */

router.get("/api-usage", allow("api"), async (req, res) => {
  const range = rangeOf(req);
  const { records, capped } = await apiCalls(range);
  const operation = text(req, "operation");
  const outcome = text(req, "outcome");
  const provider = text(req, "provider");
  const uid = text(req, "uid");
  const filtered = records.filter((record) => (!operation || record["operation"] === operation) && (!provider || record["provider"] === provider) && (!uid || record["workspaceId"] === uid) && (!outcome || (outcome === "failed" ? record["outcome"] !== "ok" : record["outcome"] === outcome)));
  const hourly = new Map<string, number>();
  // Hour buckets in India time ("2026-10-11T14").
  const istHour = (at: string) => new Date(Date.parse(at) + 5.5 * 3_600_000).toISOString().slice(0, 13);
  for (const record of filtered) hourly.set(istHour(record.at), (hourly.get(istHour(record.at)) ?? 0) + 1);
  res.json({
    range,
    capped,
    summary: summarizeApi(filtered),
    peakHour: [...hourly.entries()].sort((a, b) => b[1] - a[1])[0] ?? null,
    quota: await providerQuota(),
    calls: page(req, filtered),
  });
});

/* ---------- Payments and credits ---------- */

router.get("/payments", allow("payments"), async (req, res) => {
  const [snap, journeys] = await Promise.all([snapshot(req.query["fresh"] === "1"), paymentJourneys(rangeOf(req))]);
  const users = userIndex(snap.users);
  const status = text(req, "status");
  const provider = text(req, "provider");
  const kind = text(req, "kind");
  const q = text(req, "q").toLowerCase();
  const range = text(req, "from") || text(req, "to") ? rangeOf(req) : null;
  const rows = snap.purchases.filter((purchase) => {
    if (status && purchase.status !== status) return false;
    // "real": every gateway but the test one.
    if (provider === "real" ? purchase.provider === "sandbox" : provider && purchase.provider !== provider) return false;
    if (kind && (kind === "plan") !== Boolean(purchase.plan)) return false;
    if (range && !inRange(purchase.paidAt ?? purchase.createdAt, range)) return false;
    if (q && ![purchase.id, purchase.paymentId, users.get(purchase.uid)?.email, users.get(purchase.uid)?.name].some((value) => value?.toLowerCase().includes(q))) return false;
    return true;
  });
  const real = rows.filter((purchase) => purchase.provider !== "sandbox");
  const result = page(req, sortBy(rows, (purchase) => purchase.paidAt ?? purchase.createdAt, "desc"));
  res.json({
    ...result,
    items: result.items.map((purchase) => ({ ...purchaseView(purchase, users), outcome: paymentOutcome(purchase, journeys.byPurchase.get(purchase.id)) })),
    totals: {
      paidCount: real.filter((purchase) => purchase.status === "paid").length,
      grossPaise: real.filter((purchase) => purchase.status === "paid").reduce((total, purchase) => total + purchase.amountPaise, 0),
      planCount: real.filter((purchase) => purchase.status === "paid" && purchase.plan).length,
      planPaise: real.filter((purchase) => purchase.status === "paid" && purchase.plan).reduce((total, purchase) => total + purchase.amountPaise, 0),
      pending: real.filter((purchase) => purchase.status === "created").length,
      expiredOrCancelled: real.filter((purchase) => purchase.status === "expired" || purchase.status === "cancelled").length,
    },
    builtAt: snap.builtAt,
  });
});

router.get("/payments/:uid/:id", allow("payments"), async (req, res) => {
  const workspace = await peekWorkspace(param(req, "uid"));
  const purchase = workspace?.purchases[param(req, "id")];
  if (!workspace || !purchase) return res.status(404).json({ error: "not_found", message: "No such payment." });
  const events = (await queryLogs("payment_events", { from: purchase.createdAt, limit: 5000 })).filter((event) => event["linkId"] === purchase.id);
  // What the app reported around this payment: from the checkout before it to the return after it.
  const appSteps = (await queryLogs("payment_steps", { from: new Date(Date.parse(purchase.createdAt) - 30 * 60_000).toISOString(), limit: 5000 }))
    .filter((step) => step["workspaceId"] === param(req, "uid") && (step["purchaseId"] === purchase.id || (!step["purchaseId"] && step.at <= purchase.createdAt)))
    .slice(0, 50);
  return res.json({
    purchase: { ...purchase, shortUrl: undefined },
    outcome: paymentOutcome(purchase, appSteps.filter((step) => step["purchaseId"] === purchase.id).map((step) => ({ step: String(step["step"]) }) as PaymentStepRow)),
    appSteps,
    credits: workspace.wallet.ledger.filter((entry) => entry.kind === "topup" && (entry.targetId === purchase.id || (purchase.paymentId && entry.note?.includes(purchase.paymentId)))),
    events,
  });
});

/* ---------- Billing invoices (for plans, and older credit purchases) ---------- */

/** A user's billing invoices, newest first. Paid purchases without one get it now (without emailing). */
router.get("/users/:uid/invoices", allow("payments"), async (req, res) => {
  const uid = param(req, "uid");
  const workspace = await peekWorkspace(uid);
  if (!workspace) return res.status(404).json({ error: "not_found", message: "No such user." });
  const paid = Object.values(workspace.purchases).filter((purchase) => purchase.status === "paid");
  // Existing invoices are read together; missing ones are issued one at a time, oldest
  // payment first, so they do not collide on the shared counter and keep date order.
  const found = await Promise.all(paid.map((purchase) => readDoc<BillingInvoice>("billing_invoices", purchase.id)));
  const invoices: BillingInvoice[] = found.filter((invoice): invoice is BillingInvoice => Boolean(invoice));
  const missing = paid.filter((_, index) => !found[index]).sort((a, b) => (a.paidAt ?? a.createdAt).localeCompare(b.paidAt ?? b.createdAt));
  for (const purchase of missing) {
    const issued = await issueBillingInvoice(uid, purchase.id, { email: false });
    if (issued) invoices.push(issued);
  }
  invoices.sort((a, b) => b.paidAt.localeCompare(a.paidAt));
  return res.json({ invoices });
});

/** One invoice and its printable page (the panel opens it to view, print or save as PDF). */
router.get("/users/:uid/invoices/:id", allow("payments"), async (req, res) => {
  const uid = param(req, "uid");
  const workspace = await peekWorkspace(uid);
  const purchase = workspace?.purchases[param(req, "id")];
  if (!purchase || purchase.status !== "paid") return res.status(404).json({ error: "not_found", message: "No invoice for this payment." });
  const invoice = (await readDoc<BillingInvoice>("billing_invoices", purchase.id)) ?? (await issueBillingInvoice(uid, purchase.id, { email: false }));
  if (!invoice) return res.status(404).json({ error: "not_found", message: "No invoice for this payment." });
  await adminAudit(req, { action: "admin.invoice.view", target: uid, outcome: invoice.number });
  return res.json({ invoice, html: billingInvoiceHtml(invoice) });
});

/* ---------- Counters for the admin panel (one-time rebuild) ---------- */

router.get("/metrics/status", allow("admins"), async (_req, res) => {
  res.json({ ready: await metricsReady() });
});

/**
 * Builds the daily counters and the user index from the stored data, one page of accounts
 * per call: the panel calls it again with `next` until it is null. The first call sends
 * `reset: true`. When the last page is done, the panel switches to the counters.
 */
router.post("/metrics/rebuild", allow("admins"), recentSignIn(), async (req, res) => {
  const parsed = z.object({ after: z.string().max(200).optional(), reset: z.boolean().optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Could not read the request." });
  if (parsed.data.reset) await setMetricsReady(false, req.admin!.email);
  const result = await rebuildPage({ after: parsed.data.after, reset: parsed.data.reset });
  if (!result.next) {
    await setMetricsReady(true, req.admin!.email);
    invalidateSnapshot();
    await adminAudit(req, { action: "admin.metrics.rebuild", target: "all", outcome: "done" });
  }
  return res.json(result);
});

/* ---------- Support chat ---------- */

const threadSummary = (thread: SupportThread) => {
  const last = thread.messages[thread.messages.length - 1];
  const lastUser = [...thread.messages].reverse().find((item) => item.from === "user");
  return { uid: thread.uid, email: thread.email, name: thread.name, businessName: thread.businessName, gstin: thread.gstin, topic: thread.topic, topicLabel: TOPIC_LABELS[thread.topic], status: thread.status, updatedAt: thread.updatedAt, lastUserAt: thread.lastUserAt, lastMessage: lastUser?.text ?? last?.text ?? "", messages: thread.messages.length };
};

router.get("/support", allow("support"), async (req, res) => {
  const status = text(req, "status");
  const all = (await listThreads()).sort((a, b) => b.lastUserAt.localeCompare(a.lastUserAt));
  const threads = all.filter((thread) => !status || thread.status === status).map(threadSummary);
  return res.json({ threads, counts: { open: all.filter((t) => t.status === "open").length, replied: all.filter((t) => t.status === "replied").length, closed: all.filter((t) => t.status === "closed").length, total: all.length } });
});

/** Who a new conversation is with (for a user who never wrote to support). */
async function supportWho(uid: string): Promise<Who | null> {
  const [user, workspace] = await Promise.all([directory().get(uid).catch(() => null), peekWorkspace(uid, { syncKeys: ["business/profile"] }).catch(() => null)]);
  if (!user && !workspace) return null;
  const business = workspace?.sync["business"]?.["profile"]?.data as { name?: string; gstin?: string } | undefined;
  return { uid, email: user?.email ?? null, name: user?.name ?? null, businessName: business?.name ?? null, gstin: business?.gstin ?? null };
}

const threadView = (thread: SupportThread) => ({ ...threadSummary(thread), messages: thread.messages, sentToday: adminMessagesToday(thread), dailyLimit: ADMIN_MESSAGES_PER_DAY });

router.get("/support/:uid", allow("support"), async (req, res) => {
  const uid = param(req, "uid");
  const thread = await readThread(uid);
  if (thread) return res.json({ thread: threadView(thread) });
  // No chat yet: an empty one, so the team can write first.
  const who = await supportWho(uid);
  if (!who) return res.status(404).json({ error: "not_found", message: "No such user." });
  const now = new Date().toISOString();
  return res.json({ thread: threadView({ ...who, topic: "other", status: "replied", messages: [], createdAt: now, updatedAt: now, lastUserAt: now, unreadForUser: 0 }) });
});

router.post("/support/:uid/reply", allow("support"), sensitive, async (req, res) => {
  const parsed = z.object({ text: z.string().trim().min(1).max(4000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Write a reply." });
  const uid = param(req, "uid");
  // A first message to a user who never wrote opens the thread.
  const existing = await readThread(uid);
  const who = existing ? undefined : await supportWho(uid);
  if (!existing && !who) return res.status(404).json({ error: "not_found", message: "No such user." });
  const sent = await addAdminReply(uid, parsed.data.text, req.admin!.email, who ?? undefined);
  if (!sent) return res.status(404).json({ error: "not_found", message: "No such user." });
  if (!sent.ok) return res.status(429).json({ error: "daily_limit", message: `${ADMIN_MESSAGES_PER_DAY} messages already sent to this user today. You can write again tomorrow.` });
  // The user gets a notification; a tap opens the chat.
  await withWorkspace(uid, (workspace) => { noticeSupportReply(workspace, parsed.data.text); });
  await pushNotices(uid);
  await adminAudit(req, { action: existing ? "admin.support.reply" : "admin.support.message", target: uid, outcome: "sent" });
  return res.json({ thread: threadView(sent.thread) });
});

router.post("/support/:uid/status", allow("support"), async (req, res) => {
  const parsed = z.object({ status: z.enum(["open", "replied", "closed"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Choose a status." });
  const thread = await setThreadStatus(param(req, "uid"), parsed.data.status);
  if (!thread) return res.status(404).json({ error: "not_found", message: "No support messages from this user." });
  await adminAudit(req, { action: "admin.support.status", target: thread.uid, outcome: parsed.data.status });
  return res.json({ thread: threadView(thread) });
});

/** Asks Razorpay for the link's real status and settles it if paid (credits once, like the webhook). */
/** UPI payments users said they made (UTR), newest first: approve after seeing the money in the bank. */
router.get("/upi-claims", allow("payments"), async (req, res) => {
  const admin = req.admin!;
  const claims = await listClaims();
  const names = new Map<string, string | null>();
  for (const uid of new Set(claims.slice(0, 200).map((claim) => claim.uid))) names.set(uid, (await peekWorkspace(uid, {}).catch(() => null))?.profile?.businessName ?? null);
  return res.json({ claims: claims.slice(0, 200).map((claim) => ({ ...claim, businessName: names.get(claim.uid) ?? null, uid: claim.uid, decidedBy: can(admin, "pii") ? claim.decidedBy ?? null : claim.decidedBy ? maskEmail(claim.decidedBy) : null })) });
});

/** Approve: the money is in the bank with this UTR and amount. Credits the wallet, issues and e-mails the invoice. */
router.post("/upi-claims/:utr/approve", allow("credits.adjust"), recentSignIn(), sensitive, async (req, res) => {
  const claim = await decideClaim(param(req, "utr"), "approved", req.admin!.email ?? req.admin!.uid);
  if (!claim) return res.status(409).json({ error: "not_pending", message: "This UPI payment is not waiting for approval." });
  const credited = await withWorkspace(claim.uid, (workspace) => settlePurchase(workspace, claim.purchaseId, `UPI ${claim.utr}`));
  if (credited) {
    await issueBillingInvoice(claim.uid, claim.purchaseId);
    await pushNotices(claim.uid);
  }
  await adminAudit(req, { action: "admin.upi.approve", target: claim.uid, outcome: credited ? "credited" : "already_paid" });
  return res.json({ ok: true, credited });
});

/** Reject: no such money arrived. The user is told why. */
router.post("/upi-claims/:utr/reject", allow("credits.adjust"), recentSignIn(), sensitive, async (req, res) => {
  const reason = z.object({ reason: z.string().trim().min(5).max(200) }).safeParse(req.body);
  if (!reason.success) return res.status(400).json({ error: "bad_request", message: "Give a reason (at least 5 characters); the user sees it." });
  const claim = await decideClaim(param(req, "utr"), "rejected", req.admin!.email ?? req.admin!.uid, reason.data.reason);
  if (!claim) return res.status(409).json({ error: "not_pending", message: "This UPI payment is not waiting for approval." });
  await withWorkspace(claim.uid, (workspace) => {
    const purchase = workspace.purchases[claim.purchaseId];
    if (purchase && purchase.status === "created") purchase.status = "cancelled";
    addNotice(workspace, { kind: "payment", route: "wallet", title: "UPI payment not confirmed", body: `We could not confirm your UPI payment (UTR ${claim.utr}): ${reason.data.reason}. Reply in Support if you have paid.` });
  });
  await pushNotices(claim.uid);
  await adminAudit(req, { action: "admin.upi.reject", target: claim.uid, outcome: "rejected" });
  return res.json({ ok: true });
});

router.post("/payments/:uid/:id/recheck", allow("payments.recheck"), sensitive, async (req, res) => {
  const workspace = await peekWorkspace(param(req, "uid"));
  const purchase = workspace?.purchases[param(req, "id")];
  if (!workspace || !purchase) return res.status(404).json({ error: "not_found", message: "No such payment." });
  if (purchase.provider !== "razorpay") return res.status(409).json({ error: "not_razorpay", message: "Only Razorpay payments can be re-checked." });
  if (!razorpayConfigured) return res.status(503).json({ error: "payments_off", message: "Razorpay is not configured on the server." });
  let link;
  try {
    link = await fetchPaymentLink(purchase.id);
  } catch (error) {
    await adminAudit(req, { action: "admin.payment.recheck", target: purchase.id, outcome: "gateway_error" });
    return res.status(502).json({ error: "gateway_error", message: `Razorpay did not answer: ${(error as Error).message}` });
  }
  const outcome = await withWorkspace(param(req, "uid"), (current) => {
    const record = current.purchases[purchase.id]!;
    const before = record.status;
    if (link.status === "paid" && link.amountPaid >= record.amountPaise) return { before, credited: settlePurchase(current, purchase.id, link.paymentId), status: current.purchases[purchase.id]!.status };
    if (record.status === "created" && link.status !== "created") record.status = link.status;
    return { before, credited: false, status: record.status };
  });
  if (outcome.credited) {
    await issueBillingInvoice(param(req, "uid"), purchase.id);
    await pushNotices(param(req, "uid"));
  }
  await adminAudit(req, { action: "admin.payment.recheck", target: purchase.id, outcome: outcome.credited ? "credited" : "no_change", before: { status: outcome.before }, after: { status: outcome.status, gateway: link.status, amountPaid: link.amountPaid } });
  invalidateSnapshot();
  return res.json({ gateway: link, ...outcome });
});

router.get("/ledger", allow("credits"), async (req, res) => {
  const snap = await snapshot(req.query["fresh"] === "1");
  const users = userIndex(snap.users);
  const kind = text(req, "kind");
  const uid = text(req, "uid");
  const range = text(req, "from") || text(req, "to") ? rangeOf(req) : null;
  const rows = snap.ledger.filter((entry) => (!kind || entry.kind === kind) && (!uid || entry.uid === uid) && (!range || inRange(entry.at, range)));
  const result = page(req, sortBy(rows, (entry) => entry.at, "desc"));
  res.json({ ...result, items: result.items.map((entry) => ({ ...entry, userEmail: can(req.admin!, "pii") ? users.get(entry.uid)?.email ?? null : maskEmail(users.get(entry.uid)?.email ?? null) })), costs: creditCosts, pricing: { creditPricePaise, packs: creditPacks }, ledgerTrimmed: snap.ledgerTrimmed });
});

/** Who is on which plan, from when to when, and what renews (the Subscriptions page). */
router.get("/subscriptions", allow("payments"), async (req, res) => {
  const snap = await snapshot(req.query["fresh"] === "1");
  const rows = subscriptionRows(snap);
  const result = page(req, filterSubscriptions(rows, { q: text(req, "q"), plan: text(req, "plan"), view: text(req, "view") }));
  res.json({ ...result, items: result.items.map((row) => subscriptionView(req.admin!, row)), sold: playBillingEnabled, summary: subscriptionSummary(rows, snap.users), builtAt: snap.builtAt });
});

/** The plans as the server knows them: prices and limits (lib/plans.ts). */
router.get("/plans", allow("overview"), (_req, res) => {
  res.json({ sold: playBillingEnabled, trial: TRIAL, plans: PLANS });
});

/* ---------- Reconciliation, audit, health ---------- */

router.get("/reconciliation", allow("reconcile"), async (req, res) => {
  const result = await reconcile();
  await adminAudit(req, { action: "admin.reconcile", outcome: `${result.findings.length} findings` });
  const users = userIndex((await snapshot()).users);
  res.json({ ...result, findings: result.findings.map((finding) => ({ ...finding, userEmail: can(req.admin!, "pii") ? users.get(finding.uid)?.email ?? null : maskEmail(users.get(finding.uid)?.email ?? null) })) });
});

router.get("/audit", allow("audit"), async (req, res) => {
  const range = rangeOf(req);
  const action = text(req, "action");
  const records = (await queryLogs("admin_audit", { ...range, limit: 5000 })).filter((record) => !action || String(record["action"]).startsWith(action));
  res.json({ range, ...page(req, records) });
});

router.get("/health", allow("health"), async (_req, res) => {
  const [lastCall] = await queryLogs("api_calls", { limit: 1 });
  const lastGenerate = (await queryLogs("api_calls", { from: new Date(Date.now() - 30 * 86_400_000).toISOString(), limit: 5000 })).find((call) => call["operation"] === "ewb_generate" && call["outcome"] === "ok") ?? null;
  const [lastWebhook] = await queryLogs("payment_events", { limit: 1 });
  const snap = await snapshot();
  res.json({
    environment: process.env["K_SERVICE"] ? "Cloud Functions" : "local",
    authMode,
    store: process.env["STORE"] === "firestore" ? "firestore" : "file",
    database: "ok",
    ewbProvider: ewbProvider ? { id: ewbProvider.id, label: ewbProvider.label, sandbox: ewbProvider.sandbox } : null,
    ewbProviderSetting,
    gstinapi: { configured: gstinApiConfigured, testMode: gstinApiTestMode },
    razorpay: { configured: razorpayConfigured, webhookSecret: Boolean(process.env["RAZORPAY_WEBHOOK_SECRET"]) },
    distanceLookup: distanceConfigured,
    playBilling: playBillingEnabled,
    creditCosts,
    pricing: { creditPricePaise, packs: creditPacks },
    lastApiCall: lastCall ?? null,
    lastSuccessfulGenerate: lastGenerate,
    lastWebhook: lastWebhook ?? null,
    quota: await providerQuota(),
    snapshotBuiltAt: snap.builtAt,
  });
});

/* ---------- App updates ---------- */

router.get("/app-version", allow("health"), async (_req, res) => {
  res.json({ setting: await appVersionSetting(), storeUrl: PLAY_STORE_URL });
});

/** After a release is live on the Play Store: older apps must update (min) or are offered it (latest). */
router.post("/app-version", allow("admins"), recentSignIn(), sensitive, async (req, res) => {
  const parsed = z.object({ minVersionCode: z.number().int().min(0).max(100_000), latestVersionCode: z.number().int().min(0).max(100_000), message: z.string().trim().max(300).default("") }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Enter whole version codes (the Play Console's version code), and a short message." });
  const { minVersionCode, latestVersionCode, message } = parsed.data;
  if (latestVersionCode && minVersionCode > latestVersionCode) return res.status(400).json({ error: "bad_request", message: "The minimum version cannot be newer than the latest version." });
  const before = await appVersionSetting();
  const setting = await setAppVersionSetting({ minVersionCode, latestVersionCode, message, updatedBy: req.admin!.email });
  await adminAudit(req, { action: "admin.app_version.set", outcome: "ok", before, after: setting });
  return res.json({ setting });
});

/* ---------- Admins ---------- */

router.get("/admins", allow("admins"), async (_req, res) => {
  const users = await directory().list();
  res.json({
    roles: ADMIN_ROLES.map((role) => ({ role, label: ROLE_LABELS[role], permissions: Object.entries(PERMISSIONS).filter(([, roles]) => (roles as readonly string[]).includes(role)).map(([permission]) => permission) })),
    bootstrap: [...bootstrapEmails],
    admins: users.filter((user) => user.adminRole).map((user) => ({ uid: user.uid, email: user.email, role: user.adminRole, disabled: user.disabled })),
  });
});

router.post("/admins", allow("admins"), recentSignIn(), sensitive, async (req, res) => {
  const parsed = z.object({ email: z.string().trim().toLowerCase().email(), role: z.enum(ADMIN_ROLES).nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Enter an email and a role (or none to remove)." });
  const { email, role } = parsed.data;
  if (bootstrapEmails.has(email)) return res.status(409).json({ error: "protected", message: "This email is a super admin through server settings (SUPER_ADMIN_EMAILS)." });
  if (email === req.admin!.email) return res.status(409).json({ error: "self", message: "You cannot change your own role." });
  const user = await directory().getByEmail(email);
  if (!user) return res.status(404).json({ error: "not_found", message: "No account with this email. They must sign up first." });
  if (role && !user.emailVerified) return res.status(409).json({ error: "unverified", message: "That account has not verified its email." });
  await directory().setAdminRole(user.uid, role);
  forgetRole(user.uid);
  await adminAudit(req, { action: "admin.role.set", target: user.uid, outcome: "ok", before: { role: user.adminRole }, after: { role } });
  return res.json({ uid: user.uid, email, role });
});

/* ---------- Exports ---------- */

router.get("/export/:report", allow("export"), async (req, res) => {
  const report = param(req, "report").replace(/\.csv$/, "");
  const snap = await snapshot(true);
  const users = userIndex(snap.users);
  const range = rangeOf(req);
  const email = (uid: string) => users.get(uid)?.email ?? "";
  let rows: Record<string, unknown>[];
  if (report === "users") {
    rows = filterUsers(req, snap.users).map((user) => ({ uid: user.uid, name: user.name, email: user.email, verified: user.emailVerified, status: user.suspended || user.disabled ? "suspended" : "active", registered: user.createdAt, lastSignIn: user.lastSignInAt, business: user.businessName, businessType: user.businessType, businessCategory: user.businessCategory, gstin: user.gstin, invoices: user.invoiceCount, purchaseBills: user.purchaseCount, draftInvoices: user.draftCount, invoicesLast30Days: user.invoicesLast30, lastInvoiceAt: user.lastInvoiceAt, ewbs: user.ewbTotal, plan: user.planId === "none" ? "" : planById(user.planId)?.name ?? user.planId, planState: user.planState, planPeriod: user.planPeriod ? PERIOD_NAMES[user.planPeriod] : "", planStart: user.planStartedAt ?? "", planEnd: user.planEndsAt ?? "", autopay: user.planRenews ? "on" : "off", balance: user.balance, purchasedCredits: user.purchasedCredits, consumedCredits: user.consumedCredits, paidPayments: user.paidPayments, paidRupees: (user.paidPaise / 100).toFixed(2), uses: user.clientMix, signedUpOn: user.signupLegacy ? "mobile (before website launch)" : user.signupClient, mobileLastAt: user.androidLastAt ?? "", websiteLastAt: user.webLastAt ?? "" }));
  } else if (report === "subscriptions") {
    rows = filterSubscriptions(subscriptionRows(snap), { q: text(req, "q"), plan: text(req, "plan"), view: text(req, "view") }).map((row) => ({
      uid: row.uid, name: row.name, email: row.email, business: row.businessName, gstin: row.gstin, plan: row.planName, state: row.state, period: row.period ? PERIOD_NAMES[row.period] : "",
      startDate: istDay(row.startedAt), endDate: istDay(row.endsAt), daysLeft: row.daysLeft, autopay: row.renews ? "on" : "off", renewalRupees: row.renewalPaise === null ? "" : (row.renewalPaise / 100).toFixed(2), paymentProblem: row.paymentProblem,
      paidThrough: row.source ?? "", test: row.test, lastPaidOn: row.lastPaidAt ?? "", lastPaidRupees: row.lastPaidPaise === null ? "" : (row.lastPaidPaise / 100).toFixed(2), planPayments: row.planPayments, planPaidRupees: (row.planPaidPaise / 100).toFixed(2), ewbUsed: row.used.ewb, einvoiceUsed: row.used.einvoice,
    }));
  } else if (report === "ewbs") {
    rows = snap.ewbs.filter((ewb) => inRange(ewb.generatedAt, range)).map((ewb) => ({ ewbNumber: ewb.ewbNumber, generatedAt: ewb.generatedAt, status: ewb.status, provider: ewb.provider, invoiceNumber: ewb.invoiceNumber, invoiceDate: ewb.invoiceDate, totalRupees: (ewb.totalPaise / 100).toFixed(2), creditsCharged: ewb.creditsCharged, userEmail: email(ewb.uid), sellerGstin: ewb.sellerGstin, buyerName: ewb.buyerName }));
  } else if (report === "einvoices") {
    rows = filterEinvoices(req, einvoiceRows(snap), users).map((row) => ({
      irn: row.irn ?? "", ackNo: row.ackNo ?? "", ackDate: row.ackDate ?? "", at: row.at, state: row.state, test: row.testMode, invoiceNumber: row.invoiceNumber, invoiceDate: row.invoiceDate, type: row.docType,
      sellerGstin: row.sellerGstin, buyer: row.buyerName, buyerGstin: row.buyerGstin, totalRupees: (row.totalPaise / 100).toFixed(2), ewbNumber: row.ewbNumber ?? "", cancelledAt: row.cancelledAt ?? "", error: row.errorMessage ?? "", userEmail: email(row.uid),
    }));
  } else if (report === "catalogues") {
    rows = filterShops(req, (await shopData(true)).rows, users).map((row) => ({
      uid: row.uid, email: email(row.uid), business: users.get(row.uid)?.businessName ?? "", products: row.products, services: row.services, variants: row.variants, withPhoto: row.withPhoto, inCatalogue: row.inCatalogue,
      catalogueLinks: row.links.length, linkOpen: row.linkOpen, firstLinkAt: row.firstLinkAt ?? "", orders: row.orders, ordersNew: row.ordersNew, ordersConverted: row.ordersConverted, ordersRejected: row.ordersRejected, ordersRupees: (row.ordersPaise / 100).toFixed(2), lastOrderAt: row.lastOrderAt ?? "",
    }));
  } else if (report === "orders") {
    rows = filterOrders(req, (await shopData(true)).orders, users).map((row) => ({
      number: row.number, at: row.createdAt, status: row.status, seller: users.get(row.uid)?.businessName ?? "", sellerEmail: email(row.uid), customer: row.customerFirm || row.customerName, contact: row.customerName, mobile: row.customerMobile, gstin: row.customerGstin,
      place: row.customerPlace, items: row.lines.map((line) => `${line.name}${line.variant ? ` (${line.variant})` : ""} x ${line.quantity} ${line.unit}`).join("; "), totalRupees: (row.totalPaise / 100).toFixed(2), madeInto: row.documentType,
    }));
  } else if (report === "analysis") {
    if (!can(req.admin!, "payments") || !can(req.admin!, "bi.revenue")) return res.status(403).json({ error: "forbidden", message: "Your admin role cannot do this." });
    const rupees = (paise: number | null) => (paise === null ? "" : (paise / 100).toFixed(2));
    rows = (await analysis(range, snap)).days.map((day) => ({
      day: day.day, creditsUsed: day.credits ?? "", apiCostRupees: rupees(day.costPaise), planPayments: day.subscriptions, subscriptionRupees: rupees(day.subscriptionPaise), oldCreditSalesRupees: rupees(day.creditSalesPaise), profitRupees: rupees(day.profitPaise), creditsLeft: day.balance ?? "",
    }));
  } else if (report === "payments") {
    rows = snap.purchases.filter((purchase) => inRange(purchase.paidAt ?? purchase.createdAt, range)).map((purchase) => ({ id: purchase.id, provider: purchase.provider, status: purchase.status, for: boughtText(purchase), planStart: purchase.plan?.from ?? "", planEnd: purchase.plan?.to ?? "", credits: purchase.credits, amountRupees: (purchase.amountPaise / 100).toFixed(2), amountIsListPrice: purchase.amountSource === "list", invoiceNumber: purchase.invoiceNumber ?? "", createdAt: purchase.createdAt, paidAt: purchase.paidAt ?? "", paymentId: purchase.paymentId ?? "", userEmail: email(purchase.uid) }));
  } else if (report === "ledger") {
    rows = snap.ledger.filter((entry) => inRange(entry.at, range)).map((entry) => ({ id: entry.id, at: entry.at, kind: entry.kind, status: entry.status, credits: entry.credits, ewbNumber: entry.ewbNumber ?? "", target: entry.targetId ?? "", note: entry.note ?? "", actor: entry.actor ?? "", userEmail: email(entry.uid) }));
  } else if (report === "api-calls") {
    rows = (await apiCalls(range)).records.map((call) => ({ at: call.at, provider: call["provider"], operation: call["operation"], outcome: call["outcome"], httpStatus: call["httpStatus"], errorCode: call["errorCode"] ?? "", durationMs: call["durationMs"], attempt: call["attempt"], testMode: call["testMode"] ?? false, userEmail: email(String(call["workspaceId"] ?? "")), invoiceId: call["invoiceId"] ?? "", ewbNumber: call["ewbNumber"] ?? "" }));
  } else if (report === "audit") {
    if (!can(req.admin!, "audit")) return res.status(403).json({ error: "forbidden", message: "Your admin role cannot do this." });
    rows = (await queryLogs("admin_audit", { ...range, limit: 50_000 })).map((event) => ({ at: event.at, admin: event["adminEmail"], role: event["role"], action: event["action"], target: event["target"], outcome: event["outcome"], reason: event["reason"] ?? "", correlationId: event["correlationId"] }));
  } else {
    return res.status(404).json({ error: "not_found", message: "Unknown report." });
  }
  await adminAudit(req, { action: "admin.export", target: report, outcome: `${rows.length} rows`, after: { from: range.from, to: range.to } });
  return csv(res, report, rows);
});

router.use("/email", adminEmailRouter);

router.use((_req, res) => res.status(404).json({ error: "not_found", message: "Unknown admin route." }));

export default router;
