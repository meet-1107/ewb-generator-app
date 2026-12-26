/**
 * The invoice PDF layouts. Each layout is a header (repeated at the top of every page), the products table's
 * columns, and a footer (totals, bank, signature) printed once, after the last product.
 *
 * Pages are split here, before printing, the way billing software prints them: every page is filled with as
 * many products as fit, each page of a long invoice ends with its own total, and the totals go under the last
 * product, or on a page of their own when the last product page has no room left for them.
 */
import { hasDispatch, invoiceAccent, layoutOf, lineTax, PLAIN_INVOICE, type Invoice, type InvoiceLine } from '@/lib/domain';
import {
  EMPTY,
  LH,
  bank,
  boxes,
  context,
  countLine,
  einvoiceBox,
  einvoiceQr,
  einvoiceText,
  esc,
  gap,
  generated,
  hsnTable,
  kv,
  label,
  logo,
  noteAgainst,
  notes,
  num,
  party,
  row,
  seller,
  sign,
  stack,
  stateLine,
  title,
  totalsBlock,
  transportLine,
  upi,
  words,
  type Block,
  type Ctx,
  type InvoiceBrand,
  type Party,
} from './kit';

/** Sheet sizes in CSS px: expo-print prints 612 × 792 pt (816 × 1056 px), turned for landscape. */
const SHEETS = { portrait: { w: 816, h: 1056 }, landscape: { w: 1056, h: 816 } };
/** Room at the foot of each page of a long invoice for "Page 1 of 3". */
const PAGE_NUMBER_SPACE = 24;
/** Marks a landscape invoice, so printing turns the sheet. */
export const LANDSCAPE_MARK = '<meta name="ewb-page" content="landscape">';

type Col = {
  head: string;
  align?: 'r' | 'c';
  /** The description: takes the width the other columns leave, and wraps. */
  flex?: boolean;
  text: (line: InvoiceLine, n: number) => string;
  /** The column's total over some products, for the page total and Total rows. */
  sum?: (lines: InvoiceLine[]) => string;
};

type Spec = {
  font: number;
  landscape?: boolean;
  /** The whole page in one ruled frame, the products' columns running down to the totals. */
  framed?: boolean;
  table: 'filled' | 'striped' | 'lined' | 'grid';
  /** Cell padding: vertical, horizontal. */
  cell: [number, number];
  columns: (c: Ctx) => Col[];
  /** `first`: page 1. Later pages leave out the e-invoice QR, so more products fit. */
  header: (c: Ctx, W: number, first: boolean) => Block;
  footer: (c: Ctx, W: number) => Block;
  /** A Total row under the last product. */
  totalRow?: boolean;
  /** How much smaller the table's heading is than its rows (default 2 px). */
  headDrop?: number;
  /** The smallest the table's text may shrink to when its columns are wide (default 8 px). */
  minFont?: number;
  css?: string;
};

// ---------- Columns ----------

const qty = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, ''));
const amountOf = (line: InvoiceLine) => line.taxablePaise + lineTax(line);
/**
 * Each line's CGST: half its GST, where the odd paisa goes to CGST and SGST in turn. Always giving it to CGST made
 * the column add up to more than the bill's CGST.
 */
const cgstOf = (lines: InvoiceLine[]) => {
  let tax = 0;
  return new Map(lines.map((line) => {
    const before = Math.round(tax / 2);
    tax += lineTax(line);
    return [line, Math.round(tax / 2) - before] as const;
  }));
};
const sumOf = (value: (line: InvoiceLine) => number) => (lines: InvoiceLine[]) => num(lines.reduce((sum, line) => sum + value(line), 0));
/** Quantities add up only when every product is in the same unit. */
const sumQty = (lines: InvoiceLine[]) => {
  if (!lines.length || new Set(lines.map((line) => line.unit)).size !== 1) return '';
  return `${qty(lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0))} ${lines[0]!.unit}`.trim();
};

const col = {
  n: (head = '#'): Col => ({ head, align: 'c', text: (_, n) => String(n) }),
  desc: (head: string): Col => ({ head, flex: true, text: (line) => line.description }),
  hsn: (head = 'HSN'): Col => ({ head, align: 'c', text: (line) => line.hsn }),
  qty: (head = 'Qty'): Col => ({ head, align: 'r', text: (line) => `${line.quantity} ${line.unit}`.trim(), sum: sumQty }),
  rate: (head = 'Rate'): Col => ({ head, align: 'r', text: (line) => (line.unitPricePaise ? num(line.unitPricePaise) : '—') }),
  disc: (): Col => ({ head: 'Disc.', align: 'r', text: (line) => (line.discountPaise ? num(line.discountPaise) : '—'), sum: sumOf((line) => line.discountPaise ?? 0) }),
  taxable: (head = 'Taxable'): Col => ({ head, align: 'r', text: (line) => num(line.taxablePaise), sum: sumOf((line) => line.taxablePaise) }),
  gst: (head = 'GST'): Col => ({ head, align: 'r', text: (line) => `${line.taxRate}%` }),
  amount: (head = 'Amount'): Col => ({ head, align: 'r', text: (line) => num(amountOf(line)), sum: sumOf(amountOf) }),
};

