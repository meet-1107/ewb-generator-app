import { strict as assert } from "node:assert";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Directory, DirectoryUser } from "../src/lib/admin-directory";

/**
 * The admin API against real app traffic: Firebase-mode tokens signed here,
 * an in-memory account directory, mock gstinapi.in and Razorpay, JSON-file store.
 */

const PROJECT = "demo-ewb";
const KID = "admin-test";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const CERT_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input) === CERT_URL) return new Response(JSON.stringify({ [KID]: keys.publicKey.export({ type: "spki", format: "pem" }) }), { headers: { "cache-control": "max-age=3600" } });
  return realFetch(input, init);
}) as typeof fetch;

const now = () => Math.floor(Date.now() / 1000);
function token(uid: string, email: string, extra: Record<string, unknown> = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: KID })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email, email_verified: true, iat: now(), exp: now() + 3600, auth_time: now(), ...extra })).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(keys.privateKey).toString("base64url")}`;
}

// Accounts as Firebase Authentication would list them.
const accounts = new Map<string, DirectoryUser>();
const account = (uid: string, email: string, adminRole: string | null = null): DirectoryUser => ({ uid, email, name: uid.toUpperCase(), emailVerified: true, disabled: false, createdAt: new Date().toISOString(), lastSignInAt: new Date().toISOString(), providers: ["password"], adminRole });
for (const user of [account("boss", "boss@example.com"), account("fin", "fin@example.com", "finance"), account("sup", "sup@example.com", "support"), account("tec", "tec@example.com", "tech"), account("custaaa1", "a@shop.in"), account("custbbb1", "b@shop.in"), account("idle", "idle@shop.in")]) accounts.set(user.uid, user);
const testDirectory: Directory = {
  async list() { return [...accounts.values()]; },
  async get(uid) { return accounts.get(uid) ?? null; },
  async getByEmail(email) { return [...accounts.values()].find((user) => user.email === email) ?? null; },
  async setDisabled(uid, disabled) { accounts.get(uid)!.disabled = disabled; },
  async setAdminRole(uid, role) { accounts.get(uid)!.adminRole = role; },
};

const T = {
  boss: () => token("boss", "boss@example.com"),
  fin: () => token("fin", "fin@example.com"),
  sup: () => token("sup", "sup@example.com"),
  tec: () => token("tec", "tec@example.com"),
  a: () => token("custaaa1", "a@shop.in"),
  b: () => token("custbbb1", "b@shop.in"),
};

const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const body = (req: IncomingMessage): Promise<Record<string, any>> => new Promise((resolve) => { let data = ""; req.on("data", (c) => (data += c)); req.on("end", () => resolve(data ? JSON.parse(data) : {})); });
const links = new Map<string, { amount: number; status: string; amount_paid: number }>();
let seq = 0;
let rejectNext = false;
/** How the mock portal answers a login check: accepts it, refuses it (code 108), or is down. */
let loginAnswer: "valid" | "refused" | "down" = "valid";
const servers: Server[] = [];
async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let base = "";
const SECRET_VALUES = ["gak_admin_secret_key", "rzp_secret_value_123", "whsec_admin_0123456789", "ewb-cred-secret-0123456789"];
before(async () => {
  const gstinBase = await serve(async (req, res) => {
    const data = await body(req);
    if (req.url === "/v1/ewaybill/credentials/test") {
      if (loginAnswer === "refused") return json(res, 200, { valid: false, message: "Invalid login credentials", error_code: "108" });
      if (loginAnswer === "down") return json(res, 503, { success: false, error: "Service temporarily unavailable" });
      return json(res, 200, { success: true, valid: true });
    }
    if (req.url === "/v1/ewaybill") {
      if (rejectNext) { rejectNext = false; return json(res, 400, { success: false, error: "Invalid HSN", error_code: "235" }); }
      return json(res, 200, { success: true, credits_remaining: 4321, data: { ewaybill_no: String(171000000000 + ++seq), valid_upto: "14/10/2026 11:59:00 PM", docNo: data.payload.docNo } });
    }
    return json(res, 404, { success: false });
  });
  const razorpayBase = await serve(async (req, res) => {
    const data = await body(req);
    if (req.method === "POST" && req.url === "/v1/payment_links") {
      const id = `plink_adm_${++seq}`;
      links.set(id, { amount: data.amount, status: "created", amount_paid: 0 });
      return json(res, 200, { id, short_url: `https://rzp.io/${id}`, status: "created", amount: data.amount });
    }
    const id = /^\/v1\/payment_links\/(.+)$/.exec(req.url ?? "")?.[1];
    const link = id ? links.get(id) : undefined;
    if (link) return json(res, 200, { id, ...link, payments: link.status === "paid" ? [{ payment_id: "pay_admin_1", status: "captured" }] : null });
    return json(res, 404, {});
  });
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-admin-")),
    FIREBASE_PROJECT_ID: PROJECT,
    SUPER_ADMIN_EMAILS: "boss@example.com",
    EWB_PROVIDER: "gstinapi",
    GSTINAPI_KEY: SECRET_VALUES[0],
    GSTINAPI_BASE_URL: gstinBase,
    EWB_CREDENTIALS_SECRET: SECRET_VALUES[3],
    WALLET_START_CREDITS: "30",
    RAZORPAY_KEY_ID: "rzp_test_id",
    RAZORPAY_KEY_SECRET: SECRET_VALUES[1],
    RAZORPAY_WEBHOOK_SECRET: SECRET_VALUES[2],
    RAZORPAY_BASE_URL: razorpayBase,
  });
  const { setDirectory } = await import("../src/lib/admin-directory");
  setDirectory(testDirectory);
  const { default: app } = await import("../src/app");
  const api = app.listen(0, "127.0.0.1");
  servers.push(api);
  await new Promise((resolve) => api.once("listening", resolve));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api`;
});
after(() => { for (const server of servers) server.close(); });

async function call(method: string, route: string, auth: string | null, payload?: unknown) {
  const response = await realFetch(`${base}${route}`, { method, headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const text = await response.text();
  let parsed: Record<string, any> = {};
  try { parsed = JSON.parse(text); } catch { parsed = { text }; }
  return { status: response.status, body: parsed, text, type: response.headers.get("content-type") ?? "" };
}

const SELLER = "27AAPFU0939F1ZV";
const invoice = (id: string, number: string) => ({
  invoiceId: id, invoiceNumber: number, invoiceDate: new Date().toISOString().slice(0, 10), documentType: "Tax invoice", supplyType: "inter",
  seller: { name: "Shree Traders", gstin: SELLER, address: "Pune", state: "Maharashtra", pincode: "411001" },
  buyer: { name: "Krishna Steels", gstin: "24AAACR5055K1ZD", address: "Ahmedabad", state: "Gujarat", pincode: "382445" },
  lines: [{ description: "Steel", hsn: "7208", quantity: "10", unit: "Nos", taxablePaise: 10_000_000, taxRate: 18 }],
  transport: { transporterName: "", transporterId: "", vehicleNumber: "MH12AB1234", mode: "Road", distanceKm: "700" },
  totals: { taxable: 10_000_000, tax: 1_800_000, total: 11_800_000 },
});
const sign = (raw: string) => createHmac("sha256", SECRET_VALUES[2]!).update(raw).digest("hex");

describe("admin panel API", () => {
  let paidLink = "";
  let pendingLink = "";

  before(async () => {
    // Real app traffic from customer A: portal login, two bills, one rejection, one paid purchase, one unpaid.
    assert.equal((await call("PUT", "/ewb-credentials", T.a(), { gstin: SELLER, username: "SHOP2020_API_ABC", password: "p" })).status, 200);
    assert.equal((await call("POST", "/ewb/generate", T.a(), { idempotencyKey: "adm-key-1", input: invoice("ia1", "A-001") })).status, 201);
    assert.equal((await call("POST", "/ewb/generate", T.a(), { idempotencyKey: "adm-key-2", input: invoice("ia2", "A-002") })).status, 201);
    rejectNext = true;
    assert.equal((await call("POST", "/ewb/generate", T.a(), { idempotencyKey: "adm-key-3", input: invoice("ia3", "A-003") })).status, 422);
    paidLink = (await call("POST", "/wallet/purchase", T.a(), { credits: 100 })).body.purchase.id;
    const raw = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: paidLink, amount_paid: 10_000, notes: { workspace_id: "custaaa1" } } }, payment: { entity: { id: "pay_hook_1" } } } });
    assert.equal((await realFetch(`${base}/payments/razorpay/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": sign(raw) }, body: raw })).status, 200);
    pendingLink = (await call("POST", "/wallet/purchase", T.b(), { credits: 50 })).body.purchase.id;
  });

  it("refuses non-admins: no token, a customer, and a customer whose token claims to be super admin", async () => {
    assert.equal((await call("GET", "/admin/me", null)).status, 401);
    assert.equal((await call("GET", "/admin/overview", T.a())).status, 403);
    const forged = token("custaaa1", "a@shop.in", { admin_role: "super" });
    assert.equal((await call("GET", "/admin/users", forged)).status, 403, "role comes from the directory, not the token");
    const me = await call("GET", "/admin/me", T.boss());
    assert.equal(me.body.role, "super");
    assert.equal(me.body.bootstrap, true);
  });

  it("dashboard totals match the records the app wrote", async () => {
    const result = await call("GET", "/admin/overview?fresh=1", T.boss());
    assert.equal(result.status, 200, result.text);
    const o = result.body;
    assert.equal(o.users.total, 7);
    assert.equal(o.users.neverGenerated, 6);
    assert.equal(o.ewbs.generated, 2);
    assert.equal(o.ewbs.attempts, 3);
    assert.equal(o.ewbs.failedAttempts, 1);
    // credentials test + 3 generate calls, all recorded against customer A.
    assert.equal(o.api.total, 4);
    assert.equal(o.api.failed, 1);
    assert.equal(o.quota.creditsRemaining, 4321);
    assert.equal(o.payments.paidCount, 1);
    assert.equal(o.payments.grossPaise, 10_000);
    assert.equal(o.payments.pending, 1);
    assert.equal(o.credits.purchased, 100);
    assert.equal(o.credits.consumed, 10);
    assert.equal(o.credits.returnedHolds, 5);
    // 30 + 100 - 10 for A, 30 for B (other accounts never opened the app).
    assert.equal(o.credits.outstanding, 150);
  });

  it("per-user rows and detail come from the same records", async () => {
    const list = await call("GET", "/admin/users?q=a@shop.in", T.boss());
    assert.equal(list.body.total, 1);
    const row = list.body.items[0];
    assert.deepEqual([row.ewbTotal, row.balance, row.purchasedCredits, row.paidPayments, row.paidPaise], [2, 120, 100, 1, 10_000]);
    const detail = await call("GET", "/admin/users/custaaa1", T.boss());
    assert.equal(detail.body.ewbs.length, 2);
    assert.equal(detail.body.attempts.rejected, 1);
    assert.equal(detail.body.api.total, 4);
    assert.ok(!JSON.stringify(detail.body).includes("passwordEnc"), "portal passwords never leave the server");
  });

  it("limits each role to its modules and masks personal data for technical admins", async () => {
    assert.equal((await call("GET", "/admin/users", T.sup())).status, 200);
    assert.equal((await call("GET", "/admin/api-usage", T.sup())).status, 403);
    assert.equal((await call("GET", "/admin/export/users", T.sup())).status, 403);
    assert.equal((await call("POST", "/admin/users/custaaa1/credits", T.sup(), { credits: 5, reason: "goodwill gift", reference: "ref-support-1" })).status, 403);
    assert.equal((await call("GET", "/admin/payments", T.tec())).status, 403);
    const tech = await call("GET", "/admin/users?q=custaaa1", T.tec());
    assert.equal(tech.status, 200);
    assert.notEqual(tech.body.items[0].email, "a@shop.in");
    assert.equal((await call("GET", "/admin/api-usage", T.tec())).status, 200);
    assert.equal((await call("GET", "/admin/admins", T.fin())).status, 403);
  });

  it("credit adjustments need a recent sign-in, apply once per reference, never go negative, and are audited", async () => {
    const stale = token("fin", "fin@example.com", { auth_time: now() - 3600 });
    assert.equal((await call("POST", "/admin/users/custbbb1/credits", stale, { credits: 25, reason: "Goodwill for outage", reference: "ref-adjust-001" })).body.error, "reauth_required");
    const first = await call("POST", "/admin/users/custbbb1/credits", T.fin(), { credits: 25, reason: "Goodwill for outage", reference: "ref-adjust-001" });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.balance, 55);
    const replay = await call("POST", "/admin/users/custbbb1/credits", T.fin(), { credits: 25, reason: "Goodwill for outage", reference: "ref-adjust-001" });
    assert.equal(replay.body.replay, true);
    assert.equal(replay.body.balance, 55);
    assert.equal((await call("POST", "/admin/users/custbbb1/credits", T.fin(), { credits: -500, reason: "Remove test credit", reference: "ref-adjust-002" })).status, 409);
    assert.equal((await call("GET", "/wallet", T.b())).body.balance, 55, "the customer sees the same balance");
    const audit = await call("GET", "/admin/audit?action=admin.credits.adjust", T.boss());
    assert.equal(audit.body.items.filter((event: any) => event.outcome === "ok").length, 1);
    assert.equal(audit.body.items[0].reason ?? audit.body.items[1].reason, "Remove test credit");
  });

  it("gives an account a plan without a payment, for finance only and with a reason", async () => {
    const give = (who: string, body: unknown) => call("POST", "/admin/users/custbbb1/plan", who, body);
    const body = { planId: "pro", period: "half", reason: "Paid by bank transfer" };
    assert.equal((await give(T.sup(), body)).status, 403);
    assert.equal((await give(T.fin(), { ...body, reason: "" })).status, 400);
    assert.equal((await give(T.fin(), { ...body, until: "2020-01-31" })).status, 400);
    const given = await give(T.fin(), body);
    assert.equal(given.status, 200, JSON.stringify(given.body));
    assert.deepEqual([given.body["plan"].plan.id, given.body["plan"].source, given.body["plan"].state], ["pro", "admin", "active"]);
    const detail = await call("GET", "/admin/users/custbbb1", T.boss());
    assert.equal(detail.body["plan"].plan.name, "Pro");
    const until = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    assert.equal((await give(T.fin(), { ...body, planId: "basic", until })).body["plan"].endsAt, new Date(`${until}T23:59:59+05:30`).toISOString());
    const audit = await call("GET", "/admin/audit?action=admin.plan", T.boss());
    assert.equal(audit.body["items"].length, 2);
  });

  it("suspending an account blocks its API access at once; reactivating restores it", async () => {
    assert.equal((await call("POST", "/admin/users/custbbb1/suspension", T.boss(), { suspended: true, reason: "Chargeback investigation" })).status, 200);
    assert.equal(accounts.get("custbbb1")!.disabled, true);
    assert.equal((await call("GET", "/wallet", T.b())).body.error, "account_suspended");
    assert.equal((await call("POST", "/admin/users/boss/suspension", T.boss(), { suspended: true, reason: "testing self" })).status, 409);
    assert.equal((await call("POST", "/admin/users/custbbb1/suspension", T.fin(), { suspended: false, reason: "not allowed for finance" })).status, 403);
    assert.equal((await call("POST", "/admin/users/custbbb1/suspension", T.boss(), { suspended: false, reason: "Investigation closed" })).status, 200);
    assert.equal((await call("GET", "/wallet", T.b())).status, 200);
  });

  it("shows each step buying credits with the account's email, in payments and active users", async () => {
    // Customer B reaches the payment page and comes back without paying; customer A goes back at checkout.
    for (const [auth, step, extra] of [
      [T.b(), "checkout_opened", { credits: 50 }], [T.b(), "payment_page_opened", { credits: 50, purchaseId: pendingLink }], [T.b(), "returned_unpaid", { credits: 50, purchaseId: pendingLink }],
      [T.a(), "checkout_opened", { credits: 250 }], [T.a(), "checkout_closed", { credits: 250 }],
    ] as const) assert.equal((await call("POST", "/activity/payment", auth, { step, ...extra, appVersion: "1.3.11" })).status, 204);
    assert.equal((await call("POST", "/activity/payment", T.b(), { step: "made_up" })).status, 400);
    await call("POST", "/activity/open", T.b(), { platform: "android", appVersion: "1.3.11" });

    const log = await call("GET", "/admin/payment-log", T.fin());
    assert.equal(log.status, 200, log.text);
    assert.equal(log.body.summary.checkouts, 2);
    assert.equal(log.body.summary.closedAtCheckout, 1);
    assert.equal(log.body.summary.cameBackUnpaid, 1);
    assert.ok(log.body.items.some((row: any) => row.email === "b@shop.in" && row.step === "returned_unpaid" && row.purchaseId === pendingLink));

    const payments = await call("GET", "/admin/payments?provider=razorpay&fresh=1", T.fin());
    const outcome = (id: string) => payments.body.items.find((row: any) => row.id === id)?.outcome;
    assert.equal(outcome(pendingLink), "Came back without paying");
    assert.equal(outcome(paidLink), "Paid");
    const detail = await call("GET", `/admin/payments/custbbb1/${pendingLink}`, T.fin());
    // The steps on this link (a checkout is listed only when it came before the link, as in the app).
    assert.deepEqual(detail.body.appSteps.map((row: any) => row.step).sort(), ["payment_page_opened", "returned_unpaid"]);
    assert.equal(detail.body.outcome, "Came back without paying");

    const active = await call("GET", "/admin/activity", T.boss());
    const row = active.body.users.find((user: any) => user.uid === "custbbb1");
    assert.equal(row.email, "b@shop.in");
    assert.equal(row.lastPaymentStep, "returned_unpaid");
    assert.equal(row.cameBackUnpaid, 1);
    assert.equal(row.pendingPayments, 1);
  });

  it("sets the Android versions apps must update from, for super admins only, and tells the app", async () => {
    assert.equal((await call("GET", "/config", T.a())).body.androidUpdate.minVersionCode, 0);
    assert.equal((await call("POST", "/admin/app-version", T.fin(), { minVersionCode: 15, latestVersionCode: 16, message: "" })).status, 403);
    assert.equal((await call("POST", "/admin/app-version", T.boss(), { minVersionCode: 17, latestVersionCode: 16, message: "" })).status, 400);
    const saved = await call("POST", "/admin/app-version", T.boss(), { minVersionCode: 15, latestVersionCode: 16, message: "New GST rates" });
    assert.equal(saved.status, 200, saved.text);
    const update = (await call("GET", "/config", T.a())).body.androidUpdate;
    assert.deepEqual({ min: update.minVersionCode, latest: update.latestVersionCode, message: update.message }, { min: 15, latest: 16, message: "New GST rates" });
    assert.match(update.storeUrl, /play\.google\.com\/store\/apps\/details\?id=com\.ewayeasy\.app/);
    assert.equal((await call("GET", "/admin/app-version", T.tec())).body.setting.minVersionCode, 15);
  });

  it("re-checks an unpaid payment with the gateway and credits it once", async () => {
    links.get(pendingLink)!.status = "paid";
    links.get(pendingLink)!.amount_paid = 5_000;
    const first = await call("POST", `/admin/payments/custbbb1/${pendingLink}/recheck`, T.fin());
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.credited, true);
    const second = await call("POST", `/admin/payments/custbbb1/${pendingLink}/recheck`, T.fin());
    assert.equal(second.body.credited, false);
    assert.equal((await call("GET", "/wallet", T.b())).body.balance, 105);
  });

  it("reconciliation is clean for consistent records and flags a planted inconsistency", async () => {
    const clean = await call("GET", "/admin/reconciliation", T.fin());
    assert.equal(clean.status, 200, clean.text);
    assert.deepEqual(clean.body.findings.filter((finding: any) => finding.severity === "high"), []);
    const { withWorkspace } = await import("../src/lib/store");
    await withWorkspace("custbbb1", (w) => { w.wallet.ledger.push({ id: "ghost", at: new Date().toISOString(), kind: "topup", credits: 999, status: "credited", targetId: "plink_ghost" }); });
    const dirty = await call("GET", "/admin/reconciliation", T.fin());
    const kinds = dirty.body.findings.map((finding: any) => finding.kind);
    assert.ok(kinds.includes("credit_without_purchase"), kinds.join());
    assert.ok(kinds.includes("balance_mismatch"), kinds.join());
  });

  it("only a super admin, recently signed in, can grant roles; not to themselves or bootstrap admins", async () => {
    assert.equal((await call("POST", "/admin/admins", T.fin(), { email: "idle@shop.in", role: "support" })).status, 403);
    assert.equal((await call("POST", "/admin/admins", token("boss", "boss@example.com", { auth_time: now() - 7200 }), { email: "idle@shop.in", role: "support" })).body.error, "reauth_required");
    assert.equal((await call("POST", "/admin/admins", T.boss(), { email: "boss@example.com", role: null })).status, 409);
    assert.equal((await call("POST", "/admin/admins", T.boss(), { email: "idle@shop.in", role: "support" })).status, 200);
    assert.equal(accounts.get("idle")!.adminRole, "support");
    assert.equal((await call("POST", "/admin/admins", T.boss(), { email: "idle@shop.in", role: null })).status, 200);
  });

  it("exports CSV for permitted roles, neutralises formula cells, and audits the export", async () => {
    const exported = await call("GET", "/admin/export/users", T.fin());
    assert.equal(exported.status, 200);
    assert.match(exported.type, /text\/csv/);
    assert.match(exported.text.split("\r\n")[0]!, /^uid,name,email,verified/);
    assert.ok(exported.text.includes("a@shop.in"));
    const audit = await call("GET", "/admin/audit?action=admin.export", T.boss());
    assert.ok(audit.body.items.length >= 1);
  });

  it("shows who is on which plan, from when to when, what renews and what was paid", async () => {
    const { withWorkspace } = await import("../src/lib/store");
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const [from, to] = [at(-25), at(5)];
    const trial = { startedAt: at(-60), endsAt: at(-30), had: { parties: 0, products: 0 } };
    const usage = { period: "2020-01", ewb: 9, einvoice: 0, orders: 0 };
    await withWorkspace("custaaa1", (w) => {
      w.plan = { id: "basic_plus", period: "month", source: "play", startedAt: from, endsAt: to, trial, usage, history: [], play: { token: "secret-play-token", tokenHash: "h", productId: "plan_basic_plus", orderId: "GPA.1111-2222-3333-44444..0", renews: true, state: "SUBSCRIPTION_STATE_ACTIVE", acknowledged: true, checkedAt: from } };
      const plan = { id: "basic_plus", name: "Basic+", period: "month" as const };
      w.purchases["play_1"] = { id: "play_1", provider: "play", credits: 0, plan: { ...plan, from: at(-55), to: from }, amountPaise: 9_900, status: "paid", createdAt: at(-55), paidAt: at(-55), paymentId: "GPA.1111-2222-3333-44444" };
      w.purchases["play_2"] = { id: "play_2", provider: "play", credits: 0, plan: { ...plan, from, to }, amountPaise: 14_900, amountSource: "list", status: "paid", createdAt: from, paidAt: from, paymentId: "GPA.1111-2222-3333-44444..0" };
    });

    const list = (query: string, who = T.boss()) => call("GET", `/admin/subscriptions?fresh=1&${query}`, who);
    assert.equal((await list("", T.tec())).status, 403);
    const all = await list("");
    assert.equal(all.status, 200, all.text);
    assert.ok(!all.text.includes("secret-play-token"));
    // The plan given in the test above (Basic, 9 days) and the one paid in Google Play; the one ending first comes first.
    assert.deepEqual(all.body.items.map((row: any) => [row.uid, row.planName, row.state, row.source, row.renews]), [["custaaa1", "Basic+", "active", "play", true], ["custbbb1", "Basic", "active", "admin", false]]);
    const row = all.body.items[0];
    assert.deepEqual([row.startedAt, row.endsAt, row.daysLeft, row.period], [from, to, 5, "month"]);
    assert.deepEqual([row.renewalPaise, row.lastPaidPaise, row.lastPaidIsListPrice, row.planPaidPaise, row.planPayments], [14_900, 14_900, true, 24_800, 2]);
    assert.deepEqual(row.used, { ewb: 0, ewbLimit: 20, einvoice: 0, einvoiceLimit: 0 }, "another month's use is not this month's");
    const { summary } = all.body;
    assert.deepEqual([summary.views.paid, summary.views.renewing, summary.views.given, summary.views.autopay_off, summary.autopay, summary.monthlyPaise, summary.due30], [2, 1, 1, 0, 1, 14_900, { count: 1, paise: 14_900 }]);
    assert.deepEqual((await list("view=renewing")).body.items.map((item: any) => item.uid), ["custaaa1"]);
    assert.deepEqual((await list("plan=basic")).body.items.map((item: any) => item.uid), ["custbbb1"]);
    assert.equal((await list("view=over")).body.total, 0);

    // The same on the other pages.
    const users = async (plan: string) => (await call("GET", `/admin/users?plan=${plan}`, T.boss())).body.items.map((item: any) => item.uid).sort();
    assert.deepEqual(await users("paid"), ["custaaa1", "custbbb1"]);
    assert.deepEqual(await users("basic_plus"), ["custaaa1"]);
    const detail = (await call("GET", "/admin/users/custaaa1", T.boss())).body;
    assert.deepEqual([detail.user.planStartedAt, detail.user.planEndsAt, detail.user.planRenews], [from, to, true]);
    assert.deepEqual(detail.plan.payments.map((payment: any) => payment.amountPaise), [14_900, 9_900]);
    assert.equal((await call("GET", "/admin/users/custaaa1", T.tec())).body.plan.payments, undefined);
    const payments = (await call("GET", `/admin/payments?provider=real&kind=plan`, T.boss())).body;
    assert.deepEqual([payments.total, payments.totals.planPaise], [2, 24_800]);
    const findings = (await call("GET", "/admin/reconciliation", T.fin())).body.findings.filter((finding: any) => finding.uid === "custaaa1");
    assert.deepEqual(findings.filter((finding: any) => finding.severity === "high"), [], "a plan's payment has no credits to look for");
    assert.deepEqual(findings.filter((finding: any) => finding.kind === "amount_not_from_google").map((finding: any) => finding.target), ["play_2"]);
    const revenue = (await call("GET", `/admin/bi/revenue?fresh=1`, T.boss())).body;
    assert.deepEqual(revenue.mrr, { paise: 14_900, autopay: 1, active: 2 });
    assert.ok(revenue.soldMix.some((item: any) => item.label === "Basic+ plan, 1 month" && item.paise === 14_900));
    const csv = (await call("GET", "/admin/export/subscriptions", T.fin())).text.split("\r\n");
    assert.match(csv[0]!, /plan,state,period,startDate,endDate,daysLeft,autopay/);
    assert.equal(csv.length, 3);
    assert.deepEqual((await call("GET", "/admin/plans", T.tec())).body.plans.map((plan: any) => plan.prices.month), [4_900, 14_900, 29_900, 39_900, 99_900]);

    // From the user index, without reading every account, the overview counts the same.
    const fromAll = (await call("GET", "/admin/overview", T.boss())).body;
    const { setMetricsReady } = await import("../src/lib/admin-counters");
    let next: string | undefined;
    do next = (await call("POST", "/admin/metrics/rebuild", T.boss(), { after: next, reset: !next })).body.next; while (next);
    const fromIndex = (await call("GET", "/admin/overview", T.boss())).body;
    assert.equal(fromIndex.fromCounters, true);
    assert.deepEqual(fromIndex.plans, fromAll.plans);
    assert.deepEqual([fromIndex.plans.active, fromIndex.plans.autopay, fromIndex.plans.renewingSoon, fromIndex.plans.endingSoon], [2, 1, 1, 0]);
    assert.deepEqual(await users("paid"), ["custaaa1", "custbbb1"]);
    assert.deepEqual(await users("over"), []);
    await setMetricsReady(false, "test");
  });

  it("shows the business type and category each user chose, or wrote, on the business form", async () => {
    const saveBusiness = (kind: Record<string, unknown>, at: string) => call("POST", "/sync", T.b(), { collections: { business: [{ id: "profile", updatedAt: at, data: { name: "Bharat Stores", gstin: "", state: "Gujarat", ...kind } }] } });
    const rowOf = async (uid: string, who = T.boss()) => (await call("GET", `/admin/users?q=${uid}&fresh=1`, who)).body.items[0];
    assert.equal((await saveBusiness({ businessType: "Retail", businessCategory: "Textile & Garments" }, "2026-01-01T00:00:00.000Z")).status, 200);
    const row = await rowOf("custbbb1");
    assert.deepEqual([row.businessName, row.businessType, row.businessCategory], ["Bharat Stores", "Retail", "Textile & Garments"]);
    const other = await rowOf("custaaa1");
    assert.deepEqual([other.businessType, other.businessCategory], [null, null], "not chosen yet");
    assert.deepEqual((await call("GET", "/admin/users?q=garments&fresh=1", T.boss())).body.items.map((item: any) => item.uid), ["custbbb1"], "found by category");

    // Their own words: spaces tidied, never too long, and harmless in a spreadsheet.
    assert.equal((await saveBusiness({ businessType: "=1+1  repairs", businessCategory: "x".repeat(200) }, "2026-01-02T00:00:00.000Z")).status, 200);
    const detail = (await call("GET", "/admin/users/custbbb1?fresh=1", T.boss())).body.user;
    assert.deepEqual([detail.businessType, detail.businessCategory.length], ["=1+1 repairs", 40]);
    const [heads, ...lines] = (await call("GET", "/admin/export/users?fresh=1", T.fin())).text.split("\r\n");
    assert.match(heads!, /,business,businessType,businessCategory,gstin,/);
    assert.ok(lines.some((line) => line.includes(",'=1+1 repairs,")), "a formula is not run");
    const { queryUserIndex } = await import("../src/lib/store");
    const index = await queryUserIndex({ where: { field: "uid", op: "==", value: "custbbb1" }, orderBy: "uid", direction: "asc", limit: 1 });
    assert.equal(index.rows[0]!.businessType, "=1+1 repairs", "the user index keeps it too");

    // Something odd in the record is left out instead of breaking the list.
    assert.equal((await saveBusiness({ businessType: { a: 1 }, businessCategory: 5 }, "2026-01-03T00:00:00.000Z")).status, 200);
    const odd = await rowOf("custbbb1", T.tec());
    assert.deepEqual([odd.businessType, odd.businessCategory], [null, null]);
  });

  it("never returns server secrets", async () => {
    for (const route of ["/admin/health", "/admin/overview", "/admin/users/custaaa1", "/admin/api-usage", "/admin/payments"]) {
      const result = await call("GET", route, T.boss());
      assert.equal(result.status, 200, route);
      for (const secret of SECRET_VALUES) assert.ok(!result.text.includes(secret), `${route} leaks a secret`);
    }
  });
});

