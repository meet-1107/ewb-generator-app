import { randomBytes, randomUUID } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { GstinApiError, gstinApiConfigured } from "../lib/gstinapi";
import { isKnownGstin, verifyGstin } from "../lib/gstin-registry";
import { addNotice, pushNotices } from "../lib/notify";
import { rateLimit } from "../lib/rate-limit";
import { peekWorkspace, readDoc, withDoc, withWorkspace, type CatalogueLink, type PeekSpec, type PersonalLink, type Workspace } from "../lib/store";
import { gstinProblem } from "../lib/validation";
import { creditCosts, FREE_GST_LOOKUPS, holdCredits, refundCredits, settleCredits } from "../lib/wallet";

/**
 * Catalogue link. The user shares one link (https://ewayeasy.in/c/<token>); whoever opens it sees the
 * catalogue (the products ticked for it, with or without rates, as saved in the app right now) and can send
 * an order. The order is written into the account's synced "orders" collection, so the app gets it with its
 * next sync, and a notification goes to the user's phones.
 *
 * The token is the only key. catalogue_links/<token> names the account; one of the account's own links (one
 * for each firm) must still have the same token, so stopping a link (which removes it) closes it at once.
 *
 * Who may order: through a firm's link, only customers saved in the app's Parties (their mobile or GSTIN must
 * match one), or nobody when the firm takes orders only through personal links (the link then shows the
 * catalogue). A personal link is one saved party's own link: it shows the firm's catalogue, fills in the party's
 * details, and only the party's mobile can order through it. Stopping a firm's link stops its personal links too.
 */

const LINKS = "catalogue_links";
const URL_BASE = (process.env["CATALOGUE_URL_BASE"] ?? "https://ewayeasy.in/c/").replace(/\/?$/, "/");
const TOKEN = /^[A-Za-z0-9]{12}$/;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
};
/** GSTINs new to the registry that customers may look up through one link in a day (each can cost the owner a credit). */
const LOOKUPS_PER_DAY = limit("CATALOGUE_GSTIN_LOOKUPS_PER_DAY", 20);
/** Orders one link takes in a day: a guard against a flood, far above a real day's orders. */
const ORDERS_PER_DAY = limit("CATALOGUE_ORDERS_PER_DAY", 200);

type DayCount = { day: string; count: number };
/** `partyId`, `firmGstin`: a party's own link (a PersonalLink of the account), not a firm's link. */
type LinkDoc = { token: string; workspaceId: string; createdAt: string; lookups?: DayCount; orders?: DayCount; partyId?: string; firmGstin?: string };