const goods = (c: Ctx, heads: { desc?: string; hsn?: string; taxable?: string; n?: string } = {}): Col[] => [
  col.n(heads.n), col.desc(heads.desc ?? 'Item'), col.hsn(heads.hsn), col.qty(), col.rate(),
  ...(c.discounted ? [col.disc()] : []), col.taxable(heads.taxable), col.gst(), col.amount(),
];

/** Services: a quantity column only when some service is billed by quantity or hours. */
const services = (c: Ctx): Col[] => {
  const counted = c.lines.some((line) => (Number(line.quantity) || 0) !== 1);
  return [
    col.n(), col.desc('Service'), col.hsn('SAC'),
    ...(counted ? [col.qty('Hrs/Qty'), col.rate()] : []),
    ...(c.discounted ? [col.disc()] : []),
    col.taxable(counted || c.discounted ? 'Taxable' : 'Fee'), col.gst(), col.amount(),
  ];
};

/** Landscape: CGST and SGST (or IGST) of every product in their own columns. */
const wide = (c: Ctx): Col[] => {
  const cgst = cgstOf(c.lines);
  const halfTax = (line: InvoiceLine) => cgst.get(line) ?? Math.round(lineTax(line) / 2);
  return [
  col.n(), col.desc('Item'), col.hsn(), col.qty(), col.rate(), ...(c.discounted ? [col.disc()] : []), col.taxable(),
  ...(c.intra
    ? [
      { head: 'CGST %', align: 'r', text: (line: InvoiceLine) => `${line.taxRate / 2}%` } as Col,
      { head: 'CGST', align: 'r', text: (line: InvoiceLine) => num(halfTax(line)), sum: sumOf(halfTax) } as Col,
      { head: 'SGST %', align: 'r', text: (line: InvoiceLine) => `${line.taxRate / 2}%` } as Col,
      { head: 'SGST', align: 'r', text: (line: InvoiceLine) => num(lineTax(line) - halfTax(line)), sum: sumOf((line) => lineTax(line) - halfTax(line)) } as Col,
    ]
    : [
      { head: 'IGST %', align: 'r', text: (line: InvoiceLine) => `${line.taxRate}%` } as Col,
      { head: 'IGST', align: 'r', text: (line: InvoiceLine) => num(lineTax(line)), sum: sumOf(lineTax) } as Col,
    ]),
  col.amount(),
  ];
};

// ---------- Pieces shared by the layouts ----------

const rule = (px: number, top: number, bottom: number, style = 'solid'): Block => ({
  html: `<div style="border-top:${px}px ${style} var(--a);margin:${top}px 0 ${bottom}px"></div>`,
  h: px + top + bottom,
});

const details = (c: Ctx, withTransport = true): [string, string][] => [
  [c.numberLabel, c.invoice.invoiceNumber || 'Draft'],
  ['Date', c.date],
  ['Place of supply', c.pos],
  ...(withTransport && c.invoice.ewbNumber ? [['E-way bill', c.invoice.ewbNumber] as [string, string]] : []),
];

/** Cards side by side, as tall as the tallest; `cls` pb: outlined, pt: tinted. */
function cards(W: number, cells: ((w: number) => Block)[], cls = 'pb'): Block {
  const space = 12;
  const each = Math.floor((W - space * (cells.length - 1)) / cells.length);
  const built = cells.map((cell) => cell(each - 22));
  return {
    html: `<table class="cards"><tr>${built.map((block, index) => `${index ? '<td class="cg"></td>' : ''}<td class="${cls}" style="width:${each}px">${block.html}</td>`).join('')}</tr></table>`,
    h: Math.max(...built.map((block) => block.h)) + 22,
  };
}

const partyCard = (c: Ctx, heading: string, p: Party) => (w: number) => party(c, heading, p, w);

/** A block on a tinted panel. */
const tint = (block: Block): Block => ({ html: `<div class="tp">${block.html}</div>`, h: block.h + 16 });

/** Logo, seller, and on the right the document's title, number and date. */
function topBlock(c: Ctx, W: number, o: { nameSize: number; logoW?: number; logoH?: number; rightW?: number; address?: boolean; details?: [string, string][] }): Block {
  const rightW = o.rightW ?? 236;
  const logoW = c.logo ? o.logoW ?? 90 : 0;
  const sellerW = W - rightW - 14 - (logoW ? logoW + 14 : 0);
  const right = stack(title(c, 'right', c.sale), gap(8), kv(c, o.details ?? details(c), rightW, { labelShare: 0.44 }));
  return row([
    { w: logoW, b: logo(c, logoW, o.logoH ?? 64) },
    { w: sellerW, b: seller(c, sellerW, o.nameSize, { address: o.address, dispatch: true }) },
    { w: rightW, b: right },
  ], 14);
}

/** Bank details with the pay-by-UPI code beside them. */
function bankUpi(c: Ctx, w: number): Block {
  if (!c.invoice.bank) return EMPTY;
  if (!c.upi) return bank(c, w);
  return row([{ w: w - 96, b: bank(c, w - 96) }, { w: 84, b: upi(c, 84) }], 12);
}

