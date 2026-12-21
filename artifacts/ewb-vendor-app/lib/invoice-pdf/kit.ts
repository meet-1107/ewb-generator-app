/**
 * Building blocks of the invoice PDF layouts. Every block is its HTML and its height in CSS px.
 *
 * The print WebView runs no JavaScript, so the products are split into pages before printing, from these
 * heights. They are estimated on the tall side (wide letters, words that do not fill a line): a guess that
 * is too short would push a page onto two sheets, one that is too tall only leaves some white space.
 */
import {
  amountInWords,
  formatDate,
  formatInr,
  hasDispatch,
  hasShipTo,
  invoiceCharges,
  invoiceTotals,
  isPurchase,
  lineTax,
  noteAgainstText,
  signatureHtml,
  taxedItems,
  type Invoice,
  type InvoiceLine,
  type Signature,
} from '@/lib/domain';
import { qrPath } from '@/lib/ewb-sheet';
import { currentEinvoice, einvoiceQrUri, formatAckDate } from '@/lib/einvoice';

export const LH = 1.3;

export type Block = { html: string; h: number };
export const EMPTY: Block = { html: '', h: 0 };

export const esc = (value: string | number | undefined | null) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** What the business adds to its own sales invoices. */
export type InvoiceBrand = { signature?: Signature; logo?: string; phone?: string; email?: string };

export type Party = { name: string; gstin: string; address: string; state: string; pincode: string };

export type Ctx = ReturnType<typeof context>;

/** Text height estimates at the phone's text size `scale`. */
function measure(scale: number) {
  /** Characters on a line of `width` px: wide letters, and words that wrap before the line is full. */
  // Roboto (the phone's font) averages about 0.57 em a character in capitals, Segoe UI 0.53: 0.6 and 0.65 with
  // 8% of each line lost to wrapping keep the estimate on the tall side.
  const perLine = (width: number, size: number, bold: boolean) => Math.max(1, Math.floor((width / (size * scale * (bold ? 0.65 : 0.6))) * 0.92));
  const lines = (text: string | undefined | null, width: number, size: number, bold = false) => {
    const value = (text ?? '').trim();
    if (!value) return 0;
    return value.split('\n').reduce((count, part) => count + Math.max(1, Math.ceil(part.trim().length / perLine(width, size, bold))), 0);
  };
  return {
    scale,
    lines,
    /** Height of a text block. */
    h: (text: string | undefined | null, width: number, size: number, bold = false, lineHeight = LH) => lines(text, width, size, bold) * size * scale * lineHeight,
    /** Height of one line. */
    line: (size: number, lineHeight = LH) => size * scale * lineHeight,
  };
}

/** Money without the rupee sign, for table columns. */
export const num = (paise: number) => formatInr(paise).replace('₹', '');

