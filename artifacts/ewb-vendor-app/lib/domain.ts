/**
 * Shared invoice / e-way bill domain model. Money is integer paise; dates are
 * ISO `YYYY-MM-DD` (invoice) or ISO timestamps (records). Validation here is
 * for fast feedback only — the backend re-validates before any provider call.
 */

export type InvoiceStatus = 'draft' | 'ready' | 'ewb_generated';
export type SupplyType = 'intra' | 'inter';
export type Confidence = 'high' | 'medium' | 'low';

export type InvoiceLine = {
  id: string;
  description: string;
  hsn: string;
  quantity: string;
  unit: string;
  unitPricePaise?: number;
  /** Discount on this line, already taken off `taxablePaise`. */
  discountPaise?: number;
  taxablePaise: number;
  /** Taxable value printed on the PDF this line was read from (kept over quantity × rate when within ₹1). */
  printedTaxablePaise?: number;
  /**
   * The rate with GST included, as entered: the taxable value is worked out from it, so quantity × this rate
   * (less the discount) is the line's total. `unitPricePaise` then holds the rate without GST, to the paisa.
   */
  rateWithTaxPaise?: number;
  taxRate: number;
  /** The saved product (and its variant) this line was picked from: a saved bill moves its stock (stockMoves). */
  productId?: string;
  variantId?: string;
};

export type Invoice = {
  id: string;
  /** 'purchase': a bill from a party (the seller) to you (the buyer). Absent on older invoices: a sale. */
  kind?: 'sale' | 'purchase';
  invoiceNumber: string;
  invoiceDate: string;
  documentType: string;
  /** Delivery challan: why the goods move, as the e-way bill portal lists it (CHALLAN_TYPES). */
  challanType?: string;
  /** Delivery challan of type Others: what it is. */
  challanDesc?: string;
  /** An invoice made from this delivery challan: the challan already moved the stock, so this one does not. */
  fromChallanId?: string;
  /** Saved with "No, keep my stock as it is": its goods are not taken out of stock (stockMoves). Absent: they are. */
  keepStock?: boolean;
  /**
   * Credit / debit note: the invoice (on a purchase, the bill) it is issued against. `refInvoiceId` when it
   * was picked from the app's invoices; number and date as filled from it or typed by the user.
   */
  refInvoiceId?: string;
  refInvoiceNumber?: string;
  refInvoiceDate?: string;
  sellerName: string;
  sellerGstin: string;
  sellerAddress: string;
  sellerState: string;
  sellerPincode: string;
  /** Dispatch place, when goods leave from somewhere other than the seller's address. */
  dispatchFrom: string;
  dispatchState: string;
  dispatchPincode: string;
  buyerName: string;
  buyerGstin: string;
  buyerAddress: string;
  buyerState: string;
  buyerPincode: string;
  /** Delivery place, when not the buyer's address. */
  shipTo: string;
  shipToState: string;
  shipToPincode: string;
  /** Consignee at the delivery place, when not the buyer (printed only; blank = the buyer). */
  shipToName?: string;
  shipToGstin?: string;
  /** PIN pair ("411001-560001") the distance was looked up for; a change looks it up again. */
  distanceFor?: string;
  placeOfSupply: string;
  supplyType: SupplyType;
  lines: InvoiceLine[];
  /** Freight, packing, labour… added after the products, each with its own GST rate. */
  charges?: InvoiceCharge[];
  /** Cash discount off the taxable value (goods + charges) before GST: this amount, or cashDiscountPercent of it when set. */
  cashDiscountPaise?: number;
  cashDiscountPercent?: number;
  transporterName: string;
  transporterId: string;
  vehicleNumber: string;
  transportMode: string;
  distanceKm: string;
  transportDocNo: string;
  transportDocDate: string;
  vehicleType: 'regular' | 'odc';
  notes: string;
  templateId: string;
  /** Colour picked for this invoice (6-digit hex). Empty: the layout's own colour. */
  accentColor?: string;
  templateVersion: number;
  schemaVersion: number;
  createdBy?: string;
  updatedBy?: string;
  sourceFileName?: string;
  /** The user chose to start a new number series with this number (e.g. a new financial year). */
  newSeriesNumber?: string;
  extraction?: { parserVersion: string; fields: Record<string, Confidence>; original: Record<string, string>; confirmed: boolean };
  ewbId?: string;
  ewbNumber?: string;
  idempotencyKey?: string;
  /** Bank details printed on the invoice; empty means none. */
  bank?: InvoiceBank | null;
  /** false: the user said this invoice needs no e-way bill. */
  ewbRequired?: boolean;
  /** The e-invoice (IRN) of this invoice: once it is made the invoice cannot be edited or deleted. */
  einvoice?: InvoiceEinvoice;
  /** A new invoice not saved from the preview yet: hidden from lists and numbering, deleted if abandoned. */
  unsaved?: boolean;
  /** Unsaved because the subscription plan had no room for it: it is kept, to go on with once there is a plan. */
  planWait?: boolean;
  status: InvoiceStatus;
  createdAt: string;
  updatedAt: string;
  revisionHistory: InvoiceRevision[];
};

export type InvoiceRevision = Omit<Invoice, 'revisionHistory'>;

/** What the e-invoice portal gave for an invoice (IRN, acknowledgement and the signed QR code). */
export type InvoiceEinvoice = {
  irn: string;
  ackNo: string;
  /** As the portal gave it (IST), e.g. "2026-12-18 10:30:00". */
  ackDate: string;
  /** The signed QR code's content, and the provider's picture of it (base64 PNG or a data URL). */
  signedQr?: string;
  qrImage?: string;
  /** The e-way bill made in the same step. */
  ewbNumber?: string;
  /** Made in test mode: not filed with the portal. */
  testMode?: boolean;
  generatedAt: string;
  /** The invoice number the IRN was made for. */
  invoiceNumber?: string;
  /** Cancelled on the portal: when, and why (NIC reason code 1-4). The number cannot get another IRN. */
  cancelledAt?: string;
  cancelReason?: string;
};

export const isPurchase = (invoice: Pick<Invoice, 'kind'>) => invoice.kind === 'purchase';

/** Most companies (GST registrations) one account can have, on every plan. Accounts that had more before keep them. */
export const MAX_GST_REGISTRATIONS = 1;

export type GstRegistration = {
  gstin: string;
  displayName: string;
  state: string;
  isDefault: boolean;
  /**
   * The firm this GSTIN belongs to (another PAN is another firm). Printed as the seller on
   * sales and as the buyer on purchases, and shown on the dashboard, while this GSTIN is selected.
   * Absent on registrations added before it was recorded: the business profile is used.
   */
  name?: string;
  address?: string;
  pincode?: string;
  /** This firm's own logo, printed on its sales invoices and catalogue in place of the business logo. */
  logo?: BusinessLogo;
};

/** The business profile as the firm of `gstin` (its name, address, state and PIN), for headers and reports. */
export function businessForGstin<T extends Business | null>(business: T, gstin: string): T {
  return (business ? { ...business, ...firmFor(business, gstin), gstin: gstin || business.gstin } : business) as T;
}

/** Name, address, state and PIN of the firm behind `gstin` (its own details, else the business profile). */
export function firmFor(business: Business, gstin: string) {
  const key = gstin.trim().toUpperCase();
  const registration = business.gstRegistrations?.find((item) => item.gstin.toUpperCase() === key);
  const primary = !key || key === business.gstin.trim().toUpperCase();
  return {
    name: registration?.name?.trim() || business.name,
    address: registration?.address?.trim() || (primary ? business.address : registration?.address ?? business.address),
    state: registration?.state || business.state,
    pincode: registration?.pincode?.trim() || business.pincode || '',
  };
}

/**
 * The authorised signatory's signature, saved once and printed on every invoice:
 * drawn in the app (SVG path strokes in a width × height box) or an uploaded image.
 */
export type Signature =
  | { kind: 'drawn'; paths: string[]; width: number; height: number; updatedAt: string }
  | { kind: 'image'; dataUri: string; updatedAt: string };

/** Largest uploaded signature image (base64 data URI), so the profile stays small to sync. */
export const MAX_SIGNATURE_BYTES = 250_000;

/** The business's logo (PNG or JPG data URI), printed at the top of its sales invoices. */
export type BusinessLogo = { dataUri: string; updatedAt: string };
/** Largest logo image, so the profile stays small to sync. */
export const MAX_LOGO_BYTES = 200_000;
/**
 * The business profile syncs as one record (1 MB at most), and the logos are most of it: past this size
 * a new firm logo is refused.
 */
export const MAX_PROFILE_CHARS = 850_000;

const firmKey = (gstin: string | undefined) => (gstin ?? '').trim().toUpperCase();

/** The firms (GSTINs) a product is in: its own list, else the main firm (products from before products per firm). */
export function productFirms(product: Pick<Product, 'firms'>, business: Pick<Business, 'gstin'> | null | undefined): string[] {
  const own = (product.firms ?? []).map(firmKey).filter(Boolean);
  return own.length ? [...new Set(own)] : [firmKey(business?.gstin)];
}

/** The firm a GSTIN names, with the main firm for an empty one. */
export function firmOrMain(gstin: string, business: Pick<Business, 'gstin'> | null | undefined): string {
  return firmKey(gstin) || firmKey(business?.gstin);
}

/** Whether a product is in the firm `gstin` (empty: the main firm). */
export function inFirm(product: Pick<Product, 'firms'>, business: Pick<Business, 'gstin'> | null | undefined, gstin: string): boolean {
  return productFirms(product, business).includes(firmOrMain(gstin, business));
}

/** The products of the firm `gstin` (empty: the main firm). */
export function productsOfFirm(products: Product[], business: Pick<Business, 'gstin'> | null | undefined, gstin: string): Product[] {
  return products.filter((product) => inFirm(product, business, gstin));
}

/** The product with the firm `gstin` added (one saved product, shown in one more firm). */
export function withFirm<T extends Pick<Product, 'firms'>>(product: T, business: Pick<Business, 'gstin'> | null | undefined, gstin: string): T {
  return { ...product, firms: [...new Set([...productFirms(product, business), firmOrMain(gstin, business)])].filter(Boolean) };
}

/** The product with the firm `gstin` taken out; null when it was its only firm. */
export function withoutFirm<T extends Pick<Product, 'firms'>>(product: T, business: Pick<Business, 'gstin'> | null | undefined, gstin: string): T | null {
  const key = firmOrMain(gstin, business);
  const left = productFirms(product, business).filter((item) => item !== key);
  return left.length ? { ...product, firms: left } : null;
}

