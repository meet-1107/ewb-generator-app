import { strict as assert } from "node:assert";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { Directory, DirectoryUser } from "../src/lib/admin-directory";
import type { CreditPurchase, LogRecord } from "../src/lib/store";

/**
 * The admin panel's pages of users' own records: products, catalogue links and customers' orders, e-invoices and
 * their API logins, and the Analysis page (API credits used, money received, profit). Firebase-mode tokens signed
 * here, an in-memory account directory, a mock gstinapi.in, JSON-file store.
 */

const PROJECT = "demo-ewb-records";
const KID = "records-test";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const CERT_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input) === CERT_URL) return new Response(JSON.stringify({ [KID]: keys.publicKey.export({ type: "spki", format: "pem" }) }), { headers: { "cache-control": "max-age=3600" } });
  return realFetch(input, init);
}) as typeof fetch;

function token(uid: string) {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const text = `${part({ alg: "RS256", kid: KID })}.${part({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email: `${uid}@example.com`, email_verified: true, iat: now, exp: now + 3600, auth_time: now })}`;
  return `${text}.${createSign("RSA-SHA256").update(text).sign(keys.privateKey).toString("base64url")}`;
}

const accounts = new Map<string, DirectoryUser>();
for (const [uid, adminRole] of [["boss", null], ["fin", "finance"], ["sup", "support"], ["tec", "tech"], ["shopaaa1", null], ["shopbbb1", null], ["shopccc1", null]] as const) {
  accounts.set(uid, { uid, email: `${uid}@example.com`, name: uid.toUpperCase(), emailVerified: true, disabled: false, createdAt: new Date().toISOString(), lastSignInAt: new Date().toISOString(), providers: ["password"], adminRole });
}
const directory: Directory = {
  async list() { return [...accounts.values()]; },
  async get(uid) { return accounts.get(uid) ?? null; },
  async getByEmail(email) { return [...accounts.values()].find((user) => user.email === email) ?? null; },
  async setDisabled(uid, disabled) { accounts.get(uid)!.disabled = disabled; },
  async setAdminRole(uid, role) { accounts.get(uid)!.adminRole = role; },
};