/** Everything the layouts print, worked out once. */
export function context(invoice: Invoice, brand: InvoiceBrand, options: { scale: number; font: number; width: number; accent: string }) {
  const sale = !isPurchase(invoice);
  const lines = invoice.lines.filter((line) => line.description.trim() || line.taxablePaise);
  const totals = invoiceTotals(invoice);
  const charges = invoiceCharges(invoice);
  const intra = invoice.supplyType === 'intra';
  const m = measure(options.scale);
  const f = options.font;

  // Tax by rate, after the cash discount, so the rows add up to the totals; the last rate takes the paisa
  // the halving leaves over.
  const byRate = new Map<number, number>();
  const hsn = new Map<string, { label: string; rate: number; taxable: number; tax: number }>();
  for (const item of taxedItems(invoice).items) {
    if (item.kind === 'line' && !lines.includes(item.line)) continue;
    byRate.set(item.rate, (byRate.get(item.rate) ?? 0) + item.tax);
    const label = item.kind === 'line' ? item.line.hsn || '—' : item.charge.name || 'Charges';
    const key = `${item.kind}:${label}@${item.rate}`;
    const group = hsn.get(key) ?? { label, rate: item.rate, taxable: 0, tax: 0 };
    group.taxable += item.taxable;
    group.tax += item.tax;
    hsn.set(key, group);
  }
  const split = <T extends { tax: number }>(groups: T[]) => {
    let cgstSoFar = 0;
    return groups.map((group, index) => {
      const cgst = index === groups.length - 1 ? totals.cgst - cgstSoFar : Math.round(group.tax / 2);
      cgstSoFar += cgst;
      return { ...group, cgst, sgst: group.tax - cgst };
    });
  };
  const rates = split([...byRate.entries()].filter(([, tax]) => tax).sort((a, b) => a[0] - b[0]).map(([rate, tax]) => ({ rate, tax })));
  const hsnRows = split([...hsn.values()]);

  const quantity = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
  const type = (invoice.documentType || 'Tax invoice').toLowerCase();
  // A pay-by-UPI code only where the buyer pays the seller the invoice total.
  const payable = sale && totals.total > 0 && !type.includes('credit') && !type.includes('challan');
  const upiId = invoice.bank?.upiId?.trim();
  const upi = payable && upiId
    ? qrPath(`upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(invoice.bank?.accountName || invoice.sellerName)}&am=${(totals.total / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(`Invoice ${invoice.invoiceNumber}`.trim())}`, 'M')
    : null;
  const einvoice = currentEinvoice(invoice);

  return {
    invoice,
    sale,
    lines,
    totals,
    charges,
    intra,
    rates,
    hsnRows,
    m,
    f,
    W: options.width,
    accent: options.accent,
    discounted: lines.some((line) => line.discountPaise),
    quantityText: `${lines.length} / ${Number.isInteger(quantity) ? quantity : quantity.toFixed(3).replace(/0+$/, '')}`,
    words: amountInWords(totals.total),
    logo: sale ? brand.logo : undefined,
    signature: sale ? brand.signature : undefined,
    contact: sale ? [brand.phone?.trim() && `Mobile ${brand.phone.trim()}`, brand.email?.trim() && `Email ${brand.email.trim()}`].filter(Boolean).join(' · ') : '',
    upi,
    upiId,
    einvoice: einvoice?.irn && !einvoice.cancelledAt ? einvoice : null,
    title: (invoice.documentType || 'Tax invoice').toUpperCase(),
    numberLabel: type.includes('challan') ? 'Challan No.' : type.includes('note') ? 'Note No.' : sale ? 'Invoice No.' : 'Bill No.',
    bill: { name: invoice.buyerName, gstin: invoice.buyerGstin, address: invoice.buyerAddress, state: invoice.buyerState, pincode: invoice.buyerPincode } as Party,
    // The consignee may be someone else than the buyer; blank falls back to the buyer.
    ship: (hasShipTo(invoice)
      ? { name: invoice.shipToName?.trim() || invoice.buyerName, gstin: invoice.shipToGstin?.trim() || invoice.buyerGstin, address: invoice.shipTo || invoice.buyerAddress, state: invoice.shipToState, pincode: invoice.shipToPincode }
      : { name: invoice.buyerName, gstin: invoice.buyerGstin, address: invoice.buyerAddress, state: invoice.buyerState, pincode: invoice.buyerPincode }) as Party,
    shipDiffers: hasShipTo(invoice),
    from: { name: invoice.sellerName, gstin: invoice.sellerGstin, address: invoice.sellerAddress, state: invoice.sellerState, pincode: invoice.sellerPincode } as Party,
    dispatch: (hasDispatch(invoice)
      ? { name: invoice.sellerName, gstin: invoice.sellerGstin, address: invoice.dispatchFrom || invoice.sellerAddress, state: invoice.dispatchState, pincode: invoice.dispatchPincode }
      : { name: invoice.sellerName, gstin: invoice.sellerGstin, address: invoice.sellerAddress, state: invoice.sellerState, pincode: invoice.sellerPincode }) as Party,
    pos: invoice.placeOfSupply || invoice.buyerState,
    date: formatDate(invoice.invoiceDate),
  };
}