/** Totals on the right; in words, bank, notes on the left; signature under the totals. */
function standardFooter(c: Ctx, W: number, o: { hsn?: boolean; tinted?: boolean; filledTotal?: boolean; transport?: boolean } = {}): Block {
  const leftW = Math.floor(W * 0.56);
  const rightW = W - leftW - 24;
  const left = stack(
    countLine(c, leftW), gap(6), words(c, leftW),
    c.invoice.bank ? gap(10) : null, bankUpi(c, leftW),
    c.invoice.notes?.trim() ? gap(10) : null, notes(c, leftW),
  );
  const totals = o.tinted ? tint(totalsBlock(c, rightW - 20, { boxed: o.filledTotal })) : totalsBlock(c, rightW, { boxed: o.filledTotal });
  const transport = o.transport === false ? EMPTY : transportLine(c, leftW);
  return stack(
    gap(14),
    o.hsn ? stack(hsnTable(c, W), gap(12)) : null,
    row([{ w: leftW, b: left }, { w: rightW, b: totals }], 24),
    gap(18),
    row([
      { w: leftW, b: stack(transport, transport.h ? gap(6) : null, generated(c)), valign: 'bottom' },
      { w: rightW, b: sign(c, rightW) },
    ], 24),
  );
}

// ---------- Framed (ruled) layouts ----------

const PAD = 6;
/** Content width of a ruled cell `w` wide. */
const inner = (w: number) => w - 2 * PAD - 1;

function framedHeader(c: Ctx, W: number, filledTitle: boolean, first: boolean): Block {
  const leftW = Math.floor(W * 0.56);
  const rightW = W - leftW;
  const logoW = c.logo ? 80 : 0;
  const sellerW = inner(leftW) - (logoW ? logoW + 10 : 0);
  const half = Math.floor(W / 2);
  const ref = noteAgainst(c, inner(W));
  const einvoiceW = inner(W) - 116 - 12;
  // On the filled title bar "ORIGINAL FOR RECIPIENT" is a white label in the invoice colour: small white text on the colour was hard to read.
  const heading: Block = filledTitle && c.sale
    ? { html: `<div style="text-align:center"><div class="dt">${esc(c.title)}</div><div class="ocw"><span class="oc">ORIGINAL FOR RECIPIENT</span></div></div>`, h: c.m.line(12) + c.m.line(9) + 7 }
    : title(c, 'center', c.sale);
  return stack(
    boxes([{ w: W, b: heading, align: 'center', cls: filledTitle ? 'ft' : undefined }], 5, false),
    boxes([
      { w: leftW, b: row([{ w: logoW, b: logo(c, logoW, 56) }, { w: sellerW, b: seller(c, sellerW, 15, { dispatch: true }) }], 10) },
      {
        w: rightW,
        b: kv(c, [
          ...details(c),
          ...(c.invoice.vehicleNumber ? [['Vehicle no.', c.invoice.vehicleNumber] as [string, string]] : []),
        ], inner(rightW), { labelShare: 0.44, align: 'left' }),
      },
    ], PAD),
    ref.h ? boxes([{ w: W, b: { html: ref.html.replace('class="na"', 'class="na0"'), h: ref.h - 20 } }], PAD) : null,
    first && c.einvoice ? boxes([{ w: W, b: row([{ w: 116, b: einvoiceQr(c) }, { w: einvoiceW, b: einvoiceText(c, einvoiceW), valign: 'middle' }], 12) }], PAD) : null,
    boxes([
      { w: half, b: party(c, 'Bill to', c.bill, inner(half)) },
      { w: W - half, b: party(c, 'Ship to', c.ship, inner(W - half)) },
    ], PAD),
  );
}

function framedFooter(c: Ctx, W: number, withHsn: boolean): Block {
  const leftW = Math.floor(W * 0.58);
  const rightW = W - leftW;
  const left = stack(countLine(c, inner(leftW)), gap(6), words(c, inner(leftW)), c.invoice.notes?.trim() ? gap(8) : null, notes(c, inner(leftW)));
  const hsn = withHsn ? hsnTable(c, W - 12) : EMPTY;
  const transport = transportLine(c, inner(leftW));
  return stack(
    boxes([{ w: leftW, b: left }, { w: rightW, b: totalsBlock(c, inner(rightW), { big: 13 }) }], PAD),
    hsn.h ? { html: `<div class="bt1" style="padding:6px">${hsn.html}</div>`, h: hsn.h + 13 } : null,
    boxes([
      { w: leftW, b: stack(bankUpi(c, inner(leftW)), transport.h && c.invoice.bank ? gap(6) : null, transport) },
      { w: rightW, b: sign(c, inner(rightW)) },
    ], PAD),
    boxes([{ w: W, b: generated(c), align: 'center' }], 3),
  );
}

// ---------- The layouts ----------

