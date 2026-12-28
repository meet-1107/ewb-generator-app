import { PixelRatio, Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as LegacyFS from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EMBEDDED } from '@/lib/embed';
import { formatDate, formatInr, formatQuantity, isPurchase, logoFor, roundPaise, stateForGstin, type Business, type EwbRecord, type Invoice, type Product } from '@/lib/domain';
import { renderCatalogue, type CatalogueOptions } from '@/lib/catalogue-pdf';
import type { InvoiceBrand } from '@/lib/invoice-pdf/kit';
import { LANDSCAPE_MARK, renderInvoice } from '@/lib/invoice-pdf/layouts';
import { code128Svg } from '@/lib/code128';
import { orderBuyer, orderMobile, orderTotals, orderUnitsText, type CatalogueOrder } from '@/lib/orders';
import { ewbSheet, nicDate, nicDateTime, qrPath } from '@/lib/ewb-sheet';
import type { CewbRecord } from '@/lib/api';

const esc = (value: string | number | undefined) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/**
 * Android's WebView enlarges text by the phone's font size setting (Settings → Display → Font size), the
 * printed PDF included. The page is set not to (text-size-adjust), and the page split still counts with the
 * larger text, so a phone set to large text never pushes a page onto two sheets.
 */
const textScale = () => Math.min(2, Math.max(1, PixelRatio.getFontScale?.() ?? 1));

/** What a business adds to its own sales invoices: its saved signature, and the logo of the firm selling (`gstin`). */
export function invoiceBrand(business: Pick<Business, 'signature' | 'logo' | 'gstRegistrations'> | null | undefined, gstin: string): InvoiceBrand {
  return { signature: business?.signature, logo: logoFor(business, gstin)?.dataUri };
}

/** The invoice in its layout (lib/invoice-pdf/layouts.ts), split into pages. `brand`: see invoiceBrand. */
export function invoiceHtml(invoice: Invoice, brand: InvoiceBrand = {}) {
  return renderInvoice(invoice, brand, textScale());
}

/** The product catalogue (lib/catalogue-pdf.ts), split into pages at the phone's text size. */
export function catalogueHtml(products: Product[], options: Omit<CatalogueOptions, 'scale'>) {
  return renderCatalogue(products, { ...options, scale: textScale() });
}

/** Landscape layouts print on a turned sheet. */
const landscape = (html: string) => html.includes(LANDSCAPE_MARK);
const fileOptions = (html: string) => (landscape(html) ? { html, width: 792, height: 612 } : { html });

/**
 * Invoice HTML for an on-screen preview (components/HtmlPreview): each sheet a white page on grey, and the
 * sheet's width (plus a margin) as the viewport, so a whole page fits the screen's width.
 */
export function previewHtml(html: string) {
  const sheet = landscape(html) ? 1056 : 816;
  return html
    .replace('<meta charset="utf-8">', `<meta charset="utf-8"><meta name="viewport" content="width=${sheet + 24}">`)
    .replace('</style>', `  body { background: #dfe3dc; padding: 12px 0; } .page { width: ${sheet}px; margin: 0 auto 12px; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, .18); }\n  </style>`);
}