const servers: Server[] = [];
async function serve(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const read = (req: IncomingMessage): Promise<Record<string, any>> => new Promise((resolve) => { let data = ""; req.on("data", (chunk) => (data += chunk)); req.on("end", () => resolve(data ? JSON.parse(data) : {})); });

let base = "";
let next: "ok" | "refuse" | "login" = "ok";
let left = 5000;
let store: typeof import("../src/lib/store");
let analysisLib: typeof import("../src/lib/admin-analysis");

const SELLER = "27AAPFU0939F1ZV";
const PASSWORD = "Secret@Pass1";
const DAY = 86_400_000;
const istDay = (offset = 0) => new Date(Date.now() + 5.5 * 3_600_000 + offset * DAY).toISOString().slice(0, 10);
/** Noon in India, `offset` days from today. */
const noon = (offset: number, minute = 0) => new Date(Date.parse(`${istDay(offset)}T12:00:00+05:30`) + minute * 60_000).toISOString();

async function call(method: string, route: string, uid: string, payload?: unknown) {
  const response = await realFetch(`${base}${route}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token(uid)}` }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { /* CSV */ }
  return { status: response.status, body, text };
}

const einvoice = (invoiceId: string, invoiceNumber: string) => ({
  invoiceId, invoiceNumber, invoiceDate: istDay(), documentType: "Tax invoice", supplyType: "inter",
  seller: { name: "Shree Traders", gstin: SELLER, address: "12 Market Yard, Pune", state: "Maharashtra", pincode: "411001" },
  buyer: { name: "Krishna Steels", gstin: "24AAACR5055K1ZD", address: "Plot 4, GIDC, Ahmedabad", state: "Gujarat", pincode: "382445" },
  lines: [{ description: "Steel coil", hsn: "7208", quantity: "10", unit: "Nos", unitPricePaise: 100_000, grossPaise: 1_000_000, taxablePaise: 1_000_000, taxRate: 18 }],
  transport: { transporterName: "", transporterId: "", vehicleNumber: "MH12AB1234", mode: "Road", distanceKm: "700" },
  totals: { taxable: 1_000_000, tax: 180_000, total: 1_180_000 },
});

before(async () => {
  const gstinapi = await serve(async (req, res) => {
    const body = await read(req);
    const mode = next;
    if (req.url === "/v1/einvoice/credentials/test") return json(res, 200, body["einv_username"] === "WRONG_API_X" ? { success: true, valid: false, message: "Invalid login credentials", error_code: "108" } : { success: true, valid: true });
    if (req.url === "/v1/einvoice") {
      next = "ok";
      if (mode === "refuse") return json(res, 400, { success: false, error: "Invalid HSN code(s)", error_code: "2265" });
      if (mode === "login") return json(res, 400, { success: false, error: "Invalid login credentials", error_code: "108" });
      left -= 3;
      return json(res, 200, { success: true, credits_remaining: left, irn: "ab".repeat(32), ack_no: "112610000000001", ack_date: "2026-12-29 10:30:00", doc_no: body["payload"].DocDtls.No, qr_code_image: "eyJ", ewaybill_status: "not_requested", ewaybill_no: null, already_existed: false });
    }
    return json(res, 404, { success: false });
  });
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-admin-records-")),
    FIREBASE_PROJECT_ID: PROJECT,
    SUPER_ADMIN_EMAILS: "boss@example.com",
    EWB_PROVIDER: "gstinapi",
    GSTINAPI_KEY: "gak_records_key",
    GSTINAPI_BASE_URL: gstinapi,
    EWB_CREDENTIALS_SECRET: "records-secret-0123456789",
    WALLET_START_CREDITS: "60",
    EINVOICE_TEST_MODE: "false",
  });
  const { setDirectory } = await import("../src/lib/admin-directory");
  setDirectory(directory);
  store = await import("../src/lib/store");
  analysisLib = await import("../src/lib/admin-analysis");
  const { default: app } = await import("../src/app");
  const api = app.listen(0, "127.0.0.1");
  servers.push(api);
  await new Promise((resolve) => api.once("listening", resolve));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api`;

  // Shop A: two products (one with variants, one left out of the catalogue), a service, a link and two orders.
  const at = noon(-1);
  const record = (data: Record<string, unknown>) => ({ id: String(data["id"]), updatedAt: at, data });
  assert.equal((await call("POST", "/sync", "shopaaa1", { collections: {
    business: [{ id: "profile", updatedAt: at, data: { name: "Shree Traders", gstin: SELLER, phone: "9000000001" } }],
    products: [
      record({ id: "p1", name: "Elbow", hsn: "3917", unit: "NOS", taxRate: 18, unitPricePaise: 5_000, photoAt: at, variants: [{ id: "v1", name: "20 mm", unitPricePaise: 5_000 }, { id: "v2", name: "25 mm", unitPricePaise: 6_000 }] }),
      record({ id: "p2", name: "Pipe", hsn: "3917", unit: "MTR", taxRate: 18, unitPricePaise: 11_800, rateIncludesTax: true, hideInCatalogue: true }),
      record({ id: "p3", name: "Fitting work", hsn: "9954", unit: "NOS", taxRate: 18, unitPricePaise: 50_000, kind: "service" }),
    ],
  } })).status, 200);
  assert.equal((await call("POST", "/sync", "shopbbb1", { collections: { products: [record({ id: "q1", name: "Tiles", hsn: "6907", unit: "BOX", taxRate: 18, unitPricePaise: 40_000 })] } })).status, 200);
  const order = (id: string, number: number, extra: Record<string, unknown>) => ({ id, updatedAt: at, receivedAt: at, data: {
    id, number, createdAt: noon(-1, number), updatedAt: at, status: "new", firmGstin: SELLER, rates: true, via: "link",
    customer: { name: "Asha Patel", mobile: "9876501234", gstin: "24AAACR5055K1ZD", firmName: "Asha Stores", address: "Station Road", state: "Gujarat", pincode: "360001" },
    lines: [{ productId: "p1", variantId: "v1", name: "Elbow", variant: "20 mm", unit: "NOS", hsn: "3917", taxRate: 18, ratePaise: 5_000, pack: "Box", perPack: 10, count: 2, quantity: 20 }, { productId: "p2", name: "Pipe", unit: "MTR", hsn: "3917", taxRate: 18, ratePaise: 11_800, rateIncludesTax: true, count: 1, quantity: 1 }],
    ...extra,
  } });
  await store.withWorkspace("shopaaa1", (workspace) => {
    workspace.catalogueLinks = [{ token: "SECRETTOKEN123", firmGstin: SELLER, rates: true, orders: "anyone", createdAt: at, updatedAt: at }] as typeof workspace.catalogueLinks;
    workspace.sync["orders"] = { o1: order("o1", 1, { invoiceId: "inv9", documentType: "Tax invoice", status: "done" }), o2: order("o2", 2, {}), o3: order("o3", 3, { status: "rejected" }) } as (typeof workspace.sync)[string];
  }, { sync: { keys: ["orders/o1", "orders/o2", "orders/o3"] } });

  // Money: a plan paid on Google Play yesterday, an old credit sale two days ago; a test purchase and an unpaid one count for nothing.
  const purchase = (id: string, extra: Partial<CreditPurchase>): CreditPurchase => ({ id, provider: "play", credits: 0, amountPaise: 39_900, status: "paid", createdAt: at, paidAt: noon(-1), ...extra });
  await store.withWorkspace("shopbbb1", (workspace) => {
    const plan = { id: "standard", name: "Standard", period: "month" as const };
    workspace.purchases["g1"] = purchase("g1", { plan });
    workspace.purchases["g2"] = purchase("g2", { credits: 100, amountPaise: 10_000, provider: "razorpay", paidAt: noon(-2) });
    workspace.purchases["g3"] = purchase("g3", { plan, provider: "sandbox", amountPaise: 99_900 });
    workspace.purchases["g4"] = purchase("g4", { plan, status: "created", paidAt: undefined });
  });

  // API calls two days ago and yesterday.
  const log = (offset: number, minute: number, operation: string, outcome: string, extra: Record<string, unknown> = {}) =>
    store.appendLog("api_calls", { at: noon(offset, minute), provider: "gstinapi", operation, outcome, httpStatus: 200, durationMs: 500, attempt: 1, workspaceId: "shopaaa1", ...extra } as LogRecord);
  await log(-2, 1, "ewb_generate", "ok", { ewbNumber: "171000000001", creditsRemaining: 900 });
  await log(-2, 2, "ewb_generate", "ok", { ewbNumber: "171000000001" }); // the same bill returned again: free
  await log(-2, 3, "ewb_cancel", "ok");
  await log(-2, 4, "gstin_lookup", "ok");
  await log(-2, 5, "gstin_lookup", "not_found");
  await log(-2, 6, "credentials_test", "ok");
  await log(-2, 7, "ewb_generate", "timeout");
  await log(-2, 8, "einv_generate", "ok", { testMode: true });
  await log(-2, 9, "ewb_part_b", "ok", { creditsRemaining: 890 });
  await store.appendLog("api_calls", { at: noon(-2, 10), provider: "google", operation: "distance", outcome: "ok", httpStatus: 200, durationMs: 90, attempt: 1 } as LogRecord);
  await log(-1, 1, "einv_generate", "ok");
});
after(() => { for (const server of servers) server.close(); });

describe("products, catalogue links and orders in the admin panel", () => {
  it("counts who added products, who shares a catalogue and who got orders", async () => {
    const { status, body, text } = await call("GET", "/admin/catalogues?fresh=1", "boss");
    assert.equal(status, 200, text);
    assert.deepEqual(body.summary, { accounts: 7, withProducts: 2, products: 4, withLink: 1, linksOpen: 1, withOrders: 1, orders: 3, ordersNew: 1, ordersConverted: 1, ordersPaise: 2 * (118_000 + 11_800) });
    const shop = body.items.find((row: { uid: string }) => row.uid === "shopaaa1");
    assert.equal(shop.businessName, "Shree Traders");
    assert.deepEqual([shop.products, shop.services, shop.variants, shop.withPhoto, shop.inCatalogue, shop.orders, shop.ordersRejected], [2, 1, 2, 1, 2, 3, 1]);
    assert.equal(shop.links[0].orders, "anyone");
    assert.ok(!text.includes("SECRETTOKEN123"), "the link's token never leaves the server");
    const without = await call("GET", "/admin/catalogues?has=nolink", "boss");
    assert.deepEqual(without.body.items.map((row: { uid: string }) => row.uid), ["shopbbb1"]);
  });

  it("lists customers' orders with their items, and hides customers from roles without personal data", async () => {
    const range = `from=${encodeURIComponent(noon(-3))}&to=${encodeURIComponent(noon(1))}`;
    const all = await call("GET", `/admin/orders?${range}`, "sup");
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.body.items.map((row: { number: number; status: string }) => [row.number, row.status]), [[3, "rejected"], [2, "new"], [1, "converted"]]);
    assert.equal(all.body.items[1].customerFirm, "Asha Stores");
    assert.equal(all.body.summary.valuePaise, 2 * 129_800);
    assert.equal((await call("GET", `/admin/orders?${range}&status=new`, "sup")).body.total, 1);
    assert.equal((await call("GET", `/admin/orders?${range}&q=9876501234`, "sup")).body.total, 3);
    assert.equal((await call("GET", `/admin/orders?from=${encodeURIComponent(noon(0))}&to=${encodeURIComponent(noon(1))}`, "sup")).body.total, 0, "outside the period");
    const one = await call("GET", "/admin/orders/shopaaa1/o1", "sup");
    assert.equal(one.body.order.documentType, "Tax invoice");
    assert.deepEqual(one.body.order.lines.map((line: { name: string; quantity: number; pack: string }) => [line.name, line.quantity, line.pack]), [["Elbow", 20, "Box"], ["Pipe", 1, ""]]);
    for (const route of [`/admin/orders?${range}`, "/admin/orders/shopaaa1/o1", "/admin/users/shopaaa1/shop", "/admin/catalogues"]) {
      const masked = await call("GET", route, "tec");
      assert.equal(masked.status, 200, masked.text);
      for (const secret of ["Asha", "9876501234", "24AAACR5055K1ZD", SELLER, "shopaaa1@example.com", "Station Road"]) assert.ok(!masked.text.includes(secret), `${route} shows ${secret} to a technical admin`);
    }
    assert.equal((await call("GET", "/admin/orders/shopaaa1/nope", "sup")).status, 404);
    assert.equal((await call("GET", "/admin/orders", "shopaaa1")).status, 403);
  });

  it("shows one user's products, links and orders", async () => {
    const { body } = await call("GET", "/admin/users/shopaaa1/shop", "boss");
    assert.deepEqual(body.products.map((row: { name: string }) => row.name).sort(), ["Elbow", "Fitting work", "Pipe"]);
    assert.equal(body.products.find((row: { name: string }) => row.name === "Pipe").inCatalogue, false);
    assert.equal(body.orders.length, 3);
    assert.equal(body.shop.links.length, 1);
    assert.equal((await call("GET", "/admin/users/shopccc1/shop", "boss")).status, 200);
  });
});

describe("e-invoices and their API logins in the admin panel", () => {
  it("keeps every try of an e-invoice login with its username, never the password", async () => {
    assert.equal((await call("PUT", "/einvoice-credentials", "shopaaa1", { gstin: SELLER, username: "WRONG_API_X", password: PASSWORD })).status, 400);
    assert.equal((await call("PUT", "/einvoice-credentials", "shopaaa1", { gstin: SELLER, username: "SHREE_API_123", password: PASSWORD })).status, 200);
    const made = await call("POST", "/einvoice/generate", "shopaaa1", { idempotencyKey: "rec-einv-1", input: einvoice("e1", "E-001"), withEwb: false });
    assert.equal(made.status, 201, made.text);
    next = "refuse";
    assert.equal((await call("POST", "/einvoice/generate", "shopaaa1", { idempotencyKey: "rec-einv-2", input: einvoice("e2", "E-002"), withEwb: false })).status, 422);
    next = "login";
    assert.equal((await call("POST", "/einvoice/generate", "shopaaa1", { idempotencyKey: "rec-einv-3", input: einvoice("e3", "E-003"), withEwb: false })).status, 422);

    const { status, body, text } = await call("GET", "/admin/einvoice-logins?days=30&fresh=1", "boss");
    assert.equal(status, 200, text);
    assert.deepEqual(body.rows.map((row: Record<string, unknown>) => [row["username"], row["outcome"], row["via"], row["source"]]), [
      ["SHREE_API_123", "refused", "einvoice", "einvoice"],
      ["SHREE_API_123", "valid", "save", "einvoice"],
      ["WRONG_API_X", "refused", "save", "einvoice"],
    ], "each try once: the audit trail's copy of a recorded try is left out");
    assert.equal(body.rows[2].password.length, PASSWORD.length);
    assert.match(body.rows[2].verdict, /username/i, "worked out once the GSTIN logged in");
    assert.deepEqual(body.logins.map((row: Record<string, unknown>) => [row["username"], row["status"], row["tries"], row["refused"]]), [["SHREE_API_123", "refused", 3, 2]]);
    assert.equal(body.summary.stuck, 1);
    for (const role of ["boss", "tec"]) {
      const seen = (await call("GET", "/admin/einvoice-logins", role)).text + (await call("GET", "/admin/users/shopaaa1", role)).text;
      assert.ok(!seen.includes(PASSWORD) && !/passHash|userHash|passwordEnc/.test(seen), "no password, hash or stored login");
    }
    const masked = await call("GET", "/admin/einvoice-logins", "tec");
    assert.ok(!masked.text.includes("SHREE_API_123") && !masked.text.includes(SELLER));
    // The e-way bill login checks are untouched.
    assert.equal((await call("GET", "/admin/login-checks?days=30", "boss")).body.rows.length, 0);
  });

  it("shows tries from before they were recorded, from the account's audit trail", async () => {
    await store.withWorkspace("shopbbb1", (workspace) => {
      workspace.audit.push({ id: "old1", at: noon(-5), actor: "u", action: "einvoice.credentials.save", targetId: SELLER, outcome: "refused" } as (typeof workspace.audit)[number]);
    });
    const { body } = await call("GET", "/admin/users/shopbbb1", "boss");
    assert.deepEqual(body.einvoiceTries.map((row: Record<string, unknown>) => [row["gstin"], row["username"], row["outcome"], row["password"]]), [[SELLER, null, "refused", null]]);
  });

  it("lists e-invoices with their state, and one with its calls", async () => {
    const { body, text } = await call("GET", "/admin/einvoices?fresh=1", "boss");
    assert.deepEqual(body.items.map((row: Record<string, unknown>) => [row["invoiceNumber"], row["state"]]).sort(), [["E-001", "generated"], ["E-002", "rejected"], ["E-003", "rejected"]]);
    assert.ok(!/holdId|idempotencyKey|signedQr/.test(text));
    assert.deepEqual([body.summary.generated, body.summary.refused, body.summary.users, body.summary.valuePaise], [1, 2, 1, 1_180_000]);
    assert.equal((await call("GET", "/admin/einvoices?state=generated&q=krishna", "boss")).body.total, 1);
    const id = body.items.find((row: { invoiceNumber: string }) => row.invoiceNumber === "E-001").id;
    const one = await call("GET", `/admin/einvoices/shopaaa1/${id}`, "boss");
    assert.equal(one.body.einvoice.irn, "ab".repeat(32));
    assert.equal(one.body.einvoice.userEmail, "shopaaa1@example.com");
    assert.equal(one.body.apiCalls.length, 1);
    assert.equal(one.body.apiCalls[0].creditsRemaining, 4997, "gstinapi.in's balance is kept with the call");
    const masked = await call("GET", `/admin/einvoices/shopaaa1/${id}`, "tec");
    assert.ok(!masked.text.includes("Krishna") && !masked.text.includes(SELLER));
    assert.equal((await call("GET", "/admin/users/shopaaa1", "boss")).body.einvoices.length, 3);
  });
});

describe("trial to paid in the admin panel", () => {
  it("reads trials, payment steps, app opens and orders, and hides people and money from the roles that may not see them", async () => {
    const trial = { startedAt: noon(-6), endsAt: noon(24), had: { parties: 0, products: 0 } };
    for (const uid of ["shopaaa1", "shopbbb1"]) {
      await store.withWorkspace(uid, (workspace) => { workspace.plan = { id: "trial", startedAt: trial.startedAt, endsAt: trial.endsAt, trial, usage: { period: "trial", ewb: 0, einvoice: 0, orders: 0 }, history: [] }; });
    }
    assert.equal((await call("POST", "/activity/payment", "shopaaa1", { step: "checkout_opened", note: "Google Play plan_standard monthly" })).status, 204);
    const { status, body, text } = await call("GET", "/admin/bi/trials?fresh=1", "boss");
    assert.equal(status, 200, text);
    assert.deepEqual([body.kpis.trials, body.kpis.paid, body.kpis.paidPaise], [2, 1, 39_900]);
    assert.equal(body.features.find((row: { label: string }) => /customer order/.test(row.label)).trials, 1, "orders are read for accounts with a link");
    assert.deepEqual(body.calls.rows.map((row: Record<string, unknown>) => [row["uid"], row["phone"], row["reasons"], row["checkoutPlan"]]), [["shopaaa1", "9000000001", ["checkout"], "Standard"]]);
    const masked = await call("GET", "/admin/bi/trials", "tec");
    assert.equal(masked.status, 200, masked.text);
    assert.equal(masked.body.calls.rows.length, 1);
    for (const secret of ["9000000001", "Shree Traders", SELLER, "shopaaa1@example.com", "paidPaise"]) assert.ok(!masked.text.includes(secret), `shows ${secret} to a technical admin`);
    assert.equal((await call("GET", "/admin/bi/trials", "shopaaa1")).status, 403);
  });
});

describe("analysis: API credits, money and profit by day", () => {
  const range = () => `from=${encodeURIComponent(noon(-2))}&to=${encodeURIComponent(noon(0, 700))}`;

  it("prices each call and takes the cost from the money received that day", async () => {
    const { status, body, text } = await call("GET", `/admin/analysis?${range()}&fresh=1`, "fin");
    assert.equal(status, 200, text);
    const [before, yesterday, today] = body.days;
    // Bill 3 (its repeat free) + cancel 2 + two lookups 2 + Part-B 3; the login check, time-out, test IRN and Google call cost nothing.
    assert.equal(before.credits, 10);
    assert.deepEqual([before.costPaise, before.creditSalesPaise, before.subscriptionPaise, before.profitPaise, before.balance], [500, 10_000, 0, 9_500, 890]);
    assert.deepEqual([yesterday.credits, yesterday.subscriptions, yesterday.subscriptionPaise, yesterday.profitPaise], [3, 1, 39_900, 39_750]);
    // Today: one IRN 3, one refused document 1 (from 26 Dec 2026), one refused login 0.
    assert.deepEqual([today.credits, today.costPaise, today.moneyPaise, today.profitPaise], [4, 200, 0, -200]);
    assert.deepEqual([body.totals.credits, body.totals.costPaise, body.totals.moneyPaise, body.totals.profitPaise], [17, 850, 49_900, 49_050]);
    assert.deepEqual(body.plans, [{ plan: "Standard", period: body.plans[0].period, count: 1, paise: 39_900 }]);
    assert.equal(body.operations.reduce((sum: number, row: { credits: number }) => sum + row.credits, 0), 17);
    assert.equal(body.creditPaise, 50);
  });

  it("keeps a finished day's count, and shows today live", async () => {
    const kept = await store.readDoc<{ paid: Record<string, number> }>("api_days", istDay(-2));
    assert.equal(kept?.paid["ewb_generate"], 1);
    assert.equal(await store.readDoc("api_days", istDay()), null, "today is not kept until it is over");
  });

  it("does not guess a day older than the log", async () => {
    const old = await analysisLib.analysis({ from: noon(-200), to: noon(-199) }, { workspaces: new Map(), builtAt: noon(0) });
    assert.deepEqual(old.days.map((day) => [day.credits, day.profitPaise]), [[null, null], [null, null]]);
    assert.equal(old.totals.unknownDays, 2);
  });

  it("charges for refused documents only from the day gstinapi.in does", () => {
    const refused: LogRecord[] = [{ at: "2026-12-20T06:00:00.000Z", provider: "gstinapi", operation: "ewb_generate", outcome: "rejected", errorCode: "235", errorMessage: "Invalid HSN" }];
    assert.equal(analysisLib.creditsOf(analysisLib.useOfDay("2026-12-25", refused)), 0);
    assert.equal(analysisLib.creditsOf(analysisLib.useOfDay("2026-12-26", refused)), 1);
  });

  it("is for the roles that see money, in the panel and as CSV", async () => {
    for (const role of ["sup", "tec"]) assert.equal((await call("GET", `/admin/analysis?${range()}`, role)).status, 403);
    const csv = await call("GET", `/admin/export/analysis?${range()}`, "fin");
    assert.equal(csv.status, 200, csv.text);
    assert.ok(csv.text.split("\n").length >= 4);
    for (const report of ["einvoices", "catalogues", "orders"]) assert.equal((await call("GET", `/admin/export/${report}?${range()}`, "fin")).status, 200, report);
  });
});