/** The logo printed for `gstin`: that firm's own logo, else the business logo. */
export function logoFor(business: Pick<Business, 'logo' | 'gstRegistrations'> | null | undefined, gstin: string): BusinessLogo | undefined {
  const key = gstin.trim().toUpperCase();
  const own = key ? business?.gstRegistrations?.find((item) => item.gstin.trim().toUpperCase() === key)?.logo : undefined;
  return own ?? business?.logo;
}

/** The signature as HTML for the PDF (inline SVG or image), sized to fit the signatory box. */
export function signatureHtml(signature: Signature | undefined, color = '#1b2420') {
  if (!signature) return '';
  if (signature.kind === 'image') return `<img src="${signature.dataUri}" alt="" style="max-height:48px;max-width:160px;object-fit:contain" />`;
  const paths = signature.paths.map((d) => `<path d="${d.replace(/[^0-9MLQCZmlqcz .,-]/g, '')}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${signature.width} ${signature.height}" style="height:48px;max-width:160px">${paths}</svg>`;
}

/** Parts of the product form that its settings (the gear) can turn off. */
export type ProductFormPart = 'stock' | 'purchase' | 'category' | 'subCategory' | 'packing' | 'details' | 'variants';

/** The business form asks what kind of business it is, then what it deals in. Both may also be the owner's own words. */
export const BUSINESS_TYPES: readonly string[] = ['Retail', 'Wholesale', 'Manufacturing', 'Trading', 'Distribution', 'Service', 'Construction', 'E-commerce', 'Agriculture', 'Food & Hospitality'];
export const OTHER_BUSINESS_TYPE = 'Other';
export const BUSINESS_CATEGORIES: readonly string[] = [
  'Textile & Garments', 'Hardware & Plumbing', 'Electrical & Electronics', 'Automobile & Spare Parts', 'Medical & Pharmacy', 'Furniture & Interior', 'Jewellery', 'FMCG',
  'Packaging & Printing', 'Chemical & Industrial Supplies', 'Transport & Logistics', 'Professional Services',
];
export const OTHER_BUSINESS_CATEGORY = 'Other Business';
/** Longest type or category a user can write. */
export const MAX_BUSINESS_KIND = 40;

/** A type or category as it is saved: one from the list when the words match it, else the user's own. */
export function cleanBusinessKind(value: string | undefined, list: readonly string[]): string {
  const words = (value ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_BUSINESS_KIND).trim();
  return list.find((item) => item.toLowerCase() === words.toLowerCase()) ?? words;
}

export type Business = {
  name: string;
  gstin: string;
  /** Retail, Wholesale…, and Textile & Garments, Hardware & Plumbing…: `BUSINESS_TYPES`, `BUSINESS_CATEGORIES` or the user's own words. */
  businessType?: string;
  businessCategory?: string;
  state: string;
  address: string;
  pincode?: string;
  phone: string;
  email: string;
  timezone: string;
  /** Old setting, no longer used: numbers continue from the last invoice (`nextInvoiceNumber`). */
  invoicePrefix?: string;
  defaultTemplateId?: string;
  /** Colour for new invoices. Empty: each layout's own colour. */
  defaultAccentColor?: string;
  /** Parts of the product form turned off in its settings. Absent: every part shows. */
  productFormHidden?: ProductFormPart[];
  gstRegistrations?: GstRegistration[];
  defaultGstin?: string;
  verified?: GstinVerification;
  /** Bank accounts that can be printed on invoices; `defaultBankId` fills new invoices. */
  bankAccounts?: BankAccount[];
  defaultBankId?: string;
  /** Printed above "Authorised signatory" on every invoice. */
  signature?: Signature;
  logo?: BusinessLogo;
  /** GSTINs that make e-invoices (turnover above ₹5 crore): only their B2B invoices offer one. */
  einvoiceGstins?: string[];
  updatedAt?: string;
};

export const BANK_ACCOUNT_TYPES = ['Current', 'Savings', 'Cash credit / OD'] as const;
export type BankAccount = {
  id: string;
  accountName: string;
  bankName: string;
  accountNumber: string;
  ifsc: string;
  branch: string;
  accountType: (typeof BANK_ACCOUNT_TYPES)[number];
  upiId?: string;
  updatedAt: string;
};
/** The bank details printed on one invoice (a copy, so later edits do not change it). */
export type InvoiceBank = Omit<BankAccount, 'updatedAt'>;

export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** Field problems in a bank account form, keyed by field. */
export function bankAccountProblems(bank: Partial<BankAccount>) {
  const problems: Partial<Record<keyof BankAccount, string>> = {};
  if (!bank.accountName?.trim()) problems.accountName = 'Account holder name is required.';
  if (!bank.bankName?.trim()) problems.bankName = 'Bank name is required.';
  if (!/^\d{9,18}$/.test(bank.accountNumber ?? '')) problems.accountNumber = 'Account number must be 9 to 18 digits.';
  if (!IFSC_PATTERN.test(bank.ifsc ?? '')) problems.ifsc = 'IFSC is 11 characters, like SBIN0001234.';
  if (bank.upiId && !/^[\w.-]{2,}@[A-Za-z]{2,}$/.test(bank.upiId)) problems.upiId = 'UPI ID looks wrong (e.g. business@okhdfc).';
  return problems;
}

export function invoiceBank(bank: BankAccount): InvoiceBank {
  const { updatedAt: _updatedAt, ...rest } = bank;
  return rest;
}

/** Bank details as plain text, for sharing on WhatsApp, SMS or email. */
export function bankShareText(bank: Omit<BankAccount, 'id' | 'updatedAt'>) {
  return [
    'Bank details',
    `Account name: ${bank.accountName}`,
    `Bank: ${bank.bankName}${bank.branch ? `, ${bank.branch}` : ''}`,
    `Account number: ${bank.accountNumber}`,
    `IFSC: ${bank.ifsc}`,
    `Account type: ${bank.accountType}`,
    bank.upiId ? `UPI: ${bank.upiId}` : '',
  ].filter(Boolean).join('\n');
}

/** The business's default bank account, or its first one. */
export function defaultBank(business: Business | null | undefined) {
  const banks = business?.bankAccounts ?? [];
  return banks.find((bank) => bank.id === business?.defaultBankId) ?? banks[0] ?? null;
}

/** Summary of a GSTIN verification, kept with the saved business / buyer. */
export type GstinVerification = { legalName: string; tradeName: string; status: string; verifiedAt: string; city?: string };
/** `role`: what the party was added as; its sales and purchases also count (see partyRoles). */
export type Party = { id: string; name: string; gstin: string; address: string; state: string; pincode: string; phone: string; updatedAt: string; verified?: GstinVerification; role?: 'customer' | 'supplier' };
/** `kind`: goods or a service, when the user chose it (see isServiceProduct). */
/** A size, colour or pack of a product: its own name, and its own item code and rate when they differ. */
/**
 * `stock`: how many of this variant are in hand, in the product's unit (absent: 0); `minStock`: at or below it the
 * variant shows as low. `purchasePricePaise`: what it is bought at (with GST when the product's `purchaseIncludesTax`).
 */
export type ProductVariant = { id: string; name: string; itemCode?: string; unitPricePaise?: number; packs?: ProductPack[]; stock?: number; minStock?: number; purchasePricePaise?: number };
/** A pack a product comes in, and how many of its unit it holds: Pack of 100, Box Pack of 500. */
export type ProductPack = { name: string; quantity: number };
/** A detail shown with the product (catalogue): Brand, Material, Size… */
export type ProductAttribute = { name: string; value: string };
/** What a product's variants were made from (Size: 1/2 inch, 3/4 inch…), so more choices can be added later. */
export type VariantOption = { name: string; values: string[] };
/** Discount on the product's rate, filled in when it is added to an invoice: a percent, or rupees off each unit (paise). */
export type ProductDiscount = { mode: 'percent' | 'unit'; value: number };

export type Product = {
  id: string;
  name: string;
  hsn: string;
  unit: string;
  taxRate: number;
  /** Sale rate per unit; with GST included when `rateIncludesTax`. */
  unitPricePaise: number;
  updatedAt: string;
  kind?: 'goods' | 'service';
  itemCode?: string;
  category?: string;
  subCategory?: string;
  rateIncludesTax?: boolean;
  /**
   * Purchase rate per unit (what you buy it at); with GST included when `purchaseIncludesTax`. Fills the rate on a
   * purchase bill. Never shown in the catalogue. With variants each has its own (`ProductVariant.purchasePricePaise`).
   */
  purchasePricePaise?: number;
  purchaseIncludesTax?: boolean;
  discount?: ProductDiscount;
  description?: string;
  attributes?: ProductAttribute[];
  variants?: ProductVariant[];
  variantOptions?: VariantOption[];
  /** The packs it comes in (Pack, Box Pack…), in order. Each variant has its own quantities (`ProductVariant.packs`). */
  packNames?: string[];
  /** A one-rate product: how many come in each pack. */
  packs?: ProductPack[];
  /**
   * Goods with one rate: how many are in hand, in its unit. Absent means 0; it never goes below 0.
   * With variants each variant has its own (`ProductVariant.stock`) and this is unused.
   */
  stock?: number;
  /** Goods with one rate: at or below this stock it shows as low. Absent or 0: no minimum. */
  minStock?: number;
  /**
   * When the photo last changed; absent: no photo. The photo itself is stored and synced apart from the
   * product (lib/product-photos), so a list of products stays small.
   */
  photoAt?: string;
  /** Left out of the catalogue: ticked off in app/catalogue (Choose products). */
  hideInCatalogue?: boolean;
  /**
   * The firms (GSTINs) the product is in: it shows only while one of them is chosen. A product in several
   * firms is saved once, so a change to it shows in all of them. Products saved before products per firm
   * have none and are in the main firm only (the business's own GSTIN).
   */
  firms?: string[];
};

/** A category or sub category as compared: trimmed, in any case. */
export const groupKey = (value?: string) => (value ?? '').trim().toLowerCase();

/** Products by category, then sub category (those without one after the rest), then name. */
export function byGroup(a: Pick<Product, 'name' | 'category' | 'subCategory'>, b: Pick<Product, 'name' | 'category' | 'subCategory'>) {
  for (const field of ['category', 'subCategory'] as const) {
    const x = groupKey(a[field]);
    const y = groupKey(b[field]);
    if (x !== y) return !x ? 1 : !y ? -1 : x.localeCompare(y);
  }
  return a.name.localeCompare(b.name);
}

/** A rate without GST: a rate saved with GST included has the GST taken out (to the paisa). */
export function rateWithoutTax(paise: number, taxRate: number, includesTax?: boolean) {
  return includesTax ? Math.round((paise * 100) / (100 + taxRate)) : paise;
}

/** A rate with GST added (to the paisa). */
export function rateWithTax(paise: number, taxRate: number) {
  return Math.round((paise * (100 + taxRate)) / 100);
}

/** Owner's (legal) name from GST verification, when it differs from the business name shown. */
export function partyOwnerName(party: Pick<Party, 'name' | 'verified'>) {
  const legal = party.verified?.legalName?.trim() ?? '';
  return legal && legal.toLowerCase() !== party.name.trim().toLowerCase() ? legal : '';
}
/** "24AAACR5055K1ZD · Gujarat" for the party lists. */
export function partyGstinLine(party: Pick<Party, 'gstin' | 'state'>) {
  return `${party.gstin || 'Unregistered'} · ${party.state || 'State not set'}`;
}

/**
 * Credit / debit note: the invoice (on a purchase, the bill) it is issued against, as printed under the
 * note's own number: "Against Invoice No. INV-12 dated 01 Dec 2026". Empty for other documents.
 */
export function noteAgainstText(invoice: Pick<Invoice, 'documentType' | 'kind' | 'refInvoiceNumber' | 'refInvoiceDate'>) {
  const number = invoice.refInvoiceNumber?.trim();
  if (!/note/i.test(invoice.documentType || '') || !number) return '';
  const date = invoice.refInvoiceDate ? ` dated ${formatDate(invoice.refInvoiceDate)}` : '';
  return `Against ${isPurchase(invoice) ? 'Bill' : 'Invoice'} No. ${number}${date}`;
}

/** A service (SAC codes all start with 99) or goods (HSN); what the user chose wins. */
export function isServiceProduct(product: Pick<Product, 'hsn' | 'kind'>) {
  return product.kind ? product.kind === 'service' : /^99/.test(product.hsn.trim());
}

/** Matches a party to its invoices: by GSTIN, or by name when it has none. */
function partyMatchKey(name: string, gstin: string) {
  const id = gstin.trim().toUpperCase();
  return id && id !== 'URP' ? id : `name:${name.trim().toLowerCase()}`;
}

/**
 * Customer or supplier: the buyer on your sales is a customer, the seller on your purchases a supplier,
 * and a party on both is both. One on neither is what it was added as, else a customer.
 */
export function partyRoles(invoices: Invoice[]) {
  const customers = new Set<string>();
  const suppliers = new Set<string>();
  for (const invoice of invoices) {
    if (invoice.unsaved) continue;
    if (isPurchase(invoice)) suppliers.add(partyMatchKey(invoice.sellerName, invoice.sellerGstin));
    else customers.add(partyMatchKey(invoice.buyerName, invoice.buyerGstin));
  }
  return (party: Pick<Party, 'name' | 'gstin' | 'role'>) => {
    const key = partyMatchKey(party.name, party.gstin);
    const supplier = party.role === 'supplier' || suppliers.has(key);
    return { customer: party.role === 'customer' || customers.has(key) || !supplier, supplier };
  };
}
export type Transporter = { id: string; name: string; transporterId: string; vehicleNumber: string; phone?: string; updatedAt: string };

/**
 * Transporter ID: a GSTIN or a 15-character TRANSIN from the e-way bill portal. A TRANSIN need not
 * start with a state code (many start with 88), so only the shape is checked; the portal checks the rest.
 */
export function transporterIdProblem(raw: string) {
  const id = raw.trim().toUpperCase();
  if (!id) return 'Transporter ID is required.';
  if (!/^\d{2}[A-Z0-9]{13}$/.test(id)) return 'Transporter ID is 15 characters (GSTIN or TRANSIN).';
  return null;
}

/** The name to use for a verified GSTIN: the business (trade) name, not the owner's legal name. */
export function businessNameOf(details: { legalName: string; tradeName: string }) {
  return details.tradeName.trim() || details.legalName.trim();
}

export type EwbStatus = 'active' | 'expired' | 'cancelled' | 'part_b_pending';
export type EwbRecord = {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  provider: string;
  providerBillId: string;
  ewbNumber: string;
  status: EwbStatus;
  generatedAt: string;
  validUntil: string;
  validityDays: number;
  lastVerifiedAt: string;
  verificationSource: string;
  sellerName: string;
  sellerGstin: string;
  buyerName: string;
  buyerGstin: string;
  fromState: string;
  toState: string;
  /** other: additional charges (after their share of the cash discount) with their GST: NIC "other value", with the round off. */
  totals: { taxable: number; tax: number; total: number; other?: number };
  lines: { description: string; hsn: string; quantity: string; unit: string; taxablePaise: number; taxRate: number }[];
  transport: { transporterName: string; transporterId: string; vehicleNumber: string; mode: string; distanceKm: string; docNumber?: string; docDate?: string };
  history: { at: string; action: string; detail: string }[];
  cancelledAt?: string;
  cancelReason?: string;
  consolidatedInto?: string;
  extensionCount: number;
  /** Recorded by the server for the printed bill (EWB-01); absent on older bills. */
  documentType?: string;
  challanType?: string;
  transactionType?: number;
  dispatch?: { place: string; state: string; pincode: string };
  delivery?: { place: string; state: string; pincode: string };
  nicDistanceKm?: number;
};

export type GstSnapshot = {
  id: string;
  gstin: string;
  returnType: 'GSTR-1' | 'GSTR-2B' | 'GSTR-3B';
  period: string;
  providerStatus: 'filed' | 'not_filed' | 'in_progress' | 'not_available';
  filedOn?: string;
  dueDate?: string;
  arn?: string;
  checkedAt: string;
  source: string;
};

/** Invoice PDF layouts (lib/invoice-pdf/layouts.ts draws them). */
export const templates = [
  { id: 'classic', name: 'Classic', note: 'Logo, details on the right, coloured table', icon: 'file-text', accent: '#1e3a8a' },
  { id: 'modern', name: 'Modern', note: 'Colour band, soft boxes, bold total', icon: 'star', accent: '#0f766e' },
  { id: 'elegant', name: 'Elegant', note: 'Centred letterhead, fine lines', icon: 'feather', accent: '#111827' },
  { id: 'boxed', name: 'Ruled boxes', note: 'Traditional invoice, every part in a box', icon: 'grid', accent: '#5b3f8c' },
  { id: 'boxed-hsn', name: 'Ruled with HSN tax', note: 'Ruled boxes and an HSN-wise CGST/SGST table', icon: 'percent', accent: '#175b42' },
  { id: 'four-address', name: 'Four addresses', note: 'Bill from, bill to, ship from, ship to', icon: 'map-pin', accent: '#c2410c' },
  { id: 'transport', name: 'Transport', note: 'Vehicle, e-way bill and e-invoice QR up top', icon: 'truck', accent: '#8a3b2e' },
  { id: 'compact', name: 'Compact', note: 'Small text, most products on a page', icon: 'list', accent: '#3c4a43' },
  { id: 'service', name: 'Services', note: 'SAC codes; quantity only when needed', icon: 'briefcase', accent: '#be185d' },
  { id: 'service-simple', name: 'Simple services', note: 'Description and amount only', icon: 'edit-3', accent: '#2d5f8a' },
  { id: 'landscape', name: 'Landscape', note: 'Wide page, CGST and SGST for every item', icon: 'monitor', accent: '#7a4d12' },
] as const;
export type TemplateId = (typeof templates)[number]['id'];

/** Layouts no longer offered, and the one each now prints in. */
const RETIRED_LAYOUTS: Record<string, TemplateId> = { 'tax-summary': 'boxed-hsn', dispatch: 'transport', minimal: 'elegant' };

/** The layout a business prints in until it picks one: the traditional ruled invoice with its HSN-wise tax table. */
export const DEFAULT_LAYOUT: TemplateId = 'boxed-hsn';

/** The layout an id prints in: its own, a retired layout's successor, else the default layout. */
export function layoutOf(id?: string) {
  const known = RETIRED_LAYOUTS[id ?? ''] ?? id;
  return templates.find((item) => item.id === known) ?? templates.find((item) => item.id === DEFAULT_LAYOUT)!;
}

/** Colours an invoice can print in. An empty pick keeps the layout's own colour. */
export const INVOICE_COLORS: { hex: string; name: string }[] = [
  { hex: '#fff', name: 'Black & white' },
  { hex: '#175b42', name: 'Green' },
  { hex: '#0f766e', name: 'Teal' },
  { hex: '#2d5f8a', name: 'Blue' },
  { hex: '#1e3a8a', name: 'Navy' },
  { hex: '#5b3f8c', name: 'Purple' },
  { hex: '#be185d', name: 'Pink' },
  { hex: '#b42318', name: 'Red' },
  { hex: '#8a3b2e', name: 'Maroon' },
  { hex: '#c2410c', name: 'Orange' },
  { hex: '#7a4d12', name: 'Brown' },
  { hex: '#3c4a43', name: 'Grey' },
  { hex: '#111827', name: 'Black' },
];

/**
 * Black & white: no colour anywhere, black text and lines on white, for a plain look or a black-and-white
 * printer. Saved as a 3-digit hex on purpose: an older app version accepts only 6 digits, so on an old
 * phone signed in to the same business the invoice falls back to its layout's colour instead of printing
 * white headings on white.
 */
export const PLAIN_INVOICE = '#fff';

/**
 * The business's invoice colour: its own pick, else Black & white (the default). An empty pick is
 * "Layout colour", chosen on purpose.
 */
export function businessAccent(business?: Pick<Business, 'defaultAccentColor'> | null) {
  return business?.defaultAccentColor ?? PLAIN_INVOICE;
}

/** The colour an invoice prints in: its own pick, else its layout's colour. Only a 6-digit hex (or PLAIN_INVOICE) is used, because it goes into the printed HTML. */
export function invoiceAccent(invoice: { templateId: string; accentColor?: string }) {
  const template = layoutOf(invoice.templateId);
  const own = invoice.accentColor;
  return own && (own === PLAIN_INVOICE || /^#[0-9a-f]{6}$/i.test(own)) ? own : template.accent;
}

/**
 * Your sales invoices print and preview in the layout and colour chosen in Account (web: Settings → Invoice
 * style), so changing them there changes every invoice, old ones too. Purchases are the seller's documents
 * and keep their own look.
 */
export function withInvoiceStyle<T extends Invoice>(invoice: T, business?: Pick<Business, 'defaultTemplateId' | 'defaultAccentColor'> | null): T {
  if (!business || isPurchase(invoice)) return invoice;
  // A business that never picked a layout prints in the default one (Account shows that one as its layout).
  return { ...invoice, templateId: business.defaultTemplateId || DEFAULT_LAYOUT, accentColor: businessAccent(business) || undefined };
}

export const STATES: { code: string; name: string }[] = [
  { code: '01', name: 'Jammu and Kashmir' }, { code: '02', name: 'Himachal Pradesh' }, { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' }, { code: '05', name: 'Uttarakhand' }, { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' }, { code: '08', name: 'Rajasthan' }, { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' }, { code: '11', name: 'Sikkim' }, { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' }, { code: '14', name: 'Manipur' }, { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' }, { code: '17', name: 'Meghalaya' }, { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' }, { code: '20', name: 'Jharkhand' }, { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' }, { code: '23', name: 'Madhya Pradesh' }, { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' }, { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' }, { code: '30', name: 'Goa' }, { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' }, { code: '33', name: 'Tamil Nadu' }, { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman and Nicobar Islands' }, { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' }, { code: '38', name: 'Ladakh' }, { code: '97', name: 'Other Territory' },
];

// 40% applies from 22 Sep 2025; 12% and 28% remain for some goods.
export const GST_RATES = [0, 3, 5, 12, 18, 28, 40];

/** `sac`: the charge's SAC code, needed only for e-invoices (the charge is an item there). */
export type InvoiceCharge = { id: string; name: string; amountPaise: number; taxRate: number; sac?: string };
/** Charges commonly added to an invoice; any other name can be typed. */
export const CHARGE_NAMES = ['Freight', 'Packing charges', 'Labour charges', 'Loading charges', 'Unloading charges', 'Insurance', 'Handling charges', 'Other charges'];
export const chargeTax = (charge: Pick<InvoiceCharge, 'amountPaise' | 'taxRate'>) => Math.round((charge.amountPaise * charge.taxRate) / 100);
/** The charges that count: those with an amount. */
export const invoiceCharges = (invoice: { charges?: InvoiceCharge[] }) => (invoice.charges ?? []).filter((charge) => charge.amountPaise > 0);
/**
 * GST unit quantity codes (UQC): all 45 units on the official e-way bill master codes list
 * (docs.ewaybillgst.gov.in/apidocs/master-codes-list.html). The code is what is saved and sent to NIC.
 */
export const UQC_UNITS: { code: string; name: string }[] = [
  { code: 'BAG', name: 'Bags' }, { code: 'BAL', name: 'Bale' }, { code: 'BDL', name: 'Bundles' }, { code: 'BKL', name: 'Buckles' }, { code: 'BOU', name: 'Billion of units' },
  { code: 'BOX', name: 'Box' }, { code: 'BTL', name: 'Bottles' }, { code: 'BUN', name: 'Bunches' }, { code: 'CAN', name: 'Cans' }, { code: 'CBM', name: 'Cubic meters' },
  { code: 'CCM', name: 'Cubic centimeters' }, { code: 'CMS', name: 'Centimeters' }, { code: 'CTN', name: 'Cartons' }, { code: 'DOZ', name: 'Dozens' }, { code: 'DRM', name: 'Drums' },
  { code: 'GGK', name: 'Great gross' }, { code: 'GMS', name: 'Grammes' }, { code: 'GRS', name: 'Gross' }, { code: 'GYD', name: 'Gross yards' }, { code: 'KGS', name: 'Kilograms' },
  { code: 'KLR', name: 'Kilolitre' }, { code: 'KME', name: 'Kilometre' }, { code: 'LTR', name: 'Litres' }, { code: 'MLT', name: 'Millilitre' }, { code: 'MTR', name: 'Meters' },
  { code: 'MTS', name: 'Metric ton' }, { code: 'NOS', name: 'Numbers' }, { code: 'OTH', name: 'Others' }, { code: 'PAC', name: 'Packs' }, { code: 'PCS', name: 'Pieces' },
  { code: 'PRS', name: 'Pairs' }, { code: 'QTL', name: 'Quintal' }, { code: 'ROL', name: 'Rolls' }, { code: 'SET', name: 'Sets' }, { code: 'SQF', name: 'Square feet' },
  { code: 'SQM', name: 'Square meters' }, { code: 'SQY', name: 'Square yards' }, { code: 'TBS', name: 'Tablets' }, { code: 'TGM', name: 'Ten gross' }, { code: 'THD', name: 'Thousands' },
  { code: 'TON', name: 'Tonnes' }, { code: 'TUB', name: 'Tubes' }, { code: 'UGS', name: 'US gallons' }, { code: 'UNT', name: 'Units' }, { code: 'YDS', name: 'Yards' },
];
export const UNITS = UQC_UNITS.map((unit) => unit.code);
/** Picker options, e.g. "KGS – Kilograms". */
export const UNIT_OPTIONS = UQC_UNITS.map((unit) => ({ value: unit.code, label: `${unit.code} – ${unit.name}` }));
// Units saved before the full list ('Nos', 'Kgs', 'Hrs', …) and common spellings from imported invoices.
const UNIT_ALIASES: Record<string, string> = { KG: 'KGS', MTRS: 'MTR', LTRS: 'LTR', PC: 'PCS', HRS: 'OTH' };
/** The UQC for a unit, or undefined when it is not recognised. */
export function matchUqc(unit: string | undefined): string | undefined {
  const upper = (unit ?? '').trim().toUpperCase();
  return UNITS.includes(upper) ? upper : UNIT_ALIASES[upper];
}
/** The UQC for a unit; anything not recognised is OTH (Others). */
export const toUqc = (unit: string | undefined) => matchUqc(unit) ?? 'OTH';
export const TRANSPORT_MODES = ['Road', 'Rail', 'Air', 'Ship'];
export const CANCEL_REASONS = ['Duplicate', 'Order cancelled', 'Data entry mistake', 'Others'];
export const VEHICLE_REASONS = ['Breakdown', 'Transhipment', 'First time', 'Others'];
export const EXTEND_REASONS = ['Natural calamity', 'Law and order situation', 'Transhipment', 'Accident', 'Others'];

export function uid(prefix = '') {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function stateByName(name: string) {
  const clean = name.trim().toLowerCase();
  return STATES.find((state) => state.name.toLowerCase() === clean);
}

export function stateForGstin(gstin: string) {
  return STATES.find((state) => state.code === gstin.slice(0, 2));
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** How many come in the pack named `name` (in any case); 0 when there is none. */
export function packQuantity(packs: ProductPack[] | undefined, name: string) {
  const key = name.trim().toLowerCase();
  return packs?.find((pack) => pack.name.trim().toLowerCase() === key)?.quantity ?? 0;
}

/** 100 → "100", 2.5 → "2.5". */
export const formatQuantity = (quantity: number) => String(Math.round(quantity * 1000) / 1000);
/** Stock in hand of a one-rate product or of a variant: 0 when none was typed, never below 0. */
export const stockOf = (item: { stock?: number } | undefined) => Math.max(0, Math.round((Number(item?.stock) || 0) * 1000) / 1000);
/** How a stock reads: none in hand, at or below its minimum (when one is set), or enough. */
export function stockLevel(stock: number, minimum = 0): 'out' | 'low' | 'ok' {
  if (!(stock > 0)) return 'out';
  return minimum > 0 && stock <= minimum ? 'low' : 'ok';
}
/** At or below its minimum stock (none, or 0: never low). */
export const isLowStock = (item: { stock?: number; minStock?: number } | undefined) => Boolean(item?.minStock && item.minStock > 0 && stockOf(item) <= item.minStock);
/** A product whose stock is low: its own, or any of its variants'. */
export const productLowStock = (product: Pick<Product, 'stock' | 'minStock' | 'variants'>) => (product.variants?.length ? product.variants.some(isLowStock) : isLowStock(product));
/** A product's stock in hand: its own, or with variants all of theirs added up. */
export const productStock = (product: Pick<Product, 'stock' | 'variants'>) =>
  product.variants?.length ? Math.round(product.variants.reduce((sum, item) => sum + stockOf(item), 0) * 1000) / 1000 : stockOf(product);

/** Where stockMoves keeps a product's stock, or one variant's. */
export const stockKey = (productId: string, variantId?: string) => (variantId ? `${productId}:${variantId}` : productId);

const STOCK_SALE: Record<string, number> = { 'credit note': 1, 'debit note': 0, 'proforma invoice': 0 };
const STOCK_PURCHASE: Record<string, number> = { 'credit note': -1, 'debit note': 0, 'proforma invoice': 0, 'delivery challan': 0 };
const stockKind = (invoice: Pick<Invoice, 'documentType'>) => (invoice.documentType || 'Tax invoice').trim().toLowerCase();
const movesStock = (invoice: Invoice) => !invoice.unsaved && invoice.status !== 'draft' && !invoice.keepStock;
/** A saved delivery challan that took its goods out of stock. */
const isStockChallan = (invoice: Invoice) => movesStock(invoice) && !isPurchase(invoice) && stockKind(invoice) === 'delivery challan';

/**
 * Whether saving this sale takes goods out of stock, so the app asks first: a tax invoice, bill of supply or
 * delivery challan with a quantity of a saved product (not a service), unless its challan already took them out.
 */
export function takesStock(invoice: Invoice, products: Product[], invoices: Invoice[]) {
  if (isPurchase(invoice) || (STOCK_SALE[stockKind(invoice)] ?? -1) >= 0) return false;
  if (invoice.fromChallanId && invoices.some((other) => other.id === invoice.fromChallanId && isStockChallan(other))) return false;
  const goods = new Set(products.filter((product) => !isServiceProduct(product)).map((product) => product.id));
  return invoice.lines.some((line) => Boolean(line.productId && goods.has(line.productId)) && Number(line.quantity) > 0);
}

/**
 * What saved bills did to the stock of the products picked on them, by stockKey: a sale (tax invoice, bill of
 * supply, delivery challan) takes its quantity out, a purchase bill brings it in, and a credit note brings a sale's
 * goods back (on a purchase, sends them back). Drafts, proforma invoices and debit notes move nothing, nor does an
 * invoice made from a delivery challan while the challan is saved: the challan took the goods out. A sale saved with
 * `keepStock` moves nothing either, nor does a credit note picked against it. A bill that is deleted or edited moves
 * the stock back by itself, and lines typed without picking a product never count.
 */
export function stockMoves(invoices: Invoice[]): Map<string, number> {
  const challans = new Set(invoices.filter(isStockChallan).map((invoice) => invoice.id));
  const kept = new Set(invoices.filter((invoice) => invoice.keepStock).map((invoice) => invoice.id));
  const moves = new Map<string, number>();
  for (const invoice of invoices) {
    if (!movesStock(invoice) || (invoice.fromChallanId && challans.has(invoice.fromChallanId))) continue;
    const direction = isPurchase(invoice) ? STOCK_PURCHASE[stockKind(invoice)] ?? 1 : STOCK_SALE[stockKind(invoice)] ?? -1;
    if (!direction) continue;
    // Goods returned against an invoice that left the stock alone do not add to it.
    if (stockKind(invoice) === 'credit note' && invoice.refInvoiceId && kept.has(invoice.refInvoiceId)) continue;
    for (const line of invoice.lines) {
      const quantity = Number(line.quantity);
      if (!line.productId || !(quantity > 0)) continue;
      const key = stockKey(line.productId, line.variantId);
      moves.set(key, (moves.get(key) ?? 0) + direction * quantity);
    }
  }
  return moves;
}

/** The product with its stock in hand now: the stock entered (opening stock and adjustments) plus what saved bills moved. */
export function liveStock<T extends Pick<Product, 'id' | 'stock' | 'variants'>>(product: T, moves: Map<string, number>): T {
  if (!moves.size) return product;
  const moved = (stock: number | undefined, key: string) => (moves.has(key) ? Math.round(((Number(stock) || 0) + (moves.get(key) ?? 0)) * 1000) / 1000 : stock);
  return {
    ...product,
    stock: moved(product.stock, product.id),
    variants: product.variants?.map((variant) => ({ ...variant, stock: moved(variant.stock, stockKey(product.id, variant.id)) })),
  };
}

/** The stock to save so that the stock in hand reads `inHand`: what saved bills moved is taken back out. */
export const baseStock = (inHand: number, move = 0) => Math.round((inHand - move) * 1000) / 1000;

/** "Pack of 100 · Box Pack of 500"; with the unit, "Pack of 100 NOS". */
export function packingText(packs: ProductPack[] | undefined, unit?: string) {
  return (packs ?? []).filter((pack) => pack.quantity > 0).map((pack) => `${pack.name} of ${formatQuantity(pack.quantity)}${unit ? ` ${unit}` : ''}`).join(' · ');
}

/** An Indian mobile number: 10 digits starting with 6, 7, 8 or 9 (a +91 or 0 in front is fine). */
export function validMobile(phone?: string | null) {
  return /^[6-9]\d{9}$/.test((phone ?? '').replace(/\D/g, '').slice(-10));
}

export function gstinProblem(raw: string): string | null {
  const gstin = raw.trim().toUpperCase();
  if (!gstin) return null;
  if (!/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]Z[0-9A-Z]$/.test(gstin)) return 'Use the 15-character format, e.g. 27AAPFU0939F1ZV.';
  if (!stateForGstin(gstin)) return 'Starts with an unknown state code.';
  let sum = 0;
  for (let index = 0; index < 14; index += 1) {
    const product = GSTIN_CHARS.indexOf(gstin[index]!) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  if (GSTIN_CHARS[(36 - (sum % 36)) % 36] !== gstin[14]) return 'Check digit does not match — re-check each character.';
  return null;
}

export const VEHICLE_PATTERN = /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2}|TR[A-Z0-9]{6,12})$/;

export function today() {
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  return now.toISOString().slice(0, 10);
}

export function newLine(templateId: string = DEFAULT_LAYOUT): InvoiceLine {
  return { id: uid('l'), description: '', hsn: '', quantity: '1', unit: layoutOf(templateId).id.startsWith('service') ? 'OTH' : 'NOS', taxablePaise: 0, taxRate: 18 };
}

export function newInvoice(templateId: string = DEFAULT_LAYOUT): Invoice {
  const now = new Date().toISOString();
  return {
    id: uid('inv_'),
    invoiceNumber: '',
    invoiceDate: today(),
    documentType: 'Tax invoice',
    sellerName: '',
    sellerGstin: '',
    sellerAddress: '',
    sellerState: '',
    sellerPincode: '',
    dispatchFrom: '',
    dispatchState: '',
    dispatchPincode: '',
    buyerName: '',
    buyerGstin: '',
    buyerAddress: '',
    buyerState: '',
    buyerPincode: '',
    shipTo: '',
    shipToState: '',
    shipToPincode: '',
    shipToName: '',
    shipToGstin: '',
    placeOfSupply: '',
    supplyType: 'intra',
    lines: [newLine(templateId)],
    transporterName: '',
    transporterId: '',
    vehicleNumber: '',
    transportMode: 'Road',
    distanceKm: '',
    transportDocNo: '',
    transportDocDate: '',
    vehicleType: 'regular',
    notes: '',
    templateId,
    templateVersion: 1,
    schemaVersion: 2,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    revisionHistory: [],
  };
}

/** Fills fields added in later schema versions so older saved drafts keep working. */
export function migrateInvoice(raw: Partial<Invoice> & { id: string }): Invoice {
  const base = newInvoice(raw.templateId);
  return { ...base, ...raw, lines: raw.lines?.length ? raw.lines : base.lines, revisionHistory: (raw.revisionHistory ?? []).slice(-3), schemaVersion: 2 };
}

export function parseRupees(value: string) {
  const number = Number(value.replace(/[,₹\s]/g, '').trim());
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) : 0;
}

export function paiseToInput(paise: number) {
  if (!paise) return '';
  return (paise / 100).toFixed(2).replace(/\.00$/, '');
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 2 });
const inrCompact = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 1 });