export const lineAmount = (line: InvoiceLine) => line.taxablePaise + lineTax(line);
export const stateLine = (party: Pick<Party, 'state' | 'pincode'>) => [party.state, party.pincode].filter((part) => part?.trim()).join(' ');

/** Blocks one under the other. */
export function stack(...blocks: (Block | false | null | undefined)[]): Block {
  const real = blocks.filter((block): block is Block => Boolean(block && block.html));
  return { html: real.map((block) => block.html).join(''), h: real.reduce((sum, block) => sum + block.h, 0) };
}

/** Space between blocks. */
export const gap = (px: number): Block => ({ html: `<div style="height:${px}px"></div>`, h: px });

/** Cells side by side; `w` is each cell's content width, `space` the gap before every cell but the first. */
export function row(cells: { w: number; b: Block; align?: 'left' | 'right' | 'center'; valign?: 'top' | 'middle' | 'bottom' }[], space = 12): Block {
  const real = cells.filter((cell) => cell.w > 0);
  return {
    html: `<table class="lay"><tr>${real.map((cell, index) => `<td style="width:${cell.w + (index ? space : 0)}px;${index ? `padding-left:${space}px;` : ''}${cell.align ? `text-align:${cell.align};` : ''}${cell.valign ? `vertical-align:${cell.valign};` : ''}">${cell.b.html}</td>`).join('')}</tr></table>`,
    h: Math.max(0, ...real.map((cell) => cell.b.h)),
  };
}

/** Boxed cells side by side (borders between them), each padded by `pad`; `w` is the cell's outer width. */
export function boxes(cells: { w: number; b: Block; align?: 'left' | 'right' | 'center'; cls?: string }[], pad = 6, top = true): Block {
  return {
    html: `<table class="bxs${top ? ' bt' : ''}"><tr>${cells.map((cell) => `<td${cell.cls ? ` class="${cell.cls}"` : ''} style="width:${cell.w}px;padding:${pad}px;${cell.align ? `text-align:${cell.align};` : ''}">${cell.b.html}</td>`).join('')}</tr></table>`,
    h: Math.max(0, ...cells.map((cell) => cell.b.h)) + 2 * pad + (top ? 1 : 0),
  };
}

/** Widths of `count` cells sharing `total` px by `ratios`, less `space` before every cell but the first. */
export function widths(total: number, ratios: number[], space = 12) {
  const free = total - space * (ratios.length - 1);
  const sum = ratios.reduce((a, b) => a + b, 0);
  return ratios.map((ratio) => Math.floor((free * ratio) / sum));
}

export const logo = (c: Ctx, maxW: number, maxH: number): Block =>
  c.logo ? { html: `<img src="${esc(c.logo)}" alt="" style="display:inline-block;vertical-align:top;max-width:${maxW}px;max-height:${maxH}px;object-fit:contain" />`, h: maxH + 4 } : EMPTY;

export const label = (c: Ctx, text: string, mt = 0): Block => ({ html: `<div class="lbl"${mt ? ` style="margin-top:${mt}px"` : ''}>${esc(text)}</div>`, h: c.m.line(8) + 2 + mt });

