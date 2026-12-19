import { Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as LegacyFS from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  amountInWords,
  formatDate,
  formatInr,
  hasDispatch,
  hasShipTo,
  invoiceAccent,
  invoiceCharges,
  invoiceTotals,
  isPurchase,
  lineTax,
  noteAgainstText,
  signatureHtml,
  type Signature,
  templates,
  taxedItems,
  type EwbRecord,
  type Invoice,
} from '@/lib/domain';
import { code128Svg } from '@/lib/code128';
import { ewbSheet, nicDate, nicDateTime, qrPath } from '@/lib/ewb-sheet';
import { currentEinvoice, einvoiceQrUri, formatAckDate } from '@/lib/einvoice';
import type { CewbRecord } from '@/lib/api';

const esc = (value: string | number | undefined) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const baseCss = (accent: string, compact: boolean) => `
  * { box-sizing: border-box; }
  body { font-family: -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #17231c; margin: 0; padding: 28px; font-size: ${compact ? 10 : 12}px; }
  h1 { font-size: ${compact ? 18 : 22}px; margin: 0; letter-spacing: -0.3px; }
  .muted { color: #5f6a63; }
  .accent { color: ${accent}; }
  .row { display: flex; gap: 16px; }
  .col { flex: 1; }
  .box { border: 1px solid #dfe2d9; border-radius: 10px; padding: 12px; }
  .label { font-size: 9px; letter-spacing: 1px; text-transform: uppercase; color: #5f6a63; margin-bottom: 4px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-top: 14px; }
  th { background: ${accent}; color: #fff; text-align: left; padding: ${compact ? '5px 6px' : '8px'}; font-size: ${compact ? 9 : 10}px; text-transform: uppercase; letter-spacing: .5px; }
  td { padding: ${compact ? '5px 6px' : '8px'}; border-bottom: 1px solid #ecede6; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  .totals td { border: none; padding: 4px 8px; }
  .grand td { font-size: ${compact ? 13 : 15}px; font-weight: 700; border-top: 2px solid ${accent}; padding-top: 8px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 3px solid ${accent}; padding-bottom: 14px; margin-bottom: 16px; }
  .badge { display: inline-block; padding: 3px 8px; border-radius: 99px; background: ${accent}1a; color: ${accent}; font-weight: 700; font-size: 10px; letter-spacing: .6px; }
  .foot { margin-top: 26px; display: flex; justify-content: space-between; align-items: flex-end; }
  .watermark { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font-size: 46px; font-weight: 800; color: rgba(184,63,50,.12); transform: rotate(-24deg); pointer-events: none; }
`;

/** Label printed before the number, so the PDF reads back with its number (and stays clear to people). */
function numberLabel(invoice: Invoice) {
  const type = (invoice.documentType || '').toLowerCase();
  return type.includes('challan') ? 'Challan No.' : type.includes('note') ? 'Note No.' : isPurchase(invoice) ? 'Bill No.' : 'Invoice No.';
}

/** Credit / debit note: the invoice (purchase: the bill) it is issued against, under the note's own number. */
function noteAgainst(invoice: Invoice) {
  const text = noteAgainstText(invoice);
  // Its own line under the header, so a long reference never squeezes the seller's name.
  return text ? `<div style="margin:-6px 0 12px;padding:6px 10px;border-radius:6px;background:#f1f2ec;font-size:11px;font-weight:600">${esc(text)}</div>` : '';
}