const inrWhole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0, minimumFractionDigits: 0 });

export function formatInr(paise: number, compact = false) {
  return (compact ? inrCompact : inr).format(paise / 100);
}

/** Round off to the nearest rupee, signed: "+ ₹0.40", "− ₹0.25". */
export function formatRoundOff(paise: number) {
  return `${paise > 0 ? '+ ' : paise < 0 ? '− ' : ''}${formatInr(Math.abs(paise))}`;
}

/** Whole rupees, rounded: for totals of sales, purchases and their difference. */
export function formatRupees(paise: number) {
  return inrWhole.format(Math.round(paise / 100));
}

export function formatDate(iso: string, withTime = false) {
  if (!iso) return '—';
  const date = iso.length === 10 ? new Date(`${iso}T00:00:00+05:30`) : new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
}

export function relativeTime(iso: string) {
  const diff = Date.now() - Date.parse(iso);
  if (Number.isNaN(diff)) return '—';
  const minutes = Math.round(diff / 60_000);
  if (Math.abs(minutes) < 1) return 'just now';
  if (Math.abs(minutes) < 60) return minutes > 0 ? `${minutes} min ago` : `in ${-minutes} min`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return hours > 0 ? `${hours} h ago` : `in ${-hours} h`;
  const days = Math.round(hours / 24);
  return days > 0 ? `${days} d ago` : `in ${-days} d`;
}