/** Today in India, "2026-12-21": the day the daily limits count. */
const indiaDay = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const newToken = () => [...randomBytes(12)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
/** Firms one account may have links for. */
const MAX_LINKS = 25;
/** Personal links one account may have (each a saved party's, for one firm). */
const MAX_PERSONAL_LINKS = 2000;

const sameFirm = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
/**
 * The account's links, one for each firm (GSTIN). An account from before links per firm kept its one link in
 * `catalogueLink`: it still opens, as the link of the firm it shows.
 */
export function linksOf(workspace: Pick<Workspace, "catalogueLink" | "catalogueLinks"> | null | undefined): CatalogueLink[] {
  const links = [...(workspace?.catalogueLinks ?? [])];
  const legacy = workspace?.catalogueLink;
  if (legacy && !links.some((link) => link.token === legacy.token || sameFirm(link.firmGstin, legacy.firmGstin))) links.push(legacy);
  return links;
}
/** The links, with an old single link moved into the list: done before a change. */
function settledLinks(workspace: Workspace) {
  workspace.catalogueLinks = linksOf(workspace);
  delete workspace.catalogueLink;
  return workspace.catalogueLinks;
}
/** The GSTIN asked for in ?gstin=; undefined when not given (apps from before links per firm). */
const askedGstin = (req: Request) => (typeof req.query["gstin"] === "string" ? req.query["gstin"].trim().toUpperCase() : undefined);
const linkView = (link: CatalogueLink | undefined) => (link ? { ...link, orders: link.orders ?? "parties", url: `${URL_BASE}${link.token}` } : null);
const round3 = (value: number) => Math.round(value * 1000) / 1000;

/* ---------- The account's products, as the customer may see them ---------- */

type Pack = { name: string; quantity: number };
type Loose = Record<string, unknown>;
const text = (value: unknown, max = 200) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const list = (value: unknown) => (Array.isArray(value) ? (value.filter((item) => item && typeof item === "object") as Loose[]) : []);
const packsOf = (value: unknown): Pack[] => list(value).map((pack) => ({ name: text(pack["name"], 40), quantity: number(pack["quantity"]) ?? 0 })).filter((pack) => pack.name && pack.quantity > 0);
const variantsOf = (product: Loose) => list(product["variants"]).filter((variant) => typeof variant["id"] === "string" && text(variant["name"]));
const isService = (product: Loose) => (product["kind"] === "service" || product["kind"] === "goods" ? product["kind"] === "service" : /^99/.test(text(product["hsn"])));

/** Products in the catalogue: saved, named, and not ticked off (Choose products in the app). */
/**
 * The products a link shows: those of its firm, ticked for the catalogue. A product lists the firms (GSTINs)
 * it is in; one from before products per firm lists none and is the main firm's (the business's own GSTIN).
 */
function productsOf(workspace: Workspace, firmGstin: string) {
  const profile = workspace.sync["business"]?.["profile"];
  const main = profile && !profile.deleted && profile.data && typeof profile.data === "object" ? text((profile.data as Loose)["gstin"]).toUpperCase() : "";
  const firm = (firmGstin.trim() || main).toUpperCase();
  return Object.values(workspace.sync["products"] ?? {})
    .filter((record) => !record.deleted && record.data && typeof record.data === "object")
    .map((record) => record.data as Loose)
    .filter((product) => typeof product["id"] === "string" && text(product["name"]) && product["hideInCatalogue"] !== true)
    .filter((product) => {
      const listed = Array.isArray(product["firms"]) ? product["firms"].filter((item): item is string => typeof item === "string").map((item) => item.trim().toUpperCase()).filter(Boolean) : [];
      return (listed.length ? listed : [main]).includes(firm);
    });
}

/** What the customer's page shows of a product: never its purchase details or usual discount; rates only when the link shows them. */
function publicProduct(product: Loose, rates: boolean) {
  const rate = number(product["unitPricePaise"]) ?? 0;
  const optional = (key: string, value: unknown) => (value === undefined || value === "" || (Array.isArray(value) && !value.length) ? {} : { [key]: value });
  return {
    id: product["id"] as string,
    name: text(product["name"], 120),
    kind: isService(product) ? "service" : "goods",
    unit: text(product["unit"], 10) || "NOS",
    taxRate: number(product["taxRate"]) ?? 0,
    ...optional("category", text(product["category"], 60)),
    ...optional("subCategory", text(product["subCategory"], 60)),
    ...optional("itemCode", text(product["itemCode"], 40)),
    ...optional("description", text(product["description"], 1000)),
    ...optional("attributes", list(product["attributes"]).map((item) => ({ name: text(item["name"], 40), value: text(item["value"], 120) })).filter((item) => item.name && item.value).slice(0, 12)),
    ...(rates ? { ratePaise: rate, ...(product["rateIncludesTax"] === true ? { rateIncludesTax: true } : {}) } : {}),
    ...optional("variants", variantsOf(product).slice(0, 300).map((variant) => ({
      id: variant["id"] as string,
      name: text(variant["name"], 120),
      ...optional("itemCode", text(variant["itemCode"], 40)),
      ...(rates ? { ratePaise: number(variant["unitPricePaise"]) ?? rate } : {}),
      ...optional("packs", packsOf(variant["packs"])),
    }))),
    ...optional("variantOptions", list(product["variantOptions"]).map((option) => ({ name: text(option["name"], 40), values: (Array.isArray(option["values"]) ? option["values"] : []).map((value) => text(value, 60)).filter(Boolean) })).filter((option) => option.name && option.values.length)),
    ...optional("packNames", (Array.isArray(product["packNames"]) ? product["packNames"] : []).map((name) => text(name, 40)).filter(Boolean)),
    ...optional("packs", packsOf(product["packs"])),
    ...optional("photo", text(product["photoAt"], 40)),
  };
}

/** The seller as the catalogue shows it: the firm of the link's GSTIN, from the synced business profile. */
function firmOf(workspace: Workspace, gstin: string) {
  const record = workspace.sync["business"]?.["profile"];
  if (!record || record.deleted || !record.data || typeof record.data !== "object") return null;
  const business = record.data as Loose;
  const key = (gstin || text(business["gstin"])).toUpperCase();
  const registration = list(business["gstRegistrations"]).find((item) => text(item["gstin"]).toUpperCase() === key);
  // The firm's own logo, else the business logo.
  const logo = (registration?.["logo"] as Loose | undefined)?.["dataUri"] ?? (business["logo"] as Loose | undefined)?.["dataUri"];
  const accent = business["defaultAccentColor"];
  return {
    name: text(registration?.["name"], 120) || text(business["name"], 120),
    gstin: key,
    address: text(registration?.["address"], 300) || text(business["address"], 300),
    state: text(registration?.["state"], 60) || text(business["state"], 60),
    pincode: text(registration?.["pincode"], 10) || text(business["pincode"], 10),
    phone: text(business["phone"], 20),
    ...(typeof logo === "string" && /^data:image\/(png|jpeg|webp);base64,/.test(logo) && logo.length < 400_000 ? { logo } : {}),
    ...(typeof accent === "string" && /^#[0-9a-fA-F]{6}$/.test(accent) ? { accent } : {}),
  };
}

/* ---------- Saved parties: who may order ---------- */

/** A party saved in the app (synced "parties"), if it is still there. */
function partyOf(workspace: Workspace | null, id: string) {
  const record = workspace?.sync["parties"]?.[id];
  return record && !record.deleted && record.data && typeof record.data === "object" ? (record.data as Loose) : null;
}
function partiesOf(workspace: Workspace) {
  return Object.values(workspace.sync["parties"] ?? {}).filter((record) => !record.deleted && record.data && typeof record.data === "object").map((record) => record.data as Loose);
}
/** What a party's own link shows of the party, to fill in the order: never its phone (the customer types it to order). */
function partyView(party: Loose) {
  const view: Record<string, string> = { name: text(party["name"], 120) };
  for (const key of ["gstin", "address", "state", "pincode"]) {
    const value = text(party[key], key === "address" ? 300 : 60);
    if (value) view[key] = value;
  }
  return view;
}
/** The firm's link a token opens: its own, or, for a party's own link, its firm's link. Null when it is gone. */
function linkOfToken(workspace: Workspace, token: string): { link: CatalogueLink; personal: PersonalLink | null } | null {
  const personal = (workspace.personalLinks ?? []).find((item) => item.token === token) ?? null;
  const link = personal ? linksOf(workspace).find((item) => sameFirm(item.firmGstin, personal.firmGstin)) : linksOf(workspace).find((item) => item.token === token);
  return link ? { link, personal } : null;
}

/** The link's account, if the link is still open. A party's own link also needs the party still saved. */
async function openLink(token: string, spec: PeekSpec) {
  if (!TOKEN.test(token)) return null;
  const doc = await readDoc<LinkDoc>(LINKS, token);
  if (!doc) return null;
  const workspace = await peekWorkspace(doc.workspaceId, doc.partyId ? { ...spec, syncKeys: [...(spec.syncKeys ?? []), `parties/${doc.partyId}`] } : spec);
  const found = workspace ? linkOfToken(workspace, token) : null;
  if (!workspace || !found) return null;
  const party = found.personal ? partyOf(workspace, found.personal.partyId) : null;
  if (found.personal && !party) return null;
  return { doc, workspace, link: found.link, personal: found.personal, party };
}

const closed = (res: Response) => res.status(404).json({ error: "link_closed", message: "This catalogue link is no longer open. Ask the seller for a new link." });

/** Counts one use against a link's daily limit; false when the limit is reached (nothing counted). */
function countToday(token: string, field: "lookups" | "orders", max: number) {
  return withDoc<LinkDoc, boolean>(LINKS, token, (current) => {
    if (!current) return { next: null, result: false };
    const day = indiaDay();
    const used = current[field]?.day === day ? current[field]!.count : 0;
    if (used >= max) return { next: current, result: false };
    return { next: { ...current, [field]: { day, count: used + 1 } }, result: true };
  });
}

/* ---------- Public: the customer's page (no sign-in) ---------- */

export const publicCatalogueRouter: IRouter = Router();

publicCatalogueRouter.get("/c/:token", rateLimit({ windowMs: 60_000, max: 60 }), async (req, res) => {
  const open = await openLink(String(req.params["token"]), { syncNames: ["products", "business"] });
  if (!open) return closed(res);
  const firm = firmOf(open.workspace, open.link.firmGstin);
  if (!firm?.name) return closed(res);
  // `orders`: who may order here; a party's own link also fills in the party's details.
  return res.json({
    firm,
    rates: open.link.rates,
    orders: open.party ? "personal" : open.link.orders ?? "parties",
    ...(open.party ? { party: partyView(open.party) } : {}),
    products: productsOf(open.workspace, open.link.firmGstin).map((product) => publicProduct(product, open.link.rates)),
  });
});

/** A product's photo. The page asks with ?v=<when the photo changed>, so a changed photo has a new address. */
publicCatalogueRouter.get("/c/:token/photo/:productId", rateLimit({ windowMs: 60_000, max: 300 }), async (req, res) => {
  const id = String(req.params["productId"]);
  if (!/^[\w-]{1,100}$/.test(id)) return res.status(404).json({ error: "no_photo", message: "No photo." });
  const open = await openLink(String(req.params["token"]), { syncKeys: [`products/${id}`, `photos/${id}`, "business/profile"] });
  if (!open) return closed(res);
  const record = open.workspace.sync["photos"]?.[id];
  const uri = record && !record.deleted ? (record.data as Loose | undefined)?.["uri"] : undefined;
  const match = typeof uri === "string" ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(uri) : null;
  if (!productsOf(open.workspace, open.link.firmGstin).some((product) => product["id"] === id) || !match) return res.status(404).json({ error: "no_photo", message: "No photo." });
  res.setHeader("Content-Type", match[1]!);
  res.setHeader("Cache-Control", "public, max-age=86400");
  return res.send(Buffer.from(match[2]!, "base64"));
});

/**
 * The customer's GSTIN → their registered name, address, state and PIN. A GSTIN already in the registry is
 * free. A new one counts as the seller's lookup, as if looked up in the app (free, unless GSTIN_FREE_LOOKUPS
 * sets a limit), and only LOOKUPS_PER_DAY a day per link, since anyone with the link can ask; when none is
 * left the customer types the details. A failed lookup costs nothing.
 */
publicCatalogueRouter.post("/c/:token/gstin", rateLimit({ windowMs: 60 * 60_000, max: 30 }), async (req, res) => {
  const token = String(req.params["token"]);
  const gstin = String(req.body?.gstin ?? "").trim().toUpperCase();
  const problem = gstinProblem(gstin);
  if (problem) return res.status(400).json({ error: "invalid_gstin", message: problem });
  const unavailable = () => res.status(503).json({ error: "lookup_unavailable", message: "Could not fetch the details. Please fill them in yourself." });
  if (!gstinApiConfigured) return unavailable();
  const open = await openLink(token, {});
  if (!open) return closed(res);
  const owner = open.doc.workspaceId;

  type Plan = { kind: "free" | "counted" } | { kind: "paid"; entryId: string | null } | { kind: "none" };
  let plan: Plan = { kind: "free" };
  if (!(await isKnownGstin(gstin))) {
    if (!(await countToday(token, "lookups", LOOKUPS_PER_DAY))) return unavailable();
    const now = new Date().toISOString();
    plan = await withWorkspace(owner, (workspace): Plan => {
      const lookups = (workspace.gstLookups ??= {});
      if (lookups[gstin]) return { kind: "free" };
      if (Object.keys(lookups).length < FREE_GST_LOOKUPS || !creditCosts.gst_verify) {
        lookups[gstin] = now;
        return { kind: "counted" };
      }
      const hold = holdCredits(workspace, "gst_verify", gstin);
      if (!hold.ok) return { kind: "none" };
      lookups[gstin] = now;
      return { kind: "paid", entryId: hold.entryId };
    });
    if (plan.kind === "none") return unavailable();
  }
  const entryId = plan.kind === "paid" ? plan.entryId : null;
  const charged = plan.kind === "counted" || plan.kind === "paid";
  /** The account did not pay for a lookup after all: the count (and a paid lookup's credit) goes back. */
  const undo = async (note: string) => {
    if (!charged) return;
    await withWorkspace(owner, (workspace) => {
      if (workspace.gstLookups) delete workspace.gstLookups[gstin];
      refundCredits(workspace, entryId, note);
    });
  };

  try {
    const { record, cached } = await verifyGstin(gstin);
    if (cached) await undo("Already verified: no charge");
    else if (entryId) await withWorkspace(owner, (workspace) => settleCredits(workspace, entryId, { targetId: gstin, note: "Customer's GSTIN, catalogue order" }));
    return res.json({ gstin: record.gstin, legalName: record.legalName, tradeName: record.tradeName, status: record.status, address: record.address, city: record.city, state: record.state, pincode: record.pincode });
  } catch (error) {
    await undo("Verification failed: refunded").catch(() => undefined);
    if (error instanceof GstinApiError && error.code === "NOT_FOUND") return res.status(404).json({ error: "not_found", message: "This GSTIN is not registered with the GST network." });
    req.log?.warn({ err: (error as Error).message }, "Catalogue GSTIN lookup failed");
    return unavailable();
  }
});

/** "98765 43210", "+91 98765 43210", "098765 43210" → "9876543210"; null when it is not an Indian mobile. */
function mobileOf(value: string) {
  const digits = value.replace(/\D/g, "");
  const ten = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

const orderSchema = z.object({
  customer: z.object({
    name: z.string().trim().min(2).max(80),
    mobile: z.string().trim().max(20),
    gstin: z.string().trim().max(20).optional(),
    // The seller needs to know who and where: firm, address, state and PIN are required.
    firmName: z.string().trim().min(2).max(120),
    address: z.string().trim().min(3).max(300),
    state: z.string().trim().min(2).max(60),
    pincode: z.string().trim().max(10),
  }),
  note: z.string().trim().max(500).optional(),
  lines: z.array(z.object({
    productId: z.string().min(1).max(100),
    variantId: z.string().max(100).optional(),
    /** A pack name (Pack, Box Pack…); without one the count is in the product's unit. */
    pack: z.string().max(40).optional(),
    count: z.number().finite().positive().max(1_000_000),
  })).min(1).max(200),
});

/** One line of an order, as the app receives it: the product as it was when ordered, and how many. */
export type OrderLine = {
  productId: string;
  variantId?: string;
  name: string;
  variant?: string;
  itemCode?: string;
  unit: string;
  hsn: string;
  taxRate: number;
  ratePaise: number;
  rateIncludesTax?: boolean;
  /** Ordered in this pack, `perPack` units each; without one, `count` is in the unit. */
  pack?: string;
  perPack?: number;
  count: number;
  /** Units in all: count × perPack. */
  quantity: number;
};

export type CatalogueOrder = {
  id: string;
  number: number;
  createdAt: string;
  updatedAt: string;
  status: "new" | "seen" | "done" | "rejected";
  /** The seller's GSTIN the catalogue was shared from, and whether the customer saw rates. */
  firmGstin: string;
  rates: boolean;
  customer: { name: string; mobile: string; gstin?: string; firmName?: string; address?: string; state?: string; pincode?: string };
  note?: string;
  lines: OrderLine[];
  /** The saved party the order is from: matched by its mobile or GSTIN ("party"), or through its own link ("personal"). */
  partyId?: string;
  /** "link": not a saved party, through a firm's link that takes orders from anyone. */
  via?: "party" | "personal" | "link";
};

class OrderProblem extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

publicCatalogueRouter.post("/c/:token/orders", rateLimit({ windowMs: 60 * 60_000, max: 12 }), async (req, res) => {
  const token = String(req.params["token"]);
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") ?? "";
    const messages: Record<string, string> = {
      "customer.name": "Enter your name.",
      "customer.firmName": "Enter your firm name.",
      "customer.address": "Enter your address.",
      "customer.state": "Choose your state.",
      "customer.pincode": "Enter your 6-digit PIN code.",
    };
    const message = messages[field] ?? (field.startsWith("lines") ? "Add at least one item to the order." : "The order could not be read. Check your details and try again.");
    return res.status(400).json({ error: "bad_request", message });
  }
  const { customer, note } = parsed.data;
  const mobile = mobileOf(customer.mobile);
  if (!mobile) return res.status(400).json({ error: "bad_mobile", message: "Enter a 10-digit mobile number." });
  const gstin = customer.gstin?.toUpperCase() ?? "";
  if (gstin && gstinProblem(gstin)) return res.status(400).json({ error: "invalid_gstin", message: gstinProblem(gstin) });
  if (!/^\d{6}$/.test(customer.pincode)) return res.status(400).json({ error: "bad_pincode", message: "Enter your 6-digit PIN code." });

  const open = await openLink(token, { syncNames: ["products", "business", "parties"] });
  if (!open) return closed(res);
  const products = new Map(productsOf(open.workspace, open.link.firmGstin).map((product) => [product["id"] as string, product]));

  // Each line checked against the catalogue as it is now; the same item twice becomes one line.
  const lines = new Map<string, OrderLine>();
  try {
    for (const line of parsed.data.lines) {
      const product = products.get(line.productId);
      const variants = product ? variantsOf(product) : [];
      const variant = variants.find((item) => item["id"] === line.variantId);
      if (!product || (variants.length ? !variant : line.variantId)) throw new OrderProblem(409, "item_gone", "Some items are no longer in the catalogue. Open the link again to see it as it is now.");
      const packName = line.pack?.trim();
      const pack = packName ? packsOf(variant ? variant["packs"] : product["packs"]).find((item) => item.name.toLowerCase() === packName.toLowerCase()) : undefined;
      if (packName && !pack) throw new OrderProblem(409, "item_gone", "Some items are no longer in the catalogue. Open the link again to see it as it is now.");
      if (pack && !Number.isInteger(line.count)) throw new OrderProblem(400, "bad_count", "Packs are ordered in whole numbers.");
      const key = `${line.productId}|${variant ? line.variantId : ""}|${pack?.name ?? ""}`;
      const count = round3((lines.get(key)?.count ?? 0) + line.count);
      const rate = number(product["unitPricePaise"]) ?? 0;
      lines.set(key, {
        productId: line.productId,
        ...(variant ? { variantId: variant["id"] as string, variant: text(variant["name"], 120) } : {}),
        name: text(product["name"], 120),
        ...((text(variant?.["itemCode"], 40) || text(product["itemCode"], 40)) ? { itemCode: text(variant?.["itemCode"], 40) || text(product["itemCode"], 40) } : {}),
        unit: text(product["unit"], 10) || "NOS",
        hsn: text(product["hsn"], 8),
        taxRate: number(product["taxRate"]) ?? 0,
        ratePaise: (variant ? number(variant["unitPricePaise"]) : undefined) ?? rate,
        ...(product["rateIncludesTax"] === true ? { rateIncludesTax: true } : {}),
        ...(pack ? { pack: pack.name, perPack: pack.quantity } : {}),
        count,
        quantity: round3(pack ? count * pack.quantity : count),
      });
    }
  } catch (error) {
    if (error instanceof OrderProblem) return res.status(error.status).json({ error: error.code, message: error.message });
    throw error;
  }

  // Who may order: through a party's own link, that party's mobile; through a firm's link, a saved party,
  // anyone (the firm chose "anyone"; a saved party is still recognised) or nobody (personal links only).
  const seller = firmOf(open.workspace, open.link.firmGstin)?.name || "This seller";
  let from: { partyId?: string; via: "party" | "personal" | "link" };
  if (open.personal && open.party) {
    const theirs = mobileOf(text(open.party["phone"], 20));
    if (theirs && theirs !== mobile) return res.status(403).json({ error: "not_your_link", message: `This order link is for ${text(open.party["name"], 120)}. Enter the mobile number ${seller} has for you.` });
    from = { partyId: open.personal.partyId, via: "personal" };
  } else if (open.link.orders === "personal") {
    return res.status(403).json({ error: "personal_only", message: `${seller} takes orders only through each customer's own order link. Ask them to send you yours.` });
  } else {
    const saved = partiesOf(open.workspace).find((party) => mobileOf(text(party["phone"], 20)) === mobile || (gstin !== "" && text(party["gstin"], 20).toUpperCase() === gstin));
    if (saved && typeof saved["id"] === "string") from = { partyId: saved["id"], via: "party" };
    else if (open.link.orders === "anyone") from = { via: "link" };
    else return res.status(403).json({ error: "not_a_customer", message: `${seller} takes orders only from their saved customers. Enter the mobile number or GSTIN they have for you, or ask them for your own order link.` });
  }

  if (!(await countToday(token, "orders", ORDERS_PER_DAY))) return res.status(429).json({ error: "too_many_orders", message: "This seller is not taking more orders through the link today. Please call them." });

  const now = new Date().toISOString();
  const id = `o${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const optional = (value?: string) => value || undefined;
  const order = await withWorkspace(open.doc.workspaceId, (workspace): CatalogueOrder => {
    const link = linkOfToken(workspace, token)?.link;
    if (!link) throw new OrderProblem(404, "link_closed", "This catalogue link is no longer open. Ask the seller for a new link.");
    const numbered = (workspace.orderCount ?? 0) + 1;
    workspace.orderCount = numbered;
    const record: CatalogueOrder = {
      id,
      number: numbered,
      createdAt: now,
      updatedAt: now,
      status: "new",
      firmGstin: link.firmGstin,
      rates: link.rates,
      customer: JSON.parse(JSON.stringify({ name: customer.name, mobile, gstin: optional(gstin), firmName: optional(customer.firmName), address: optional(customer.address), state: optional(customer.state), pincode: optional(customer.pincode) })),
      ...(note ? { note } : {}),
      lines: [...lines.values()],
      ...(from.partyId ? { partyId: from.partyId } : {}),
      via: from.via,
    };
    (workspace.sync["orders"] ??= {})[id] = { id, updatedAt: now, receivedAt: now, data: record };
    const items = record.lines.length;
    addNotice(workspace, { kind: "order", route: "order", targetId: id, title: `New order #${numbered} from ${customer.firmName || customer.name}`, body: `${items} item${items === 1 ? "" : "s"} · ${mobile}. Tap to see the order.` });
    return record;
  }, { sync: { keys: [`orders/${id}`] } }).catch((error: unknown) => {
    if (error instanceof OrderProblem) return error;
    throw error;
  });
  if (order instanceof OrderProblem) return res.status(order.status).json({ error: order.code, message: order.message });
  await pushNotices(open.doc.workspaceId);
  return res.status(201).json({ id: order.id, number: order.number });
});

