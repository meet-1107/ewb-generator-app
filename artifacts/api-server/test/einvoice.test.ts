import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { EinvoiceInput } from "../src/providers/gstinapi-einvoice";

// Loaded after the settings below are in place: the gstinapi.in client reads them when it loads.
let buildEinvoicePayload: typeof import("../src/providers/gstinapi-einvoice").buildEinvoicePayload;
let einvoiceIssues: typeof import("../src/providers/gstinapi-einvoice").einvoiceIssues;

/**
 * E-invoices (IRN): the NIC JSON built from an invoice, and the routes end to end against the real
 * gstinapi.in adapter talking to a local mock of gstinapi.in. Sandbox auth, JSON-file store.
 */

type Sent = { url: string; body: Record<string, any> };
const mock = {
  irns: new Map<string, string>(),
  calls: [] as Sent[],
  /** Next generate or cancel: "ok" | "reject" | "login" | "ewb_failed" | "cancel_reject". */
  next: "ok" as "ok" | "reject" | "login" | "ewb_failed" | "cancel_reject",
  cancelled: new Set<string>(),
};
/** What gstinapi.in sends in qr_code_image: the signed QR's text (a JWT), not a picture. */
const SIGNED_QR = "eyJhbGciOiJSUzI1NiJ9.eyJJcm4iOiJ0ZXN0In0.c2lnbmF0dXJl";
let counter = 0;

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data ? (JSON.parse(data) as Record<string, unknown>) : {}));
  });
}
const json = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

let gstinServer: Server;
let apiServer: Server;
let base = "";

