import { PixelRatio, Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as LegacyFS from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { formatInr, isPurchase, logoFor, type Business, type EwbRecord, type Invoice, type Product } from '@/lib/domain';
import { renderCatalogue, type CatalogueOptions } from '@/lib/catalogue-pdf';
import type { InvoiceBrand } from '@/lib/invoice-pdf/kit';
import { LANDSCAPE_MARK, renderInvoice } from '@/lib/invoice-pdf/layouts';
import { code128Svg } from '@/lib/code128';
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
  <div class="note">Note*: If any discrepancy in information please try after sometimes. Printed from E-Way Easy; the e-way bill portal (ewaybillgst.gov.in) is the authoritative record.</div>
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
  <div class="note">Note*: Carry this consolidated e-way bill with the vehicle. Printed from E-Way Easy; the e-way bill portal (ewaybillgst.gov.in) is the authoritative record.</div>
  </body></html>`;
}

export async function printHtml(html: string) {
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

/** Renders a PDF and opens the OS share sheet (web falls back to the print dialog). */
export async function shareHtmlAsPdf(html: string, fileLabel: string) {
  if (Platform.OS === 'web') {
    await printHtml(html);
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