const SPECS: Record<string, Spec> = {
  classic: {
    font: 11,
    table: 'filled',
    cell: [6, 7],
    columns: (c) => goods(c),
    header: (c, W, first) => stack(
      topBlock(c, W, { nameSize: 18 }),
      rule(2, 10, 12),
      noteAgainst(c, W),
      first ? einvoiceBox(c, W) : null,
      cards(W, [partyCard(c, 'Bill to', c.bill), partyCard(c, 'Ship to', c.ship)]),
      gap(12),
    ),
    footer: (c, W) => standardFooter(c, W),
  },

  modern: {
    font: 11,
    table: 'striped',
    cell: [6, 7],
    columns: (c) => goods(c),
    header: (c, W, first) => {
      const logoW = c.logo ? 150 : 0;
      const sellerW = W - (logoW ? logoW + 14 : 0);
      const big = { html: `<div class="big">${esc(c.title)}</div>${c.sale ? '<div class="cl">ORIGINAL FOR RECIPIENT</div>' : ''}`, h: c.m.line(26, 1.15) + (c.sale ? c.m.line(8) + 2 : 0) };
      return stack(
        { html: '<div class="band"></div>', h: 8 + 16 },
        row([{ w: sellerW, b: seller(c, sellerW, 20) }, { w: logoW, b: logo(c, logoW, 64), align: 'right' }], 14),
        gap(14),
        row([{ w: W - 290 - 14, b: big, valign: 'middle' }, { w: 290, b: tint(kv(c, details(c), 270, { labelShare: 0.44 })) }], 14),
        gap(12),
        noteAgainst(c, W),
        first ? einvoiceBox(c, W) : null,
        cards(W, [partyCard(c, 'Bill to', c.bill), partyCard(c, 'Ship to', c.ship)], 'pt'),
        gap(14),
      );
    },
    footer: (c, W) => standardFooter(c, W, { tinted: true, filledTotal: true }),
    css: `.band { height: 8px; background: var(--a); border-radius: 4px; margin-bottom: 16px; }
      .big { font-size: 26px; font-weight: 300; letter-spacing: 3px; line-height: 1.15; color: var(--a); }`,
  },

  elegant: {
    font: 11,
    table: 'lined',
    cell: [6, 6],
    columns: (c) => goods(c, { desc: 'Description' }),
    header: (c, W, first) => {
      const third = Math.floor((W - 2 * 18) / 3);
      const shown = c.shipDiffers;
      return stack(
        c.logo ? stack({ html: `<div class="c">${logo(c, 180, 60).html}</div>`, h: 64 }, gap(6)) : null,
        seller(c, W, 24, { align: 'center' }),
        { html: '<div class="dbl"></div>', h: 5 + 20 },
        title(c, 'center', c.sale),
        gap(12),
        row([
          { w: third, b: party(c, 'Bill to', c.bill, third) },
          { w: third, b: shown ? party(c, 'Ship to', c.ship, third) : EMPTY },
          { w: W - 2 * third - 36, b: kv(c, details(c), W - 2 * third - 36, { labelShare: 0.44 }) },
        ], 18),
        { html: '<div class="hr"></div>', h: 1 + 24 },
        noteAgainst(c, W),
        first ? einvoiceBox(c, W) : null,
      );
    },
    footer: (c, W) => standardFooter(c, W),
    css: `.sn { font-family: Georgia, 'Noto Serif', serif; letter-spacing: .4px; }
      .dt { letter-spacing: 4px; }
      .dbl { height: 5px; border-top: 1px solid var(--a); border-bottom: 1px solid var(--a); margin: 10px 0; }
      .hr { border-top: 1px solid var(--a); margin: 12px 0; }
      .gt td { border-top: 3px double var(--a); }`,
  },

  compact: {
    font: 9.5,
    table: 'filled',
    cell: [3, 5],
    columns: (c) => goods(c),
    header: (c, W, first) => {
      const half = Math.floor((W - 16) / 2);
      return stack(
        topBlock(c, W, { nameSize: 14, logoW: 64, logoH: 44, rightW: 210 }),
        rule(1.5, 6, 8),
        noteAgainst(c, W),
        first ? einvoiceBox(c, W) : null,
        row([{ w: half, b: party(c, 'Bill to', c.bill, half) }, { w: W - half - 16, b: party(c, 'Ship to', c.ship, W - half - 16) }], 16),
        gap(8),
      );
    },
    footer: (c, W) => standardFooter(c, W),
  },

  boxed: {
    font: 10.5,
    framed: true,
    table: 'grid',
    cell: [4, 5],
    totalRow: true,
    columns: (c) => goods(c, { n: 'S.No.', desc: 'Description of goods', hsn: 'HSN/SAC', taxable: 'Taxable value' }),
    header: (c, W, first) => framedHeader(c, W, false, first),
    footer: (c, W) => framedFooter(c, W, false),
  },

  'boxed-hsn': {
    // Products in larger, darker text: small thin rows were hard to read on a phone.
    font: 11,
    framed: true,
    table: 'grid',
    cell: [4, 5],
    totalRow: true,
    headDrop: 1,
    minFont: 9.5,
    columns: (c) => goods(c, { n: 'S.No.', desc: 'Description of goods', hsn: 'HSN/SAC', taxable: 'Taxable value' }),
    header: (c, W, first) => framedHeader(c, W, true, first),
    footer: (c, W) => framedFooter(c, W, true),
    css: `.ocw { margin-top: 3px; line-height: 0; }
      .items td { color: #111; font-weight: 500; } .hsn td { color: #111; }
      .oc { display: inline-block; vertical-align: top; padding: 1px 10px; border: 1px solid #fff; border-radius: 3px; background: #fff; color: var(--a); font-size: 9px; font-weight: 800; letter-spacing: 1px; line-height: ${LH}; white-space: nowrap; }`,
  },

  'four-address': {
    font: 11,
    table: 'filled',
    cell: [6, 7],
    columns: (c) => goods(c),
    header: (c, W, first) => stack(
      topBlock(c, W, { nameSize: 18, address: false }),
      rule(2, 10, 12),
      noteAgainst(c, W),
      first ? einvoiceBox(c, W) : null,
      cards(W, [partyCard(c, 'Bill from', c.from), partyCard(c, 'Bill to', c.bill)]),
      gap(10),
      cards(W, [partyCard(c, 'Ship from', c.dispatch), partyCard(c, 'Ship to', c.ship)]),
      gap(12),
    ),
    footer: (c, W) => standardFooter(c, W),
  },

  transport: {
    font: 11,
    table: 'filled',
    cell: [6, 7],
    columns: (c) => goods(c),
    header: (c, W, first) => {
      const inv = c.invoice;
      const rows: [string, string][] = [
        ['Mode', inv.transportMode || '—'],
        ['Vehicle no.', inv.vehicleNumber || '—'],
        ['Transporter', inv.transporterName || '—'],
        ['Distance', inv.distanceKm ? `${inv.distanceKm} km` : '—'],
        ['E-way bill no.', inv.ewbNumber || '—'],
        ...(hasDispatch(inv) ? [['Dispatch from', [inv.dispatchFrom, stateLine({ state: inv.dispatchState, pincode: inv.dispatchPincode })].filter((part) => part?.trim()).join(', ')] as [string, string]] : []),
      ];
      const qrW = first && c.einvoice ? 138 : 0;
      const cardW = W - (qrW ? qrW + 12 : 0);
      const half = Math.ceil(rows.length / 2);
      const colW = Math.floor((cardW - 22 - 16) / 2);
      const transport = stack(
        label(c, 'Transport details'),
        row([{ w: colW, b: kv(c, rows.slice(0, half), colW, { labelShare: 0.42, align: 'left' }) }, { w: cardW - 22 - 16 - colW, b: kv(c, rows.slice(half), cardW - 22 - 16 - colW, { labelShare: 0.42, align: 'left' }) }], 16),
      );
      const qr = einvoiceQr(c);
      const top = qrW
        ? {
          html: `<table class="cards"><tr><td class="pb" style="width:${cardW}px">${transport.html}</td><td class="cg"></td><td class="pb c" style="width:${qrW}px">${qr.html}</td></tr></table>`,
          h: Math.max(transport.h, qr.h) + 22,
        }
        : { html: `<div class="pb">${transport.html}</div>`, h: transport.h + 22 };
      return stack(
        topBlock(c, W, { nameSize: 18, details: details(c, false) }),
        rule(2, 10, 12),
        noteAgainst(c, W),
        top,
        first && c.einvoice ? stack(gap(6), einvoiceText(c, W)) : null,
        gap(12),
        cards(W, [partyCard(c, 'Bill to', c.bill), partyCard(c, 'Ship to', c.ship)]),
        gap(12),
      );
    },
    footer: (c, W) => standardFooter(c, W, { transport: false }),
  },

  service: {
    font: 11,
    table: 'filled',
    cell: [6, 7],
    columns: services,
    header: (c, W, first) => stack(
      topBlock(c, W, { nameSize: 18 }),
      rule(2, 10, 12),
      noteAgainst(c, W),
      first ? einvoiceBox(c, W) : null,
      cards(W, c.shipDiffers ? [partyCard(c, 'Client', c.bill), partyCard(c, 'Place of service', c.ship)] : [partyCard(c, 'Client', c.bill)]),
      gap(12),
    ),
    footer: (c, W) => standardFooter(c, W),
  },

  'service-simple': {
    font: 11,
    table: 'lined',
    cell: [7, 6],
    columns: () => [
      col.n(), col.desc('Description'), col.hsn('SAC'), col.taxable('Amount'), col.gst(), col.amount('Total'),
    ],
    header: (c, W, first) => {
      const rightW = 250;
      const leftW = W - rightW - 14;
      const left = stack(c.logo ? stack(logo(c, 140, 48), gap(6)) : null, seller(c, leftW, 17));
      return stack(
        row([{ w: leftW, b: left }, { w: rightW, b: stack(title(c, 'right', c.sale), gap(8), kv(c, details(c), rightW, { labelShare: 0.44 })) }], 14),
        rule(1, 12, 12),
        noteAgainst(c, W),
        first ? einvoiceBox(c, W) : null,
        party(c, 'Bill to', c.bill, W),
        gap(14),
      );
    },
    footer: (c, W) => standardFooter(c, W),
  },

  landscape: {
    font: 10.5,
    landscape: true,
    table: 'filled',
    cell: [5, 6],
    columns: wide,
    header: (c, W, first) => {
      const inv = c.invoice;
      const transport = inv.vehicleNumber || inv.ewbNumber || inv.transporterName;
      const transportCard = (w: number) => stack(label(c, 'Transport'), kv(c, [
        ['Mode', inv.transportMode],
        ['Vehicle no.', inv.vehicleNumber],
        ['Transporter', inv.transporterName],
        ['E-way bill', inv.ewbNumber ?? ''],
      ], w, { labelShare: 0.42, align: 'left' }));
      return stack(
        topBlock(c, W, { nameSize: 18, rightW: 260, details: details(c, false) }),
        rule(2, 8, 10),
        noteAgainst(c, W),
        first ? einvoiceBox(c, W) : null,
        cards(W, [partyCard(c, 'Bill to', c.bill), partyCard(c, 'Ship to', c.ship), ...(transport ? [transportCard] : [])]),
        gap(10),
      );
    },
    footer: (c, W) => {
      const leftW = Math.floor(W * 0.42);
      const signW = 190;
      const totalsW = W - leftW - signW - 48;
      const left = stack(
        countLine(c, leftW), gap(6), words(c, leftW),
        c.invoice.bank ? gap(8) : null, bankUpi(c, leftW),
        c.invoice.notes?.trim() ? gap(8) : null, notes(c, leftW),
      );
      return stack(gap(12), row([
        { w: leftW, b: left },
        { w: totalsW, b: totalsBlock(c, totalsW) },
        { w: signW, b: stack(sign(c, signW), gap(8), generated(c)), valign: 'bottom' },
      ], 24));
    },
  },
};