/* ---------- The account's own link (signed in) ---------- */

export const catalogueRouter: IRouter = Router();

/** The link of the firm in ?gstin= (without it, the link changed last), and all the account's links. */
catalogueRouter.get("/catalogue-link", async (req, res) => {
  const links = linksOf(await peekWorkspace(req.workspaceId));
  const gstin = askedGstin(req);
  const link = gstin === undefined
    ? links.reduce<CatalogueLink | undefined>((last, item) => (!last || item.updatedAt > last.updatedAt ? item : last), undefined)
    : links.find((item) => sameFirm(item.firmGstin, gstin));
  return res.json({ link: linkView(link), links: links.map(linkView) });
});

/** A new token, recorded as this account's (one already taken, however unlikely, is not reused); null when none was had. */
async function claimToken(workspaceId: string, extra: Pick<LinkDoc, "partyId" | "firmGstin"> | null = null) {
  const now = new Date().toISOString();
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = newToken();
    const mine = await withDoc<LinkDoc, boolean>(LINKS, fresh, (existing) => (existing ? { next: existing, result: false } : { next: { token: fresh, workspaceId, createdAt: now, ...extra }, result: true }));
    if (mine) return fresh;
  }
  return null;
}
const dropToken = (token: string) => withDoc<LinkDoc, null>(LINKS, token, () => ({ next: null, result: null }));

