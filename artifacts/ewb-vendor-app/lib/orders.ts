import {
  draftForBusiness,
  expectedSupplyType,
  formatQuantity,
  lineTaxable,
  nextNumberForSeller,
  rateWithoutTax,
  roundPaise,
  sameDocumentType,
  stateForGstin,
  uid,
  type Business,
  type EwbRecord,
  type Invoice,
  type InvoiceLine,
  type Product,
  type ProductDiscount,
} from './domain';

/**
 * Orders customers send from the catalogue link (Catalogue → Share link). The server writes each one
 * into the account's synced "orders" collection (api-server routes/catalogue.ts); the app shows them in
 * Customer orders and turns one into a proforma invoice, tax invoice, bill of supply or delivery challan.
 */

/** One line as ordered: the product as it was then, and how many (in a pack, or loose in its unit). */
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
  /** The count the customer ordered, kept once the line is changed in the app. */
  ordered?: number;
};

export type OrderStatus = 'new' | 'seen' | 'done' | 'rejected';

export type CatalogueOrder = {
  id: string;
  number: number;
  createdAt: string;
  updatedAt: string;
  status: OrderStatus;
  /** The seller's GSTIN the catalogue was shared from, and whether the customer saw rates. */
  firmGstin: string;
  rates: boolean;
  customer: { name: string; mobile: string; gstin?: string; firmName?: string; address?: string; state?: string; pincode?: string };
  note?: string;
  lines: OrderLine[];
  /** The saved party it came from: matched by its mobile or GSTIN ("party"), or through its own link ("personal"). */
  partyId?: string;
  /** 'link': not a saved party, through a link that takes orders from anyone. */
  via?: 'party' | 'personal' | 'link';
  /** When the items were last changed in the app (a quantity changed or an item removed). */
  editedAt?: string;
  /** The document made from it (Convert), and what it was. */
  invoiceId?: string;
  documentType?: string;
  convertedAt?: string;
};

/** What an order can become, in the order offered. */
export const ORDER_DOCUMENTS = ['Proforma invoice', 'Tax invoice', 'Bill of supply', 'Delivery challan'] as const;

/**
 * Where an order stands: rejected; converted (made into a document that is saved); done (marked by hand);
 * new (not opened yet); or open. A document started from it but left without saving does not count.
 */
export type OrderState = 'new' | 'open' | 'converted' | 'done' | 'rejected';
export function orderState(order: CatalogueOrder, invoices: Pick<Invoice, 'id' | 'unsaved'>[]): OrderState {
  if (order.status === 'rejected') return 'rejected';
  if (order.invoiceId && invoices.some((invoice) => invoice.id === order.invoiceId && !invoice.unsaved)) return 'converted';
  if (order.status === 'done') return 'done';
  return order.status === 'new' ? 'new' : 'open';
}

export const orderBuyer = (order: CatalogueOrder) => order.customer.firmName?.trim() || order.customer.name;

/** "+91 98765 43210". */
export const orderMobile = (order: CatalogueOrder) => `+91 ${order.customer.mobile.slice(0, 5)} ${order.customer.mobile.slice(5)}`;

/** "2 Box Pack (1000 NOS)" or "30 NOS". */
export function orderLineText(line: OrderLine) {
  return line.pack ? `${formatQuantity(line.count)} ${line.pack} (${formatQuantity(line.quantity)} ${line.unit})` : `${formatQuantity(line.quantity)} ${line.unit}`;
}

/** Units in each pack of a line (none ordered loose: 1). */
export const perPackOf = (line: OrderLine) => (line.pack ? line.perPack ?? (line.count ? line.quantity / line.count : 1) : 1);

/** The line with a new count (packs, or units when loose), remembering what the customer ordered. */
export function withCount(line: OrderLine, count: number): OrderLine {
  return { ...line, ordered: line.ordered ?? line.count, count, quantity: Math.round(count * perPackOf(line) * 1000) / 1000 };
}

/** "1024 NOS" or "1000 NOS + 20 KGS": units ordered, by unit. */
export function orderUnitsText(order: CatalogueOrder) {
  const units = new Map<string, number>();
  for (const line of order.lines) units.set(line.unit, (units.get(line.unit) ?? 0) + line.quantity);
  return [...units.entries()].map(([unit, quantity]) => `${formatQuantity(quantity)} ${unit}`).join(' + ');
}

/** Amount, GST and total at the rates of the order (an estimate: the invoice is worked out again). */
export function orderTotals(order: CatalogueOrder) {
  let taxable = 0;
  let tax = 0;
  for (const line of order.lines) {
    const gross = roundPaise(line.quantity * line.ratePaise);
    const value = line.rateIncludesTax ? Math.round((gross * 100) / (100 + line.taxRate)) : gross;
    taxable += value;
    tax += line.rateIncludesTax ? gross - value : Math.round((value * line.taxRate) / 100);
  }
  return { taxable, tax, total: taxable + tax };
}