/**
 * Rounds to the paisa, half a paisa up. The computer holds 71.71 × 350 as 25098.499999999996, which rounds down
 * where 25098.5 rounds up: the noise after 15 digits is dropped first.
 */
export const roundPaise = (value: number) => Math.round(Number(value.toPrecision(15)));

/** Taxable value of quantity × rate less the discount (never below zero). */
export function lineTaxable(quantity: string, unitPricePaise: number, discountPaise = 0) {
  return Math.max(0, roundPaise((Number(quantity) || 0) * unitPricePaise) - discountPaise);
}

/** Has the user filled any part of a "dispatch from" / "ship to" place? */
export function hasDispatch(invoice: Invoice) {
  return Boolean(invoice.dispatchFrom.trim() || invoice.dispatchState || invoice.dispatchPincode.trim());
}
export function hasShipTo(invoice: Invoice) {
  return Boolean(invoice.shipTo.trim() || invoice.shipToState || invoice.shipToPincode.trim());
}

/** PIN codes the goods move between: dispatch place → delivery place, else seller → buyer. */
export function routePins(invoice: Invoice) {
  return {
    from: (hasDispatch(invoice) ? invoice.dispatchPincode : invoice.sellerPincode).trim(),
    to: (hasShipTo(invoice) ? invoice.shipToPincode : invoice.buyerPincode).trim(),
  };
}