/** The seller: name, GSTIN, address, contact. */
export function seller(c: Ctx, w: number, nameSize: number, options: { align?: 'left' | 'right' | 'center'; address?: boolean; dispatch?: boolean } = {}): Block {
  const inv = c.invoice;
  const parts: Block[] = [{ html: `<div class="sn" style="font-size:${nameSize}px">${esc(inv.sellerName)}</div>`, h: c.m.h(inv.sellerName || '—', w, nameSize, true, 1.2) + 2 }];
  if (inv.sellerGstin.trim()) parts.push({ html: `<div>GSTIN <b>${esc(inv.sellerGstin)}</b></div>`, h: c.m.line(c.f) });
  if (options.address !== false) {
    if (inv.sellerAddress.trim()) parts.push({ html: `<div class="m">${esc(inv.sellerAddress)}</div>`, h: c.m.h(inv.sellerAddress, w, c.f) });
    const place = stateLine({ state: inv.sellerState, pincode: inv.sellerPincode });
    if (place) parts.push({ html: `<div class="m">${esc(place)}</div>`, h: c.m.line(c.f) });
    if (options.dispatch && hasDispatch(inv)) {
      const text = `Dispatch from: ${inv.dispatchFrom || inv.sellerAddress}, ${stateLine({ state: inv.dispatchState, pincode: inv.dispatchPincode })}`;
      parts.push({ html: `<div class="m">${esc(text)}</div>`, h: c.m.h(text, w, c.f) });
    }
  }
  if (c.contact) parts.push({ html: `<div class="m">${esc(c.contact)}</div>`, h: c.m.h(c.contact, w, c.f) });
  const block = stack(...parts);
  return { html: `<div style="text-align:${options.align ?? 'left'}">${block.html}</div>`, h: block.h };
}

/** "TAX INVOICE" over "ORIGINAL FOR RECIPIENT". */
export const title = (c: Ctx, align: 'left' | 'right' | 'center' = 'right', copy = true): Block => ({
  html: `<div style="text-align:${align}"><div class="dt">${esc(c.title)}</div>${copy ? '<div class="cl">ORIGINAL FOR RECIPIENT</div>' : ''}</div>`,
  h: c.m.line(12) + (copy ? c.m.line(8) + 2 : 0),
});

/** Label–value rows; `w` is the table's width. */
export function kv(c: Ctx, rows: [string, string][], w: number, options: { labelShare?: number; align?: 'left' | 'right'; bold?: boolean } = {}): Block {
  const share = options.labelShare ?? 0.42;
  const real = rows.filter(([, value]) => value?.trim());
  if (!real.length) return EMPTY;
  const labelW = Math.floor(w * share);
  return {
    html: `<table class="kv"><colgroup><col style="width:${labelW}px"><col></colgroup>${real.map(([name, value]) => `<tr><td class="m">${esc(name)}</td><td class="${options.bold === false ? '' : 'b'}" style="text-align:${options.align ?? 'right'}">${esc(value)}</td></tr>`).join('')}</table>`,
    h: real.reduce((sum, [name, value]) => sum + Math.max(c.m.h(name, labelW, c.f), c.m.h(value, w - labelW, c.f, true)) + 2, 0),
  };
}

/** A label over a value, for the cells of a details grid. */
export const field = (c: Ctx, name: string, value: string, w: number): Block => stack(
  label(c, name),
  { html: `<div class="b">${esc(value || '—')}</div>`, h: c.m.h(value || '—', w, c.f, true) },
);

/** A party: title, name, address, place, GSTIN. */
export function party(c: Ctx, heading: string, p: Party, w: number, options: { name?: boolean; gstin?: boolean } = {}): Block {
  const parts: Block[] = [label(c, heading)];
  if (options.name !== false) parts.push({ html: `<div class="b">${esc(p.name || '—')}</div>`, h: c.m.h(p.name || '—', w, c.f, true) });
  if (p.address?.trim()) parts.push({ html: `<div class="m">${esc(p.address)}</div>`, h: c.m.h(p.address, w, c.f) });
  const place = stateLine(p);
  if (place) parts.push({ html: `<div class="m">${esc(place)}</div>`, h: c.m.line(c.f) });
  if (options.gstin !== false) parts.push({ html: `<div>GSTIN: <b>${esc(p.gstin?.trim() || 'Unregistered')}</b></div>`, h: c.m.line(c.f) });
  return stack(...parts);
}