/** The e-way bill in the NIC portal's print layout (EWB-01), from the same model as the in-app preview. */
export function ewbHtml(ewb: EwbRecord, sandbox: boolean, invoice?: Invoice | null) {
  const sheet = ewbSheet(ewb, invoice);
  const qr = qrPath(sheet.qrText);
  const rows = (items: [string, string][]) => items.map(([label, value]) => `<tr><td class="l">${esc(label)}</td><td class="v">${esc(value)}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>e-Way Bill ${esc(ewb.ewbNumber)}</title><style>
  * { box-sizing: border-box; }
  @page { margin: 12mm; }
  body { font-family: 'Open Sans', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #000; margin: 0; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; }
  .sheet { border: 1px solid #999; }
  .title { text-align: center; padding: 8px 0 10px; border-bottom: 1px solid #999; }
  .title h1 { font-size: 20px; margin: 0 0 6px; font-weight: 700; }
  .main td { border: 1px solid #999; padding: 9px 6px; vertical-align: middle; }
  .main td.l { width: 37%; }
  .main td.v { font-weight: 700; }
  .main td.big { font-size: 15px; }
  .section td { font-weight: 700; padding: 9px 6px; border: 1px solid #999; }
  .partb { margin: 6px; width: calc(100% - 12px); }
  .partb th, .partb td { border: 1px solid #999; padding: 7px 5px; text-align: left; font-size: 10.5px; }
  .partb th { font-weight: 700; }
  .barcode { text-align: center; padding: 10px 0 6px; border: 1px solid #999; border-top: 0; font-size: 9px; }
  .note { border: 1px solid #999; border-top: 0; padding: 8px 6px; font-size: 9px; }
  .stamp { position: fixed; top: 38%; left: 0; right: 0; text-align: center; font-size: 64px; font-weight: 800; color: rgba(190,30,30,.18); transform: rotate(-24deg); }
  .sandbox { position: fixed; top: 52%; left: 0; right: 0; text-align: center; font-size: 34px; font-weight: 800; color: rgba(190,30,30,.15); transform: rotate(-24deg); }
  </style></head><body>
  ${sheet.stamp ? `<div class="stamp">${sheet.stamp}</div>` : ''}
  ${sandbox ? '<div class="sandbox">TEST BILL — NOT VALID FOR TRANSPORT</div>' : ''}
  <div class="sheet">
    <div class="title"><h1>e-Way Bill</h1>
      <svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="-2 -2 ${qr.size + 4} ${qr.size + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${qr.size + 4}" height="${qr.size + 4}" fill="#fff"/><path d="${qr.d}" fill="#000"/></svg>
    </div>
    <table class="main">
      ${sheet.header.map(([label, value], index) => `<tr><td class="l">${esc(label)}</td><td class="v${index === 0 ? ' big' : ''}">${esc(value)}</td></tr>`).join('')}
      <tr class="section"><td colspan="2">Part - A</td></tr>
      ${rows(sheet.partA)}
      <tr class="section"><td colspan="2">Part - B</td></tr>
      <tr><td colspan="2" style="padding:0;border:1px solid #999">
        <table class="partb"><tr><th>Mode</th><th>Vehicle / Trans<br/>Doc No &amp; Dt.</th><th>From</th><th>Entered Date</th><th>Entered By</th><th>CEWB No.<br/>(If any)</th><th>Multi Veh.Info<br/>(If any)</th></tr>
        ${sheet.partB.length ? sheet.partB.map((row) => `<tr><td>${esc(row.mode)}</td><td>${esc(row.vehicle)}</td><td>${esc(row.from)}</td><td>${esc(row.enteredDate)}</td><td>${esc(row.enteredBy)}</td><td>${esc(row.cewb)}</td><td>${esc(row.multiVehicle)}</td></tr>`).join('') : '<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>'}
        </table></td></tr>
    </table>
  </div>
  <div class="barcode">${code128Svg(ewb.ewbNumber)}<div>${esc(ewb.ewbNumber)}</div></div>
  <div class="note">Note*: If any discrepancy in information please try after sometimes. Printed from EwayEasy; the e-way bill portal (ewaybillgst.gov.in) is the authoritative record.</div>
  </body></html>`;
}

/**
 * The consolidated e-way bill (EWB-02) as the portal prints it: the trip (vehicle or
 * transport document, starting point) and every e-way bill it carries. `bills` are the
 * workspace's own records; bills entered by number only show their number.
 */
export function cewbHtml(cewb: CewbRecord, bills: EwbRecord[], sandbox: boolean, generatorName = '') {
  const byNumber = new Map(bills.map((bill) => [bill.ewbNumber, bill]));
  const rows = cewb.ewbNumbers.map((number) => ({ number, bill: byNumber.get(number) }));
  const known = rows.filter((row) => row.bill);
  const totalValue = known.reduce((sum, row) => sum + row.bill!.totals.total, 0);
  const road = (cewb.transMode || 'Road') === 'Road';
  const generator = [cewb.gstin ?? known[0]?.bill?.sellerGstin ?? '', generatorName || known[0]?.bill?.sellerName || ''].filter(Boolean).join(' - ');
  const qr = qrPath(`${cewb.cewbNumber}/${cewb.gstin ?? ''}/${nicDateTime(cewb.generatedAt, true)}`);
  const header: [string, string][] = [
    ['Consolidated E-Way Bill No:', cewb.cewbNumber.replace(/(\d{4})(?=\d)/g, '$1 ')],
    ['Consolidated E-Way Bill Date:', nicDateTime(cewb.generatedAt)],
    ['Generated By:', generator],
    ['Mode:', cewb.transMode || 'Road'],
    road ? ['Vehicle No.:', cewb.vehicleNumber] : ['Trans Doc No. & Date:', [cewb.transDocNo, cewb.transDocDate ? nicDate(cewb.transDocDate) : ''].filter(Boolean).join(' & ')],
    ['From:', `${cewb.fromPlace}, ${cewb.fromState.toUpperCase()}`],
    ['No. of E-Way Bills:', String(rows.length)],
    ...(known.length ? [['Value of Goods (known bills):', formatInr(totalValue)] as [string, string]] : []),
  ];
  const place = (bill: EwbRecord) => (bill.delivery ? `${bill.delivery.place}, ${bill.delivery.state.toUpperCase()}-${bill.delivery.pincode}` : bill.toState.toUpperCase());
  return `<!doctype html><html><head><meta charset="utf-8"><title>Consolidated e-Way Bill ${esc(cewb.cewbNumber)}</title><style>
  * { box-sizing: border-box; }
  @page { margin: 12mm; }
  body { font-family: 'Open Sans', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #000; margin: 0; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; }
  .sheet { border: 1px solid #999; }
  .title { text-align: center; padding: 8px 0 10px; border-bottom: 1px solid #999; }
  .title h1 { font-size: 20px; margin: 0 0 6px; font-weight: 700; }
  .main td { border: 1px solid #999; padding: 9px 6px; vertical-align: middle; }
  .main td.l { width: 37%; }
  .main td.v { font-weight: 700; }
  .main td.big { font-size: 15px; }
  .section td { font-weight: 700; padding: 9px 6px; border: 1px solid #999; }
  .bills { margin: 6px; width: calc(100% - 12px); }
  .bills th, .bills td { border: 1px solid #999; padding: 6px 4px; text-align: left; font-size: 9.5px; vertical-align: top; }
  .bills th { font-weight: 700; }
  .bills td.num { text-align: right; white-space: nowrap; }
  .barcode { text-align: center; padding: 10px 0 6px; border: 1px solid #999; border-top: 0; font-size: 9px; }
  .note { border: 1px solid #999; border-top: 0; padding: 8px 6px; font-size: 9px; }
  .sandbox { position: fixed; top: 45%; left: 0; right: 0; text-align: center; font-size: 34px; font-weight: 800; color: rgba(190,30,30,.15); transform: rotate(-24deg); }
  </style></head><body>
  ${sandbox ? '<div class="sandbox">TEST BILL — NOT VALID FOR TRANSPORT</div>' : ''}
  <div class="sheet">
    <div class="title"><h1>Consolidated e-Way Bill</h1>
      <svg xmlns="http://www.w3.org/2000/svg" width="110" height="110" viewBox="-2 -2 ${qr.size + 4} ${qr.size + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${qr.size + 4}" height="${qr.size + 4}" fill="#fff"/><path d="${qr.d}" fill="#000"/></svg>
    </div>
    <table class="main">
      ${header.map(([label, value], index) => `<tr><td class="l">${esc(label)}</td><td class="v${index === 0 ? ' big' : ''}">${esc(value)}</td></tr>`).join('')}
      <tr class="section"><td colspan="2">E-Way Bill Details</td></tr>
      <tr><td colspan="2" style="padding:0;border:1px solid #999">
        <table class="bills"><tr><th>#</th><th>EWB No.</th><th>EWB Date</th><th>Valid Until</th><th>Doc No. &amp; Date</th><th>From (Supplier)</th><th>To (Recipient)</th><th>Place of Delivery</th><th class="num">Value</th></tr>
        ${rows.map(({ number, bill }, index) => bill
          ? `<tr><td>${index + 1}</td><td><strong>${esc(number)}</strong></td><td>${esc(nicDate(bill.generatedAt))}</td><td>${esc(nicDate(bill.validUntil))}</td><td>${esc(bill.invoiceNumber)}<br/>${esc(nicDate(bill.invoiceDate))}</td><td>${esc(bill.sellerGstin)}<br/>${esc(bill.sellerName)}</td><td>${esc(bill.buyerGstin || 'URP')}<br/>${esc(bill.buyerName)}</td><td>${esc(place(bill))}</td><td class="num">${esc(formatInr(bill.totals.total))}</td></tr>`
          : `<tr><td>${index + 1}</td><td><strong>${esc(number)}</strong></td><td colspan="7" style="color:#555">Details as on the e-way bill portal</td></tr>`).join('')}
        </table></td></tr>
    </table>
  </div>
  <div class="barcode">${code128Svg(cewb.cewbNumber)}<div>${esc(cewb.cewbNumber)}</div></div>
  <div class="note">Note*: Carry this consolidated e-way bill with the vehicle. Printed from EwayEasy; the e-way bill portal (ewaybillgst.gov.in) is the authoritative record.</div>
  </body></html>`;
}

/** The firm an order came to, as its PDF heads it (no phone or email). */
export type OrderFirm = { name: string; gstin: string; address: string; state: string; pincode: string; logo?: string };

/**
 * A customer order (Customer orders) as a document to keep or send: the firm it came to, the customer, each
 * item and how many, the customer's note, and, when the customer saw rates, the amounts at those rates.
 */
export function orderHtml(order: CatalogueOrder, firm: OrderFirm) {
  const customer = order.customer;
  const totals = order.rates ? orderTotals(order) : null;
  const rates = Boolean(totals?.total);
  const place = (state: string, pincode: string) => [state, pincode].filter(Boolean).join(' - ');
  const customerState = customer.state || (customer.gstin ? stateForGstin(customer.gstin)?.name ?? '' : '');
  const lines = order.lines.map((line, index) => {
    const detail = [line.variant, line.itemCode].filter(Boolean).join(' · ');
    const changed = line.ordered !== undefined && line.ordered !== line.count ? `Customer ordered ${formatQuantity(line.ordered)} ${line.pack ?? line.unit}` : '';
    const rate = line.ratePaise ? `${esc(formatInr(line.ratePaise))}/${esc(line.unit)}${line.rateIncludesTax ? '<div class="m">incl. GST</div>' : ''}` : '—';
    const amount = line.ratePaise ? esc(formatInr(roundPaise(line.quantity * line.ratePaise))) : '—';
    // The quantity in its unit (all of it, "2000 NOS"); ordered in packs, how many packs under it ("4 Box Pack").
    const quantity = `<b>${esc(`${formatQuantity(line.quantity)} ${line.unit}`)}</b>${line.pack ? `<div class="m">${esc(`${formatQuantity(line.count)} ${line.pack}`)}</div>` : ''}`;
    return `<tr><td class="n">${index + 1}</td><td><b>${esc(line.name)}</b>${detail ? `<div class="m">${esc(detail)}</div>` : ''}${changed ? `<div class="m">${esc(changed)}</div>` : ''}</td><td class="r q">${quantity}</td>${rates ? `<td class="r rt">${rate}</td><td class="r am">${amount}</td>` : ''}</tr>`;
  }).join('');
  const block = (label: string, rows: string[]) => `<div class="label">${esc(label)}</div>${rows.filter(Boolean).join('')}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Order #${order.number} - ${esc(orderBuyer(order))}</title><style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #1b1f1d; -webkit-text-size-adjust: none; text-size-adjust: none; }
  table { border-collapse: collapse; width: 100%; }
  .head td { vertical-align: top; }
  .head { border-bottom: 2px solid #1b1f1d; }
  .head .lg { width: 96px; padding: 0 12px 10px 0; }
  .head .lg img { max-width: 90px; max-height: 64px; object-fit: contain; }
  .firm { padding-bottom: 10px; }
  .firm h1 { font-size: 18px; margin: 0 0 3px; }
  .title { text-align: right; padding-bottom: 10px; white-space: nowrap; }
  .title h2 { font-size: 22px; margin: 0 0 2px; letter-spacing: 1px; }
  .m { color: #5b625e; font-size: 11px; margin-top: 2px; }
  .box { margin-top: 12px; border: 1px solid #cfd5d1; border-radius: 6px; padding: 10px 12px; }
  .label { font-size: 10px; font-weight: bold; color: #5b625e; letter-spacing: .6px; margin-bottom: 4px; }
  .buyer { font-size: 15px; font-weight: bold; }
  .items { margin-top: 12px; }
  .items th { background: #eef1ef; text-align: left; font-size: 11px; padding: 7px 6px; border-bottom: 1px solid #b9c1bc; }
  .items td { padding: 7px 6px; border-bottom: 1px solid #e3e7e4; vertical-align: top; }
  .items th.r { text-align: right; }
  .items .n { width: 28px; color: #5b625e; }
  .items .q { width: 120px; white-space: nowrap; }
  .items .rt { width: 105px; white-space: nowrap; }
  .items .am { width: 110px; white-space: nowrap; }
  .r { text-align: right; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  .sum { margin-top: 6px; color: #5b625e; font-size: 11px; }
  .totals { width: 280px; margin: 10px 0 0 auto; }
  .totals td { padding: 3px 6px; }
  .totals .t td { font-weight: bold; font-size: 14px; border-top: 1px solid #1b1f1d; padding-top: 6px; }
  .foot { margin-top: 18px; font-size: 10px; color: #6b736e; }
  </style></head><body>
  <table class="head"><tr>
    ${firm.logo ? `<td class="lg"><img src="${esc(firm.logo)}" alt=""></td>` : ''}
    <td class="firm"><h1>${esc(firm.name)}</h1>${firm.address ? `<div>${esc(firm.address)}</div>` : ''}${place(firm.state, firm.pincode) ? `<div>${esc(place(firm.state, firm.pincode))}</div>` : ''}${firm.gstin ? `<div>GSTIN: ${esc(firm.gstin)}</div>` : ''}</td>
    <td class="title"><h2>ORDER</h2><div><b>#${order.number}</b></div><div class="m">${esc(formatDate(order.createdAt, true))}</div></td>
  </tr></table>
  <div class="box">${block('CUSTOMER', [
    `<div class="buyer">${esc(orderBuyer(order))}</div>`,
    customer.firmName?.trim() ? `<div>${esc(customer.name)}</div>` : '',
    `<div>Mobile: ${esc(orderMobile(order))}</div>`,
    customer.gstin ? `<div>GSTIN: ${esc(customer.gstin)}</div>` : '',
    customer.address ? `<div>${esc(customer.address)}</div>` : '',
    place(customerState, customer.pincode ?? '') ? `<div>${esc(place(customerState, customer.pincode ?? ''))}</div>` : '',
  ])}</div>
  <table class="items"><thead><tr><th class="n">#</th><th>Item</th><th class="r q">Quantity</th>${rates ? '<th class="r rt">Rate</th><th class="r am">Amount</th>' : ''}</tr></thead><tbody>${lines}</tbody></table>
  <div class="sum">${esc(`${order.lines.length} item${order.lines.length === 1 ? '' : 's'} · ${orderUnitsText(order)}`)}</div>
  ${rates && totals ? `<table class="totals">
    <tr><td>Amount</td><td class="r">${esc(formatInr(totals.taxable))}</td></tr>
    <tr><td>GST</td><td class="r">${esc(formatInr(totals.tax))}</td></tr>
    <tr class="t"><td>Total (approx.)</td><td class="r">${esc(formatInr(totals.total))}</td></tr>
  </table><div class="foot r">At the rates shown when the order was placed. The bill may differ.</div>` : ''}
  ${order.note ? `<div class="box">${block('NOTE FROM THE CUSTOMER', [`<div>${esc(order.note)}</div>`])}</div>` : ''}
  <div class="foot">Order #${order.number}, placed from the catalogue link on ${esc(formatDate(order.createdAt, true))}.${order.editedAt ? ' Quantities were changed after it was placed.' : ''}</div>
  </body></html>`;
}

/** Web: prints the document alone, from a hidden frame (the browser's own print would print the app's page). `fileLabel` names the PDF. */
function printInFrame(html: string, fileLabel: string) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const page = frame.contentWindow!;
  page.document.open();
  page.document.write(html);
  page.document.close();
  // Browsers name the PDF after the top page.
  const top = EMBEDDED ? window.parent.document : document;
  const title = top.title;
  if (fileLabel) top.title = page.document.title = fileLabel;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    top.title = title;
    setTimeout(() => frame.remove(), 1000);
  };
  page.addEventListener('afterprint', finish, { once: true });
  setTimeout(() => {
    page.focus();
    page.print();
    setTimeout(finish, 60_000);
  }, 300);
}

