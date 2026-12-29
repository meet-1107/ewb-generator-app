import { catalogueLimit, planProblem } from "./account-plan";
import { snapshot, type UserRow } from "./admin-data";
import { peekWorkspace, type Workspace } from "./store";
import { linksOf } from "../routes/catalogue";

/**
 * Products, catalogue links and the orders customers send through them, account by account, for the admin
 * panel. Read from the app's synced records only when one of these pages is opened (they are not part of the
 * shared snapshot, which every page loads), and kept for five minutes.
 *
 * A catalogue PDF is made on the phone and never reaches the server, so only shared links are known here.
 */

type Loose = Record<string, unknown>;
const text = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const list = (value: unknown) => (Array.isArray(value) ? (value.filter((item) => item && typeof item === "object") as Loose[]) : []);

const saved = (workspace: Workspace, name: string) =>
  Object.values(workspace.sync[name] ?? {}).filter((record) => !record.deleted && record.data && typeof record.data === "object").map((record) => ({ ...(record.data as Loose), changedAt: record.updatedAt }) as Loose & { changedAt: string });

export type ProductRow = {
  id: string; name: string; service: boolean; category: string; hsn: string; unit: string; taxRate: number; ratePaise: number; rateIncludesTax: boolean;
  variants: number; photo: boolean; inCatalogue: boolean; changedAt: string;
};

export type OrderLineRow = { name: string; variant: string; itemCode: string; hsn: string; unit: string; pack: string; count: number; quantity: number; ratePaise: number; rateIncludesTax: boolean; taxRate: number };
/** "new": not opened in the app yet; "seen": opened; "done"; "converted": made into an invoice or challan; "rejected". */
export type OrderStatus = "new" | "seen" | "done" | "converted" | "rejected";
export type OrderRow = {
  uid: string; id: string; number: number; createdAt: string; status: OrderStatus; firmGstin: string;
  customerName: string; customerFirm: string; customerMobile: string; customerGstin: string; customerPlace: string;
  /** "party": a saved customer; "personal": through that customer's own old link; "link": anyone with the link. */
  via: string; items: number; totalPaise: number; ratesShown: boolean; documentType: string; note: string; lines: OrderLineRow[];
};

export type LinkRow = { firmGstin: string; rates: boolean; orders: "parties" | "anyone"; createdAt: string; updatedAt: string };

export type ShopRow = {
  uid: string; products: number; services: number; variants: number; withPhoto: number; inCatalogue: number; lastProductAt: string | null;
  links: LinkRow[]; linkOpen: boolean; catalogueLimit: number | null; firstLinkAt: string | null;
  orders: number; ordersNew: number; ordersConverted: number; ordersRejected: number; ordersPaise: number; lastOrderAt: string | null;
};

export function productsOf(workspace: Workspace): ProductRow[] {
  return saved(workspace, "products").filter((product) => text(product["name"])).map((product) => {
    const variants = list(product["variants"]).filter((variant) => text(variant["name"]));
    return {
      id: String(product["id"] ?? ""), name: text(product["name"]), service: product["kind"] === "service", category: text(product["category"]), hsn: text(product["hsn"], 8), unit: text(product["unit"], 12),
      taxRate: number(product["taxRate"]), ratePaise: number(product["unitPricePaise"]) || number(variants[0]?.["unitPricePaise"]), rateIncludesTax: product["rateIncludesTax"] === true,
      variants: variants.length, photo: Boolean(text(product["photoAt"])), inCatalogue: product["hideInCatalogue"] !== true, changedAt: product.changedAt,
    };
  }).sort((a, b) => b.changedAt.localeCompare(a.changedAt));
}

/** The order's amount with GST at the rates it was sent with, as the app works it out (lib/orders.ts: orderTotals). */
function totalOf(lines: OrderLineRow[]) {
  return lines.reduce((sum, line) => {
    const gross = Math.round(line.quantity * line.ratePaise);
    return sum + (line.rateIncludesTax ? gross : gross + Math.round((gross * line.taxRate) / 100));
  }, 0);
}