// ---------- Pages ----------

const tableCss = (style: Spec['table'], accent: string) => ({
  filled: `.items th { background: var(--a); color: #fff; } .items td { border-bottom: 1px solid #e3e6df; } .st td { border-top: 2px solid #d3d8cf; border-bottom: 0; }`,
  striped: `.items th { color: var(--a); border-bottom: 2px solid var(--a); } .items tr:nth-child(odd) td { background: #f4f6f2; } .items td { border-bottom: 1px solid #edf0ea; } .st td { border-top: 2px solid var(--a); background: #fff !important; }`,
  lined: `.items th { color: #111; border-top: 1px solid var(--a); border-bottom: 1px solid var(--a); letter-spacing: 1px; } .items td { border-bottom: 1px solid #e4e4e4; } .st td { border-top: 1px solid var(--a); border-bottom: 0; }`,
  grid: `.items th { background: ${accent}1f; color: #111; border-top: 1px solid #3a3f3c; border-bottom: 1px solid #3a3f3c; } .items th + th, .items td + td { border-left: 1px solid #3a3f3c; } .st td { border-top: 1px solid #3a3f3c; }`,
})[style];

/**
 * Black & white: every fill goes, headings and lines turn black. Same heights as the coloured look, so the
 * pages break where they would in colour: a filled heading gets its lines inside its padding, the total
 * bar's line takes 2 px of its padding.
 */