export async function printHtml(html: string, fileLabel = '') {
  if (Platform.OS === 'web') return printInFrame(html, fileLabel);
  await Print.printAsync(landscape(html) ? { html, orientation: Print.Orientation.landscape } : { html });
}

/** Name for an invoice's PDF: its document type and number, e.g. "Tax Invoice-INV-05", "Bill of Supply-12". */
export function invoicePdfLabel(invoice: Invoice) {
  const type = isPurchase(invoice) ? 'Purchase' : invoice.documentType || 'Tax invoice';
  const title = type.replace(/\b\w+/g, (word) => (word.toLowerCase() === 'of' ? 'of' : word[0]!.toUpperCase() + word.slice(1)));
  return `${title}-${invoice.invoiceNumber.trim() || 'Draft'}`;
}

/** File name for a PDF: the label without characters file systems refuse ("/" in "FY26-27/305"). */
function pdfFileName(fileLabel: string) {
  return `${fileLabel.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim() || 'Document'}.pdf`;
}

/** A copy of a rendered PDF named after `fileLabel`, so the apps it is shared to show that name, not a random one. */
async function namedPdf(uri: string, fileLabel: string) {
  const dir = `${LegacyFS.cacheDirectory}shared-pdf/`;
  await LegacyFS.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined);
  const target = `${dir}${encodeURIComponent(pdfFileName(fileLabel))}`;
  await LegacyFS.deleteAsync(target, { idempotent: true });
  await LegacyFS.copyAsync({ from: uri, to: target });
  return target;
}