/**
 * Opens the link of a firm (`firmGstin`), or changes whether it shows rates and who may order (`orders`, kept
 * when not sent); a firm's link stays the same.
 */
catalogueRouter.post("/catalogue-link", rateLimit({ windowMs: 60 * 60_000, max: 60, by: "workspace" }), async (req, res) => {
  const parsed = z.object({ rates: z.boolean(), firmGstin: z.string().trim().toUpperCase().max(15).default(""), orders: z.enum(["parties", "personal", "anyone"]).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "The link settings could not be read." });
  const now = new Date().toISOString();
  const firm = parsed.data.firmGstin;
  const existing = linksOf(await peekWorkspace(req.workspaceId));
  let token = existing.find((item) => sameFirm(item.firmGstin, firm))?.token;
  if (!token && existing.length >= MAX_LINKS) return res.status(400).json({ error: "too_many_links", message: `One account can have links for ${MAX_LINKS} firms. Stop a link you no longer use.` });
  if (!token) {
    token = (await claimToken(req.workspaceId)) ?? undefined;
    if (!token) return res.status(503).json({ error: "try_again", message: "Could not make the link. Try again." });
  }
  const link = await withWorkspace(req.workspaceId, (workspace) => {
    const links = settledLinks(workspace);
    const before = links.find((item) => sameFirm(item.firmGstin, firm));
    // Two phones opening this firm's link at once: the first one's token stays.
    const orders = parsed.data.orders ?? before?.orders;
    const next: CatalogueLink = { token: before?.token ?? token!, firmGstin: firm, rates: parsed.data.rates, createdAt: before?.createdAt ?? now, updatedAt: now, ...(orders ? { orders } : {}) };
    workspace.catalogueLinks = [...links.filter((item) => item !== before), next];
    return next;
  });
  return res.json({ link: linkView(link) });
});