export function lineTax(line: InvoiceLine) {
  return Math.round((line.taxablePaise * line.taxRate) / 100);
}

/** A goods line or an additional charge, with its taxable value after its share of the cash discount and the GST on that. */
export type TaxedItem =
  | { kind: 'line'; line: InvoiceLine; taxable: number; tax: number; rate: number }
  | { kind: 'charge'; charge: InvoiceCharge; taxable: number; tax: number; rate: number };

/** Splits an amount over values in proportion to them; the largest remainders take the odd paise, so the shares add up. */
function shareOut(values: number[], amount: number) {
  const whole = values.reduce((sum, value) => sum + value, 0);
  if (!amount || whole <= 0) return values.map(() => 0);
  const exact = values.map((value) => (value * amount) / whole);
  const shares = exact.map(Math.floor);
  let left = amount - shares.reduce((sum, share) => sum + share, 0);
  for (const index of exact.map((value, i) => i).sort((a, b) => (exact[b] - shares[b]) - (exact[a] - shares[a]))) {
    if (left <= 0) break;
    shares[index] += 1;
    left -= 1;
  }
  return shares;
}

/**
 * The invoice's goods lines and additional charges after the cash discount. The discount comes off the taxable
 * value before GST (an amount, or a percent of goods + charges, never more than that), shared over the lines and
 * charges in proportion to their value, and each one's GST is worked out on its value after the discount.
 */
export function taxedItems(invoice: Pick<Invoice, 'lines' | 'charges' | 'cashDiscountPaise' | 'cashDiscountPercent'>) {
  const charges = invoiceCharges(invoice);
  const values = [...invoice.lines.map((line) => line.taxablePaise), ...charges.map((charge) => charge.amountPaise)];
  const subtotal = values.reduce((sum, value) => sum + value, 0);
  const percent = Number(invoice.cashDiscountPercent) || 0;
  const wanted = percent > 0 ? roundPaise((subtotal * Math.min(percent, 100)) / 100) : Math.round(Number(invoice.cashDiscountPaise) || 0);
  const cashDiscount = Math.min(Math.max(wanted, 0), Math.max(subtotal, 0));
  const shares = shareOut(values, cashDiscount);
  const taxed = (value: number, rate: number) => ({ taxable: value, tax: Math.round((value * rate) / 100), rate });
  const items: TaxedItem[] = [
    ...invoice.lines.map((line, index) => ({ kind: 'line' as const, line, ...taxed(line.taxablePaise - shares[index], line.taxRate) })),
    ...charges.map((charge, index) => ({ kind: 'charge' as const, charge, ...taxed(charge.amountPaise - shares[invoice.lines.length + index], charge.taxRate) })),
  ];
  return { items, subtotal, cashDiscount };
}