export const placeOfSupply = (c: Ctx, w: number): Block => {
  const text = `Place of supply: ${c.pos} · ${c.intra ? 'Intra-state (CGST + SGST)' : 'Inter-state (IGST)'}`;
  return { html: `<div class="m">Place of supply: <b>${esc(c.pos || '—')}</b> · ${c.intra ? 'Intra-state (CGST + SGST)' : 'Inter-state (IGST)'}</div>`, h: c.m.h(text, w, c.f) };
};

/** Credit / debit note: the invoice it is issued against. */
export function noteAgainst(c: Ctx, w: number): Block {
  const text = noteAgainstText(c.invoice);
  return text ? { html: `<div class="na">${esc(text)}</div>`, h: c.m.h(text, w - 20, c.f + 1, true) + 12 + 8 } : EMPTY;
}

/** The e-invoice signed QR code, about 3 cm so it scans from paper. */
export function einvoiceQr(c: Ctx, size = 116): Block {
  const einvoice = c.einvoice;
  if (!einvoice) return EMPTY;
  const uri = einvoiceQrUri(einvoice.qrImage);
  if (uri) return { html: `<img src="${esc(uri)}" alt="E-invoice QR" style="width:${size}px;height:${size}px;display:block" />`, h: size };
  if (!einvoice.signedQr) return EMPTY;
  try {
    const path = qrPath(einvoice.signedQr, 'L');
    return { html: `<svg width="${size}" height="${size}" viewBox="-2 -2 ${path.size + 4} ${path.size + 4}" shape-rendering="crispEdges" style="display:block"><rect x="-2" y="-2" width="${path.size + 4}" height="${path.size + 4}" fill="#fff"/><path d="${path.d}" fill="#000"/></svg>`, h: size };
  } catch {
    return EMPTY;
  }
}

/** IRN, Ack No. and date. */
export function einvoiceText(c: Ctx, w: number): Block {
  const einvoice = c.einvoice;
  if (!einvoice) return EMPTY;
  const ack = `Ack No.: ${einvoice.ackNo} · Ack date: ${formatAckDate(einvoice.ackDate)}`;
  return stack(
    { html: `<div class="b" style="font-size:${c.f}px">E-INVOICE${einvoice.testMode ? ' (TEST, NOT FILED)' : ''}</div>`, h: c.m.line(c.f) },
    { html: `<div><span class="m">IRN:</span> <span class="mono">${esc(einvoice.irn)}</span></div>`, h: c.m.h(`IRN: ${einvoice.irn}`, w, c.f) + 2 },
    { html: `<div>${esc(ack)}</div>`, h: c.m.h(ack, w, c.f) },
    einvoice.ewbNumber ? { html: `<div><span class="m">E-way bill:</span> <b>${esc(einvoice.ewbNumber)}</b></div>`, h: c.m.line(c.f) } : null,
  );
}

/** The e-invoice box: QR code beside IRN and Ack No. */
export function einvoiceBox(c: Ctx, w: number): Block {
  if (!c.einvoice) return EMPTY;
  const qr = einvoiceQr(c);
  const text = einvoiceText(c, w - 116 - 12 - 22);
  const inner = row([{ w: 116, b: qr }, { w: w - 116 - 12 - 22, b: text, valign: 'middle' }], 12);
  return { html: `<div class="eb">${inner.html}</div>`, h: Math.max(qr.h, text.h) + 14 + 10 };
}

