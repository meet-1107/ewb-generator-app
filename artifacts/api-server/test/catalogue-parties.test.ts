import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

/**
 * Who may order through a catalogue link (routes/catalogue.ts): only saved parties (by mobile or GSTIN), or anyone
 * when the firm chooses that. No personal links are made any more; one sent to a party before still opens and takes
 * only that party's mobile. Its own file, so its orders have their own hourly allowance. Sandbox auth, JSON-file store.
 */
let server: Server;
let base = "";
const OWNER = "catalogue-parties-owner";
const MAIN = "24AAAAA0000A1Z5";
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** A GSTIN with a correct check digit. */
function withCheckDigit(first14: string) {
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(first14[index]!) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36];
}
const BUYER_GSTIN = withCheckDigit("24BBBBB0001B1Z");

const owner = (method: string, route: string, body?: unknown) =>
  fetch(`${base}${route}`, { method, headers: { "content-type": "application/json", "x-workspace-id": OWNER }, ...(body ? { body: JSON.stringify(body) } : {}) });
const visitor = (method: string, route: string, body?: unknown) =>
  fetch(`${base}${route}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as Record<string, any> });
const now = () => new Date().toISOString();
const party = (id: string, name: string, phone: string, gstin = "") => ({ id, updatedAt: now(), data: { id, name, gstin, address: "Station Road", state: "Gujarat", pincode: "360001", phone, updatedAt: now() } });
const order = (token: string, mobile: string, gstin?: string) =>
  visitor("POST", `/c/${token}/orders`, { customer: { name: "Buyer", mobile, firmName: "Buyer Firm", address: "Main Road", state: "Gujarat", pincode: "360311", ...(gstin ? { gstin } : {}) }, lines: [{ productId: "p1", count: 2 }] });

before(async () => {
  Object.assign(process.env, { DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-catalogue-parties-")), WALLET_START_CREDITS: "0" });
  delete process.env["FIREBASE_PROJECT_ID"];
  delete process.env["GSTINAPI_KEY"];
  const { default: app } = await import("../src/app");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const at = now();
  const synced = await owner("POST", "/sync", { collections: {
    business: [{ id: "profile", updatedAt: at, data: { name: "Shree Pipes", gstin: MAIN, state: "Gujarat", address: "Rajkot", pincode: "360001", phone: "9876543210", timezone: "Asia/Kolkata" } }],
    products: [{ id: "p1", updatedAt: at, data: { id: "p1", name: "Solvent", hsn: "3506", unit: "NOS", taxRate: 18, unitPricePaise: 9000, updatedAt: at } }],
    parties: [party("known", "Known Traders", "+91 99887 76655"), party("gst", "Gst Traders", "", BUYER_GSTIN), party("nomobile", "No Mobile Co", "")],
  } });
  assert.equal(synced.status, 200);
});
after(() => { server?.close(); });

describe("who may order through a catalogue link", () => {
  let token = "";
  const own = "PersonaLnk23";

  it("takes orders through a firm's link only from saved parties, by mobile or GSTIN", async () => {
    const link = (await json(await owner("POST", "/catalogue-link", { rates: true, firmGstin: MAIN }))).body.link;
    token = link.token;
    assert.equal(link.orders, "parties", "saved parties only, unless the owner chooses anyone");
    assert.equal((await json(await visitor("GET", `/c/${token}`))).body.orders, "parties");

    const stranger = await json(await order(token, "9000000001"));
    assert.equal(stranger.status, 403);
    assert.equal(stranger.body.error, "not_a_customer");
    assert.match(stranger.body.message, /Shree Pipes takes orders only from their saved customers/);

    const known = await json(await order(token, "9988776655"));
    assert.equal(known.status, 201, JSON.stringify(known.body));
    const byGstin = await json(await order(token, "9000000002", BUYER_GSTIN));
    assert.equal(byGstin.status, 201, JSON.stringify(byGstin.body));
    const orders = (await json(await owner("POST", "/sync", { collections: {} }))).body.changes.orders.map((record: { data: { partyId: string; via: string; number: number } }) => record.data);
    assert.deepEqual(orders.map((item: { number: number; partyId: string; via: string }) => [item.number, item.partyId, item.via]).sort(), [[1, "known", "party"], [2, "gst", "party"]]);
  });

  it("offers only saved parties and anyone; a link saved with the old personal choice takes saved parties", async () => {
    assert.equal((await owner("POST", "/catalogue-link", { rates: true, firmGstin: MAIN, orders: "personal" })).status, 400);
    assert.equal((await owner("POST", "/catalogue-link/personal", { firmGstin: MAIN, partyId: "known" })).status, 404, "no new personal links");
    const { withWorkspace } = await import("../src/lib/store");
    await withWorkspace(`sbx_${OWNER}`, (workspace) => { (workspace.catalogueLinks![0] as { orders?: string }).orders = "personal"; });
    assert.equal((await json(await owner("GET", `/catalogue-link?gstin=${MAIN}`))).body.link.orders, "parties");
    assert.equal((await json(await visitor("GET", `/c/${token}`))).body.orders, "parties");
    assert.equal((await order(token, "9000000001")).status, 403);
    assert.equal((await order(token, "9988776655")).status, 201);
    assert.equal((await json(await owner("POST", "/catalogue-link", { rates: false, firmGstin: MAIN }))).body.link.orders, "parties");
  });

  it("takes orders from anyone when the owner chooses it, and still recognises a saved party", async () => {
    const changed = (await json(await owner("POST", "/catalogue-link", { rates: false, firmGstin: MAIN, orders: "anyone" }))).body.link;
    assert.equal(changed.orders, "anyone");
    assert.equal((await json(await visitor("GET", `/c/${token}`))).body.orders, "anyone");
    const stranger = await json(await order(token, "9000000009"));
    assert.equal(stranger.status, 201, JSON.stringify(stranger.body));
    const known = await json(await order(token, "9988776655"));
    assert.equal(known.status, 201, JSON.stringify(known.body));
    const orders = (await json(await owner("POST", "/sync", { collections: {} }))).body.changes.orders.map((record: { data: Record<string, unknown> }) => record.data);
    const byNumber = (number: number) => orders.find((item: { number: number }) => item.number === number);
    assert.equal(byNumber(stranger.body.number).via, "link");
    assert.equal("partyId" in byNumber(stranger.body.number), false);
    assert.deepEqual([byNumber(known.body.number).partyId, byNumber(known.body.number).via], ["known", "party"]);
    assert.equal((await json(await owner("POST", "/catalogue-link", { rates: false, firmGstin: MAIN, orders: "parties" }))).body.link.orders, "parties");
  });

  it("still opens a personal link sent before, which fills in the party's details and takes only its mobile", async () => {
    const { withDoc, withWorkspace } = await import("../src/lib/store");
    await withDoc("catalogue_links", own, () => ({ next: { token: own, workspaceId: `sbx_${OWNER}`, createdAt: now(), partyId: "known", firmGstin: MAIN }, result: null }));
    await withWorkspace(`sbx_${OWNER}`, (workspace) => { workspace.personalLinks = [{ token: own, firmGstin: MAIN, partyId: "known", createdAt: now() }]; });

    const page = await json(await visitor("GET", `/c/${own}`));
    assert.equal(page.status, 200);
    assert.equal(page.body.firm.name, "Shree Pipes");
    assert.equal(page.body.rates, false, "it shows the catalogue as the firm's link does");
    assert.equal(page.body.orders, "personal");
    assert.deepEqual(page.body.party, { name: "Known Traders", address: "Station Road", state: "Gujarat", pincode: "360001" }, "never the party's phone");

    const other = await json(await order(own, "9000000003"));
    assert.equal(other.status, 403);
    assert.equal(other.body.error, "not_your_link");
    assert.match(other.body.message, /This order link is for Known Traders/);
    const theirs = await json(await order(own, "09988776655"));
    assert.equal(theirs.status, 201, "the party's own mobile orders");
    const record = (await json(await owner("POST", "/sync", { collections: {} }))).body.changes.orders.find((item: { id: string }) => item.id === theirs.body.id).data;
    assert.deepEqual([record.partyId, record.via, record.customer.mobile], ["known", "personal", "9988776655"]);
  });

  it("closes a party's link when the party is deleted, and every personal link when the firm's link stops", async () => {
    await owner("POST", "/sync", { collections: { parties: [{ id: "known", updatedAt: now(), deleted: true }] } });
    assert.equal((await visitor("GET", `/c/${own}`)).status, 404, "a deleted party's link closes");
    await owner("POST", "/sync", { collections: { parties: [party("known", "Known Traders", "9988776655")] } });
    assert.equal((await visitor("GET", `/c/${own}`)).status, 200, "and opens again when the party is saved again");

    await owner("DELETE", `/catalogue-link?gstin=${MAIN}`);
    assert.equal((await visitor("GET", `/c/${token}`)).status, 404);
    assert.equal((await visitor("GET", `/c/${own}`)).status, 404, "stopping the firm's link stops its personal links");
  });
});