export function invoiceTotals(invoice: Pick<Invoice, 'lines' | 'supplyType' | 'charges' | 'cashDiscountPaise' | 'cashDiscountPercent'>) {
  const { items, subtotal, cashDiscount } = taxedItems(invoice);
  const sum = (kind: TaxedItem['kind'] | 'all', field: 'taxable' | 'tax') => items.reduce((total, item) => (kind === 'all' || item.kind === kind ? total + item[field] : total), 0);
  // Additional charges are taxable supplies too; the cash discount comes off before GST.
  const taxable = sum('all', 'taxable');
  const tax = sum('all', 'tax');
  const halfTax = invoice.supplyType === 'intra' ? Math.round(tax / 2) : 0;
  // Invoices, purchase bills and e-way bills total to the nearest rupee (the difference is the round off).
  const exact = taxable + tax;
  const total = Math.round(exact / 100) * 100;
  return {
    taxable,
    tax,
    cgst: halfTax,
    sgst: invoice.supplyType === 'intra' ? tax - halfTax : 0,
    igst: invoice.supplyType === 'inter' ? tax : 0,
    exact,
    roundOff: total - exact,
    total,
    /** Goods and additional charges before the cash discount, and their sum. */
    goodsTaxable: invoice.lines.reduce((total, line) => total + line.taxablePaise, 0),
    chargesTaxable: invoiceCharges(invoice).reduce((total, charge) => total + charge.amountPaise, 0),
    subtotal,
    cashDiscount,
    /** After the cash discount: the goods (the e-way bill's items) and the charges (its other value). */
    goods: { taxable: sum('line', 'taxable'), tax: sum('line', 'tax') },
    charges: { taxable: sum('charge', 'taxable'), tax: sum('charge', 'tax') },
  };
}

/**
 * Supplier and place of supply in the same state means CGST + SGST; otherwise IGST.
 * The place of supply (where the goods are delivered) decides, not the buyer's address;
 * without one it is the buyer's state.
 */
export function expectedSupplyType(invoice: Pick<Invoice, 'sellerState' | 'buyerState'> & { placeOfSupply?: string }): SupplyType | null {
  const seller = stateByName(invoice.sellerState);
  const buyer = stateByName(invoice.placeOfSupply || invoice.buyerState);
  if (!seller || !buyer) return null;
  return seller.code === buyer.code ? 'intra' : 'inter';
}

export type FieldKey = keyof Invoice | `line.${string}.${keyof InvoiceLine}` | 'lines';
export type Section = 'seller' | 'buyer' | 'invoice' | 'items' | 'charges' | 'transport';
export type Issue = { field: string; section: Section; message: string };

/** Invoice completeness (needed to save as "Ready"). */
/**
 * Same seller: same GSTIN. Unregistered sellers (blank GSTIN, e.g. two parties on
 * purchases) are told apart by name, so their bill numbers do not clash.
 */
function sameSellerParty(a: Invoice, b: Invoice) {
  if (a.sellerGstin.trim().toUpperCase() !== b.sellerGstin.trim().toUpperCase()) return false;
  return Boolean(a.sellerGstin.trim()) || a.sellerName.trim().toLowerCase() === b.sellerName.trim().toLowerCase();
}

/** Same Indian financial year (1 April – 31 March) by invoice date: GST numbers need be unique only within one. */
function sameFinancialYear(a: Pick<Invoice, 'invoiceDate'>, b: Pick<Invoice, 'invoiceDate'>) {
  if (!/^\d{4}-\d{2}/.test(a.invoiceDate) || !/^\d{4}-\d{2}/.test(b.invoiceDate)) return true;
  return financialYear(a.invoiceDate).from === financialYear(b.invoiceDate).from;
}

/** Another saved invoice with this number for the same buyer, even one whose number was released. */
function sameBuyerAndNumber(invoice: Invoice, others: Invoice[]) {
  const number = invoice.invoiceNumber.trim().toLowerCase();
  const buyer = invoice.buyerName.trim().toLowerCase();
  if (!number || !buyer) return false;
  return others.some((other) => other.id !== invoice.id && !other.unsaved
    && sameSellerParty(other, invoice)
    && (isPurchase(invoice) || sameFinancialYear(other, invoice))
    && other.invoiceNumber.trim().toLowerCase() === number
    && other.buyerName.trim().toLowerCase() === buyer);
}

/** `released`: invoices whose number may be used again (their e-way bill was cancelled). */
export function invoiceIssues(invoice: Invoice, all: Invoice[] = [], released: Set<string> = new Set()): Issue[] {
  const issues: Issue[] = [];
  const add = (section: Section, field: string, message: string) => issues.push({ section, field, message });
  // Sales are numbered in your series, one per document type; a purchase keeps the number on the party's bill.
  const purchase = isPurchase(invoice);
  const others = all.filter((other) => isPurchase(other) === purchase && (purchase || sameDocumentType(other, invoice.documentType)));
  if (!invoice.sellerName.trim()) add('seller', 'sellerName', 'Seller name is required.');
  // An unregistered seller (a party on a purchase, or your own unregistered business)
  // has no GSTIN; the e-way bill needs one (transportIssues).
  if (invoice.sellerGstin.trim()) {
    const problem = gstinProblem(invoice.sellerGstin);
    if (problem) add('seller', 'sellerGstin', problem);
  }
  const sellerState = stateByName(invoice.sellerState);
  if (!sellerState) add('seller', 'sellerState', 'Choose the seller state.');
  else if (invoice.sellerGstin.length === 15 && !gstinProblem(invoice.sellerGstin) && invoice.sellerGstin.slice(0, 2) !== sellerState.code) {
    add('seller', 'sellerState', `GSTIN belongs to ${stateForGstin(invoice.sellerGstin)?.name}.`);
  }
  if ((!purchase || invoice.sellerPincode.trim()) && !/^[1-9]\d{5}$/.test(invoice.sellerPincode.trim())) add('seller', 'sellerPincode', 'Enter the 6-digit PIN code.');

  if (!invoice.buyerName.trim()) add('buyer', 'buyerName', 'Receiver name is required.');
  const buyerProblem = invoice.buyerGstin.trim().toUpperCase() === 'URP' ? null : gstinProblem(invoice.buyerGstin);
  if (buyerProblem) add('buyer', 'buyerGstin', buyerProblem);
  if (!stateByName(invoice.buyerState)) add('buyer', 'buyerState', 'Choose the receiver state.');
  if (!/^[1-9]\d{5}$/.test(invoice.buyerPincode.trim())) add('buyer', 'buyerPincode', 'Enter the 6-digit PIN code.');
  if (hasDispatch(invoice)) {
    if (!stateByName(invoice.dispatchState)) add('seller', 'dispatchState', 'Choose the dispatch state.');
    if (!/^[1-9]\d{5}$/.test(invoice.dispatchPincode.trim())) add('seller', 'dispatchPincode', 'Enter the 6-digit dispatch PIN code.');
  }
  if (hasShipTo(invoice)) {
    if (!stateByName(invoice.shipToState)) add('buyer', 'shipToState', 'Choose the delivery state.');
    if (!/^[1-9]\d{5}$/.test(invoice.shipToPincode.trim())) add('buyer', 'shipToPincode', 'Enter the 6-digit delivery PIN code.');
  }

  if (!invoice.invoiceNumber.trim()) add('invoice', 'invoiceNumber', 'Invoice number is required.');
  else if (!/^[A-Za-z0-9/-]{1,16}$/.test(invoice.invoiceNumber.trim())) add('invoice', 'invoiceNumber', 'Use up to 16 letters, digits, / or -.');
  else if (!purchase && invoiceSeriesProblem(invoice, others, released)) add('invoice', 'invoiceNumber', invoiceSeriesProblem(invoice, others, released)!.message);
  else if (sameBuyerAndNumber(invoice, others)) {
    add('invoice', 'invoiceNumber', purchase
      ? `Bill ${invoice.invoiceNumber.trim()} from ${invoice.sellerName.trim()} is already saved. Open it from the purchase list instead.`
      : `Invoice ${invoice.invoiceNumber.trim()} for ${invoice.buyerName.trim()} already exists. Open it from the invoice list instead.`);
  }
  // Sales numbers repeat only within a financial year; a purchase keeps the party's number whatever the year.
  else if (others.some((other) => other.id !== invoice.id && !other.unsaved && !released.has(other.id) && other.invoiceNumber.trim().toLowerCase() === invoice.invoiceNumber.trim().toLowerCase() && sameSellerParty(other, invoice) && (purchase || sameFinancialYear(other, invoice)))) {
    add('invoice', 'invoiceNumber', purchase ? 'A purchase with this bill number from this party is already saved.' : `This number is already used for a ${invoice.documentType.toLowerCase()} of this GSTIN.`);
  }
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(invoice.invoiceDate) && !Number.isNaN(Date.parse(invoice.invoiceDate)) && new Date(`${invoice.invoiceDate}T00:00:00Z`).toISOString().slice(0, 10) === invoice.invoiceDate;
  if (!validDate) add('invoice', 'invoiceDate', 'Use the format YYYY-MM-DD.');
  else if (invoice.invoiceDate > today()) add('invoice', 'invoiceDate', 'Invoice date cannot be in the future.');
  const expected = expectedSupplyType(invoice);
  if (expected && expected !== invoice.supplyType) add('invoice', 'supplyType', expected === 'intra' ? 'Supplier and place of supply in the same state — use Within state.' : 'Place of supply is in another state — use Inter-state.');

  const filled = invoice.lines.filter((line) => line.description.trim() || line.taxablePaise > 0);
  if (!filled.some((line) => line.description.trim() && line.taxablePaise > 0)) add('items', 'lines', 'Add at least one product with a value.');
  invoice.lines.forEach((line) => {
    if (!line.description.trim() && !line.taxablePaise) return;
    if (!line.description.trim()) add('items', `line.${line.id}.description`, 'Describe this product.');
    if (!/^\d{4}(\d{2})?(\d{2})?$/.test(line.hsn.trim())) add('items', `line.${line.id}.hsn`, 'HSN/SAC must be 4, 6 or 8 digits.');
    if (!(Number(line.quantity) > 0)) add('items', `line.${line.id}.quantity`, 'Quantity must be more than 0.');
    if (!line.taxablePaise) add('items', `line.${line.id}.taxablePaise`, 'Enter the taxable amount.');
  });
  return issues;
}