before(async () => {
  gstinServer = createServer(async (req, res) => {
    const body = await readBody(req);
    mock.calls.push({ url: req.url ?? "", body });
    if (req.url === "/v1/ewaybill/credentials/test") return json(res, 200, { success: true, valid: true, kind: "e-way bill", message: "These credentials work." });
    if (req.url === "/v1/einvoice/credentials/test") {
      // SHOP_API_NOEINV: an e-way bill API login that the e-invoice portal does not accept.
      return json(res, 200, body["einv_username"] === "WRONG_USER" || body["einv_username"] === "SHOP_API_NOEINV"
        ? { success: true, valid: false, kind: "e-invoice", message: "Invalid login credentials", error_code: "108" }
        : { success: true, valid: true, kind: "e-invoice", message: "These e-invoice API credentials work." });
    }
    if (req.url === "/v1/einvoice/cancel") {
      const mode = mock.next;
      mock.next = "ok";
      if (mode === "cancel_reject") return json(res, 400, { success: false, error: "The allowed cancellation time limit is crossed", error_code: "2270" });
      const irn = String(body["irn"]);
      const already = mock.cancelled.has(irn);
      mock.cancelled.add(irn);
      return json(res, 200, { success: true, irn, cancel_date: "18/12/2026 11:00:00 AM", ...(already ? { already_cancelled: true } : {}), ...(body["test_mode"] ? { test_mode: true, billed_to: "test_mode" } : {}) });
    }
    if (req.url === "/v1/einvoice") {
      const mode = mock.next;
      mock.next = "ok";
      // Test mode: a sample in the live shape, every reference TEST-.
      if (body["test_mode"] === true) {
        const payload = body["payload"] as { DocDtls: { No: string }; EwbDtls?: unknown };
        const n = ++counter;
        return json(res, 200, {
          success: true, test_mode: true, irn: `TEST-IRN-${n}`, ack_no: `TEST-ACK-${n}`, ack_date: "2026-12-18 12:00:00", doc_no: payload.DocDtls.No,
          qr_code_image: "VEVTVC1IRUFERVI.VEVTVC1RUi1ub3QtYS1yZWFsLXFy.VEVTVC1TSUdOQVRVUkU", signed_invoice: "TEST-HEADER.TEST-PAYLOAD.TEST-SIGNATURE",
          ...(payload.EwbDtls ? { ewaybill_status: "generated", ewaybill_no: `TEST-EWB-${n}`, ewaybill_date: "2026-12-18 12:00:00", ewaybill_valid_upto: "2026-12-19 23:59:00" } : { ewaybill_status: "not_requested", ewaybill_no: null }),
          already_existed: false, billed_to: "test_mode",
        });
      }
      if (mode === "reject") return json(res, 400, { success: false, error: "Invalid HSN code(s)", error_code: "2265" });
      if (mode === "login") return json(res, 400, { success: false, error: "Invalid login credentials", error_code: "108" });
      const payload = body["payload"] as { DocDtls: { No: string }; EwbDtls?: unknown };
      let irn = mock.irns.get(payload.DocDtls.No);
      const existed = Boolean(irn);
      if (!irn) {
        irn = (++counter).toString(16).padStart(64, "a");
        mock.irns.set(payload.DocDtls.No, irn);
      }
      const ewb = !payload.EwbDtls
        ? { ewaybill_status: "not_requested", ewaybill_no: null }
        : mode === "ewb_failed"
          ? { ewaybill_status: "failed", ewaybill_no: null, ewaybill_error: { code: "4019", message: "Vehicle number is invalid", details: [] }, fix: "Check the vehicle number." }
          : { ewaybill_status: "generated", ewaybill_no: String(191000000000 + counter), ewaybill_date: "2026-12-18 10:30:00", ewaybill_valid_upto: "2026-12-20 23:59:00" };
      return json(res, 200, { success: true, irn, ack_no: String(112610000000000 + counter), ack_date: "2026-12-18 10:30:00", doc_no: payload.DocDtls.No, qr_code_image: SIGNED_QR, signed_invoice: "eyJ", already_existed: existed, ...ewb });
    }
    return json(res, 404, { success: false, error: "not found" });
  });
  process.env["DATA_DIR"] = mkdtempSync(path.join(tmpdir(), "einv-routes-"));
  process.env["EWB_PROVIDER"] = "gstinapi";
  process.env["GSTINAPI_KEY"] = "gak_test";
  process.env["GSTINAPI_BASE_URL"] = await new Promise<string>((resolve) => gstinServer.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(gstinServer.address() as AddressInfo).port}`)));
  process.env["EWB_CREDENTIALS_SECRET"] = "test-secret-0123456789";
  process.env["WALLET_START_CREDITS"] = "15";
  // Live calls, as in production; the test-mode block below switches it on for its own tests.
  process.env["EINVOICE_TEST_MODE"] = "false";
  delete process.env["FIREBASE_PROJECT_ID"];
  const { default: app } = await import("../src/app");
  ({ buildEinvoicePayload, einvoiceIssues } = await import("../src/providers/gstinapi-einvoice"));
  apiServer = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => apiServer.once("listening", resolve));
  base = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}/api`;
});
after(() => { apiServer.close(); gstinServer.close(); });