const plainCss = (style: Spec['table'], py: number) => `
  .items th { background: none; color: #111; }
  ${style === 'filled' ? `.items th { border-top: 1px solid #111; border-bottom: 1px solid #111; padding-top: ${Math.max(0, py - 1)}px; padding-bottom: ${Math.max(0, py - 1)}px; }` : ''}
  .gt.gb td { background: none; color: #111; border-top: 2px solid #111; padding-top: 4px; }
  .ft { background: none; } .ft .dt { color: #111; } .ft .cl { color: #6b7280; } .oc { background: none; border-color: #111; color: #111; }
  .band { background: none; border-top: 2px solid #111; border-radius: 0; }
  .pt { background: none; border-color: #c9cec6; }
  .tp { background: none; outline: 1px solid #c9cec6; outline-offset: -1px; }`;

/** Products page by page: [start, end) of each page. An empty last page holds the totals alone. */
function paginate(heights: number[], roomFirst: number, roomRest: number, summary: number, pageTotal: number) {
  const total = heights.reduce((sum, height) => sum + height, 0);
  if (total + summary <= roomFirst) return [[0, heights.length]] as [number, number][];
  const pages: [number, number][] = [];
  let start = 0;
  while (start < heights.length) {
    const perPage = (pages.length ? roomRest : roomFirst) - PAGE_NUMBER_SPACE - pageTotal;
    const rest = heights.slice(start).reduce((sum, height) => sum + height, 0);
    if (rest + summary <= perPage) {
      pages.push([start, heights.length]);
      return pages;
    }
    let end = start;
    let used = 0;
    while (end < heights.length && used + heights[end]! <= perPage) used += heights[end++]!;
    if (end === start) end = start + 1; // A very long description still gets its own page.
    pages.push([start, end]);
    start = end;
  }
  pages.push([heights.length, heights.length]); // The totals page: the header and the totals, no products table.
  return pages;
}

/** The invoice as printable HTML in its layout; `scale` is the phone's text size (1 = normal). */
export function renderInvoice(invoice: Invoice, brand: InvoiceBrand, scale = 1) {
  const layout = layoutOf(invoice.templateId);
  const spec = SPECS[layout.id] ?? SPECS.classic!;
  const picked = invoiceAccent(invoice);
  const plain = picked === PLAIN_INVOICE;
  const accent = plain ? '#111111' : picked;
  const sheet = spec.landscape ? SHEETS.landscape : SHEETS.portrait;
  const pad = spec.framed ? 24 : 28;
  const frame = spec.framed ? 2 : 0;
  const W = sheet.w - 2 * pad - frame;
  const pageHeight = sheet.h - 8;
  const f = spec.font;
  const [py, px] = spec.cell;
  const c = context(invoice, brand, { scale, font: f, width: W, accent });
  const cols = spec.columns(c);
  const lines = c.lines;

  // Column widths: each column as wide as its longest value (the header may wrap at its spaces); the
  // description gets the rest. Widths are fixed in the table, so the height estimate knows them exactly.
  // Large amounts or large phone text: the table's text gets smaller until the description keeps 170 px.
  const longestWord = (text: string) => Math.max(...text.split(/\s+/).map((word) => word.length));
  const headDrop = spec.headDrop ?? 2;
  const widthsAt = (size: number) => cols.map((column) => (column.flex ? 0 : Math.ceil(Math.max(
    longestWord(column.head) * (size - headDrop) * scale * 0.7,
    ...lines.map((line, index) => column.text(line, index + 1).length * size * scale * 0.6),
    column.sum ? column.sum(lines).length * size * scale * 0.66 : 0,
  ) + 2 * px + 4)));
  const fixedWidth = (list: number[]) => list.reduce((sum, width) => sum + width, 0);
  let tf = f;
  let widths = widthsAt(tf);
  while (W - fixedWidth(widths) < 170 && tf > (spec.minFont ?? 8)) widths = widthsAt((tf -= 0.5));
  const thF = tf - headDrop;
  const descWidth = Math.max(110, W - fixedWidth(widths));
  const colWidth = (index: number) => (cols[index]!.flex ? descWidth : widths[index]!);
  const textWidth = (index: number) => colWidth(index) - 2 * px - 2;
  const lineH = c.m.line(tf);
  // Only the description wraps; the other columns stay on one line (their width fits their longest value).
  const descIndex = cols.findIndex((column) => column.flex);
  const rowHeights = lines.map((line, index) => Math.max(lineH, descIndex < 0 ? 0 : c.m.h(cols[descIndex]!.text(line, index + 1), textWidth(descIndex), tf)) + 2 * py + 1);
  const headHeight = Math.max(...cols.map((column, k) => c.m.lines(column.head, textWidth(k), thF, true) * c.m.line(thF))) + 2 * py + 2;
  const sumRowHeight = lineH + 2 * py + 3;

  const firstHeader = spec.header(c, W, true);
  const restHeader = spec.header(c, W, false);
  const footer = spec.footer(c, W);
  const usable = pageHeight - 2 * pad - frame - 6;
  // A totals page that would not hold the whole header with the totals gets a one-line header instead.
  const brief: Block = (() => {
    const text = `${c.invoice.sellerName} · ${c.numberLabel} ${c.invoice.invoiceNumber || 'Draft'} · ${c.date}`;
    const block = { html: `<div class="b" style="padding:${spec.framed ? '6px' : '0 0 8px'};border-bottom:1px solid var(--a);margin-bottom:10px">${esc(text)}</div>`, h: c.m.h(text, W - 12, f, true) + (spec.framed ? 12 : 8) + 11 };
    return block;
  })();
  const summary = footer.h + (spec.totalRow ? sumRowHeight : 0);
  const pages = paginate(rowHeights, usable - firstHeader.h - headHeight, usable - restHeader.h - headHeight, summary, sumRowHeight);
  const multi = pages.length > 1;

  const align = (column: Col) => (column.align === 'r' ? 'r' : column.align === 'c' ? 'c' : '');
  const firstSum = Math.max(1, cols.findIndex((column) => column.sum));
  const sumRow = (text: string, pageLines: InvoiceLine[]) => `<tr class="st"><td colspan="${firstSum}">${esc(text)}</td>${cols.slice(firstSum).map((column) => `<td class="n ${align(column)}">${esc(column.sum?.(pageLines) ?? '')}</td>`).join('')}</tr>`;
  const table = (start: number, end: number, last: boolean, header: Block) => {
    const pageLines = lines.slice(start, end);
    const used = header.h + headHeight + rowHeights.slice(start, end).reduce((sum, height) => sum + height, 0)
      + (multi ? sumRowHeight : 0) + (last ? summary : 0);
    // Ruled layouts: the columns run down to the totals.
    const fill = spec.framed ? Math.floor(usable - (multi ? PAGE_NUMBER_SPACE : 0) - used - 4 - (scale - 1) * 40) : 0;
    return `<table class="items"><colgroup>${cols.map((_, k) => `<col style="width:${colWidth(k)}px">`).join('')}</colgroup>
      <tr>${cols.map((column) => `<th class="${align(column)}">${esc(column.head)}</th>`).join('')}</tr>
      ${pageLines.map((line, index) => `<tr>${cols.map((column) => `<td class="${column.flex ? 'd' : `n ${align(column)}`}">${esc(column.text(line, start + index + 1))}</td>`).join('')}</tr>`).join('')}
      ${fill > 4 ? `<tr class="fill">${cols.map((_, k) => `<td${k ? '' : ` style="height:${fill}px"`}></td>`).join('')}</tr>` : ''}
      ${multi ? sumRow(`Page ${pages.findIndex(([s]) => s === start) + 1} total`, pageLines) : ''}
      ${last && spec.totalRow ? sumRow('Total', lines) : ''}
    </table>`;
  };

  // The estimates, for checking them against a rendered page.
  const estimate = `<!--est header=${Math.round(firstHeader.h)} head=${Math.round(headHeight)} row=${Math.round(rowHeights[0] ?? 0)} footer=${Math.round(footer.h)}-->`;
  const body = estimate + pages.map(([start, end], index) => {
    const last = index === pages.length - 1;
    const header = !index ? firstHeader : last && end === start && restHeader.h + footer.h > usable - PAGE_NUMBER_SPACE ? brief : restHeader;
    const content = `${header.html}${end > start || !multi ? table(start, end, last, header) : ''}${last ? footer.html : ''}`;
    return `<div class="page${multi ? ' paged' : ''}">${spec.framed ? `<div class="frame">${content}</div>` : content}
      ${multi ? `<div class="page-no">Page ${index + 1} of ${pages.length}${last ? '' : ' · Continued on next page'}</div>` : ''}</div>`;
  }).join('');

  return `<!doctype html><html><head><meta charset="utf-8">${spec.landscape ? LANDSCAPE_MARK : ''}<title>${esc(invoice.invoiceNumber || 'Invoice')}</title><style>
  * { box-sizing: border-box; }
  @page { ${spec.landscape ? 'size: landscape; ' : ''}margin: 0; }
  html { -webkit-text-size-adjust: none; text-size-adjust: none; }
  body { margin: 0; font-family: Roboto, 'Segoe UI', Helvetica, Arial, sans-serif; font-size: ${f}px; line-height: ${LH}; color: #1c2420; --a: ${accent}; }
  .page { position: relative; min-height: ${pageHeight}px; padding: ${pad}px; break-after: page; page-break-after: always; }
  .page.paged { padding-bottom: ${pad + PAGE_NUMBER_SPACE}px; }
  .page:last-child { break-after: auto; page-break-after: auto; }
  .page-no { position: absolute; left: ${pad}px; right: ${pad}px; bottom: 14px; text-align: center; font-size: 9px; color: #6b7280; }
  .frame { border: 1px solid #3a3f3c; }
  .m { color: #5b6560; } .b { font-weight: 700; } .r { text-align: right; } .c { text-align: center; }
  .pre { white-space: pre-wrap; } .mono { font-family: monospace; word-break: break-all; }
  .lbl { font-size: 8px; font-weight: 700; letter-spacing: .8px; text-transform: uppercase; color: #6b7280; margin-bottom: 2px; }
  .sn { font-weight: 800; line-height: 1.2; margin-bottom: 2px; color: var(--a); }
  .dt { font-size: 12px; font-weight: 800; letter-spacing: 1.2px; color: var(--a); white-space: nowrap; }
  .cl { font-size: 8px; letter-spacing: .6px; color: #6b7280; margin-top: 2px; white-space: nowrap; }
  table { border-collapse: collapse; }
  .lay, .kv, .tot, .bxs, .items, .hsn, .cards { width: 100%; table-layout: fixed; }
  .lay td { vertical-align: top; padding: 0; }
  .kv td { padding: 1px 0; vertical-align: top; } .kv td + td { padding-left: 6px; }
  .tot td { padding: 2px 0; } .tot td.r { white-space: nowrap; text-align: right; }
  .gt td { font-weight: 800; padding: 6px 0; border-top: 2px solid var(--a); }
  .gt.gb td { background: var(--a); color: #fff; border-top: 0; padding: 6px 8px; }
  .bxs > tbody > tr > td { vertical-align: top; } .bxs > tbody > tr > td + td { border-left: 1px solid #3a3f3c; } .bxs.bt, .bt1 { border-top: 1px solid #3a3f3c; }
  .ft { background: var(--a); } .ft .dt, .ft .cl { color: #fff; }
  .items th { font-size: ${thF}px; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; padding: ${py}px ${px}px; text-align: left; vertical-align: bottom; }
  .items td { padding: ${py}px ${px}px; vertical-align: top; font-size: ${tf}px; }
  .items td.n { white-space: nowrap; } .items td.d { overflow-wrap: anywhere; word-break: break-word; }
  .items th.r, .items td.r { text-align: right; } .items th.c, .items td.c { text-align: center; }
  .items tr { break-inside: avoid; page-break-inside: avoid; }
  .st td { font-weight: 700; } .fill td { padding: 0; border-bottom: 0; }
  .hsn th, .hsn td { border: 1px solid #c9cec6; padding: 3px 4px; font-size: ${f}px; }
  .hsn th { font-size: 9.5px; font-weight: 700; background: #f3f4f0; text-align: left; } .hsn .r { text-align: right; white-space: nowrap; } .hsn .c { text-align: center; }
  .eb { border: 1px solid #d3d7cf; border-radius: 6px; padding: 6px 10px; margin-bottom: 10px; font-size: ${f - 1}px; }
  .na { padding: 6px 10px; margin-bottom: 8px; border-radius: 6px; background: #f1f2ec; font-weight: 600; font-size: ${f + 1}px; }
  .na0 { font-weight: 600; font-size: ${f + 1}px; }
  .sg { text-align: center; } .sgi { height: 52px; margin-top: 4px; display: flex; align-items: flex-end; justify-content: center; }
  .sgl { border-top: 1px solid #8a918c; font-size: 9px; }
  .cards { border-collapse: separate; border-spacing: 0; } .cards td { vertical-align: top; } .cards td.cg { width: 12px; }
  .pb { border: 1px solid #d9ddd3; border-radius: 6px; padding: 10px; }
  .pt { background: ${accent}12; border: 1px solid ${accent}2e; border-radius: 8px; padding: 10px; }
  .tp { background: ${accent}12; border-radius: 8px; padding: 8px 10px; }
  ${tableCss(spec.table, accent)}
  ${spec.css ?? ''}
  ${plain ? plainCss(spec.table, py) : ''}
  </style></head><body>${body}</body></html>`;
}