/**
 * What an invoice or purchase made from a PDF must have before its preview: everything
 * `invoiceIssues` asks for, plus a rate on every product (a PDF can leave it out).
 * Transport details are not needed: they are added later for the e-way bill.
 */
export function importIssues(invoice: Invoice, all: Invoice[] = [], released: Set<string> = new Set()): Issue[] {
  const issues = invoiceIssues(invoice, all, released);
  for (const line of invoice.lines) {
    if (!line.description.trim() && !line.taxablePaise) continue;
    if (!line.unitPricePaise) issues.push({ section: 'items', field: `line.${line.id}.unitPricePaise`, message: 'Enter the rate.' });
  }
  return issues;
}

/** Additional transport rules required for an e-way bill. */
export function transportIssues(invoice: Invoice): Issue[] {
  const issues: Issue[] = [];
  const add = (field: string, message: string) => issues.push({ section: 'transport', field, message });
  if (!invoice.sellerGstin.trim()) issues.push({ section: 'seller', field: 'sellerGstin', message: 'Seller GSTIN is required for an e-way bill.' });
  const distance = Number(invoice.distanceKm);
  if (!Number.isInteger(distance) || distance < 1 || distance > 4000) add('distanceKm', 'Distance must be 1–4000 km.');
  const vehicle = invoice.vehicleNumber.replace(/[\s-]/g, '').toUpperCase();
  if (invoice.transporterId.trim()) {
    const problem = transporterIdProblem(invoice.transporterId);
    if (problem) add('transporterId', problem);
  }
  if (invoice.transportMode === 'Road') {
    if (!vehicle && !invoice.transporterId.trim()) add('vehicleNumber', 'Add a vehicle number or transporter ID.');
    else if (vehicle && !VEHICLE_PATTERN.test(vehicle)) add('vehicleNumber', 'Format looks wrong (e.g. MH12AB1234).');
  } else {
    if (!invoice.transportDocNo.trim()) add('transportDocNo', `${invoice.transportMode} needs a transport document number.`);
    if (!invoice.transportDocDate.trim()) add('transportDocDate', 'Add the transport document date.');
  }
  return issues;
}

export function toEwbInput(invoice: Invoice) {
  const totals = invoiceTotals(invoice);
  // Each line goes at its value after its share of the cash discount, so its GST matches the invoice.
  const afterDiscount = new Map(taxedItems(invoice).items.flatMap((item) => (item.kind === 'line' ? [[item.line, item.taxable] as const] : [])));
  return {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber.trim(),
    invoiceDate: invoice.invoiceDate,
    documentType: invoice.documentType,
    ...(invoice.challanType ? { challanType: invoice.challanType } : {}),
    ...(invoice.challanDesc?.trim() ? { challanDesc: invoice.challanDesc.trim() } : {}),
    supplyType: invoice.supplyType,
    ...(invoice.placeOfSupply?.trim() ? { placeOfSupply: invoice.placeOfSupply.trim() } : {}),
    seller: { name: invoice.sellerName.trim(), gstin: invoice.sellerGstin.trim(), address: invoice.sellerAddress.trim(), state: invoice.sellerState, pincode: invoice.sellerPincode.trim() },
    buyer: { name: invoice.buyerName.trim(), gstin: invoice.buyerGstin.trim(), address: invoice.buyerAddress.trim(), state: invoice.buyerState, pincode: invoice.buyerPincode.trim() },
    ...(hasDispatch(invoice) ? { dispatch: { address: invoice.dispatchFrom.trim() || invoice.sellerAddress.trim(), state: invoice.dispatchState, pincode: invoice.dispatchPincode.trim() } } : {}),
    ...(hasShipTo(invoice) ? { shipTo: { address: invoice.shipTo.trim() || invoice.buyerAddress.trim(), state: invoice.shipToState, pincode: invoice.shipToPincode.trim() } } : {}),
    lines: invoice.lines
      .filter((line) => line.description.trim() && line.taxablePaise > 0)
      .map((line) => ({ description: line.description.trim(), hsn: line.hsn.trim(), quantity: line.quantity, unit: line.unit, taxablePaise: afterDiscount.get(line) ?? line.taxablePaise, taxRate: line.taxRate })),
    transport: {
      transporterName: invoice.transporterName.trim(),
      transporterId: invoice.transporterId.trim(),
      vehicleNumber: invoice.vehicleNumber.trim(),
      mode: invoice.transportMode,
      distanceKm: invoice.distanceKm.trim(),
      docNumber: invoice.transportDocNo.trim() || undefined,
      docDate: invoice.transportDocDate.trim() || undefined,
      vehicleType: invoice.vehicleType,
    },
    // The goods' value and GST after the cash discount, and the invoice's rounded total. The additional charges
    // (after their share of the discount) with their GST are "other": the server sends them, with the round off,
    // as NIC's "other value", so the e-way bill's total matches the invoice.
    totals: {
      taxable: totals.goods.taxable,
      tax: totals.goods.tax,
      total: totals.total,
      ...(totals.charges.taxable + totals.charges.tax ? { other: totals.charges.taxable + totals.charges.tax } : {}),
    },
  };
}

export function ewbStatusMeta(status: EwbStatus | string): { label: string; tone: 'green' | 'amber' | 'red' | 'neutral' } {
  switch (status) {
    // Part-B is usually filled by the transporter on the portal, so a bill without it is shown as active.
    case 'active':
    case 'part_b_pending': return { label: 'Active', tone: 'green' };
    case 'expired': return { label: 'Expired', tone: 'neutral' };
    case 'cancelled': return { label: 'Cancelled', tone: 'red' };
    default: return { label: 'Verification unavailable', tone: 'neutral' };
  }
}