let seq = 0;
function workspace() {
  const id = `wseinv${Date.now().toString(36)}${++seq}xx`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, { method, headers: { "x-workspace-id": id, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { id, call };
}

const SELLER = "27AAPFU0939F1ZV";
const BUYER = "24AAACR5055K1ZD";

/** ₹10,000 of goods at 18% less a ₹100 line discount and ₹99 cash discount share, plus ₹500 freight at 18% less ₹5. */
function invoice(invoiceId: string, invoiceNumber: string, overrides: Partial<EinvoiceInput> = {}): EinvoiceInput {
  const lineTaxable = 989_100; // 1,000,000 gross − 10,000 line discount − 900 cash discount
  const chargeTaxable = 49_500;
  const tax = Math.round((lineTaxable * 18) / 100) + Math.round((chargeTaxable * 18) / 100);
  const exact = lineTaxable + chargeTaxable + tax;
  return {
    invoiceId,
    invoiceNumber,
    invoiceDate: new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10),
    documentType: "Tax invoice",
    supplyType: "inter",
    seller: { name: "Shree Traders", gstin: SELLER, address: "12 Market Yard, Pune", state: "Maharashtra", pincode: "411001" },
    buyer: { name: "Krishna Steels", gstin: BUYER, address: "Plot 4, GIDC, Ahmedabad", state: "Gujarat", pincode: "382445" },
    lines: [{ description: "Steel coil", hsn: "7208", quantity: "10", unit: "Nos", unitPricePaise: 100_000, grossPaise: 1_000_000, taxablePaise: lineTaxable, taxRate: 18 }],
    charges: [{ name: "Freight", sac: "996511", grossPaise: 50_000, taxablePaise: chargeTaxable, taxRate: 18 }],
    transport: { transporterName: "", transporterId: "", vehicleNumber: "MH12AB1234", mode: "Road", distanceKm: "700" },
    totals: { taxable: lineTaxable, tax: Math.round((lineTaxable * 18) / 100), total: Math.round(exact / 100) * 100, other: chargeTaxable + Math.round((chargeTaxable * 18) / 100) },
    ...overrides,
  };
}

describe("e-invoice JSON (INV-01)", () => {
  it("lists goods and charges as items whose amounts add up to the invoice", () => {
    const payload = buildEinvoicePayload(invoice("p1", "INV/26-27/001"), false);
    assert.equal(payload.Version, "1.1");
    assert.deepEqual(payload.DocDtls, { Typ: "INV", No: "INV/26-27/001", Dt: payload.DocDtls.Dt });
    assert.match(payload.DocDtls.Dt, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.equal(payload.SellerDtls.Stcd, "27");
    assert.equal(payload.SellerDtls.Loc, "Pune");
    assert.equal(payload.BuyerDtls.Pos, "24");
    assert.equal(payload.BuyerDtls.Pin, 382445);
    const [goods, freight] = payload.ItemList;
    assert.deepEqual(
      { qty: goods!.Qty, unit: goods!.Unit, price: goods!.UnitPrice, tot: goods!.TotAmt, disc: goods!.Discount, ass: goods!.AssAmt, igst: goods!.IgstAmt, serv: goods!.IsServc },
      { qty: 10, unit: "NOS", price: 1000, tot: 10000, disc: 109, ass: 9891, igst: 1780.38, serv: "N" },
    );
    assert.deepEqual({ hsn: freight!.HsnCd, serv: freight!.IsServc, tot: freight!.TotAmt, disc: freight!.Discount, ass: freight!.AssAmt, igst: freight!.IgstAmt, qty: freight!.Qty, unit: freight!.Unit, price: freight!.UnitPrice }, { hsn: "996511", serv: "Y", tot: 500, disc: 5, ass: 495, igst: 89.1, qty: 1, unit: undefined, price: 500 });
    const v = payload.ValDtls;
    assert.equal(v.AssVal, 10386);
    assert.equal(v.IgstVal, 1869.48);
    assert.equal(Math.round((v.AssVal + v.IgstVal + v.RndOffAmt) * 100), Math.round(v.TotInvVal * 100));
    assert.equal(v.TotInvVal, 12255);
    assert.equal(v.RndOffAmt, -0.48);
    assert.equal("EwbDtls" in payload, false);
  });

  it("splits tax equally within a state and adds the e-way bill details when asked", () => {
    const local = invoice("p2", "INV-2", {
      supplyType: "intra",
      buyer: { name: "Ganesh Metals", gstin: "27AAACR5055K1Z7", address: "Shivaji Nagar, Pune", state: "Maharashtra", pincode: "411005" },
      transport: { transporterName: "Fast Roadways", transporterId: "27AAACF1234A1Z5", vehicleNumber: "mh 12 ab 1234", mode: "Road", distanceKm: "8" },
    });
    const payload = buildEinvoicePayload(local, true);
    for (const item of payload.ItemList) {
      assert.equal(item.CgstAmt, item.SgstAmt);
      assert.equal(item.IgstAmt, 0);
    }
    assert.deepEqual(payload.EwbDtls, { TransId: "27AAACF1234A1Z5", TransName: "Fast Roadways", Distance: 0, TransMode: "1", VehNo: "MH12AB1234", VehType: "R" });
  });

  it("names the original invoice on a credit note", () => {
    const note = buildEinvoicePayload(invoice("p3", "CN-1", { documentType: "Credit note", refInvoiceNumber: "INV-02", refInvoiceDate: "2026-11-21" }), false);
    assert.equal(note.DocDtls.Typ, "CRN");
    assert.deepEqual(note.RefDtls, { PrecDocDtls: [{ InvNo: "INV-02", InvDt: "21/11/2026" }] });
  });

  it("finds what the portal would refuse before any call", () => {
    const fields = (input: EinvoiceInput, withEwb = false) => einvoiceIssues(input, withEwb).map((issue) => issue.field);
    assert.deepEqual(fields(invoice("v1", "INV-1")), []);
    assert.ok(fields(invoice("v2", "0INV-1")).includes("invoiceNumber"), "a number starting with 0");
    assert.ok(fields(invoice("v3", "INV-1", { buyer: { name: "Walk-in", gstin: "URP", address: "Pune", state: "Maharashtra", pincode: "411001" } })).includes("buyerGstin"), "no buyer GSTIN");
    assert.ok(fields(invoice("v4", "INV-1", { charges: [{ name: "Freight", sac: "", grossPaise: 50_000, taxablePaise: 49_500, taxRate: 18 }] })).includes("charges.0.sac"), "a charge without SAC");
    assert.ok(fields(invoice("v5", "INV-1", { documentType: "Bill of supply" })).includes("documentType"));
    assert.ok(fields(invoice("v6", "CN-1", { documentType: "Credit note" }), true).includes("transport"), "no e-way bill with a credit note");
  });
});

describe("e-invoice routes (gstinapi adapter, mocked provider)", () => {
  async function ready() {
    const ws = workspace();
    const saved = await ws.call("PUT", "/einvoice-credentials", { gstin: SELLER, username: "SHOP_EINV_API", password: "secret" });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return ws;
  }
  const balance = async (ws: ReturnType<typeof workspace>) => (await ws.call("GET", "/wallet")).body["balance"] as number;

  it("asks for the e-invoice login first", async () => {
    const ws = workspace();
    const result = await ws.call("POST", "/einvoice/generate", { input: invoice("c1", "CRED-1") });
    assert.equal(result.status, 428);
    assert.equal(result.body["error"], "credentials_missing");
    assert.equal(await balance(ws), 15);
  });

  it("makes the IRN once for 5 credits; a repeat returns it without a second charge", async () => {
    const ws = await ready();
    const first = await ws.call("POST", "/einvoice/generate", { idempotencyKey: "einv-key-1", input: invoice("g1", "GEN-1") });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body["balance"], 10);
    const einvoice = first.body["einvoice"];
    assert.match(einvoice.irn, /^[0-9a-f]{64}$/);
    assert.equal(einvoice.signedQr, SIGNED_QR, "the QR's text, to draw");
    assert.equal(einvoice.qrImage, undefined, "not a picture");
    assert.equal(einvoice.ackDate, "2026-12-18 10:30:00");
    assert.equal(einvoice.holdId, undefined, "internal fields are not sent");
    const sent = mock.calls.at(-1)!;
    assert.equal(sent.body["einv_username"], "SHOP_EINV_API");
    assert.equal(sent.body["txn_type"], "INV");
    assert.equal(sent.body["test_mode"], undefined, "a live call");
    const again = await ws.call("POST", "/einvoice/generate", { idempotencyKey: "einv-key-2", input: invoice("g1", "GEN-1") });
    assert.equal(again.status, 200);
    assert.equal(again.body["replay"], true);
    assert.equal(again.body["einvoice"].irn, einvoice.irn);
    assert.equal(await balance(ws), 10);
    const login = (await ws.call("GET", "/einvoice-credentials")).body["credentials"][0];
    assert.equal(login.status, "verified");
    const month = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);
    const history = (await ws.call("GET", `/wallet/history?month=${month}`)).body["entries"].map((entry: { kind: string }) => entry.kind);
    assert.deepEqual(history.slice(0, 2), ["einvoice", "grant"]);
  });

  it("makes the e-way bill in the same call and charges each", async () => {
    const ws = await ready();
    const result = await ws.call("POST", "/einvoice/generate", { input: invoice("e1", "EWB-1"), withEwb: true });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body["balance"], 5);
    assert.match(result.body["ewb"].ewbNumber, /^19\d{10}$/);
    assert.equal(result.body["einvoice"].ewbNumber, result.body["ewb"].ewbNumber);
    const listed = (await ws.call("GET", "/ewb")).body["ewbs"] as { invoiceId: string; ewbNumber: string; validUntil: string }[];
    const bill = listed.find((ewb) => ewb.invoiceId === "e1")!;
    assert.equal(bill.ewbNumber, result.body["ewb"].ewbNumber);
    assert.equal(bill.validUntil, "2026-12-20T18:29:00.000Z", "NIC times are IST");
    assert.ok(mock.calls.at(-1)!.body["payload"].EwbDtls);
  });

  it("charges only the IRN when the portal refuses the e-way bill", async () => {
    const ws = await ready();
    mock.next = "ewb_failed";
    const result = await ws.call("POST", "/einvoice/generate", { input: invoice("f1", "EWBF-1"), withEwb: true });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body["balance"], 10);
    assert.equal(result.body["ewb"], undefined);
    assert.match(result.body["einvoice"].ewbError, /Vehicle number is invalid/);
  });

  it("returns the credits when the portal refuses, and marks a refused login", async () => {
    const ws = await ready();
    mock.next = "reject";
    const rejected = await ws.call("POST", "/einvoice/generate", { input: invoice("r1", "REJ-1") });
    assert.equal(rejected.status, 422);
    assert.match(rejected.body["message"], /HSN/);
    assert.equal(await balance(ws), 15);
    mock.next = "login";
    const login = await ws.call("POST", "/einvoice/generate", { input: invoice("r1", "REJ-1") });
    assert.equal(login.body["code"], "LOGIN_INVALID");
    assert.equal((await ws.call("GET", "/einvoice-credentials")).body["credentials"][0].status, "refused");
    assert.equal(await balance(ws), 15);
  });

  it("refuses a number that already has an IRN, ours or the portal's", async () => {
    const ws = await ready();
    assert.equal((await ws.call("POST", "/einvoice/generate", { input: invoice("d1", "DUP-1") })).status, 201);
    const other = await ws.call("POST", "/einvoice/generate", { input: invoice("d2", "DUP-1") });
    assert.equal(other.status, 409);
    assert.equal(other.body["error"], "duplicate_number");
    // Made on the portal (here: by another account), not by this invoice.
    const elsewhere = await ready();
    const portal = await elsewhere.call("POST", "/einvoice/generate", { input: invoice("d3", "DUP-1") });
    assert.equal(portal.status, 409, JSON.stringify(portal.body));
    assert.match(portal.body["message"], /already has an e-invoice on the portal/);
    assert.equal(await balance(elsewhere), 15);
  });

  it("checks the e-invoice login with the portal before saving it", async () => {
    const ws = workspace();
    const wrong = await ws.call("PUT", "/einvoice-credentials", { gstin: SELLER, username: "WRONG_USER", password: "secret" });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body["error"], "credentials_invalid");
    assert.match(wrong.body["message"], /Invalid login credentials/);
    assert.equal((await ws.call("GET", "/einvoice-credentials")).body["credentials"].length, 0, "a refused login is not saved");
    const right = await ws.call("PUT", "/einvoice-credentials", { gstin: SELLER, username: "SHOP_EINV_API", password: "secret" });
    assert.equal(right.status, 200);
    assert.equal(right.body["verified"], true);
    assert.equal(right.body["credential"].status, "verified");
    assert.equal(mock.calls.at(-1)!.url, "/v1/einvoice/credentials/test");
    assert.equal(mock.calls.at(-1)!.body["einv_username"], "SHOP_EINV_API");
  });

  describe("the e-way bill API login, used for e-invoices too", () => {
    async function withEwbLogin(username: string) {
      const ws = workspace();
      const saved = await ws.call("PUT", "/ewb-credentials", { gstin: SELLER, username, password: "secret" });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      return ws;
    }
    const einvoiceLogins = async (ws: ReturnType<typeof workspace>) => (await ws.call("GET", "/einvoice-credentials")).body["credentials"] as { gstin: string; username: string; status: string; source: string }[];

    it("makes e-invoices with it, without asking for a second login", async () => {
      const ws = await withEwbLogin("SHOP_API_EWB");
      assert.deepEqual((await einvoiceLogins(ws)).map(({ gstin, username, status, source }) => ({ gstin, username, status, source })), [{ gstin: SELLER, username: "SHOP_API_EWB", status: "unchecked", source: "ewb" }]);
      const check = await ws.call("POST", "/einvoice-credentials/check-ewb", { gstin: SELLER });
      assert.equal(check.body["status"], "verified", JSON.stringify(check.body));
      assert.equal(mock.calls.at(-1)!.url, "/v1/einvoice/credentials/test");
      assert.equal(mock.calls.at(-1)!.body["einv_username"], "SHOP_API_EWB");
      assert.equal((await einvoiceLogins(ws))[0]!.status, "verified");
      const made = await ws.call("POST", "/einvoice/generate", { input: invoice("s1", "SHARE-1") });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal(mock.calls.at(-1)!.body["einv_username"], "SHOP_API_EWB");
    });

    it("tries it on the first e-invoice when it was never checked", async () => {
      const ws = await withEwbLogin("SHOP_API_EWB");
      const made = await ws.call("POST", "/einvoice/generate", { input: invoice("s2", "SHARE-2") });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal(mock.calls.at(-1)!.body["einv_username"], "SHOP_API_EWB");
      assert.equal((await einvoiceLogins(ws))[0]!.status, "verified");
    });

    it("asks for an e-invoice login only once the e-invoice portal refused it", async () => {
      const ws = await withEwbLogin("SHOP_API_NOEINV");
      const check = await ws.call("POST", "/einvoice-credentials/check-ewb", { gstin: SELLER });
      assert.equal(check.body["status"], "refused");
      assert.match(check.body["message"], /did not accept your e-way bill API login/);
      assert.equal((await einvoiceLogins(ws))[0]!.status, "refused");
      const missing = await ws.call("POST", "/einvoice/generate", { input: invoice("s3", "SHARE-3") });
      assert.equal(missing.status, 428);
      assert.match(missing.body["message"], /did not accept your e-way bill API login/);
      // The e-way bill login itself still works for e-way bills.
      assert.equal((await ws.call("GET", "/ewb-credentials")).body["credentials"][0].status, "verified");
      // Its own e-invoice login then takes over.
      assert.equal((await ws.call("PUT", "/einvoice-credentials", { gstin: SELLER, username: "SHOP_EINV_API", password: "secret" })).status, 200);
      assert.deepEqual((await einvoiceLogins(ws)).map(({ username, source }) => ({ username, source })), [{ username: "SHOP_EINV_API", source: "einvoice" }]);
      const made = await ws.call("POST", "/einvoice/generate", { input: invoice("s3", "SHARE-3") });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal(mock.calls.at(-1)!.body["einv_username"], "SHOP_EINV_API");
    });

    it("stops using it when an e-invoice is refused for its login", async () => {
      const ws = await withEwbLogin("SHOP_API_EWB");
      mock.next = "login";
      const refused = await ws.call("POST", "/einvoice/generate", { input: invoice("s4", "SHARE-4") });
      assert.equal(refused.body["code"], "LOGIN_INVALID");
      assert.match(refused.body["message"], /did not accept your e-way bill API login/);
      assert.equal((await einvoiceLogins(ws))[0]!.status, "refused");
      assert.equal((await ws.call("POST", "/einvoice/generate", { input: invoice("s4", "SHARE-4") })).status, 428);
    });

    it("is not used before it worked for e-way bills", async () => {
      const ws = workspace();
      const check = await ws.call("POST", "/einvoice-credentials/check-ewb", { gstin: SELLER });
      assert.equal(check.status, 404);
      assert.equal((await einvoiceLogins(ws)).length, 0);
    });
  });

  it("cancels an IRN for 5 credits; its number cannot get another one", async () => {
    const ws = await ready();
    const made = await ws.call("POST", "/einvoice/generate", { input: invoice("x1", "CAN-1") });
    assert.equal(made.status, 201);
    const irn = made.body["einvoice"].irn as string;
    const cancel = { gstin: SELLER, invoiceNumber: "CAN-1", documentType: "Tax invoice", irn, reason: "2", remark: "" };
    const cancelled = await ws.call("POST", "/einvoice/cancel", cancel);
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body["einvoice"].state, "cancelled");
    assert.ok(cancelled.body["einvoice"].cancelledAt);
    assert.equal(cancelled.body["balance"], 5);
    const sent = mock.calls.at(-1)!;
    assert.equal(sent.url, "/v1/einvoice/cancel");
    assert.deepEqual([sent.body["irn"], sent.body["cancel_reason"], sent.body["cancel_remark"], sent.body["test_mode"]], [irn, "2", "Data entry mistake", undefined]);
    const again = await ws.call("POST", "/einvoice/cancel", cancel);
    assert.equal(again.status, 200);
    assert.equal(again.body["replay"], true);
    assert.equal(await balance(ws), 5, "charged once");
    const reuse = await ws.call("POST", "/einvoice/generate", { input: invoice("x1", "CAN-1") });
    assert.equal(reuse.status, 409);
    assert.equal(reuse.body["code"], "IRN_CANCELLED");
    const renumbered = await ws.call("POST", "/einvoice/generate", { input: invoice("x1", "CAN-1A") });
    assert.equal(renumbered.status, 201, "a new number gets a new IRN");
  });

  it("asks to cancel the e-way bill made with the IRN first", async () => {
    const ws = await ready();
    const made = await ws.call("POST", "/einvoice/generate", { input: invoice("y1", "CANE-1"), withEwb: true });
    assert.equal(made.status, 201);
    const result = await ws.call("POST", "/einvoice/cancel", { gstin: SELLER, invoiceNumber: "CANE-1", irn: made.body["einvoice"].irn, reason: "3" });
    assert.equal(result.status, 409);
    assert.equal(result.body["error"], "ewb_active");
    assert.equal(result.body["ewbNumber"], made.body["ewb"].ewbNumber);
    assert.equal(await balance(ws), 5, "nothing held");
  });

  it("returns the credits when the portal refuses the cancel", async () => {
    const ws = await ready();
    const made = await ws.call("POST", "/einvoice/generate", { input: invoice("z1", "CANR-1") });
    mock.next = "cancel_reject";
    const result = await ws.call("POST", "/einvoice/cancel", { gstin: SELLER, invoiceNumber: "CANR-1", irn: made.body["einvoice"].irn });
    assert.equal(result.status, 422);
    assert.match(result.body["message"], /time limit/);
    assert.equal(await balance(ws), 10);
    const wrong = await ws.call("POST", "/einvoice/cancel", { gstin: SELLER, invoiceNumber: "CANR-1", irn: "f".repeat(64) });
    assert.equal(wrong.status, 404);
  });

  it("needs 10 credits for the e-invoice with its e-way bill, and checks the invoice first", async () => {
    const ws = await ready();
    assert.equal((await ws.call("POST", "/einvoice/generate", { input: invoice("n1", "LOW-1") })).status, 201);
    assert.equal((await ws.call("POST", "/einvoice/generate", { input: invoice("n4", "LOW-4") })).status, 201);
    const short = await ws.call("POST", "/einvoice/generate", { input: invoice("n2", "LOW-2"), withEwb: true });
    assert.equal(short.status, 402);
    assert.equal(short.body["cost"], 10);
    assert.equal(await balance(ws), 5);
    const b2c = await ws.call("POST", "/einvoice/generate", { input: invoice("n3", "LOW-3", { buyer: { name: "Walk-in customer", gstin: "", address: "Pune", state: "Maharashtra", pincode: "411001" } }) });
    assert.equal(b2c.status, 422);
    assert.equal(b2c.body["issues"][0].field, "buyerGstin");
  });
});