/** The e-invoice: IRN, Ack No. and date beside its signed QR code, under the header of every copy. */
function einvoiceBlock(invoice: Invoice) {
  const einvoice = currentEinvoice(invoice);
  // A cancelled IRN is not printed: the invoice no longer stands on it.
  if (!einvoice?.irn || einvoice.cancelledAt) return '';
  const uri = einvoiceQrUri(einvoice.qrImage);
  // About 3 cm: the signed QR holds a long text, so it needs the room to scan from paper.
  let qr = uri ? `<img src="${esc(uri)}" alt="E-invoice QR" style="width:116px;height:116px;display:block" />` : '';
  if (!qr && einvoice.signedQr) {
    try {
      const path = qrPath(einvoice.signedQr, 'L');
      qr = `<svg width="116" height="116" viewBox="-2 -2 ${path.size + 4} ${path.size + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${path.size + 4}" height="${path.size + 4}" fill="#fff"/><path d="${path.d}" fill="#000"/></svg>`;
    } catch {
      qr = '';
    }
  }
  return `<div style="display:flex;gap:12px;align-items:center;margin:-4px 0 12px;padding:8px 10px;border:1px solid #d9ddd5;border-radius:6px;font-size:10px">
    ${qr ? `<div style="flex-shrink:0">${qr}</div>` : ''}
    <div style="flex:1;min-width:0">
      <div style="font-weight:700;font-size:11px;margin-bottom:3px">E-INVOICE${einvoice.testMode ? ' (TEST, NOT FILED)' : ''}</div>
      <div><span class="muted">IRN:</span> <span style="word-break:break-all;font-family:monospace">${esc(einvoice.irn)}</span></div>
      <div><span class="muted">Ack No.:</span> <strong>${esc(einvoice.ackNo)}</strong> · <span class="muted">Ack date:</span> ${esc(formatAckDate(einvoice.ackDate))}</div>
      ${einvoice.ewbNumber ? `<div><span class="muted">E-way bill:</span> <strong>${esc(einvoice.ewbNumber)}</strong></div>` : ''}
    </div></div>`;
}

