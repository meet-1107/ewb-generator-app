import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

/**
 * Catalogue link (routes/catalogue.ts): the owner opens a link, a customer sees the catalogue through it
 * (no sign-in) and orders; the order reaches the owner's app through sync. Sandbox auth, JSON-file store.
 */
let server: Server;
let gstinServer: Server;
let base = "";
let lookups = 0;
const OWNER = "catalogue-owner";

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
function withCheckDigit(first14: string) {
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(first14[index]!) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36];
}
const gstin = (n: number) => withCheckDigit(`24BBBBB${String(n).padStart(4, "0")}B1Z`);

const owner = (method: string, route: string, body?: unknown) =>
  fetch(`${base}${route}`, { method, headers: { "content-type": "application/json", "x-workspace-id": OWNER }, ...(body ? { body: JSON.stringify(body) } : {}) });
const visitor = (method: string, route: string, body?: unknown) =>
  fetch(`${base}${route}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as Record<string, any> });

const now = () => new Date().toISOString();
/** A customer's details as the order page sends them: firm, address, state and PIN are required. */
const ASHA = { name: "Asha", firmName: "Asha Stores", address: "Main Road, Gondal", state: "Gujarat", pincode: "360311" };
const PHOTO = `data:image/jpeg;base64,${Buffer.from("not really a jpeg").toString("base64")}`;

before(async () => {
  gstinServer = createServer((req, res) => {
    const id = /^\/v1\/gstin\/(.+)$/.exec(req.url ?? "")?.[1] ?? "";
    lookups += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ success: true, gstin: id, data: { gstin: id, legal_name: "BUYER TRADERS", trade_name: "BUYER", status: "Active", state_code: "24", address: "Plot 4, GIDC, Rajkot", pincode: "360003" } }));
  });
  await new Promise<void>((resolve) => gstinServer.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-catalogue-")),
    GSTINAPI_KEY: "gak_catalogue_test",
    GSTINAPI_BASE_URL: `http://127.0.0.1:${(gstinServer.address() as AddressInfo).port}`,
    GSTIN_FREE_LOOKUPS: "1",
    WALLET_START_CREDITS: "0",
    CATALOGUE_GSTIN_LOOKUPS_PER_DAY: "3",
  });
  delete process.env["FIREBASE_PROJECT_ID"];
  const { default: app } = await import("../src/app");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  // The owner's phone syncs its business, products and a photo.
  const at = now();
  const response = await owner("POST", "/sync", {
    collections: {
      business: [{ id: "profile", updatedAt: at, data: { name: "Shree Pipes", gstin: "24AAAAA0000A1Z5", state: "Gujarat", address: "Rajkot", pincode: "360001", phone: "9876543210", email: "owner@example.com", timezone: "Asia/Kolkata" } }],
      products: [
        { id: "p1", updatedAt: at, data: { id: "p1", name: "Plain Elbow", hsn: "3917", unit: "NOS", taxRate: 18, unitPricePaise: 1000, updatedAt: at, category: "Upvc Fitting", photoAt: at, discount: { mode: "percent", value: 5 }, packNames: ["Pack", "Box Pack"],
          variants: [{ id: "v1", name: "1/2, 3mtr", unitPricePaise: 1200, packs: [{ name: "Pack", quantity: 100 }, { name: "Box Pack", quantity: 500 }] }, { id: "v2", name: "3/4, 3mtr", unitPricePaise: 1500, packs: [{ name: "Pack", quantity: 50 }] }] } },
        { id: "p2", updatedAt: at, data: { id: "p2", name: "Solvent", hsn: "3506", unit: "NOS", taxRate: 18, unitPricePaise: 9000, updatedAt: at, packs: [{ name: "Box Pack", quantity: 24 }] } },
        { id: "p3", updatedAt: at, data: { id: "p3", name: "Hidden item", hsn: "3917", unit: "NOS", taxRate: 18, unitPricePaise: 500, updatedAt: at, hideInCatalogue: true } },
      ],
      photos: [{ id: "p1", updatedAt: at, data: { uri: PHOTO } }],
      // Only saved parties can order through a firm's link: one known by its GSTIN, one by its mobile.
      parties: [
        { id: "pt1", updatedAt: at, data: { id: "pt1", name: "Buyer Traders", gstin: gstin(1), address: "", state: "Gujarat", pincode: "", phone: "", updatedAt: at } },
        { id: "pt2", updatedAt: at, data: { id: "pt2", name: "Asha Stores", gstin: "", address: "Main Road, Gondal", state: "Gujarat", pincode: "360311", phone: "98765 01234", updatedAt: at } },
      ],
    },
  });
  assert.equal(response.status, 200);
});
after(() => { server?.close(); gstinServer?.close(); });