export function ordersOf(uid: string, workspace: Workspace): OrderRow[] {
  return saved(workspace, "orders").map((order): OrderRow => {
    const customer = (order["customer"] && typeof order["customer"] === "object" ? order["customer"] : {}) as Loose;
    const lines = list(order["lines"]).map((line): OrderLineRow => ({
      name: text(line["name"]), variant: text(line["variant"]), itemCode: text(line["itemCode"], 40), hsn: text(line["hsn"], 8), unit: text(line["unit"], 12), pack: text(line["pack"], 40),
      count: number(line["count"]), quantity: number(line["quantity"]), ratePaise: number(line["ratePaise"]), rateIncludesTax: line["rateIncludesTax"] === true, taxRate: number(line["taxRate"]),
    }));
    const status = text(order["status"], 20);
    return {
      uid, id: String(order["id"] ?? ""), number: number(order["number"]), createdAt: text(order["createdAt"], 40) || order.changedAt,
      status: status === "rejected" ? "rejected" : text(order["invoiceId"]) ? "converted" : status === "done" ? "done" : status === "seen" ? "seen" : "new",
      firmGstin: text(order["firmGstin"], 15), customerName: text(customer["name"]), customerFirm: text(customer["firmName"]), customerMobile: text(customer["mobile"], 20), customerGstin: text(customer["gstin"], 15),
      customerPlace: [text(customer["address"]), text(customer["state"]), text(customer["pincode"], 6)].filter(Boolean).join(", "),
      via: text(order["via"], 20) || "party", items: lines.length, totalPaise: totalOf(lines), ratesShown: order["rates"] !== false, documentType: text(order["documentType"], 40), note: text(order["note"], 500), lines,
    };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Whether the account's plan keeps its links open now (as lib/account-plan.ts: linkIsOpen, without asking Google again). */
function planKeepsLinks(workspace: Workspace) {
  const problem = workspace.plan ? planProblem(workspace.plan, "orders") : null;
  return !problem || problem.code === "plan_limit";
}

export function shopRowOf(uid: string, workspace: Workspace): ShopRow {
  const products = productsOf(workspace);
  const orders = ordersOf(uid, workspace);
  const links = linksOf(workspace).map(({ firmGstin, rates, orders: who, createdAt, updatedAt }): LinkRow => ({ firmGstin, rates, orders: who === "anyone" ? "anyone" : "parties", createdAt, updatedAt }));
  const count = (status: OrderStatus) => orders.filter((order) => order.status === status).length;
  return {
    uid,
    products: products.filter((product) => !product.service).length,
    services: products.filter((product) => product.service).length,
    variants: products.reduce((sum, product) => sum + product.variants, 0),
    withPhoto: products.filter((product) => product.photo).length,
    inCatalogue: products.filter((product) => product.inCatalogue).length,
    lastProductAt: products[0]?.changedAt ?? null,
    links, linkOpen: links.length > 0 && planKeepsLinks(workspace), catalogueLimit: catalogueLimit(workspace), firstLinkAt: links.map((link) => link.createdAt).sort()[0] ?? null,
    orders: orders.length, ordersNew: count("new"), ordersConverted: count("converted"), ordersRejected: count("rejected"),
    ordersPaise: orders.filter((order) => order.status !== "rejected").reduce((sum, order) => sum + order.totalPaise, 0),
    lastOrderAt: orders[0]?.createdAt ?? null,
  };
}

export type ShopData = { builtAt: string; rows: ShopRow[]; orders: OrderRow[] };
const TTL_MS = 5 * 60_000;
let cached: { data: ShopData; at: number } | null = null;
let building: Promise<ShopData> | null = null;

async function build(): Promise<ShopData> {
  // Also refuses when there are too many accounts to read one by one.
  const ids = [...(await snapshot()).workspaces.keys()];
  const rows: ShopRow[] = [];
  const orders: OrderRow[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(10, ids.length) }, async () => {
    while (next < ids.length) {
      const uid = ids[next++]!;
      const workspace = await peekWorkspace(uid, { syncNames: ["products", "orders"] });
      if (!workspace) continue;
      const row = shopRowOf(uid, workspace);
      if (!row.products && !row.services && !row.links.length && !row.orders) continue;
      rows.push(row);
      orders.push(...ordersOf(uid, workspace));
    }
  }));
  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { builtAt: new Date().toISOString(), rows, orders };
}

/** Accounts with products, a catalogue link or orders, and every order, newest first. */
export async function shopData(fresh = false): Promise<ShopData> {
  if (!fresh && cached && Date.now() - cached.at < TTL_MS) return cached.data;
  building ??= build().then((data) => {
    cached = { data, at: Date.now() };
    return data;
  }).finally(() => { building = null; });
  return building;
}

export function shopSummary(data: ShopData, users: UserRow[]) {
  const count = (test: (row: ShopRow) => boolean) => data.rows.filter(test).length;
  const add = (value: (row: ShopRow) => number) => data.rows.reduce((sum, row) => sum + value(row), 0);
  return {
    accounts: users.length,
    withProducts: count((row) => row.products + row.services > 0),
    products: add((row) => row.products + row.services),
    withLink: count((row) => row.links.length > 0),
    linksOpen: count((row) => row.linkOpen),
    withOrders: count((row) => row.orders > 0),
    orders: data.orders.length,
    ordersNew: add((row) => row.ordersNew),
    ordersConverted: add((row) => row.ordersConverted),
    ordersPaise: add((row) => row.ordersPaise),
  };
}