/**
 * A product (or one of its variants) as an invoice line for `quantity` units, worked out as Add product
 * on the invoice does: its rate with or without GST, less its usual discount.
 */
export function invoiceLineFor(
  product: { name: string; hsn: string; unit: string; taxRate: number; unitPricePaise: number; rateIncludesTax?: boolean; discount?: ProductDiscount },
  variant: { name: string; unitPricePaise?: number } | undefined,
  quantity: number,
  taxRate = product.taxRate,
): InvoiceLine {
  const rate = variant?.unitPricePaise ?? product.unitPricePaise;
  const text = formatQuantity(quantity);
  const gross = roundPaise(quantity * rate);
  const usual = product.discount;
  const discount = Math.min(gross, usual?.mode === 'percent' ? roundPaise((gross * usual.value) / 100) : usual?.mode === 'unit' ? roundPaise(quantity * usual.value) : 0);
  const inclusive = Boolean(product.rateIncludesTax) && rate > 0;
  let taxable: number;
  let plainRate = rate;
  let plainDiscount = discount;
  if (inclusive) {
    // GST is inside the rate: the line keeps the rate without GST, and quantity × rate less the discount stays what the buyer pays.
    taxable = Math.round(((gross - discount) * 100) / (100 + taxRate));
    plainRate = rateWithoutTax(rate, taxRate, true);
    plainDiscount = discount ? Math.max(0, roundPaise(quantity * plainRate) - taxable) : 0;
  } else {
    taxable = lineTaxable(text, rate, discount);
  }
  return {
    id: uid('l'),
    description: variant ? `${product.name} - ${variant.name}` : product.name,
    hsn: product.hsn,
    quantity: text,
    unit: product.unit,
    unitPricePaise: plainRate || undefined,
    discountPaise: plainDiscount || undefined,
    taxablePaise: taxable,
    ...(inclusive ? { rateWithTaxPaise: rate } : {}),
    taxRate,
  };
}

/**
 * The order as a new (unsaved) document of `documentType`, numbered in that series: the customer as the
 * buyer, and each line at the product's rate today (the product as ordered when it is no longer saved).
 * A bill of supply carries no GST.
 */
/** `sellerGstin`: the firm the user chose to bill from; without it, the firm the order came to. */
export function invoiceFromOrder(order: CatalogueOrder, context: { business: Business; activeGstin: string; invoices: Invoice[]; ewbs: EwbRecord[]; products: Product[]; documentType: string; invoiceDate: string; sellerGstin?: string }): Invoice {
  const { business, invoices, ewbs, products, documentType, invoiceDate } = context;
  const own = [business.gstin, ...(business.gstRegistrations ?? []).map((item) => item.gstin)].map((gstin) => gstin.toUpperCase());
  const chosen = context.sellerGstin && own.includes(context.sellerGstin.toUpperCase()) ? context.sellerGstin : '';
  const sellerGstin = chosen || (order.firmGstin && own.includes(order.firmGstin.toUpperCase()) ? order.firmGstin : context.activeGstin);
  const draft = draftForBusiness(business, sellerGstin, invoices, undefined, ewbs, invoiceDate);
  const noTax = sameDocumentType({ documentType }, 'Bill of supply');
  const lines = order.lines.map((line) => {
    const product = products.find((item) => item.id === line.productId);
    const variant = line.variantId ? product?.variants?.find((item) => item.id === line.variantId) : undefined;
    // Linked to the product: the saved document moves its stock.
    if (product && (!line.variantId || variant)) return { ...invoiceLineFor(product, variant, line.quantity, noTax ? 0 : product.taxRate), productId: product.id, ...(variant ? { variantId: variant.id } : {}) };
    const asOrdered = { name: line.name, hsn: line.hsn, unit: line.unit, taxRate: line.taxRate, unitPricePaise: line.ratePaise, rateIncludesTax: line.rateIncludesTax };
    return invoiceLineFor(asOrdered, line.variant ? { name: line.variant } : undefined, line.quantity, noTax ? 0 : line.taxRate);
  });
  const gstin = order.customer.gstin?.toUpperCase() ?? '';
  const buyerState = order.customer.state || (gstin ? stateForGstin(gstin)?.name ?? '' : '');
  const invoice: Invoice = {
    ...draft,
    documentType,
    invoiceNumber: nextNumberForSeller(invoices, draft.sellerGstin, ewbs, documentType, invoiceDate),
    buyerName: orderBuyer(order),
    buyerGstin: gstin,
    buyerAddress: order.customer.address ?? '',
    buyerState,
    buyerPincode: order.customer.pincode ?? '',
    placeOfSupply: buyerState,
    lines,
  };
  const supplyType = expectedSupplyType(invoice);
  return supplyType ? { ...invoice, supplyType } : invoice;
}