/** The button for it: a browser saves the PDF instead of sharing it. */
export const PDF_BUTTON = Platform.OS === 'web' ? { title: 'Download PDF', icon: 'download' as const } : { title: 'Share PDF', icon: 'share-2' as const };

/** Renders a PDF and opens the OS share sheet (web falls back to the print dialog). */
export async function shareHtmlAsPdf(html: string, fileLabel: string) {
  if (Platform.OS === 'web') {
    await printHtml(html, fileLabel);
    return 'printed';
  }
  const { uri } = await Print.printToFileAsync(fileOptions(html));
  await sharePdfFile(uri, fileLabel);
  return 'shared';
}

/** Folder the user allowed once (Android); later downloads save there without asking. */
const DOWNLOAD_DIR_KEY = 'ewb-vendor-v1:download-dir';

export type SavedPdf = { status: 'saved'; fileName: string; uri: string } | { status: 'cancelled' | 'printed' | 'shared' };

/**
 * Saves the PDF on the phone. Android: into the folder chosen the first time (the picker
 * opens at Download), remembered after that. iOS has no shared Downloads folder, so the
 * share sheet's "Save to Files" is used; web prints.
 */
export async function downloadHtmlAsPdf(html: string, fileLabel: string): Promise<SavedPdf> {
  if (Platform.OS !== 'android') return { status: await shareHtmlAsPdf(html, fileLabel) as 'printed' | 'shared' };
  const { uri } = await Print.printToFileAsync(fileOptions(html));
  const fileName = pdfFileName(fileLabel);
  const data = await LegacyFS.readAsStringAsync(uri, { encoding: LegacyFS.EncodingType.Base64 });
  const SAF = LegacyFS.StorageAccessFramework;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let dir = await AsyncStorage.getItem(DOWNLOAD_DIR_KEY).catch(() => null);
    if (!dir) {
      const permission = await SAF.requestDirectoryPermissionsAsync(SAF.getUriForDirectoryInRoot('Download'));
      if (!permission.granted) return { status: 'cancelled' };
      dir = permission.directoryUri;
      await AsyncStorage.setItem(DOWNLOAD_DIR_KEY, dir).catch(() => undefined);
    }
    try {
      const target = await SAF.createFileAsync(dir, fileName.replace(/\.pdf$/, ''), 'application/pdf');
      await LegacyFS.writeAsStringAsync(target, data, { encoding: LegacyFS.EncodingType.Base64 });
      return { status: 'saved', fileName, uri };
    } catch (error) {
      // Folder removed or access revoked: ask for a folder again (once).
      await AsyncStorage.removeItem(DOWNLOAD_DIR_KEY).catch(() => undefined);
      if (attempt === 1) throw error;
    }
  }
  return { status: 'cancelled' };
}

/** Opens the share sheet for a PDF already rendered on the phone. */
export async function sharePdfFile(uri: string, fileLabel: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  await Sharing.shareAsync(await namedPdf(uri, fileLabel), { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: fileLabel });
}