/** Taxable value, tax by rate, round off and the total. */
export function totalsBlock(c: Ctx, w: number, options: { big?: number; boxed?: boolean } = {}): Block {
  const t = c.totals;
  const rows: [string, string][] = [];
  if (c.charges.length) {
    rows.push(['Goods value', formatInr(t.goodsTaxable)]);
    for (const charge of c.charges) rows.push([`${charge.name || 'Charges'} (${charge.taxRate}% GST)`, formatInr(charge.amountPaise)]);
  }
  if (t.cashDiscount) {
    rows.push(['Subtotal', formatInr(t.subtotal)]);
    rows.push([`Cash discount${Number(c.invoice.cashDiscountPercent) > 0 ? ` (${Number(c.invoice.cashDiscountPercent)}%)` : ''}`, `−${formatInr(t.cashDiscount)}`]);
  }
  rows.push(['Taxable amount', formatInr(t.taxable)]);
  for (const rate of c.rates) {
    if (c.intra) {
      rows.push([`CGST ${rate.rate / 2}%`, formatInr(rate.cgst)]);
      rows.push([`SGST ${rate.rate / 2}%`, formatInr(rate.sgst)]);
    } else rows.push([`IGST ${rate.rate}%`, formatInr(rate.tax)]);
  }
  if (t.roundOff) rows.push(['Round off', `${t.roundOff > 0 ? '+' : '−'}${formatInr(Math.abs(t.roundOff))}`]);
  const big = options.big ?? 14;
  const labelW = Math.floor(w * 0.58);
  return {
    html: `<table class="tot"><colgroup><col style="width:${labelW}px"><col></colgroup>${rows.map(([name, value]) => `<tr><td class="m">${esc(name)}</td><td class="r">${esc(value)}</td></tr>`).join('')}
      <tr class="gt${options.boxed ? ' gb' : ''}"><td style="font-size:${big}px">Total</td><td class="r" style="font-size:${big}px">${esc(formatInr(t.total))}</td></tr></table>`,
    h: rows.reduce((sum, [name]) => sum + c.m.h(name, labelW - 4, c.f) + 4, 0) + c.m.line(big) + 12 + 2,
  };
}

export const countLine = (c: Ctx, w: number): Block => ({ html: `<div class="m">Total items / Qty: <b>${esc(c.quantityText)}</b></div>`, h: c.m.h(`Total items / Qty: ${c.quantityText}`, w, c.f) });

export const words = (c: Ctx, w: number, heading = 'Total amount (in words)'): Block => stack(
  label(c, heading),
  { html: `<div class="b">${esc(c.words)}</div>`, h: c.m.h(c.words, w, c.f, true) },
);

/** Bank details printed on the invoice. */
export function bank(c: Ctx, w: number): Block {
  const b = c.invoice.bank;
  if (!b) return EMPTY;
  const rows: [string, string][] = [
    ['Name', b.accountName],
    ['Bank', b.bankName],
    ['A/c no.', `${b.accountNumber}${b.accountType ? ` · ${b.accountType}` : ''}`],
    ['IFSC', b.ifsc],
    ['Branch', b.branch ?? ''],
    ['UPI', b.upiId ?? ''],
  ];
  return stack(label(c, 'Bank details'), kv(c, rows, w, { labelShare: 0.28, align: 'left' }));
}

/** A UPI code that opens any UPI app with the invoice total filled in. */
export function upi(c: Ctx, size = 84): Block {
  if (!c.upi) return EMPTY;
  const q = c.upi;
  return stack(
    label(c, 'Pay using UPI'),
    { html: `<svg width="${size}" height="${size}" viewBox="-1 -1 ${q.size + 2} ${q.size + 2}" shape-rendering="crispEdges" style="display:block"><rect x="-1" y="-1" width="${q.size + 2}" height="${q.size + 2}" fill="#fff"/><path d="${q.d}" fill="#000"/></svg>`, h: size + 2 },
  );
}

/** "For SELLER", the saved signature, "Authorised signatory". */
export function sign(c: Ctx, w: number): Block {
  const forText = `For ${c.invoice.sellerName}`;
  return {
    html: `<div class="sg"><div class="m" style="font-size:9px">${esc(forText)}</div><div class="sgi">${signatureHtml(c.signature)}</div><div class="sgl">Authorised signatory</div></div>`,
    h: c.m.h(forText, w, 9) + 52 + 4 + c.m.line(9) + 1,
  };
}

export const generated = (c: Ctx): Block => ({ html: '<div class="m" style="font-size:8.5px">This is a computer-generated document.</div>', h: c.m.line(8.5) });