describe("e-invoice test mode (gstinapi.in samples, nothing filed)", () => {
  before(() => { process.env["EINVOICE_TEST_MODE"] = "true"; });
  after(() => { process.env["EINVOICE_TEST_MODE"] = "false"; });
  const balance = async (ws: ReturnType<typeof workspace>) => (await ws.call("GET", "/wallet")).body["balance"] as number;

  it("saves a login the portal refused, so test e-invoices can be tried", async () => {
    const ws = workspace();
    const saved = await ws.call("PUT", "/einvoice-credentials", { gstin: SELLER, username: "WRONG_USER", password: "x" });
    assert.equal(saved.status, 200);
    assert.equal(saved.body["credential"].status, "refused");
    assert.match(saved.body["message"], /test mode/i);
    const logins = (await ws.call("GET", "/einvoice-credentials")).body;
    assert.equal(logins["testMode"], true);
    assert.equal(logins["costs"].cancel, 5);
  });

  it("makes test IRNs free, keeps the test e-way bill off the account, and lets the number be used again", async () => {
    const ws = workspace();
    await ws.call("PUT", "/einvoice-credentials", { gstin: SELLER, username: "WRONG_USER", password: "x" });
    const first = await ws.call("POST", "/einvoice/generate", { input: invoice("t1", "TST-1"), withEwb: true });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(mock.calls.at(-1)!.body["test_mode"], true);
    const made = first.body["einvoice"];
    assert.equal(made.testMode, true);
    assert.match(made.irn, /^TEST-IRN-/);
    assert.match(made.ewbNumber, /^TEST-EWB-/);
    assert.equal(made.signedQr, "VEVTVC1IRUFERVI.VEVTVC1RUi1ub3QtYS1yZWFsLXFy.VEVTVC1TSUdOQVRVUkU");
    assert.equal(first.body["ewb"], undefined, "no e-way bill record for a test one");
    assert.equal(((await ws.call("GET", "/ewb")).body["ewbs"] as unknown[]).length, 0);
    assert.equal(await balance(ws), 15, "free");
    assert.equal((await ws.call("GET", "/einvoice-credentials")).body["credentials"][0].status, "refused", "a test IRN proves nothing about the login");
    const second = await ws.call("POST", "/einvoice/generate", { input: invoice("t2", "TST-1") });
    assert.equal(second.status, 201, "a test IRN never blocks its number");
    const cancelled = await ws.call("POST", "/einvoice/cancel", { gstin: SELLER, invoiceNumber: "TST-1", irn: second.body["einvoice"].irn, reason: "1" });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body["test"], true);
    assert.equal(mock.calls.at(-1)!.body["test_mode"], true, "the cancel is a test call too");
    assert.equal(await balance(ws), 15);
    assert.equal((await ws.call("POST", "/einvoice/generate", { input: invoice("t2", "TST-1") })).status, 201, "and again after a test cancel");
  });
});