describe("catalogue link", () => {
  let token = "";
  let firstSync = "";

  it("has no link until the owner opens one, then keeps the same link when its settings change", async () => {
    assert.equal((await json(await owner("GET", "/catalogue-link"))).body.link, null);
    const opened = await json(await owner("POST", "/catalogue-link", { rates: false, firmGstin: "24AAAAA0000A1Z5" }));
    assert.equal(opened.status, 200);
    token = opened.body.link.token;
    assert.match(token, /^[A-Za-z0-9]{12}$/);
    assert.equal(opened.body.link.url, `https://ewayeasy.in/c/${token}`);
    const changed = await json(await owner("POST", "/catalogue-link", { rates: true, firmGstin: "24AAAAA0000A1Z5" }));
    assert.equal(changed.body.link.token, token);
    assert.equal(changed.body.link.rates, true);
    firstSync = (await json(await owner("POST", "/sync", { collections: {} }))).body.serverTime;
  });

  it("shows the ticked products to anyone with the link, without the owner's private details", async () => {
    const page = await json(await visitor("GET", `/c/${token}`));
    assert.equal(page.status, 200);
    assert.equal(page.body.firm.name, "Shree Pipes");
    assert.equal(page.body.firm.phone, "9876543210");
    assert.equal(page.body.firm.email, undefined);
    assert.deepEqual(page.body.products.map((product: { id: string }) => product.id).sort(), ["p1", "p2"]);
    const elbow = page.body.products.find((product: { id: string }) => product.id === "p1");
    assert.equal(elbow.discount, undefined, "the usual discount is the owner's business");
    assert.equal(elbow.variants[0].ratePaise, 1200);
    assert.deepEqual(elbow.variants[0].packs, [{ name: "Pack", quantity: 100 }, { name: "Box Pack", quantity: 500 }]);

    await owner("POST", "/catalogue-link", { rates: false, firmGstin: "24AAAAA0000A1Z5" });
    const noRates = await json(await visitor("GET", `/c/${token}`));
    const plain = noRates.body.products.find((product: { id: string }) => product.id === "p1");
    assert.equal(plain.ratePaise, undefined);
    assert.equal(plain.variants[0].ratePaise, undefined);
  });

  it("serves a product's photo, but not a hidden product's and not through a wrong link", async () => {
    const photo = await visitor("GET", `/c/${token}/photo/p1?v=1`);
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get("content-type"), "image/jpeg");
    assert.equal(Buffer.from(await photo.arrayBuffer()).toString(), "not really a jpeg");
    assert.equal((await visitor("GET", `/c/${token}/photo/p3`)).status, 404);
    assert.equal((await visitor("GET", `/c/AAAAAAAAAAAA`)).status, 404);
  });

  it("takes an order in packs, works out the units, and the owner's app receives it with a notification", async () => {
    const placed = await json(await visitor("POST", `/c/${token}/orders`, {
      customer: { name: "Ramesh", mobile: "+91 99887 76655", gstin: gstin(1), firmName: "Buyer Traders", address: "Plot 4, GIDC", state: "Gujarat", pincode: "360003" },
      note: "Deliver on Monday",
      lines: [
        { productId: "p1", variantId: "v1", pack: "Box Pack", count: 2 },
        { productId: "p1", variantId: "v1", pack: "box pack", count: 1 },
        { productId: "p1", variantId: "v2", count: 30 },
        { productId: "p2", pack: "Box Pack", count: 1 },
      ],
    }));
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    assert.equal(placed.body.number, 1);

    const synced = await json(await owner("POST", "/sync", { since: firstSync, collections: {} }));
    const record = synced.body.changes.orders.find((item: { id: string }) => item.id === placed.body.id);
    const order = record.data;
    assert.equal(order.status, "new");
    assert.equal(order.customer.mobile, "9988776655");
    assert.deepEqual([order.partyId, order.via], ["pt1", "party"], "matched to the saved party by its GSTIN");
    assert.equal(order.note, "Deliver on Monday");
    assert.equal(order.lines.length, 3, "the same item and pack twice is one line");
    const boxes = order.lines.find((line: { variantId?: string; pack?: string }) => line.variantId === "v1");
    assert.deepEqual([boxes.pack, boxes.count, boxes.perPack, boxes.quantity, boxes.ratePaise, boxes.name, boxes.variant], ["Box Pack", 3, 500, 1500, 1200, "Plain Elbow", "1/2, 3mtr"]);
    const loose = order.lines.find((line: { variantId?: string }) => line.variantId === "v2");
    assert.deepEqual([loose.pack, loose.count, loose.quantity], [undefined, 30, 30]);

    const notices = await json(await owner("GET", "/notifications"));
    const notice = (notices.body.notifications ?? notices.body.notices ?? []).find((item: { route: string }) => item.route === "order");
    assert.ok(notice, JSON.stringify(notices.body));
    assert.equal(notice.targetId, placed.body.id);
    assert.match(notice.title, /New order #1 from Buyer Traders/);
  });

  it("refuses an order with a wrong mobile, an item not in the catalogue, or part of a pack", async () => {
    const order = (lines: unknown[], mobile = "9876501234") => visitor("POST", `/c/${token}/orders`, { customer: { ...ASHA, mobile }, lines });
    assert.equal((await json(await order([{ productId: "p2", count: 1 }], "12345"))).body.error, "bad_mobile");
    const without = (key: string, value?: string) => visitor("POST", `/c/${token}/orders`, { customer: { ...ASHA, mobile: "9876501234", [key]: value }, lines: [{ productId: "p2", count: 1 }] });
    // Orders from one address are limited to 12 an hour, so two of the required details are tried here.
    assert.equal((await json(await without("firmName"))).body.message, "Enter your firm name.");
    assert.equal((await json(await without("pincode", "36031"))).body.message, "Enter your 6-digit PIN code.");
    assert.equal((await json(await order([{ productId: "p3", count: 1 }]))).body.error, "item_gone");
    assert.equal((await json(await order([{ productId: "p1", count: 1 }]))).body.error, "item_gone", "a product with variants needs one");
    assert.equal((await json(await order([{ productId: "p1", variantId: "v2", pack: "Box Pack", count: 1 }]))).body.error, "item_gone", "v2 has no box pack");
    assert.equal((await json(await order([{ productId: "p2", pack: "Box Pack", count: 1.5 }]))).body.error, "bad_count");
    const second = await json(await order([{ productId: "p2", count: 2.5 }]));
    assert.equal(second.status, 201);
    assert.equal(second.body.number, 2);
  });

  it("fills a customer's GSTIN details as the owner's lookup: free ones first, nothing after the credits run out", async () => {
    const first = await json(await visitor("POST", `/c/${token}/gstin`, { gstin: gstin(1) }));
    assert.equal(first.status, 200);
    assert.equal(first.body.legalName, "BUYER TRADERS");
    assert.equal(first.body.pincode, "360003");
    const again = await json(await visitor("POST", `/c/${token}/gstin`, { gstin: gstin(1) }));
    assert.equal(again.status, 200, "a GSTIN already looked up is free");
    const before = lookups;
    const paid = await json(await visitor("POST", `/c/${token}/gstin`, { gstin: gstin(2) }));
    assert.equal(paid.status, 503, "no free lookups left and no credits: the customer types the details");
    assert.equal(lookups, before, "no lookup was made");
  });

  it("keeps one link for each firm, each showing that firm with its own logo, else the business logo", async () => {
    const main = `data:image/png;base64,${Buffer.from("main logo").toString("base64")}`;
    const secondLogo = `data:image/png;base64,${Buffer.from("second logo").toString("base64")}`;
    const [withLogo, withoutLogo] = [gstin(7), gstin(8)];
    await owner("POST", "/sync", { collections: { business: [{ id: "profile", updatedAt: now(), data: {
      name: "Shree Pipes", gstin: "24AAAAA0000A1Z5", state: "Gujarat", address: "Rajkot", pincode: "360001", phone: "9876543210", timezone: "Asia/Kolkata",
      logo: { dataUri: main, updatedAt: now() },
      gstRegistrations: [
        { gstin: "24AAAAA0000A1Z5", displayName: "Main", state: "Gujarat", isDefault: true },
        { gstin: withLogo, displayName: "Second", state: "Gujarat", isDefault: false, name: "Second Firm Traders", address: "Station Road", pincode: "360001", logo: { dataUri: secondLogo, updatedAt: now() } },
        { gstin: withoutLogo, displayName: "Third", state: "Gujarat", isDefault: false, name: "Third Firm", address: "Gondal", pincode: "360311" },
      ],
    } }] } });

    assert.equal((await json(await owner("GET", `/catalogue-link?gstin=${withLogo}`))).body.link, null, "a firm has no link until one is made for it");
    const secondLink = (await json(await owner("POST", "/catalogue-link", { rates: true, firmGstin: withLogo }))).body.link;
    const thirdLink = (await json(await owner("POST", "/catalogue-link", { rates: false, firmGstin: withoutLogo }))).body.link;
    assert.notEqual(secondLink.token, token);
    assert.notEqual(thirdLink.token, secondLink.token);

    const secondPage = await json(await visitor("GET", `/c/${secondLink.token}`));
    assert.equal(secondPage.body.firm.name, "Second Firm Traders");
    assert.equal(secondPage.body.firm.address, "Station Road");
    assert.equal(secondPage.body.firm.logo, secondLogo);
    const thirdPage = await json(await visitor("GET", `/c/${thirdLink.token}`));
    assert.equal(thirdPage.body.firm.name, "Third Firm");
    assert.equal(thirdPage.body.firm.logo, main, "a firm without its own logo shows the business logo");
    const mainPage = await json(await visitor("GET", `/c/${token}`));
    assert.equal(mainPage.body.firm.name, "Shree Pipes", "the first firm's link still shows the first firm");
    assert.equal(mainPage.body.firm.logo, main);

    // Products are per firm: ones saved before products per firm list no firm and are the main firm's.
    const ids = (page: { body: { products: { id: string }[] } }) => page.body.products.map((product) => product.id).sort();
    assert.deepEqual(ids(mainPage), ["p1", "p2"]);
    assert.deepEqual(ids(secondPage), [], "another firm shows none of the main firm's products");
    // One product in two firms is one record listing both; one only in the second firm is not on the main link.
    await owner("POST", "/sync", { collections: { products: [
      { id: "p2", updatedAt: now(), data: { id: "p2", name: "Solvent", hsn: "3506", unit: "NOS", taxRate: 18, unitPricePaise: 9000, updatedAt: now(), packs: [{ name: "Box Pack", quantity: 24 }], firms: ["24AAAAA0000A1Z5", withLogo.toLowerCase()] } },
      { id: "p4", updatedAt: now(), data: { id: "p4", name: "Grinding wheel", hsn: "6804", unit: "NOS", taxRate: 18, unitPricePaise: 4000, updatedAt: now(), firms: [withLogo] } },
    ] } });
    assert.deepEqual(ids(await json(await visitor("GET", `/c/${secondLink.token}`))), ["p2", "p4"]);
    assert.deepEqual(ids(await json(await visitor("GET", `/c/${token}`))), ["p1", "p2"]);
    assert.equal((await json(await visitor("POST", `/c/${secondLink.token}/orders`, { customer: { ...ASHA, mobile: "9876501234" }, lines: [{ productId: "p1", variantId: "v1", count: 1 }] }))).body.error, "item_gone", "an order through a firm's link takes only that firm's products");
    assert.equal((await visitor("GET", `/c/${token}/photo/p4`)).status, 404, "nor its photos");

    // Switching firms in the app: each firm gets back its own link, unchanged.
    assert.equal((await json(await owner("GET", "/catalogue-link?gstin=24AAAAA0000A1Z5"))).body.link.token, token);
    assert.equal((await json(await owner("GET", `/catalogue-link?gstin=${withLogo.toLowerCase()}`))).body.link.token, secondLink.token);
    const all = await json(await owner("GET", "/catalogue-link"));
    assert.equal(all.body.links.length, 3);
    assert.equal(all.body.link.token, thirdLink.token, "without a GSTIN (older apps): the link changed last");
    const again = await json(await owner("POST", "/catalogue-link", { rates: false, firmGstin: withLogo }));
    assert.equal(again.body.link.token, secondLink.token, "a firm's link keeps its address when its rates change");

    // Stopping one firm's link leaves the others open.
    await owner("DELETE", `/catalogue-link?gstin=${withoutLogo}`);
    assert.equal((await visitor("GET", `/c/${thirdLink.token}`)).status, 404);
    assert.equal((await visitor("GET", `/c/${secondLink.token}`)).status, 200);
    assert.equal((await visitor("GET", `/c/${token}`)).status, 200);
    await owner("DELETE", `/catalogue-link?gstin=${withLogo}`);
    assert.equal((await visitor("GET", `/c/${secondLink.token}`)).status, 404);
  });

  it("still opens the one link an account had before links per firm, and keeps it as that firm's link", async () => {
    const LEGACY = "catalogue-legacy";
    const legacyOwner = (method: string, route: string, body?: unknown) =>
      fetch(`${base}${route}`, { method, headers: { "content-type": "application/json", "x-workspace-id": LEGACY }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const secondGstin = gstin(9);
    // Written the way the server stored it before links per firm, before the server first reads this account.
    const { withDoc, withWorkspace } = await import("../src/lib/store");
    const old = "LegacyLink12";
    const at = now();
    // Test sign-in (sandbox) keeps a device's account as sbx_<its id>.
    await withDoc("catalogue_links", old, () => ({ next: { token: old, workspaceId: `sbx_${LEGACY}`, createdAt: at }, result: null }));
    await withWorkspace(`sbx_${LEGACY}`, (workspace) => { workspace.catalogueLink = { token: old, firmGstin: secondGstin, rates: true, createdAt: at, updatedAt: at }; });
    await legacyOwner("POST", "/sync", { collections: { business: [{ id: "profile", updatedAt: now(), data: {
      name: "Iron Works", gstin: "24AAAAA0000A1Z5", state: "Gujarat", address: "Rajkot", pincode: "360001", phone: "9876500000", timezone: "Asia/Kolkata",
      gstRegistrations: [{ gstin: secondGstin, displayName: "Second", state: "Gujarat", isDefault: false, name: "Second Firm Traders", address: "Station Road", pincode: "360001" }],
    } }] } });

    const page = await json(await visitor("GET", `/c/${old}`));
    assert.equal(page.status, 200);
    assert.equal(page.body.firm.name, "Second Firm Traders");
    assert.equal((await json(await legacyOwner("GET", `/catalogue-link?gstin=${secondGstin}`))).body.link.token, old);
    assert.equal((await json(await legacyOwner("GET", "/catalogue-link?gstin=24AAAAA0000A1Z5"))).body.link, null, "the other firm has no link yet");

    const ironLink = (await json(await legacyOwner("POST", "/catalogue-link", { rates: true, firmGstin: "24AAAAA0000A1Z5" }))).body.link;
    assert.notEqual(ironLink.token, old, "a link for the other firm is a new link; the old one is not moved");
    assert.equal((await json(await visitor("GET", `/c/${old}`))).body.firm.name, "Second Firm Traders");
    assert.equal((await json(await visitor("GET", `/c/${ironLink.token}`))).body.firm.name, "Iron Works");
    assert.equal((await json(await legacyOwner("GET", "/catalogue-link"))).body.links.length, 2);
  });

  it("closes the link when the owner stops it; orders already received stay", async () => {
    const stopped = await json(await owner("DELETE", "/catalogue-link?gstin=24AAAAA0000A1Z5"));
    assert.equal(stopped.body.link, null);
    assert.equal((await visitor("GET", `/c/${token}`)).status, 404);
    assert.equal((await visitor("POST", `/c/${token}/orders`, { customer: { ...ASHA, mobile: "9876501234" }, lines: [{ productId: "p2", count: 1 }] })).status, 404);
    const all = await json(await owner("POST", "/sync", { collections: {} }));
    assert.equal(all.body.changes.orders.length, 2);
    const reopened = await json(await owner("POST", "/catalogue-link", { rates: true, firmGstin: "" }));
    assert.notEqual(reopened.body.link.token, token, "a stopped link never opens again");
  });
});