/** A line for the buyer to sign on receipt. */
export const receiver = (c: Ctx): Block => ({ html: '<div class="rcv">Receiver\'s signature</div>', h: 40 + c.m.line(9) + 4 });

export function notes(c: Ctx, w: number): Block {
  const text = c.invoice.notes?.trim();
  return text ? stack(label(c, 'Notes'), { html: `<div class="m pre">${esc(text)}</div>`, h: c.m.h(text, w, c.f) }) : EMPTY;
}

/** Vehicle and e-way bill, on one line, for the layouts that do not show them up top. */
export function transportLine(c: Ctx, w: number): Block {
  const inv = c.invoice;
  if (!inv.vehicleNumber && !inv.ewbNumber) return EMPTY;
  const parts = [
    inv.transportMode && `Mode: ${inv.transportMode}`,
    inv.vehicleNumber && `Vehicle: ${inv.vehicleNumber}`,
    inv.transporterName && `Transporter: ${inv.transporterName}`,
    inv.distanceKm && `Distance: ${inv.distanceKm} km`,
    inv.ewbNumber && `E-way bill: ${inv.ewbNumber}`,
  ].filter(Boolean).join(' · ');
  return { html: `<div class="m">${esc(parts)}</div>`, h: c.m.h(parts, w, c.f) };
}

/** HSN-wise tax: CGST and SGST (intra-state) or IGST, with a total row. */
export function hsnTable(c: Ctx, w: number): Block {
  const rows = c.hsnRows;
  if (!rows.length) return EMPTY;
  const intra = c.intra;
  const head2 = c.m.line(9.5) + 6 + 1;
  const labelW = Math.floor(w * 0.22);
  const rowH = (text: string) => Math.max(c.m.h(text, labelW - 8, c.f), c.m.line(c.f)) + 6 + 1;
  const sum = (key: 'taxable' | 'tax' | 'cgst' | 'sgst') => rows.reduce((total, row) => total + row[key], 0);
  const cell = (value: string, cls = 'r') => `<td class="${cls}">${esc(value)}</td>`;
  const head = intra
    ? `<tr><th rowspan="2">HSN/SAC</th><th rowspan="2" class="r">Taxable value</th><th colspan="2" class="c">Central tax</th><th colspan="2" class="c">State/UT tax</th><th rowspan="2" class="r">Total tax</th></tr><tr><th class="r">Rate</th><th class="r">Amount</th><th class="r">Rate</th><th class="r">Amount</th></tr>`
    : `<tr><th rowspan="2">HSN/SAC</th><th rowspan="2" class="r">Taxable value</th><th colspan="2" class="c">Integrated tax</th><th rowspan="2" class="r">Total tax</th></tr><tr><th class="r">Rate</th><th class="r">Amount</th></tr>`;
  const body = rows.map((row) => `<tr>${cell(row.label, '')}${cell(num(row.taxable))}${intra ? `${cell(`${row.rate / 2}%`)}${cell(num(row.cgst))}${cell(`${row.rate / 2}%`)}${cell(num(row.sgst))}` : `${cell(`${row.rate}%`)}${cell(num(row.tax))}`}${cell(num(row.tax))}</tr>`).join('');
  const total = `<tr class="b">${cell('TOTAL', '')}${cell(num(sum('taxable')))}${intra ? `<td></td>${cell(num(sum('cgst')))}<td></td>${cell(num(sum('sgst')))}` : `<td></td>${cell(num(sum('tax')))}`}${cell(num(sum('tax')))}</tr>`;
  return {
    html: `<table class="hsn"><colgroup><col style="width:${labelW}px"><col>${intra ? '<col style="width:9%"><col><col style="width:9%"><col>' : '<col style="width:12%"><col>'}<col></colgroup>${head}${body}${total}</table>`,
    h: 2 * head2 + rows.reduce((sum, row) => sum + rowH(row.label), 0) + rowH('TOTAL') + 1,
  };
}