/** Status computed locally from cached data; labelled as cached by the UI. */
export function liveEwbStatus(ewb: EwbRecord, now = Date.now()): EwbStatus {
  if (ewb.status === 'cancelled') return 'cancelled';
  // A Part-A-only bill waits up to 15 days for Part-B; its validity starts only then (as on the portal).
  const end = ewb.status === 'part_b_pending' ? Math.max(Date.parse(ewb.validUntil), Date.parse(ewb.generatedAt) + 15 * 86_400_000) : Date.parse(ewb.validUntil);
  if (now > end) return 'expired';
  return ewb.status;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowHundred(n: number) {
  return n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function belowThousand(n: number) {
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  return [hundred ? `${ONES[hundred]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
}

/** Indian numbering (lakh / crore), e.g. 118000.50 → "One Lakh Eighteen Thousand Rupees and Fifty Paise Only". */
export function amountInWords(paise: number) {
  let rupees = Math.floor(paise / 100);
  const remainder = paise % 100;
  if (rupees === 0 && remainder === 0) return 'Zero Rupees Only';
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10_000_000); rupees %= 10_000_000;
  const lakh = Math.floor(rupees / 100_000); rupees %= 100_000;
  const thousand = Math.floor(rupees / 1000); rupees %= 1000;
  if (crore) parts.push(`${belowThousand(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rupees) parts.push(belowThousand(rupees));
  const words = parts.join(' ');
  return `${words ? `${words} Rupees` : ''}${remainder ? `${words ? ' and ' : ''}${belowHundred(remainder)} Paise` : ''} Only`;
}

/** Text before the last run of digits, the digits, and the text after them: "INV/26-27/005" → "INV/26-27/", "005", "". */
const NUMBERED = /^(.*?)(\d+)(\D*)$/;

/**
 * Invoices whose e-way bill was cancelled (and not generated again) give
 * their number back, so the next invoice can use it.
 */
export function releasedInvoiceIds(invoices: Invoice[], ewbs: EwbRecord[]) {
  const cancelled = new Set(ewbs.filter((ewb) => ewb.status === 'cancelled').map((ewb) => ewb.invoiceId));
  return new Set(invoices.filter((invoice) => invoice.status !== 'ewb_generated' && cancelled.has(invoice.id)).map((invoice) => invoice.id));
}

/**
 * The number after the latest invoice's, in the same style: INV-001 → INV-002,
 * GR-01 → GR-02, gr-1 → gr-2, INV/26-27/009 → INV/26-27/010. Empty for the
 * first invoice, which the user numbers. Deleted invoices and invoices whose
 * e-way bill was cancelled (`released`) do not count, so their number is used again.
 */
/**
 * The invoice whose number sets the series: the newest one made in the app. A PDF
 * import (often someone else's bill, "55" among FY26-27/306…) sets it only when
 * no invoice was made in the app; it still counts toward the highest number.
 */
function latestOfSeries(counted: Invoice[]) {
  const made = counted.filter((invoice) => !invoice.sourceFileName);
  return [...(made.length ? made : counted)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** A number that ends in its financial year: "001/26-27", "INV-12/2026-27". */
const YEAR_LAST = /^(.*?)(\d+)(\D+(\d{2}|\d{4})[-/_](\d{2}|\d{4})\D*)$/;

/**
 * An invoice number as [all, before, counter, after]. The counter is the last run of digits, except when the
 * number ends in the invoice's own financial year ("001/26-27" in FY 2026-27): then it is the digits before that.
 */
function numberParts({ invoiceNumber, invoiceDate }: Pick<Invoice, 'invoiceNumber' | 'invoiceDate'>) {
  const number = invoiceNumber.trim();
  const yearLast = YEAR_LAST.exec(number);
  if (yearLast && /^\d{4}-\d{2}/.test(invoiceDate)) {
    const start = Number(financialYear(invoiceDate).from.slice(0, 4));
    if (Number(yearLast[4]) % 100 === start % 100 && Number(yearLast[5]) % 100 === (start + 1) % 100) return yearLast;
  }
  return NUMBERED.exec(number);
}

/** Series of an invoice number: everything except its counter ("INV-05" and "inv-12" share one). */
function seriesOf(invoice: Pick<Invoice, 'invoiceNumber' | 'invoiceDate'>) {
  const match = numberParts(invoice);
  return match ? `${match[1]!.toLowerCase()}#${match[3]!.toLowerCase()}` : null;
}

/** Why goods move on a delivery challan; the e-way bill portal allows a challan only for these. */
export const CHALLAN_TYPES = ["Job work", "SKD/CKD/Lots", "For own use", "Exhibition or fairs", "Line sales", "Recipient not known", "Others"];

export const DOCUMENT_TYPES = ['Tax invoice', 'Bill of supply', 'Delivery challan', 'Proforma invoice', 'Credit note', 'Debit note'];

/** Same document type (Tax invoice, Bill of supply, …), ignoring case; older invoices without one are tax invoices. */
export function sameDocumentType(invoice: Pick<Invoice, 'documentType'>, documentType: string) {
  return (invoice.documentType || 'Tax invoice').trim().toLowerCase() === (documentType || 'Tax invoice').trim().toLowerCase();
}

/** A proforma invoice is only a quote: no e-way bill, e-invoice, sales or balance. */
export const isProforma = (invoice: Pick<Invoice, 'documentType'>) => sameDocumentType(invoice, 'Proforma invoice');

/** No e-way bill is asked for: marked so when saved, or a proforma invoice (nothing moves on a quote). */
export const ewbNotNeeded = (invoice: Pick<Invoice, 'documentType' | 'ewbRequired'>) => invoice.ewbRequired === false || isProforma(invoice);

/**
 * When the number does not follow the series of the GSTIN's latest invoice of the
 * same document type (e.g. GR-01 after INV-05): the message and the number that would follow.
 * Each document type has its own series.
 */
export function invoiceSeriesProblem(invoice: Invoice, others: Invoice[], released: Set<string> = new Set(), { imported = false } = {}) {
  // A purchase keeps the number on the party's bill. An invoice imported from a PDF may keep
  // the number printed on it: only `imported` asks, to warn without blocking.
  if ((invoice.sourceFileName && !imported) || isPurchase(invoice)) return null;
  // Started a new series on purpose (FY26-27/305 → FY27-28/001).
  if (invoice.newSeriesNumber && invoice.newSeriesNumber === invoice.invoiceNumber) return null;
  const counted = ofFinancialYear(others.filter((other) => other.id !== invoice.id && !isPurchase(other) && sameDocumentType(other, invoice.documentType) && !other.unsaved && !released.has(other.id) && other.invoiceNumber.trim() && sameSeller(other, invoice.sellerGstin)), invoice.invoiceDate);
  const latest = latestOfSeries(counted);
  if (!latest || !invoice.invoiceNumber.trim()) return null;
  const expected = seriesOf(latest);
  if (!expected || seriesOf(invoice) === expected) return null;
  const next = nextInvoiceNumber(counted, new Set(), invoice.invoiceDate);
  const type = invoice.documentType.toLowerCase();
  return { next, latest: latest.invoiceNumber, message: `Number does not follow your last ${type} ${latest.invoiceNumber}. The next number is ${next}.` };
}

/** What the invoice list shows about the e-way bill. */
export function invoiceEwbMeta(invoice: Invoice): { label: string; tone: 'green' | 'amber' | 'neutral'; icon: 'check' | 'file-text' | 'edit-3' } {
  if (isPurchase(invoice)) return invoice.status === 'draft' ? { label: 'Draft · not saved yet', tone: 'neutral', icon: 'edit-3' } : { label: 'Purchase saved', tone: 'green', icon: 'check' };
  if (invoice.status === 'ewb_generated') return { label: 'EWB generated', tone: 'green', icon: 'check' };
  if (invoice.status === 'draft') return { label: 'Draft · not saved yet', tone: 'neutral', icon: 'edit-3' };
  if (isProforma(invoice)) return { label: 'Proforma · no e-way bill', tone: 'neutral', icon: 'file-text' };
  if (invoice.ewbRequired === false) return { label: 'EWB not required', tone: 'neutral', icon: 'file-text' };
  return { label: 'EWB pending', tone: 'amber', icon: 'file-text' };
}

/**
 * Invoices of the financial year containing `date`: numbers need be unique only within
 * one, and each year's series starts again from 1 (see `nextInvoiceNumber`).
 */
function ofFinancialYear(invoices: Invoice[], date?: string) {
  if (!date) return invoices;
  return invoices.filter((invoice) => sameFinancialYear(invoice, { invoiceDate: date }));
}

/** A financial year written in a number ("26-27", "2026-27", "2026-2027", "FY26/27"): two consecutive years. */
const YEAR_PAIR = /(^|\D)(\d{2}|\d{4})([-/_])(\d{2}|\d{4})(?=\D|$)/g;

/** `text` with any financial year in it moved to the year starting in `start` (same style: 26-27 → 27-28). */
function withFinancialYear(text: string, start: number) {
  return text.replace(YEAR_PAIR, (all, before: string, first: string, separator: string, second: string) => {
    if ((Number(first) + 1) % 100 !== Number(second) % 100) return all;
    if (first.length === 4 && !/^(19|20)/.test(first)) return all;
    const write = (year: number, digits: number) => (digits === 4 ? String(year) : String(year % 100).padStart(2, '0'));
    return `${before}${write(start, first.length)}${separator}${write(start + 1, second.length)}`;
  });
}

/**
 * First number of a new financial year in the series of `last`: the counter back to 1
 * (INV-250 → INV-001, GR/12 → GR/1: zero-padded numbers and ones of 3+ digits keep their
 * width), and a year written in it moved to the new one (FY25-26/305 → FY26-27/001).
 */
export function restartedNumber(last: Pick<Invoice, 'invoiceNumber' | 'invoiceDate'>, start: number) {
  const match = numberParts(last);
  if (!match) return '';
  const [, prefix, digits, suffix] = match as unknown as [string, string, string, string];
  const width = digits.startsWith('0') || digits.length >= 3 ? digits.length : 1;
  return `${withFinancialYear(prefix, start)}${'1'.padStart(width, '0')}${withFinancialYear(suffix, start)}`;
}

/**
 * `date`: the new invoice's date; the number continues that financial year's invoices.
 * The first invoice of a year restarts the latest series of the earlier years at 1.
 */
export function nextInvoiceNumber(invoices: Invoice[], released: Set<string> = new Set(), date?: string) {
  const usable = invoices.filter((invoice) => invoice.invoiceNumber.trim() && !invoice.unsaved && !released.has(invoice.id));
  const counted = ofFinancialYear(usable, date);
  if (date && !counted.length) {
    const fy = financialYear(date);
    const earlier = usable.filter((invoice) => invoice.invoiceDate < fy.from);
    const previous = latestOfSeries(earlier.length ? earlier : usable);
    return previous ? restartedNumber(previous, Number(fy.from.slice(0, 4))) : '';
  }
  const latest = latestOfSeries(counted);
  const match = latest ? numberParts(latest) : null;
  if (!match) return '';
  const [, prefix, digits, suffix] = match as unknown as [string, string, string, string];
  let max = 0;
  for (const invoice of counted) {
    const other = numberParts(invoice);
    if (other && other[1]!.toLowerCase() === prefix.toLowerCase() && other[3]!.toLowerCase() === suffix.toLowerCase()) max = Math.max(max, Number(other[2]));
  }
  return `${prefix}${String(max + 1).padStart(digits.length, '0')}${suffix}`;
}

/** Invoice belongs to this GSTIN (case-insensitive); invoices without a seller GSTIN count for every registration, as in the invoice list. */
function sameSeller(invoice: Invoice, gstin: string) {
  return !invoice.sellerGstin.trim() || !gstin.trim() || invoice.sellerGstin.trim().toUpperCase() === gstin.trim().toUpperCase();
}

/** Number for the next invoice of one GSTIN and document type, continuing that series. */
export function nextNumberForSeller(invoices: Invoice[], gstin: string, ewbs: EwbRecord[] = [], documentType = 'Tax invoice', date = today()) {
  const sellerInvoices = invoices.filter((invoice) => !isPurchase(invoice) && sameDocumentType(invoice, documentType) && sameSeller(invoice, gstin));
  return nextInvoiceNumber(sellerInvoices, releasedInvoiceIds(sellerInvoices, ewbs), date);
}

/** Return period for GST: `YYYY-MM`. Returns are filed for the previous month. */
/** Indian financial year (1 April – 31 March) containing `date` (YYYY-MM-DD, IST). */
export function financialYear(date = today()) {
  const year = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? year : year - 1;
  return { label: `FY ${start}-${String(start + 1).slice(2)}`, from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

/** IST calendar date (YYYY-MM-DD) of an ISO timestamp. */
export function istDate(iso: string) {
  return new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

export function previousPeriod(offset = 1, from = new Date()) {
  const date = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - offset, 1));
  return date.toISOString().slice(0, 7);
}

export function periodLabel(period: string) {
  const [year, month] = period.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export const GST_STATUS_META: Record<GstSnapshot['providerStatus'], { label: string; tone: 'green' | 'amber' | 'red' | 'neutral' }> = {
  filed: { label: 'Filed', tone: 'green' },
  in_progress: { label: 'In progress', tone: 'amber' },
  not_filed: { label: 'Not filed', tone: 'red' },
  not_available: { label: 'Not available', tone: 'neutral' },
};

/** New draft prefilled with seller details for the selected GST registration. */
export function draftForBusiness(business: Business, activeGstin: string, invoices: Invoice[], templateId?: string, ewbs: EwbRecord[] = [], invoiceDate = today()): Invoice {
  const template = layoutOf(templates.some((item) => item.id === templateId) ? templateId : business.defaultTemplateId).id;
  const gstin = activeGstin || business.gstin;
  // The selected GSTIN's own firm is the seller (another GSTIN can be another firm).
  const firm = firmFor(business, gstin);
  return {
    ...newInvoice(template),
    ...(businessAccent(business) ? { accentColor: businessAccent(business) } : {}),
    // A past financial year open in the app: the invoice is dated in it and numbered in its series.
    invoiceDate,
    invoiceNumber: nextNumberForSeller(invoices, gstin, ewbs, 'Tax invoice', invoiceDate),
    sellerName: firm.name,
    sellerGstin: gstin,
    sellerAddress: firm.address,
    sellerState: firm.state,
    sellerPincode: firm.pincode,
    bank: defaultBank(business) ? invoiceBank(defaultBank(business)!) : null,
    unsaved: true,
  };
}

/** New purchase entry: the party is the seller (filled in by the user), you are the buyer. */
export function purchaseDraft(business: Business, activeGstin: string, invoiceDate = today()): Invoice {
  const gstin = activeGstin || business.gstin;
  // You buy as the firm of the selected GSTIN.
  const firm = firmFor(business, gstin);
  const state = firm.state;
  return {
    ...newInvoice('classic'),
    invoiceDate,
    kind: 'purchase',
    buyerName: firm.name,
    buyerGstin: gstin,
    buyerAddress: firm.address,
    buyerState: state,
    buyerPincode: firm.pincode,
    placeOfSupply: state,
    bank: null,
    ewbRequired: false,
    unsaved: true,
  };
}
