import { isPurchase, taxedItems, toEwbInput, type Business, type Invoice, type InvoiceEinvoice } from '@/lib/domain';

/**
 * E-invoices (IRN) for the GSTINs that need them: tax invoices and their credit and debit notes to
 * registered buyers (B2B). A GSTIN turns it on in the E-invoice tab; for the others nothing changes.
 */
export const EINVOICE_DOC_TYPES = ['tax invoice', 'credit note', 'debit note'];
export const EINVOICE_PORTAL_URL = 'https://einvoice1.gst.gov.in';
/** Up to 16 letters, digits, / and -, not starting with 0, / or - (the portal's rule for document numbers). */
export const EINVOICE_DOC_NO = /^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/;

const docType = (invoice: Pick<Invoice, 'documentType'>) => (invoice.documentType || 'Tax invoice').trim().toLowerCase();

/** E-invoice is on for this GSTIN. */
export function einvoiceOn(business: Business | null | undefined, gstin: string) {
  const key = gstin.trim().toUpperCase();
  return Boolean(key) && (business?.einvoiceGstins ?? []).includes(key);
}

/** The invoice can have an e-invoice: a sale document of a GSTIN with e-invoice on, to a buyer with a GSTIN. */
export function einvoiceApplies(invoice: Invoice, business: Business | null | undefined) {
  return !isPurchase(invoice) && EINVOICE_DOC_TYPES.includes(docType(invoice)) && invoice.buyerGstin.trim().length === 15 && einvoiceOn(business, invoice.sellerGstin);
}

type WithEinvoice = Pick<Invoice, 'einvoice' | 'invoiceNumber'>;
const sameNumber = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * The invoice's e-invoice, if it still counts: a cancelled or test IRN stays with the number it was made
 * for, so once the invoice has a new number it can get its own e-invoice. `live`: the server files real
 * e-invoices now, so a test IRN no longer counts at all.
 */
export function currentEinvoice(invoice: WithEinvoice, live = false) {
  const einvoice = invoice.einvoice;
  if (!einvoice?.irn) return undefined;
  if (einvoice.testMode && live) return undefined;
  const renumbered = Boolean(einvoice.invoiceNumber) && !sameNumber(einvoice.invoiceNumber!, invoice.invoiceNumber);
  return renumbered && (einvoice.cancelledAt || einvoice.testMode) ? undefined : einvoice;
}
/** The invoice has its e-invoice (live, test or cancelled): it no longer waits for one. */
export const hasEinvoice = (invoice: WithEinvoice, live = false) => Boolean(currentEinvoice(invoice, live));
/** A filed, live IRN: the invoice stays as filed (no edits, no delete). A test IRN or a cancelled one does not lock it. */
export const einvoiceLocks = (invoice: WithEinvoice) => {
  const einvoice = currentEinvoice(invoice);
  return Boolean(einvoice && !einvoice.cancelledAt && !einvoice.testMode);
};

/** The portal cancels an IRN only within 24 hours of it. */
export const EINVOICE_CANCEL_HOURS = 24;
/** Until when the IRN can be cancelled (a test one: any time). */
export const einvoiceCancelUntil = (einvoice: InvoiceEinvoice) => Date.parse(einvoice.generatedAt) + EINVOICE_CANCEL_HOURS * 3_600_000;
/** NIC's reasons for cancelling an IRN. */
export const EINVOICE_CANCEL_REASONS = [
  { value: '1', label: 'Duplicate' },
  { value: '2', label: 'Data entry mistake' },
  { value: '3', label: 'Order cancelled' },
  { value: '4', label: 'Other' },
] as const;


/** The e-way bill can be made with the IRN: a tax invoice with a vehicle number or transporter ID, and no e-way bill yet. */
export function ewbWithEinvoicePossible(invoice: Invoice) {
  const partB = invoice.transportMode === 'Road' || !invoice.transportMode ? invoice.vehicleNumber.trim() : invoice.transportDocNo.trim();
  return docType(invoice) === 'tax invoice' && invoice.status !== 'ewb_generated' && Boolean(partB || invoice.transporterId.trim());
}

/** Additional charges with a value but no SAC code: the e-invoice needs one for each. */
export const chargesWithoutSac = (invoice: Invoice) => (invoice.charges ?? []).filter((charge) => charge.amountPaise > 0 && !/^99\d{2,6}$/.test((charge.sac ?? '').trim()));

/** What the server needs to make the e-invoice: the e-way bill input plus each item's amount before discounts, and the charges as items. */
export function toEinvoiceInput(invoice: Invoice) {
  const base = toEwbInput(invoice);
  const { items } = taxedItems(invoice);
  const lines = items.flatMap((item) => {
    if (item.kind !== 'line' || !item.line.description.trim() || item.line.taxablePaise <= 0) return [];
    const line = item.line;
    return [{
      description: line.description.trim(),
      hsn: line.hsn.trim(),
      quantity: line.quantity,
      unit: line.unit,
      taxablePaise: item.taxable,
      taxRate: line.taxRate,
      // The amount before the line's own discount and its share of the cash discount.
      grossPaise: line.taxablePaise + (line.discountPaise ?? 0),
      ...(line.unitPricePaise !== undefined ? { unitPricePaise: line.unitPricePaise } : {}),
      service: line.hsn.trim().startsWith('99'),
    }];
  });
  const charges = items.flatMap((item) => (item.kind === 'charge' && item.taxable > 0
    ? [{ name: item.charge.name.trim().slice(0, 60) || 'Other charges', sac: (item.charge.sac ?? '').trim(), grossPaise: item.charge.amountPaise, taxablePaise: item.taxable, taxRate: item.charge.taxRate }]
    : []));
  return {
    ...base,
    lines,
    ...(charges.length ? { charges } : {}),
    ...(invoice.refInvoiceNumber?.trim() ? { refInvoiceNumber: invoice.refInvoiceNumber.trim(), ...(invoice.refInvoiceDate ? { refInvoiceDate: invoice.refInvoiceDate } : {}) } : {}),
    ...(invoice.shipToName?.trim() ? { shipToName: invoice.shipToName.trim() } : {}),
    ...(invoice.shipToGstin?.trim() ? { shipToGstin: invoice.shipToGstin.trim().toUpperCase() } : {}),
  };
}

/** "2026-12-18 10:30:00" (IST) → "18 Dec 2026, 10:30 am"; anything else as it is. */
export function formatAckDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return value;
  const [, yyyy, mm, dd, hh, min] = match;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hour = Number(hh);
  return `${Number(dd)} ${months[Number(mm) - 1]} ${yyyy}, ${hour % 12 || 12}:${min} ${hour < 12 ? 'am' : 'pm'}`;
}

/** The QR picture as an image source: the provider's PNG (base64 or a data URL), when it sent one. Text is drawn instead. */
export function einvoiceQrUri(qrImage?: string) {
  const value = (qrImage ?? '').trim();
  if (value.startsWith('data:image/')) return value;
  return value.startsWith('iVBOR') ? `data:image/png;base64,${value}` : null;
}