describe("admin: onboarding emails", () => {
  it("shows the Email page to every admin role, but only a super admin changes it", async () => {
    for (const who of [T.boss, T.fin, T.sup, T.tec]) {
      const overview = await call("GET", "/admin/email/overview", who());
      assert.equal(overview.status, 200);
      assert.equal(overview.body.settings.enabled, false, "off until turned on");
      assert.equal(overview.body.campaigns.length, 11);
      assert.equal(overview.body.smtp.configured, false);
    }
    assert.equal((await call("GET", "/admin/email/overview", T.a())).status, 403, "customers: no");
    assert.equal((await call("POST", "/admin/email/settings", T.sup(), { enabled: true })).status, 403);

    const saved = await call("POST", "/admin/email/settings", T.boss(), { dailyCap: 40, campaigns: { welcome: true, bogus: true } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.settings.dailyCap, 40);
    assert.equal(saved.body.settings.campaigns.welcome, true);
    assert.equal(saved.body.settings.campaigns.api_setup, false);
    assert.equal("bogus" in saved.body.settings.campaigns, false);
    assert.equal((await call("POST", "/admin/email/settings", T.boss(), { dailyCap: 5000 })).status, 400);
    const audit = await call("GET", "/admin/audit?action=admin.email.settings", T.boss());
    assert.ok(audit.body.items.length >= 1);
  });

  it("previews each email, and says why a test cannot be sent yet", async () => {
    const preview = await call("GET", "/admin/email/preview/api_setup", T.sup());
    assert.equal(preview.status, 200);
    assert.match(preview.body.subject, /API Setup/);
    assert.match(preview.body.html, /Unsubscribe/);
    assert.equal((await call("GET", "/admin/email/preview/nope", T.sup())).status, 404);
    const test = await call("POST", "/admin/email/test", T.boss(), { campaign: "welcome" });
    assert.equal(test.status, 502);
    assert.match(test.body.message, /SMTP_PASSWORD/);
    for (const route of ["/admin/email/sends", "/admin/email/unsubscribes", "/admin/email/results", "/admin/email/queue"]) {
      assert.equal((await call("GET", route, T.boss())).status, 200, route);
    }
  });
});

describe("admin: API login help email", () => {
  const UID = "custccc1";
  const GSTIN = "24ABIFR9607F1Z2";
  const PASSWORD = "Shree@2020pass";
  const outbox: { to: string; subject: string; html: string; text: string }[] = [];
  const customer = () => token(UID, "c@shop.in");
  let store: typeof import("../src/lib/store");
  let nurture: typeof import("../src/lib/nurture");
  let smtp: typeof import("../src/lib/smtp-mailer");

  before(async () => {
    accounts.set(UID, account(UID, "c@shop.in"));
    store = await import("../src/lib/store");
    nurture = await import("../src/lib/nurture");
    smtp = await import("../src/lib/smtp-mailer");
    smtp.setLogoBytes(Buffer.from("png"));
    smtp.setNurtureMailer({ configured: () => true, sender: () => "Meet <meet.akabari@ewayeasy.in>", async send(message) { outbox.push(message); return { messageId: "m" }; } });
    const on = await call("POST", "/admin/email/settings", T.boss(), { enabled: true, campaigns: { api_login_help: true } });
    assert.equal(on.status, 200);
  });
  after(async () => {
    loginAnswer = "valid";
    smtp.setNurtureMailer(null);
  });

  /** Saves a login like the app and the web app do, then hands the account change to the trigger (functions.ts: emailAccountEvents). */
  async function tryLogin(gstin: string, username: string, password: string) {
    const before = JSON.stringify(await store.peekWorkspace(UID));
    const response = await call("PUT", "/ewb-credentials", customer(), { gstin, username, password });
    const after = JSON.stringify(await store.peekWorkspace(UID));
    return { response, email: await nurture.onLoginRefused(UID, before, after) };
  }

  it("emails the user once when the portal refuses the login, never when the provider is down", async () => {
    loginAnswer = "down";
    const down = await tryLogin("24AAGCP5430N1Z8", "SHREE2020_API_ABC", PASSWORD);
    assert.equal(down.response.status, 200, "saved unchecked");
    assert.equal(down.email, null);
    assert.equal(outbox.length, 0);

    loginAnswer = "refused";
    const refused = await tryLogin(GSTIN, "SHREE2020", PASSWORD);
    assert.equal(refused.response.status, 400);
    assert.equal(refused.response.body.error, "credentials_invalid");
    assert.equal(refused.email?.ok, true);
    assert.equal(outbox.length, 1);
    const message = outbox[0]!;
    assert.equal(message.to, "c@shop.in");
    assert.match(message.subject, /API Login verify नहीं हुआ/);
    assert.match(message.text, new RegExp(GSTIN));
    assert.match(message.text, /Chartered Information Systems Private Limited/);
    // Tracked links (opens and clicks count like the other emails) to the setup screen and the guide.
    assert.match(message.text, /API Login दोबारा डालें: \S+\/api\/email\/c\/\S+\?to=api-setup/);
    assert.match(message.text, /\/api\/email\/c\/\S+\?to=guide/);
    const all = `${message.subject}\n${message.html}\n${message.text}`;
    assert.ok(!all.includes(PASSWORD), "the password is never in the email");
    assert.ok(!all.includes("SHREE2020"), "the attempted username is never in the email");

    // Tries again with another password: refused again, but no second email today.
    const again = await tryLogin(GSTIN, "SHREE2020", "Other1234");
    assert.equal(again.response.status, 400);
    assert.deepEqual(again.email, { ok: false, reason: "already_sent" });
    assert.equal(outbox.length, 1);
  });

  it("lists each send in the Email page with the user, GSTIN, reason, time and delivery result", async () => {
    const overview = await call("GET", "/admin/email/overview", T.boss());
    const help = overview.body.campaigns.find((c: { id: string }) => c.id === "api_login_help");
    assert.equal(help.name, "API login help");
    assert.equal(help.approved, true);
    assert.equal(help.sent, 1);

    const sends = await call("GET", "/admin/email/sends?campaign=api_login_help", T.boss());
    assert.equal(sends.status, 200);
    assert.equal(sends.body.total, 1);
    const row = sends.body.items[0];
    assert.equal(row.workspaceId, UID);
    assert.equal(row.email, "c@shop.in");
    assert.equal(row.gstin, GSTIN);
    assert.equal(row.campaignName, "API login help");
    assert.equal(row.status, "sent");
    assert.ok(row.at);
    assert.match(row.reasonText, /_API_/);
    assert.doesNotMatch(row.reasonText, /special characters/);
    // Search by GSTIN; an admin without PII access sees it masked.
    assert.equal((await call("GET", `/admin/email/sends?q=${GSTIN}`, T.boss())).body.total, 1);
    const tech = (await call("GET", "/admin/email/sends?campaign=api_login_help", T.tec())).body.items[0];
    assert.equal(tech.gstin, `${GSTIN.slice(0, 2)}•••••••${GSTIN.slice(9)}`);
    assert.notEqual(tech.email, "c@shop.in");
    // Not part of the schedule, so the queue has no count for it.
    assert.equal("api_login_help" in (await call("GET", "/admin/email/queue", T.boss())).body.byCampaign, false);
  });
});

describe("API login: saving a login the portal just refused", () => {
  const UID = "repeat-1";
  const GSTIN = "24AAGCP5430N1Z8";
  const customer = () => token(UID, "r@shop.in");
  before(() => { accounts.set(UID, account(UID, "r@shop.in")); });
  after(() => { loginAnswer = "valid"; });

  it("does not resend it at once, but checks it again after 15 minutes (the user may have fixed the GSP on the portal)", async () => {
    const store = await import("../src/lib/store");
    const login = { gstin: GSTIN, username: "SHREE2020_API_ABC", password: "Shree@2020" };
    loginAnswer = "refused";
    const first = await call("PUT", "/ewb-credentials", customer(), login);
    assert.equal(first.status, 400);
    assert.equal(first.body.repeated, undefined);
    const repeat = await call("PUT", "/ewb-credentials", customer(), login);
    assert.equal(repeat.status, 400);
    assert.equal(repeat.body.repeated, true);
    assert.match(repeat.body.message, /save this same login again after/);
    // 16 minutes later the user has fixed the GSP on the portal: the same login is checked again and accepted.
    await store.withWorkspace(UID, (workspace) => { workspace.refusedLogins![GSTIN]!.at = new Date(Date.now() - 16 * 60_000).toISOString(); });
    loginAnswer = "valid";
    const later = await call("PUT", "/ewb-credentials", customer(), login);
    assert.equal(later.status, 200);
  });

  it("never sends a username without _API_ to the portal, so no check is used up", async () => {
    const store = await import("../src/lib/store");
    const gstin = "24ABIFR9607F1Z2";
    loginAnswer = "refused";
    for (const username of [gstin, "ramesh@gmail.com", "SHREE2020", "_API_ABC", "SHREE2020_API_"]) {
      const blocked = await call("PUT", "/ewb-credentials", customer(), { gstin, username, password: "Shree@2020" });
      assert.equal(blocked.status, 400, username);
      assert.equal(blocked.body.blocked, true, username);
      assert.match(blocked.body.message, /not sent to the portal/);
    }
    const attempts = (await store.peekWorkspace(UID))?.loginAttempts ?? [];
    assert.equal(attempts.filter((item) => item.gstin === gstin && item.outcome === "blocked_input").length, 5);
    // Five blocked tries used none of the 3 checks: a real login right after is still checked.
    loginAnswer = "valid";
    const real = await call("PUT", "/ewb-credentials", customer(), { gstin, username: "SHREE2020_API_ABC", password: "Shree@2020" });
    assert.equal(real.status, 200);
    assert.equal(real.body.checked, true);
  });
});

describe("portal login re-check (lib/login-recheck.ts)", () => {
  const UID = "custddd1";
  const customer = () => token(UID, "d@shop.in");
  const MIN = 60_000;
  let store: typeof import("../src/lib/store");
  let recheck: typeof import("../src/lib/login-recheck");
  const statusOf = async (gstin: string) => ((await call("GET", "/ewb-credentials", customer())).body.credentials as { gstin: string; status: string }[]).find((item) => item.gstin === gstin)?.status;
  const lastNotice = async () => (await store.peekWorkspace(UID))?.notices?.at(-1);

  before(async () => {
    accounts.set(UID, account(UID, "d@shop.in"));
    store = await import("../src/lib/store");
    recheck = await import("../src/lib/login-recheck");
  });
  after(() => { loginAnswer = "valid"; });

  it("checks a login saved without a check again after 15 minutes, marks it verified and tells the user", async () => {
    loginAnswer = "down";
    const saved = await call("PUT", "/ewb-credentials", customer(), { gstin: SELLER, username: "SHREE2020_API_ABC", password: "Shree2020pass" });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.checked, false);
    assert.match(saved.body.message, /check it again ourselves/);
    assert.equal(await statusOf(SELLER), "unchecked");

    loginAnswer = "valid";
    // Not due yet: nothing is sent to the portal.
    await recheck.runLoginRechecks(Date.now());
    assert.equal(await statusOf(SELLER), "unchecked");

    const result = await recheck.runLoginRechecks(Date.now() + 16 * MIN);
    assert.ok(result.verified >= 1, JSON.stringify(result));
    assert.equal(await statusOf(SELLER), "verified");
    const notice = await lastNotice();
    assert.equal(notice?.title, "Your e-way bill API login is verified");
    assert.match(notice?.body ?? "", new RegExp(SELLER));

    // Checked once only.
    const again = await recheck.runLoginRechecks(Date.now() + 60 * MIN);
    assert.equal(again.verified + again.refused, 0);
  });

  it("marks a login the portal refuses on the re-check, and leaves a login saved again meanwhile alone", async () => {
    const GSTIN = "24AAACR5055K1ZD";
    loginAnswer = "down";
    assert.equal((await call("PUT", "/ewb-credentials", customer(), { gstin: GSTIN, username: "KRISHNA20_API_XYZ", password: "Krishna2020" })).status, 200);
    loginAnswer = "refused";
    await recheck.runLoginRechecks(Date.now() + 16 * MIN);
    assert.equal(await statusOf(GSTIN), "refused");
    const notice = await lastNotice();
    assert.equal(notice?.title, "API login not accepted");
    assert.equal(notice?.route, "setup");
    // The refusal is kept like one from the app, so the API login help email can follow.
    const attempt = (await store.peekWorkspace(UID))?.loginAttempts?.at(-1);
    assert.equal(attempt?.outcome, "refused");
    assert.equal(attempt?.gstin, GSTIN);
  });
});