/** `signature`: the business's saved signature, printed above "Authorised signatory". */
export function invoiceHtml(invoice: Invoice, signature?: Signature) {
  const template = templates.find((item) => item.id === invoice.templateId) ?? templates[0];
  const minimal = template.id === 'minimal';
  const compact = template.id === 'compact';
  const service = template.id === 'service';
  const accent = invoiceAccent(invoice);
  const totals = invoiceTotals(invoice);
  const billPaise = totals.total;
  const roundOff = totals.roundOff;
  const lines = invoice.lines.filter((line) => line.description.trim() || line.taxablePaise);
  const discounted = lines.some((line) => line.discountPaise);
  const charges = invoiceCharges(invoice);
  const party = (title: string, name: string, gstin: string, address: string, state: string, pin: string) => `
    <div class="col box"><div class="label">${title}</div><strong>${esc(name) || '—'}</strong>
    <div class="muted">${esc(address)}</div><div class="muted">${esc(state)} ${esc(pin)}</div>
    <div style="margin-top:4px">GSTIN: <strong>${esc(gstin || 'Unregistered')}</strong></div></div>`;
  const transport = `
    <div class="box" style="margin-top:12px"><div class="label">Transport</div>
    <div class="row"><div class="col">Mode: <strong>${esc(invoice.transportMode)}</strong></div>
    <div class="col">Vehicle: <strong>${esc(invoice.vehicleNumber || '—')}</strong></div>
    <div class="col">Distance: <strong>${esc(invoice.distanceKm || '—')} km</strong></div>
    <div class="col">Transporter: <strong>${esc(invoice.transporterName || '—')}</strong></div></div>
    ${invoice.ewbNumber ? `<div style="margin-top:6px">E-way bill: <strong>${esc(invoice.ewbNumber)}</strong></div>` : ''}</div>`;
  const hsnSummary = (() => {
    const groups = new Map<string, { label: string; taxable: number; tax: number; rate: number }>();
    // Values after the cash discount, so the columns add up to the totals. Additional charges have no HSN:
    // each shows under its own name.
    for (const item of taxedItems(invoice).items) {
      if (item.kind === 'line' && !lines.includes(item.line)) continue;
      const label = item.kind === 'line' ? item.line.hsn || '—' : item.charge.name || 'Charges';
      const key = `${item.kind}:${label}@${item.rate}`;
      const group = groups.get(key) ?? { label, taxable: 0, tax: 0, rate: item.rate };
      group.taxable += item.taxable;
      group.tax += item.tax;
      groups.set(key, group);
    }
    // The totals box halves the whole tax once; halving each group would drift by a paisa.
    // The last group takes the rounding remainder so the CGST column adds up to totals.cgst.
    const entries = [...groups.entries()];
    let cgstSoFar = 0;
    const cgstOf = entries.map(([, group], index) => {
      const cgst = index === entries.length - 1 ? totals.cgst - cgstSoFar : Math.round(group.tax / 2);
      cgstSoFar += cgst;
      return cgst;
    });
    return `<table><tr><th>HSN/SAC</th><th class="num">Taxable</th><th class="num">Rate</th>${invoice.supplyType === 'intra' ? '<th class="num">CGST</th><th class="num">SGST</th>' : '<th class="num">IGST</th>'}<th class="num">Total tax</th></tr>
      ${entries.map(([, group], index) => `<tr><td>${esc(group.label)}</td><td class="num">${formatInr(group.taxable)}</td><td class="num">${group.rate}%</td>${invoice.supplyType === 'intra' ? `<td class="num">${formatInr(cgstOf[index]!)}</td><td class="num">${formatInr(group.tax - cgstOf[index]!)}</td>` : `<td class="num">${formatInr(group.tax)}</td>`}<td class="num">${formatInr(group.tax)}</td></tr>`).join('')}</table>`;
  })();

  const bank = invoice.bank ? `<div class="label" style="margin-top:10px">Bank details</div>
    <div><strong>${esc(invoice.bank.accountName)}</strong></div>
    <div>${esc(invoice.bank.bankName)}${invoice.bank.branch ? `, ${esc(invoice.bank.branch)}` : ''}</div>
    <div>A/c no: <strong>${esc(invoice.bank.accountNumber)}</strong> · ${esc(invoice.bank.accountType)}</div>
    <div>IFSC: <strong>${esc(invoice.bank.ifsc)}</strong></div>
    ${invoice.bank.upiId ? `<div>UPI: <strong>${esc(invoice.bank.upiId)}</strong></div>` : ''}` : '';

  // One copy of the invoice, marked for the recipient at the top.
  const copy = (label: string) => `<div class="copy">
  <div class="head"><div><h1 class="${minimal ? '' : 'accent'}">${esc(invoice.sellerName)}</h1>
    <div class="muted">${esc(invoice.sellerAddress)}</div><div class="muted">${esc(invoice.sellerState)} ${esc(invoice.sellerPincode)}${invoice.sellerGstin.trim() ? ` · GSTIN ${esc(invoice.sellerGstin)}` : ''}</div>
    ${hasDispatch(invoice) ? `<div class="muted">Dispatch from: ${esc(invoice.dispatchFrom || invoice.sellerAddress)}, ${esc(invoice.dispatchState)} ${esc(invoice.dispatchPincode)}</div>` : ''}</div>
    <div style="text-align:right;flex-shrink:0"><div class="copy-label">${label}</div><span class="badge">${esc(invoice.documentType.toUpperCase())}</span>
    <div style="margin-top:8px;font-size:14px"><span class="muted" style="font-size:10px">${numberLabel(invoice)} </span><strong>${esc(invoice.invoiceNumber || 'Draft')}</strong></div>
    <div class="muted">${formatDate(invoice.invoiceDate)}</div></div></div>
  ${noteAgainst(invoice)}
  ${einvoiceBlock(invoice)}
  ${template.id === 'dispatch' ? transport : ''}
  <div class="row" style="margin-top:${template.id === 'dispatch' ? 12 : 0}px">
    ${party(service ? 'Client' : 'Bill to', invoice.buyerName, invoice.buyerGstin, invoice.buyerAddress, invoice.buyerState, invoice.buyerPincode)}
    ${minimal ? '' : hasShipTo(invoice)
      // The consignee may be someone else than the buyer; blank falls back to the buyer.
      ? party('Ship to', invoice.shipToName?.trim() || invoice.buyerName, invoice.shipToGstin?.trim() || invoice.buyerGstin, invoice.shipTo || invoice.buyerAddress, invoice.shipToState, invoice.shipToPincode)
      : party('Ship to', invoice.buyerName, invoice.buyerGstin, invoice.buyerAddress, invoice.buyerState, invoice.buyerPincode)}
  </div>
  <div class="muted" style="margin-top:8px">Place of supply: <strong>${esc(invoice.placeOfSupply || invoice.buyerState)}</strong> · ${invoice.supplyType === 'intra' ? 'Intra-state (CGST + SGST)' : 'Inter-state (IGST)'}</div>
  <table><tr><th>#</th><th>${service ? 'Product name' : 'Description'}</th><th>${service ? 'SAC' : 'HSN'}</th><th class="num">${service ? 'Hrs/Qty' : 'Qty'}</th>${minimal ? '' : '<th class="num">Rate</th>'}${discounted ? '<th class="num">Disc.</th>' : ''}<th class="num">Taxable</th><th class="num">GST</th><th class="num">Amount</th></tr>
  ${lines.map((line, index) => `<tr><td>${index + 1}</td><td>${esc(line.description)}</td><td>${esc(line.hsn)}</td><td class="num">${esc(line.quantity)} ${esc(line.unit)}</td>${minimal ? '' : `<td class="num">${line.unitPricePaise ? formatInr(line.unitPricePaise) : '—'}</td>`}${discounted ? `<td class="num">${line.discountPaise ? formatInr(line.discountPaise) : '—'}</td>` : ''}<td class="num">${formatInr(line.taxablePaise)}</td><td class="num">${line.taxRate}%</td><td class="num">${formatInr(line.taxablePaise + lineTax(line))}</td></tr>`).join('')}
  </table>
  ${template.id === 'tax-summary' ? hsnSummary : ''}
  <div class="row" style="margin-top:12px"><div class="col"><div class="label">Amount in words</div><div>${esc(amountInWords(billPaise))}</div>
    ${bank}
    ${invoice.notes ? `<div class="label" style="margin-top:10px">Notes</div><div class="muted">${esc(invoice.notes)}</div>` : ''}</div>
    <div class="col"><table class="totals">
      ${charges.length ? `<tr><td class="muted">Goods value</td><td class="num">${formatInr(totals.goodsTaxable)}</td></tr>${charges.map((charge) => `<tr><td class="muted">${esc(charge.name || 'Charges')} (${charge.taxRate}% GST)</td><td class="num">${formatInr(charge.amountPaise)}</td></tr>`).join('')}` : ''}
      ${totals.cashDiscount ? `<tr><td class="muted">Subtotal</td><td class="num">${formatInr(totals.subtotal)}</td></tr><tr><td class="muted">Cash discount${Number(invoice.cashDiscountPercent) > 0 ? ` (${Number(invoice.cashDiscountPercent)}%)` : ''}</td><td class="num">−${formatInr(totals.cashDiscount)}</td></tr>` : ''}
      <tr><td class="muted">Taxable value</td><td class="num">${formatInr(totals.taxable)}</td></tr>
      ${invoice.supplyType === 'intra' ? `<tr><td class="muted">CGST</td><td class="num">${formatInr(totals.cgst)}</td></tr><tr><td class="muted">SGST</td><td class="num">${formatInr(totals.sgst)}</td></tr>` : `<tr><td class="muted">IGST</td><td class="num">${formatInr(totals.igst)}</td></tr>`}
      ${roundOff ? `<tr><td class="muted">Round off</td><td class="num">${roundOff > 0 ? '+' : '−'}${formatInr(Math.abs(roundOff))}</td></tr>` : ''}
      <tr class="grand"><td>Total</td><td class="num">${formatInr(billPaise)}</td></tr></table></div></div>
  ${template.id !== 'dispatch' && !minimal && (invoice.vehicleNumber || invoice.ewbNumber) ? transport : ''}
  <div class="foot"><div class="muted" style="font-size:9px">Computer-generated document. Layout: ${esc(template.name)}.</div>
    <div style="text-align:center;min-width:150px"><div style="height:52px;display:flex;align-items:flex-end;justify-content:center">${signatureHtml(signature)}</div><div style="border-top:1px solid #999;padding-top:4px;font-size:10px">For ${esc(invoice.sellerName)}<br/>Authorised signatory</div></div></div>
  </div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(invoice.invoiceNumber || 'Invoice')}</title><style>${baseCss(accent, compact)}
  .copy + .copy { break-before: page; page-break-before: always; }
  .copy-label { font-size: 10px; font-weight: 700; letter-spacing: 1px; color: #5f6a63; margin-bottom: 6px; white-space: nowrap; }
  </style></head><body>
  ${copy('ORIGINAL FOR RECIPIENT')}
  </body></html>`;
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
  await Print.printAsync({ html });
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
    await Print.printAsync({ html });
    return 'printed';
  }
  const { uri } = await Print.printToFileAsync({ html });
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
  const { uri } = await Print.printToFileAsync({ html });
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