/**
 * A saved party's own order link for a firm (`firmGstin`, `partyId`): the same link each time it is asked for.
 * The party needs a mobile number, as only that number can order through it. A firm without a link yet gets one
 * (rates shown, saved parties only), since a personal link shows its firm's link's catalogue.
 */
catalogueRouter.post("/catalogue-link/personal", rateLimit({ windowMs: 60 * 60_000, max: 120, by: "workspace" }), async (req, res) => {
  const parsed = z.object({ firmGstin: z.string().trim().toUpperCase().max(15).default(""), partyId: z.string().trim().min(1).max(100) }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "The link could not be made. Try again." });
  const { firmGstin: firm, partyId } = parsed.data;
  const peeked = await peekWorkspace(req.workspaceId, { syncKeys: [`parties/${partyId}`] });
  const party = partyOf(peeked, partyId);
  if (!party) return res.status(404).json({ error: "no_party", message: "This party is not saved on your account yet. Check the internet and try again." });
  if (!mobileOf(text(party["phone"], 20))) return res.status(400).json({ error: "no_mobile", message: "Add this party's 10-digit mobile number first: only that number can order with the link." });
  const reply = (token: string) => res.json({ url: `${URL_BASE}${token}`, party: text(party["name"], 120) });

  const links = linksOf(peeked);
  const hasFirmLink = links.some((item) => sameFirm(item.firmGstin, firm));
  const existing = (peeked?.personalLinks ?? []).find((item) => item.partyId === partyId && sameFirm(item.firmGstin, firm));
  if (existing && hasFirmLink) return reply(existing.token);
  if (!existing && (peeked?.personalLinks?.length ?? 0) >= MAX_PERSONAL_LINKS) return res.status(400).json({ error: "too_many_links", message: `One account can have ${MAX_PERSONAL_LINKS} personal links.` });
  if (!hasFirmLink && links.length >= MAX_LINKS) return res.status(400).json({ error: "too_many_links", message: `One account can have links for ${MAX_LINKS} firms. Stop a link you no longer use.` });
  const firmToken = hasFirmLink ? null : await claimToken(req.workspaceId);
  const ownToken = existing ? null : await claimToken(req.workspaceId, { partyId, firmGstin: firm });
  if ((!hasFirmLink && !firmToken) || (!existing && !ownToken)) {
    await Promise.all([firmToken, ownToken].filter((token): token is string => Boolean(token)).map(dropToken));
    return res.status(503).json({ error: "try_again", message: "Could not make the link. Try again." });
  }
  const now = new Date().toISOString();
  // Two phones asking at once: the first one's links stay, and the tokens not used are dropped.
  const made = await withWorkspace(req.workspaceId, (workspace) => {
    const all = settledLinks(workspace);
    let firmUsed = false;
    if (firmToken && !all.some((item) => sameFirm(item.firmGstin, firm))) {
      workspace.catalogueLinks = [...all, { token: firmToken, firmGstin: firm, rates: true, createdAt: now, updatedAt: now }];
      firmUsed = true;
    }
    const personal = (workspace.personalLinks ??= []);
    const before = personal.find((item) => item.partyId === partyId && sameFirm(item.firmGstin, firm));
    if (!before) personal.push({ token: ownToken!, firmGstin: firm, partyId, createdAt: now });
    return { token: before?.token ?? ownToken!, firmUsed };
  });
  const unused = [made.firmUsed ? null : firmToken, made.token === ownToken ? null : ownToken].filter((token): token is string => Boolean(token));
  await Promise.all(unused.map(dropToken));
  return reply(made.token);
});

/**
 * Stops the link of the firm in ?gstin=: whoever has it sees that it is closed, and the firm's personal links close
 * too. Opening it again makes a new one.
 */
catalogueRouter.delete("/catalogue-link", async (req, res) => {
  const gstin = askedGstin(req);
  const tokens = await withWorkspace(req.workspaceId, (workspace) => {
    const links = settledLinks(workspace);
    // Without a GSTIN (apps before links per firm): the only link there is.
    const gone = gstin === undefined ? (links.length === 1 ? links[0] : undefined) : links.find((item) => sameFirm(item.firmGstin, gstin));
    if (!gone) return [];
    workspace.catalogueLinks = links.filter((item) => item !== gone);
    const personal = (workspace.personalLinks ?? []).filter((item) => sameFirm(item.firmGstin, gone.firmGstin));
    if (personal.length) workspace.personalLinks = workspace.personalLinks!.filter((item) => !personal.includes(item));
    return [gone.token, ...personal.map((item) => item.token)];
  });
  await Promise.all(tokens.map(dropToken));
  return res.json({ link: null });
});
