import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { PlayOrder, PlaySubscription } from "../src/lib/play-billing";

/**
 * Subscription plans (lib/plans.ts, lib/account-plan.ts, routes/plan.ts): the free trial, what each plan holds, and
 * Google Play. Against the real routes and gstinapi.in adapter with a local mock of gstinapi.in, and a made-up Google
 * Play. Sandbox auth (x-workspace-id), JSON-file store.
 */

let gstinServer: Server;
let apiServer: Server;
let base = "";
let reject = false;
let counter = 0;
let store: typeof import("../src/lib/store");
let plans: typeof import("../src/lib/plans");
let accountPlan: typeof import("../src/lib/account-plan");

/** The made-up Google Play: subscriptions by purchase token, and the tokens acknowledged. */
const google = { subscriptions: new Map<string, PlaySubscription>(), orders: new Map<string, PlayOrder>(), ordersDown: false, acknowledged: [] as string[], refuseAcknowledge: false, down: false, asked: 0 };

const json = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
/** Now as the portal writes it: "26/12/2026 05:30:00 PM", India time. */
const portalNow = () => {
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(now.getUTCDate())}/${two(now.getUTCMonth() + 1)}/${now.getUTCFullYear()} ${two(now.getUTCHours() % 12 || 12)}:${two(now.getUTCMinutes())}:00 ${now.getUTCHours() < 12 ? "AM" : "PM"}`;
};
const readBody = (req: IncomingMessage) => new Promise<Record<string, any>>((resolve) => {
  let data = "";
  req.on("data", (chunk) => (data += chunk));
  req.on("end", () => resolve(data ? JSON.parse(data) : {}));
});

before(async () => {
  gstinServer = createServer(async (req, res) => {
    const body = await readBody(req);
    if (req.url?.endsWith("/credentials/test")) return json(res, 200, { success: true, valid: true });
    if (req.url?.endsWith("/cancel")) return json(res, 200, { success: true, cancel_date: "18/12/2026 11:00:00 AM" });
    const refused = reject;
    reject = false;
    if (refused) return json(res, 400, { success: false, error: "Invalid HSN", error_code: "235" });
    const n = ++counter;
    if (req.url === "/v1/ewaybill") return json(res, 200, { success: true, data: { ewaybill_no: String(181000000000 + n), ewaybill_date: portalNow(), valid_upto: "14/10/2027 11:59:00 PM", already_existed: false } });
    if (req.url === "/v1/einvoice") return json(res, 200, { success: true, irn: String(n).padStart(64, "a"), ack_no: String(n), ack_date: "2026-12-18 12:00:00", doc_no: body["payload"].DocDtls.No, qr_code_image: "eyJhbGciOiJSUzI1NiJ9.eyJJcm4iOiJ0ZXN0In0.c2ln", signed_invoice: "a.b.c", ...(body["payload"].EwbDtls ? { ewaybill_status: "generated", ewaybill_no: String(181000000000 + n), ewaybill_date: "2026-12-18 12:00:00", ewaybill_valid_upto: "2027-12-19 23:59:00" } : { ewaybill_status: "not_requested" }), already_existed: false });
    return json(res, 404, { success: false, error: "not found" });
  });
  await new Promise<void>((resolve) => gstinServer.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-plan-")),
    EWB_PROVIDER: "gstinapi",
    GSTINAPI_KEY: "gak_test",
    GSTINAPI_BASE_URL: `http://127.0.0.1:${(gstinServer.address() as AddressInfo).port}`,
    EWB_CREDENTIALS_SECRET: "test-secret-0123456789",
    WALLET_START_CREDITS: "0",
    WELCOME_CREDITS: "10",
    PLAY_BILLING_ENABLED: "true",
    EINVOICE_TEST_MODE: "false",
  });
  delete process.env["FIREBASE_PROJECT_ID"];
  const { default: app } = await import("../src/app");
  store = await import("../src/lib/store");
  plans = await import("../src/lib/plans");
  accountPlan = await import("../src/lib/account-plan");
  const { setPlayApi } = await import("../src/lib/play-billing");
  setPlayApi({
    getProductPurchase: async () => { throw new Error("not used"); },
    consume: async () => undefined,
    getSubscription: async (_package, token) => {
      google.asked += 1;
      if (google.down) throw new Error("Google is down");
      const found = google.subscriptions.get(token);
      if (!found) throw Object.assign(new Error("unknown token"), { status: 404 });
      return structuredClone(found);
    },
    getOrder: async (_package, orderId) => {
      if (google.ordersDown) throw Object.assign(new Error("no access to orders"), { status: 403 });
      const found = google.orders.get(orderId);
      if (!found) throw Object.assign(new Error("unknown order"), { status: 404 });
      return structuredClone(found);
    },
    acknowledgeSubscription: async (_package, _product, token) => {
      if (google.refuseAcknowledge) throw new Error("try later");
      google.acknowledged.push(token);
      google.subscriptions.get(token)!.acknowledgementState = "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
    },
  });
  apiServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => apiServer.once("listening", resolve));
  base = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}/api`;
});
after(() => { apiServer.close(); gstinServer.close(); });
beforeEach(() => { google.refuseAcknowledge = false; google.down = false; google.ordersDown = false; });

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
function withCheckDigit(first14: string) {
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(first14[index]!) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36];
}
let seq = 0;
/** An account whose GSTIN no other account has, with its portal login saved. */
async function account(gstin = withCheckDigit(`27ABCDE${String(++seq).padStart(4, "0")}F1Z`)) {
  const device = `wsplan${Date.now().toString(36)}${++seq}xx`;
  /** The test server's name for the account of this device. */
  const id = `sbx_${device}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, { method, headers: { "x-workspace-id": device, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const login = async () => {
    const saved = await call("PUT", "/ewb-credentials", { gstin, username: "SHOP2020_API_ABC", password: "secret" });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return saved.body;
  };
  let bills = 0;
  const invoice = (n: number) => ({
    invoiceId: `inv${n}`, invoiceNumber: `INV-${id.slice(-6)}-${n}`, invoiceDate: new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10), documentType: "Tax invoice", supplyType: "inter",
    seller: { name: "Shree Traders", gstin, address: "12 Market Yard, Pune", state: "Maharashtra", pincode: "411001" },
    buyer: { name: "Krishna Steels", gstin: "24AAACR5055K1ZD", address: "Plot 4, GIDC, Ahmedabad", state: "Gujarat", pincode: "382445" },
    lines: [{ description: "Steel coil", hsn: "7208", quantity: "10", unit: "Nos", unitPricePaise: 2_500_000, grossPaise: 25_000_000, taxablePaise: 25_000_000, taxRate: 18 }],
    transport: { transporterName: "", transporterId: "", vehicleNumber: "MH12AB1234", mode: "Road", distanceKm: "700" },
    totals: { taxable: 25_000_000, tax: 4_500_000, total: 29_500_000 },
  });
  const ewb = () => { const n = ++bills; return call("POST", "/ewb/generate", { idempotencyKey: `key-${id}-${n}`, input: invoice(n) }); };
  const einvoice = (withEwb = false) => { const n = ++bills; return call("POST", "/einvoice/generate", { idempotencyKey: `einv-${id}-${n}`, input: invoice(n), withEwb }); };
  const plan = async () => (await call("GET", "/plan")).body;
  const take = async (planId: string, period = "month") => { const result = await call("POST", "/plan/test", { planId, period }); assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body; };
  const change = (edit: (workspace: import("../src/lib/store").Workspace) => void) => store.withWorkspace(id, (workspace) => { edit(workspace); });
  return { id, gstin, call, login, ewb, einvoice, plan, take, change };
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();

describe("Plans", () => {
  it("are those of the owner's sheet", () => {
    const row = (id: string) => plans.planById(id)!;
    assert.deepEqual(row("trial").limits, { invoices: 20, parties: 20, companies: 1, products: 50, ewb: 5, einvoice: 5, catalogue: 10, orders: 10, stock: false });
    const sheet: [string, number, number | null, number | null, number | null, number | null, boolean, number, number, number][] = [
      // plan, companies, e-way bills, e-invoices, catalogue, orders, stock, 1 month, 6 months, 1 year
      ["basic", 1, 0, 0, 50, 0, false, 49, 249, 499],
      ["basic_plus", 1, 20, 0, 50, 0, false, 149, 799, 1499],
      ["standard", 1, 20, 20, 300, null, true, 299, 1499, 2999],
      ["pro", 1, 50, 50, 500, null, true, 399, 1999, 3999],
      ["enterprise", 1, 200, 200, null, null, true, 999, 4999, 9999],
    ];
    assert.equal(plans.PLANS.length, sheet.length);
    for (const [id, companies, ewb, einvoice, catalogue, orders, stock, month, half, year] of sheet) {
      assert.deepEqual(row(id).limits, { invoices: null, parties: null, products: null, companies, ewb, einvoice, catalogue, orders, stock }, id);
      assert.deepEqual(row(id).prices, { month: month * 100, half: half * 100, year: year * 100 }, id);
    }
  });

  it("name the next dearer plan that has more, not one that has just as much", () => {
    const next = (id: Parameters<typeof plans.planWithMore>[0], feature: Parameters<typeof plans.planWithMore>[1]) => plans.planWithMore(id, feature)?.id;
    assert.deepEqual([next("trial", "ewb"), next("basic", "ewb"), next("basic_plus", "ewb"), next("standard", "ewb"), next("pro", "ewb"), next("enterprise", "ewb")], ["basic_plus", "basic_plus", "pro", "pro", "enterprise", undefined]);
    assert.deepEqual([next("trial", "catalogue"), next("basic", "catalogue"), next("basic_plus", "catalogue")], ["basic", "standard", "standard"]);
    assert.deepEqual([next("trial", "orders"), next("basic_plus", "orders"), next("standard", "orders")], ["standard", "standard", undefined]);
    assert.deepEqual([next("trial", "einvoice"), next("basic_plus", "einvoice"), next("standard", "einvoice")], ["standard", "standard", "pro"]);
  });

  it("add months by the calendar in India", () => {
    assert.equal(accountPlan.addMonths("2026-12-26T06:00:00.000Z", 1), "2027-01-26T06:00:00.000Z");
    assert.equal(accountPlan.addMonths("2027-01-31T06:00:00.000Z", 1), "2027-02-28T06:00:00.000Z");
    assert.equal(accountPlan.addMonths("2026-08-31T06:00:00.000Z", 6), "2027-02-28T06:00:00.000Z");
    // 1 Jan 01:00 in India is still 31 Dec in UTC.
    assert.equal(accountPlan.addMonths("2026-12-31T19:30:00.000Z", 1), "2027-01-31T19:30:00.000Z");
  });
});

describe("Free trial", () => {
  it("starts when an app with plans first asks, once, and leaves what was saved before out of the count", async () => {
    const user = await account();
    const at = new Date().toISOString();
    await user.call("POST", "/sync", { collections: { parties: [{ id: "a", updatedAt: at, data: { name: "A" } }, { id: "b", updatedAt: at, data: { name: "B" }, deleted: true }], products: [{ id: "p", updatedAt: at, data: { name: "P" } }] } });
    const first = await user.plan();
    assert.equal(first["state"], "trial");
    assert.equal(first["plan"].id, "trial");
    assert.deepEqual(first["trial"].had, { parties: 1, products: 1 });
    assert.equal(first["endsAt"], accountPlan.addMonths(first["startedAt"], 1));
    assert.equal(first["trialPlan"].limits.ewb, 5);
    assert.equal(first["plans"].length, 5);
    assert.equal(first["plans"][1].playProduct, "plan_basic_plus");
    assert.equal((await user.plan())["startedAt"], first["startedAt"]);
  });

  it("holds 5 e-way bills; a refused one is not counted, and no credits are taken", async () => {
    const user = await account();
    await user.plan();
    assert.equal((await user.login())["welcomeCredits"], 0);
    reject = true;
    assert.equal((await user.ewb()).status, 422);
    assert.equal((await user.plan())["usage"].ewb, 0);
    for (let n = 0; n < 5; n++) assert.equal((await user.ewb()).status, 201);
    assert.equal((await user.plan())["usage"].ewb, 5);
    const sixth = await user.ewb();
    assert.equal(sixth.status, 402);
    assert.equal(sixth.body["error"], "plan_limit");
    assert.equal(sixth.body["feature"], "ewb");
    assert.equal((await user.call("GET", "/wallet")).body["balance"], 0);
  });

  it("holds 5 e-invoices, counted apart from the e-way bills made with them", async () => {
    const user = await account();
    await user.plan();
    await user.login();
    const both = await user.einvoice(true);
    assert.equal(both.status, 201, JSON.stringify(both.body));
    assert.deepEqual((await user.plan())["usage"], { ewb: 1, einvoice: 1, orders: 0 });
    for (let n = 0; n < 4; n++) assert.equal((await user.einvoice()).status, 201);
    const sixth = await user.einvoice();
    assert.equal(sixth.status, 402);
    assert.equal(sixth.body["feature"], "einvoice");
    assert.deepEqual((await user.plan())["usage"], { ewb: 1, einvoice: 5, orders: 0 });
  });

  it("counts neither when the e-way bill of an e-invoice has no room", async () => {
    const user = await account();
    await user.plan();
    await user.login();
    await user.change((workspace) => { workspace.plan!.usage.ewb = 5; });
    const result = await user.einvoice(true);
    assert.equal(result.status, 402);
    assert.equal(result.body["feature"], "ewb");
    assert.deepEqual((await user.plan())["usage"], { ewb: 5, einvoice: 0, orders: 0 });
  });

  it("gives its free bills to a GSTIN's first account only", async () => {
    const first = await account();
    await first.plan();
    await first.login();
    const second = await account(first.gstin);
    await second.plan();
    await second.login();
    const refused = await second.ewb();
    assert.equal(refused.status, 402);
    assert.match(refused.body["message"], /another account/);
    await second.take("standard");
    assert.equal((await second.ewb()).status, 201);
  });

  it("ends after a month: nothing new, but bills already made can still be cancelled", async () => {
    const user = await account();
    await user.plan();
    await user.login();
    const bill = await user.ewb();
    await user.change((workspace) => { workspace.plan!.endsAt = day(-1); });
    assert.equal((await user.plan())["state"], "ended");
    const refused = await user.ewb();
    assert.equal(refused.status, 402);
    assert.equal(refused.body["error"], "plan_ended");
    const cancelled = await user.call("POST", `/ewb/${bill.body["ewb"].id}/actions`, { action: "cancel", reason: "Data entry mistake" });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  });

  it("does not touch accounts used only from older apps or the website: they pay with credits", async () => {
    const user = await account();
    assert.equal((await user.login())["welcomeCredits"], 10);
    assert.equal((await user.ewb()).body["balance"], 5);
    assert.equal((await user.call("GET", "/subscription")).status, 200);
    assert.equal((await store.peekWorkspace(user.id))?.plan, undefined);
  });
});

describe("Paid plans", () => {
  it("without e-way bills refuse them and name the plan that has them", async () => {
    const user = await account();
    await user.login();
    await user.take("basic");
    const refused = await user.ewb();
    assert.equal(refused.status, 402);
    assert.equal(refused.body["error"], "plan_feature");
    assert.match(refused.body["message"], /from the Basic\+ plan/);
    await user.take("basic_plus");
    const without = await user.einvoice();
    assert.equal(without.body["error"], "plan_feature");
    assert.match(without.body["message"], /from the Standard plan/);
  });

  it("Standard makes 20 e-invoices a month, then names Pro", async () => {
    const user = await account();
    await user.login();
    await user.take("standard");
    assert.equal((await user.einvoice()).status, 201);
    await user.change((workspace) => { workspace.plan!.usage.einvoice = 19; });
    assert.equal((await user.einvoice()).status, 201);
    const full = await user.einvoice();
    assert.equal(full.body["error"], "plan_limit");
    assert.match(full.body["message"], /All 20 e-invoices .* Take the Pro plan/);
    assert.equal((await user.plan())["usage"].einvoice, 20);
  });

  it("count a calendar month, afresh on the 1st", async () => {
    const user = await account();
    await user.login();
    await user.take("standard", "year");
    await user.change((workspace) => { workspace.plan!.usage = { period: store.currentPeriod(), ewb: 19, einvoice: 0, orders: 0 }; });
    assert.equal((await user.ewb()).status, 201);
    const full = await user.ewb();
    assert.equal(full.body["error"], "plan_limit");
    // Standard has 20 and so has Basic+: the next plan with more is Pro.
    assert.match(full.body["message"], /All 20 e-way bills .* Take the Pro plan/);
    await user.change((workspace) => { workspace.plan!.usage.period = "2020-01"; });
    assert.equal((await user.plan())["usage"].ewb, 0);
    assert.equal((await user.ewb()).status, 201);
    assert.equal((await user.plan())["usage"].ewb, 1);
  });

  it("Enterprise holds 200 of each a month; past them there is no bigger plan to take", async () => {
    const user = await account();
    await user.login();
    await user.take("enterprise");
    await user.change((workspace) => { workspace.plan!.usage = { period: store.currentPeriod(), ewb: 199, einvoice: 199, orders: 5000 }; });
    assert.equal((await user.einvoice(true)).status, 201);
    const full = await user.ewb();
    assert.equal(full.body["error"], "plan_limit");
    assert.match(full.body["message"], /All 200 e-way bills .* They start again on the 1st\.$/);
    assert.equal((await user.einvoice()).body["error"], "plan_limit");
  });

  it("let credits bought before plans pay once the plan has no room; free credits do not", async () => {
    const user = await account();
    await user.login(); // 10 free credits
    await user.take("basic");
    assert.equal((await user.plan())["oldCredits"], 0);
    assert.equal((await user.ewb()).status, 402);
    await user.change((workspace) => {
      workspace.purchases["plink_1"] = { id: "plink_1", provider: "razorpay", credits: 5, amountPaise: 500, status: "paid", createdAt: day(-9), paidAt: day(-9) };
      workspace.wallet.balance += 5;
    });
    assert.equal((await user.plan())["oldCredits"], 5);
    assert.equal((await user.ewb()).status, 201);
    assert.equal((await user.call("GET", "/wallet")).body["balance"], 10);
  });
});

describe("Catalogue and orders", () => {
  const at = new Date().toISOString();
  const seller = async (products: number) => {
    const user = await account();
    await user.call("POST", "/sync", { collections: {
      business: [{ id: "profile", updatedAt: at, data: { name: "Shree Pipes", gstin: user.gstin, state: "Maharashtra", address: "Pune", pincode: "411001" } }],
      products: Array.from({ length: products }, (_, n) => ({ id: `p${n}`, updatedAt: at, data: { id: `p${n}`, name: `Item ${String(products - n).padStart(3, "0")}`, hsn: "3917", unit: "NOS", taxRate: 18, unitPricePaise: 1000, updatedAt: at } })),
    } });
    await user.plan();
    return user;
  };
  const visit = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const order = (token: string, productId: string) => visit("POST", `/c/${token}/orders`, { customer: { name: "Asha", mobile: "9876543211", firmName: "Asha Stores", address: "Main Road", state: "Gujarat", pincode: "360311" }, lines: [{ productId, count: ++seq }] });

  it("show the first products by name that the plan holds", async () => {
    const user = await seller(14);
    const link = await user.call("POST", "/catalogue-link", { rates: true, orders: "anyone", firmGstin: user.gstin });
    assert.equal(link.status, 200, JSON.stringify(link.body));
    const token = link.body["link"].token;
    const names = (await visit("GET", `/c/${token}`)).body["products"].map((product: { name: string }) => product.name).sort();
    assert.equal(names.length, 10);
    assert.deepEqual([names[0], names[9]], ["Item 001", "Item 010"]);
    await user.take("standard");
    assert.equal((await visit("GET", `/c/${token}`)).body["products"].length, 14);
  });

  it("hold 10 orders in the trial; the owner is told with the last one", async () => {
    const user = await seller(1);
    const link = (await user.call("POST", "/catalogue-link", { rates: true, orders: "anyone", firmGstin: user.gstin })).body;
    const token = link["link"].token;
    await user.change((workspace) => { workspace.plan!.usage.orders = 8; });
    assert.equal((await order(token, "p0")).status, 201);
    const last = await order(token, "p0");
    assert.equal(last.status, 201, JSON.stringify(last.body));
    const refused = await order(token, "p0");
    assert.equal(refused.status, 403);
    assert.equal(refused.body["error"], "orders_full");
    const account = (await store.peekWorkspace(user.id))!;
    assert.match(account.notices!.at(-1)!.body, /last order your plan has room for/);
    assert.doesNotMatch(account.notices!.at(-2)!.body, /last order/);
    // The catalogue can still be looked at.
    assert.equal((await visit("GET", `/c/${token}`)).status, 200);
  });

  it("close the link in a plan without orders, and open the same link again with one that has them", async () => {
    const user = await seller(1);
    const link = (await user.call("POST", "/catalogue-link", { rates: true, orders: "anyone", firmGstin: user.gstin })).body;
    const token = link["link"].token;
    for (const id of ["basic", "basic_plus"]) {
      await user.take(id);
      assert.equal((await visit("GET", `/c/${token}`)).status, 404, id);
      const refused = await user.call("POST", "/catalogue-link", { rates: true, orders: "anyone", firmGstin: user.gstin });
      assert.equal(refused.body["error"], "plan_feature", id);
      assert.match(refused.body["message"], /from the Standard plan/, id);
    }
    await user.take("pro");
    assert.equal((await visit("GET", `/c/${token}`)).status, 200);
  });
});

describe("Google Play", () => {
  const subscription = (over: Partial<PlaySubscription> & { product?: string; base?: string; expires?: string; order?: string } = {}): PlaySubscription => {
    const { product = "plan_standard", base: basePlanId = "monthly", expires = day(30), order = `GPA.${++seq}`, ...rest } = over;
    return { subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", startTime: day(0), acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING", lineItems: [{ productId: product, expiryTime: expires, latestSuccessfulOrderId: order, autoRenewingPlan: { autoRenewEnabled: true }, offerDetails: { basePlanId } }], ...rest };
  };
  const buy = (user: Awaited<ReturnType<typeof account>>, token: string) => user.call("POST", "/plan/play", { purchaseToken: token });
  const invoices = async (user: Awaited<ReturnType<typeof account>>) => (await user.call("GET", "/wallet/invoices")).body["invoices"] as Record<string, any>[];

  it("puts the account on the plan it bought, acknowledges it and makes one invoice", async () => {
    const user = await account();
    const token = `token-buy-${user.id}`;
    google.subscriptions.set(token, subscription({ base: "six-months", expires: day(181), externalAccountIdentifiers: { obfuscatedExternalAccountId: user.id } }));
    const bought = await buy(user, token);
    assert.equal(bought.status, 200, JSON.stringify(bought.body));
    assert.deepEqual([bought.body["plan"].id, bought.body["state"], bought.body["period"], bought.body["renews"], bought.body["source"]], ["standard", "active", "half", true, "play"]);
    assert.deepEqual(google.acknowledged.filter((item) => item === token), [token]);
    await buy(user, token);
    await buy(user, token);
    const made = await invoices(user);
    assert.equal(made.length, 1);
    assert.equal(made[0]!["amountPaise"], 149_900);
    const { from, to, ...plan } = made[0]!["plan"];
    assert.deepEqual(plan, { id: "standard", name: "Standard", period: "half" });
    assert.deepEqual([from, to], [google.subscriptions.get(token)!.startTime, google.subscriptions.get(token)!.lineItems![0]!.expiryTime]);
    assert.equal(bought.body["history"].length, 1);
    assert.equal(google.acknowledged.filter((item) => item === token).length, 1);
    assert.equal("token" in bought.body, false);
    assert.equal(JSON.stringify(bought.body).includes(token), false);
  });

  /** An order as Google describes it: ₹units.paise paid for a month from `from`. */
  const paidOrder = (product: string, paise: number, from: string, to: string, over: Partial<PlayOrder> = {}): PlayOrder => ({
    state: "PROCESSED", createTime: from, total: { currencyCode: "INR", ...(paise >= 100 ? { units: String(Math.floor(paise / 100)) } : {}), ...(paise % 100 ? { nanos: (paise % 100) * 10_000_000 } : {}) },
    lineItems: [{ productId: product, subscriptionDetails: { basePlanId: "monthly", servicePeriodStartTime: from, servicePeriodEndTime: to } }], ...over,
  });

  it("invoices the amount Google really took, with the days it paid for", async () => {
    const user = await account();
    const [from, to] = [day(-0.01), day(30)];
    google.subscriptions.set("token-amount-1", subscription({ order: "GPA.1111-1", expires: to, startTime: from }));
    google.orders.set("GPA.1111-1", paidOrder("plan_standard", 24_950, from, to));
    assert.equal((await buy(user, "token-amount-1")).status, 200);
    const [invoice] = await invoices(user);
    assert.equal(invoice!["amountPaise"], 24_950);
    assert.equal(invoice!["paidAt"], from);
    assert.deepEqual([invoice!["plan"].from, invoice!["plan"].to], [from, to]);
    const [payment] = (await user.call("GET", "/wallet/invoices")).body["payments"];
    assert.deepEqual([payment.plan.name, payment.plan.to, payment.amountPaise], ["Standard", to, 24_950], "the payment history says what was bought");
    const { html } = (await user.call("GET", `/wallet/invoices/${invoice!["purchaseId"]}`)).body;
    assert.match(html, /Total paid[^₹]*₹249\.50/);
    assert.match(html, /Two Hundred Forty Nine Rupees and Fifty Paise Only/);
    assert.match(html, /Standard plan/);
    assert.match(html, /Plan starts/);
    const saved = Object.values((await store.peekWorkspace(user.id))!.purchases)[0]!;
    assert.deepEqual([saved.amountPaise, saved.amountSource], [24_950, undefined]);
  });

  it("uses our own price, and says so in the records, when Google does not tell the amount", async () => {
    const user = await account();
    google.ordersDown = true;
    google.subscriptions.set("token-amount-2", subscription({ order: "GPA.2222-1" }));
    assert.equal((await buy(user, "token-amount-2")).status, 200);
    const saved = Object.values((await store.peekWorkspace(user.id))!.purchases)[0]!;
    assert.deepEqual([saved.amountPaise, saved.amountSource], [29_900, "list"]);
    // Paid in another currency: our records are in rupees.
    google.ordersDown = false;
    const abroad = await account();
    google.subscriptions.set("token-amount-3", subscription({ order: "GPA.2222-2" }));
    google.orders.set("GPA.2222-2", { ...paidOrder("plan_standard", 0, day(0), day(30)), total: { currencyCode: "USD", units: "4" } });
    await buy(abroad, "token-amount-3");
    assert.deepEqual(Object.values((await store.peekWorkspace(abroad.id))!.purchases).map((item) => [item.amountPaise, item.amountSource]), [[29_900, "list"]]);
  });

  it("makes no invoice for a period that cost nothing", async () => {
    const user = await account();
    google.subscriptions.set("token-amount-4", subscription({ order: "GPA.3333-1" }));
    google.orders.set("GPA.3333-1", paidOrder("plan_standard", 0, day(0), day(30)));
    assert.equal((await buy(user, "token-amount-4")).body["state"], "active");
    assert.equal((await invoices(user)).length, 0);
  });

  it("invoices every renewal, also those paid while nobody opened the app", async () => {
    const user = await account();
    const token = "token-months-1";
    google.subscriptions.set(token, subscription({ product: "plan_basic", order: "GPA.4444-1", expires: day(1), startTime: day(-92) }));
    google.orders.set("GPA.4444-1", paidOrder("plan_basic", 4_900, day(-92), day(-62)));
    await buy(user, token);
    // Three months later: two renewals paid, one attempt refunded in between.
    google.orders.set("GPA.4444-1..0", paidOrder("plan_basic", 4_900, day(-62), day(-32)));
    google.orders.set("GPA.4444-1..1", paidOrder("plan_basic", 4_900, day(-32), day(-31), { state: "REFUNDED" }));
    google.orders.set("GPA.4444-1..2", paidOrder("plan_basic", 5_900, day(-1), day(29)));
    google.subscriptions.set(token, subscription({ product: "plan_basic", order: "GPA.4444-1..2", expires: day(29), startTime: day(-92), acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" }));
    await user.change((workspace) => { workspace.plan!.endsAt = day(-0.1); workspace.plan!.play!.checkedAt = day(-0.2); });
    assert.equal(await accountPlan.runPlanChecks(), 2);
    assert.equal(await accountPlan.runPlanChecks(), 0);
    const made = await invoices(user);
    assert.deepEqual(made.map((invoice) => [invoice["paymentId"], invoice["amountPaise"]]).sort(), [["GPA.4444-1", 4_900], ["GPA.4444-1..0", 4_900], ["GPA.4444-1..2", 5_900]]);
    const plan = await user.plan();
    assert.deepEqual([plan["state"], plan["endsAt"]], ["active", google.subscriptions.get(token)!.lineItems![0]!.expiryTime]);
    assert.deepEqual(plan["history"].map((item: Record<string, unknown>) => item["reference"]), ["GPA.4444-1..2", "GPA.4444-1..0", "GPA.4444-1"]);
  });

  it("finds the payments between two order numbers", async () => {
    const { ordersSince } = await import("../src/lib/play-billing");
    assert.deepEqual(ordersSince(null, "GPA.1"), ["GPA.1"]);
    assert.deepEqual(ordersSince("GPA.1", "GPA.1..0"), ["GPA.1..0"]);
    assert.deepEqual(ordersSince("GPA.1", "GPA.1..2"), ["GPA.1..0", "GPA.1..1", "GPA.1..2"]);
    assert.deepEqual(ordersSince("GPA.1..3", "GPA.1..4"), ["GPA.1..4"]);
    assert.deepEqual(ordersSince("GPA.1", "GPA.2..5"), ["GPA.2..5"], "another subscription: nothing in between is known");
    assert.equal(ordersSince("GPA.1", "GPA.1..40").length, 12);
  });

  it("refuses a purchase of another account, whether Google or our own record says so", async () => {
    const owner = await account();
    const other = await account();
    google.subscriptions.set("token-named-owner", subscription({ externalAccountIdentifiers: { obfuscatedExternalAccountId: owner.id } }));
    assert.equal((await buy(other, "token-named-owner")).status, 409);
    google.subscriptions.set("token-no-name", subscription());
    assert.equal((await buy(owner, "token-no-name")).status, 200);
    assert.equal((await buy(other, "token-no-name")).status, 409);
    assert.equal((await other.plan())["state"], "trial");
  });

  it("waits for a pending payment and refuses an unknown one", async () => {
    const user = await account();
    google.subscriptions.set("token-pending-1", subscription({ subscriptionState: "SUBSCRIPTION_STATE_PENDING", lineItems: [{ productId: "plan_basic", offerDetails: { basePlanId: "monthly" } }] }));
    const pending = await buy(user, "token-pending-1");
    assert.equal(pending.status, 202);
    assert.equal(pending.body["pending"], true);
    assert.equal((await buy(user, "token-unknown-1")).status, 400);
    google.subscriptions.set("token-other-product", subscription({ product: "something_else" }));
    assert.equal((await buy(user, "token-other-product")).body["error"], "unknown_product");
    google.down = true;
    assert.equal((await buy(user, "token-pending-1")).status, 502);
    assert.equal((await user.plan())["state"], "trial");
  });

  it("follows a renewal with a second invoice, and ends when Google says so", async () => {
    const user = await account();
    google.subscriptions.set("token-renews-1", subscription({ product: "plan_pro" }));
    await buy(user, "token-renews-1");
    const asked = google.asked;
    await user.plan();
    assert.equal(google.asked, asked, "Google is not asked again within the day");
    // The month is over: the renewal was paid.
    await user.change((workspace) => { workspace.plan!.endsAt = day(-0.01); workspace.plan!.play!.checkedAt = day(-1); });
    google.subscriptions.set("token-renews-1", subscription({ product: "plan_pro", expires: day(30), acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" }));
    const renewed = await user.plan();
    assert.equal(renewed["state"], "active");
    assert.equal((await invoices(user)).length, 2);
    // Google unreachable at the next end: open for two more days, not longer.
    google.down = true;
    await user.change((workspace) => { workspace.plan!.endsAt = day(-1); workspace.plan!.play!.checkedAt = day(-3); });
    assert.equal((await user.plan())["state"], "active");
    await user.change((workspace) => { workspace.plan!.endsAt = day(-2.5); });
    assert.equal((await user.plan())["state"], "ended");
    google.down = false;
    google.subscriptions.set("token-renews-1", subscription({ product: "plan_pro", expires: day(-2.5), subscriptionState: "SUBSCRIPTION_STATE_EXPIRED", acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" }));
    const ended = await user.plan();
    assert.deepEqual([ended["state"], ended["renews"]], ["ended", false]);
    assert.equal((await invoices(user)).length, 2);
  });

  it("keeps a cancelled plan until its last day, and blocks one on hold", async () => {
    const user = await account();
    google.subscriptions.set("token-cancel-1", subscription({ subscriptionState: "SUBSCRIPTION_STATE_CANCELED", expires: day(12) }));
    const cancelled = await buy(user, "token-cancel-1");
    assert.deepEqual([cancelled.body["state"], cancelled.body["renews"]], ["active", false]);
    google.subscriptions.set("token-cancel-1", subscription({ subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD", expires: day(-1) }));
    await user.change((workspace) => { workspace.plan!.play!.checkedAt = day(-2); });
    const held = await user.plan();
    assert.deepEqual([held["state"], held["paymentProblem"]], ["ended", true]);
  });

  it("moves to the bigger plan bought after it; the older subscription found on the phone does not undo that", async () => {
    const user = await account();
    google.subscriptions.set("token-small-1", subscription({ product: "plan_basic", startTime: day(-5) }));
    google.subscriptions.set("token-big-1", subscription({ product: "plan_enterprise", base: "yearly", expires: day(365), startTime: day(0) }));
    await buy(user, "token-small-1");
    assert.equal((await buy(user, "token-big-1")).body["plan"].id, "enterprise");
    assert.equal((await buy(user, "token-small-1")).body["plan"].id, "enterprise");
    assert.equal((await user.plan())["period"], "year");
  });

  it("acknowledges later when Google refused it the first time", async () => {
    const user = await account();
    google.refuseAcknowledge = true;
    google.subscriptions.set("token-ack-1", subscription());
    assert.equal((await buy(user, "token-ack-1")).status, 200);
    assert.equal(google.acknowledged.includes("token-ack-1"), false);
    google.refuseAcknowledge = false;
    await user.plan();
    assert.equal(google.acknowledged.includes("token-ack-1"), true);
    const asked = google.asked;
    await user.plan();
    assert.equal(google.asked, asked);
  });

  it("counts a licence tester's purchase as a plan but not as money", async () => {
    const user = await account();
    google.subscriptions.set("token-tester-1", subscription({ testPurchase: {} }));
    assert.equal((await buy(user, "token-tester-1")).body["state"], "active");
    assert.equal((await invoices(user)).length, 0);
    assert.deepEqual((await store.peekWorkspace(user.id))!.purchases, {});
  });
});
