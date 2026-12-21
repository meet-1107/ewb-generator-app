import { byGroup, formatInr, groupKey, isServiceProduct, PLAIN_INVOICE, type Product, type ProductVariant } from '@/lib/domain';
import { esc } from '@/lib/invoice-pdf/kit';

/**
 * The product catalogue: a PDF of the saved products (or services) to share on WhatsApp. The business's
 * logo and name on top; then each category, its sub categories, and every product with its photo, rate or
 * variant rates, description and details. Split into pages here (like the invoices), so a product is never
 * cut across two sheets and the on-screen preview shows the same pages as the PDF.
 */

/** Sheet in CSS px: expo-print prints 612 × 792 pt (816 × 1056 px). */
const SHEET_W = 816;
const SHEET_H = 1056;
const PAD = 40;
const INNER = SHEET_W - PAD * 2;
/** Room at the bottom of each sheet for "Page 1 of 3". */
const PAGE_NO = 26;
const PHOTO = 150;
const PHOTO_GAP = 20;
const LOGO_W = 110;
const HEAD_RIGHT = 220;
const INK = '#1c2420';
/** Variants listed in two columns side by side past this many, so a long list still fits a sheet. */
const ONE_COLUMN_VARIANTS = 8;

/** `phone`: the business's contact number, printed on every sheet so a buyer who gets the PDF can call. */
export type CatalogueFirm = { name: string; address: string; state: string; pincode: string; gstin: string; phone?: string };

/** A 10-digit Indian mobile as "+91 98765 43210"; any other number as typed. */
function contactNumber(phone?: string) {
  const typed = (phone ?? '').trim();
  const digits = typed.replace(/\D/g, '');
  const mobile = digits.length === 10 || (digits.length === 12 && digits.startsWith('91')) || (digits.length === 11 && digits.startsWith('0')) ? digits.slice(-10) : '';
  return /^[6-9]\d{9}$/.test(mobile) ? `+91 ${mobile.slice(0, 5)} ${mobile.slice(5)}` : typed;
}
export type CatalogueOptions = {
  firm: CatalogueFirm;
  /** The business logo (data URI). */
  logo?: string;
  /** The business's invoice colour; Black & white prints in ink. */
  accent?: string;
  /** Print rates, or only what each product is. */
  rates: boolean;
  /** Product id → photo (data URI). */
  photos: Record<string, string>;
  /** "21 Dec 2026": the day the rates are from. */
  date: string;
  /** Services instead of products. */
  services?: boolean;
  /** The phone's text size (see lib/documents textScale). */
  scale?: number;
};

/** Text height estimates, kept on the tall side so a sheet is never overfilled. */
function measure(scale: number) {
  const perLine = (width: number, size: number, bold: boolean) => Math.max(1, Math.floor((width / (size * scale * (bold ? 0.65 : 0.6))) * 0.92));
  const lines = (text: string | undefined | null, width: number, size: number, bold = false) => {
    const value = (text ?? '').trim();
    if (!value) return 0;
    return value.split('\n').reduce((count, part) => count + Math.max(1, Math.ceil(part.trim().length / perLine(width, size, bold))), 0);
  };
  return {
    lines,
    h: (text: string | undefined | null, width: number, size: number, lineHeight: number, bold = false) => lines(text, width, size, bold) * size * scale * lineHeight,
    line: (size: number, lineHeight: number) => size * scale * lineHeight,
    /** Rows of tags ("1/2, 3mtr") packed into `width`. */
    tagRows: (tags: string[], width: number, size: number) => {
      let rows = tags.length ? 1 : 0;
      let used = 0;
      for (const tag of tags) {
        const w = Math.min(width, tag.length * size * scale * 0.62 + 24);
        if (used && used + w > width) { rows += 1; used = 0; }
        used += w;
      }
      return rows;
    },
  };
}

/** `category` / `sub`: the heading's name, repeated ("continued") when its products run onto the next sheet. */
type Item = { kind: 'category' | 'sub' | 'product'; html: string; h: number; name?: string };

const rateOf = (product: Product, variant?: ProductVariant) => variant?.unitPricePaise ?? product.unitPricePaise;
const gstNote = (product: Product) => (!product.taxRate ? 'GST 0%' : product.rateIncludesTax ? `incl. GST ${product.taxRate}%` : `+ GST ${product.taxRate}%`);

/** The catalogue as printable HTML: `.page` sheets, like the invoices (lib/documents previewHtml shows them). */
export function renderCatalogue(products: Product[], options: CatalogueOptions) {
  const scale = options.scale ?? 1;
  const m = measure(scale);
  const accent = /^#[0-9a-f]{6}$/i.test(options.accent ?? '') && options.accent !== PLAIN_INVOICE ? options.accent! : INK;
  const sorted = [...products].sort(byGroup);
  const withPhotos = sorted.some((product) => options.photos[product.id]);
  // No product has a photo: the text takes the whole width.
  const textW = withPhotos ? INNER - PHOTO - PHOTO_GAP : INNER;
  const noun = options.services ? 'service' : 'product';
  const title = options.services ? 'Services' : 'Product catalogue';
  const { firm } = options;

  // ── Top of the first sheet: logo, firm, and the catalogue's title, date and count.
  const firmW = INNER - (options.logo ? LOGO_W + 16 : 0) - HEAD_RIGHT - 16;
  const stateLine = [firm.state, firm.pincode].filter((part) => part?.trim()).join(' ');
  const address = [firm.address.trim(), stateLine && !firm.address.includes(firm.pincode || '\u0000') ? stateLine : ''].filter(Boolean).join('\n');
  const count = `${sorted.length} ${noun}${sorted.length === 1 ? '' : 's'}`;
  const contact = contactNumber(firm.phone);
  const header: Item = {
    kind: 'category',
    html: `<table class="hd"><tr>
      ${options.logo ? `<td class="lg" style="width:${LOGO_W + 16}px"><img src="${esc(options.logo)}" alt=""></td>` : ''}
      <td><div class="fn">${esc(firm.name)}</div>${address ? `<div class="fa">${esc(address)}</div>` : ''}${firm.gstin ? `<div class="fa">GSTIN ${esc(firm.gstin)}</div>` : ''}${contact ? `<div class="fc">Contact ${esc(contact)}</div>` : ''}</td>
      <td style="width:${HEAD_RIGHT}px"><div class="ct">${esc(title.toUpperCase())}</div>${options.rates ? `<div class="cd">Rates as of ${esc(options.date)}</div>` : `<div class="cd">${esc(options.date)}</div>`}<div class="cd">${esc(count)}</div></td>
    </tr></table>`,
    h: Math.max(options.logo ? 80 : 0, m.h(firm.name, firmW, 22, 1.2, true) + 4 + m.h(address, firmW, 11.5, 1.4) + (firm.gstin ? 4 + m.line(11.5, 1.4) : 0) + (contact ? 6 + m.line(14, 1.3) : 0), m.line(14, 1.3) + 3 * (4 + m.line(11, 1.4)))
      + 14 + 3 + 18,
  };
  const running = {
    html: `<table class="rh"><tr><td>${esc(firm.name)}${contact ? ` · Contact <b>${esc(contact)}</b>` : ''}</td><td style="text-align:right">${esc(title)}</td></tr></table>`,
    h: m.line(10, 1.3) + 8 + 1 + 14,
  };

  // ── One product: photo on the left; name, codes, rate, description, details and variants on the right.
  const productItem = (product: Product): Item => {
    const service = isServiceProduct(product);
    const variants = product.variants ?? [];
    const photo = options.photos[product.id];
    const meta = [product.itemCode ? `Item code ${product.itemCode}` : '', `${service ? 'SAC' : 'HSN'} ${product.hsn}`, product.unit].filter(Boolean).join(' · ');
    let h = m.h(product.name, textW, 18, 1.25, true) + 3 + m.h(meta, textW, 11.5, 1.35);
    const parts: string[] = [`<div class="pn">${esc(product.name)}</div>`, `<div class="pm">${esc(meta)}</div>`];

    // Rate, or the lowest to the highest variant rate.
    if (options.rates) {
      const rates = (variants.length ? variants.map((variant) => rateOf(product, variant)) : [product.unitPricePaise]).filter((paise) => paise > 0);
      if (rates.length) {
        const low = Math.min(...rates);
        const high = Math.max(...rates);
        const price = low === high ? formatInr(low) : `${formatInr(low)} – ${formatInr(high)}`;
        parts.push(`<div class="rt">${esc(price)} <span>/ ${esc(product.unit)} · ${esc(gstNote(product))}</span></div>`);
        h += 6 + m.h(`${price} / ${product.unit} · ${gstNote(product)}`, textW, 16, 1.3, true);
      }
    }

    if (product.description?.trim()) {
      parts.push(`<div class="ds">${esc(product.description.trim())}</div>`);
      h += 6 + m.h(product.description, textW, 12.5, 1.4);
    }

    // Details (Brand, Material…), two to a row.
    const details = (product.attributes ?? []).filter((item) => item.name.trim() && item.value.trim());
    if (details.length) {
      const valueW = textW / 2 - 90 - 18;
      const rows: string[] = [];
      h += 8;
      for (let i = 0; i < details.length; i += 2) {
        const pair = details.slice(i, i + 2);
        rows.push(`<tr>${pair.map((item) => `<td class="k">${esc(item.name)}</td><td class="v">${esc(item.value)}</td>`).join('')}${pair.length < 2 ? '<td class="k"></td><td class="v"></td>' : ''}</tr>`);
        h += Math.max(...pair.map((item) => Math.max(m.lines(item.value, valueW, 11.5, true), m.lines(item.name, 82, 11.5)))) * m.line(11.5, 1.35) + 6;
      }
      parts.push(`<table class="dt"><colgroup><col style="width:90px"><col><col style="width:90px"><col></colgroup>${rows.join('')}</table>`);
    }

    // Variants: with their rates in a table, or as tags when rates are left out.
    if (variants.length && options.rates) {
      const codes = variants.some((variant) => variant.itemCode?.trim());
      const rateCell = (variant: ProductVariant) => {
        const paise = rateOf(product, variant);
        return paise > 0 ? formatInr(paise) : '—';
      };
      const nameCell = (variant: ProductVariant, inline: boolean) => `${esc(variant.name)}${inline && variant.itemCode?.trim() ? ` <span class="ic">· ${esc(variant.itemCode)}</span>` : ''}`;
      const rowH = (text: string, width: number) => Math.max(1, m.lines(text, width - 16, 12.5)) * m.line(12.5, 1.3) + 11;
      h += 10 + m.line(10.5, 1.3) + 11;
      if (variants.length <= ONE_COLUMN_VARIANTS) {
        const rateW = 120;
        const codeW = codes ? 130 : 0;
        const nameW = textW - rateW - codeW;
        parts.push(`<table class="vt"><colgroup><col>${codes ? `<col style="width:${codeW}px">` : ''}<col style="width:${rateW}px"></colgroup>
          <tr><th>Variant</th>${codes ? '<th>Item code</th>' : ''}<th class="r">Rate / ${esc(product.unit)}</th></tr>
          ${variants.map((variant) => `<tr><td>${nameCell(variant, false)}</td>${codes ? `<td class="ic">${esc(variant.itemCode ?? '')}</td>` : ''}<td class="r">${esc(rateCell(variant))}</td></tr>`).join('')}
        </table>`);
        h += variants.reduce((sum, variant) => sum + rowH(variant.name, nameW), 0);
      } else {
        const half = Math.ceil(variants.length / 2);
        const rateW = 96;
        const nameW = textW / 2 - rateW;
        const rows: string[] = [];
        for (let i = 0; i < half; i += 1) {
          const left = variants[i]!;
          const right = variants[i + half];
          rows.push(`<tr><td>${nameCell(left, true)}</td><td class="r">${esc(rateCell(left))}</td><td class="sep">${right ? nameCell(right, true) : ''}</td><td class="r">${right ? esc(rateCell(right)) : ''}</td></tr>`);
          const text = (variant?: ProductVariant) => (variant ? `${variant.name}${variant.itemCode ? ` · ${variant.itemCode}` : ''}` : '');
          h += Math.max(rowH(text(left), nameW), rowH(text(right), nameW));
        }
        parts.push(`<table class="vt"><colgroup><col><col style="width:${rateW}px"><col><col style="width:${rateW}px"></colgroup>
          <tr><th>Variant</th><th class="r">Rate</th><th class="sep">Variant</th><th class="r">Rate</th></tr>${rows.join('')}
        </table>`);
      }
    } else if (variants.length) {
      const tags = variants.map((variant) => variant.name);
      parts.push(`<div class="tg">${tags.map((tag) => `<span>${esc(tag)}</span>`).join('')}</div>`);
      h += 10 + m.tagRows(tags, textW, 12) * (m.line(12, 1.3) + 8 + 6);
    }

    const picture = !withPhotos ? '' : photo
      ? `<td style="width:${PHOTO + PHOTO_GAP}px"><img class="pi" src="${esc(photo)}" alt=""></td>`
      : `<td style="width:${PHOTO + PHOTO_GAP}px"><div class="pp">${esc(product.name.trim().charAt(0).toUpperCase())}</div></td>`;
    return {
      kind: 'product',
      html: `<div class="pr"><table><tr>${picture}<td>${parts.join('')}</td></tr></table></div>`,
      h: Math.max(withPhotos ? PHOTO : 0, h) + 28 + 1,
    };
  };

  // ── Categories, their sub categories (shown when a category has more than one, or the one has a name), products.
  const items: Item[] = [];
  const groups = new Map<string, Product[]>();
  for (const product of sorted) {
    const key = groupKey(product.category);
    groups.set(key, [...(groups.get(key) ?? []), product]);
  }
  const named = [...groups.keys()].some(Boolean);
  for (const [key, list] of groups) {
    if (named) {
      const name = key ? list[0]!.category!.trim() : `No category`;
      const amount = `${list.length} ${noun}${list.length === 1 ? '' : 's'}`;
      items.push({ kind: 'category', name, html: `<div class="cat"><span>${esc(amount)}</span>${esc(name)}</div>`, h: 18 + m.line(14, 1.3) + 16 });
    }
    const subs = new Map<string, Product[]>();
    for (const product of list) {
      const sub = groupKey(product.subCategory);
      subs.set(sub, [...(subs.get(sub) ?? []), product]);
    }
    const showSubs = subs.size > 1 || [...subs.keys()].some(Boolean);
    for (const [sub, subList] of subs) {
      const subName = sub ? subList[0]!.subCategory!.trim() : 'Others';
      if (showSubs) items.push({ kind: 'sub', name: subName, html: `<div class="sub">${esc(subName)}</div>`, h: 8 + m.line(12.5, 1.3) + 9 });
      for (const product of subList) items.push(productItem(product));
    }
  }

  // ── Sheets: a heading always goes with the product below it; a sheet that starts inside a category
  // repeats its name (and its sub category's), marked "continued".
  const room = SHEET_H - PAD * 2 - PAGE_NO;
  const pages: Item[][] = [[header]];
  let used = header.h;
  let inCategory: Item | undefined;
  let inSub: Item | undefined;
  const continued = (heading: Item): Item => ({
    ...heading,
    html: heading.kind === 'category'
      ? `<div class="cat"><span>continued</span>${esc(heading.name ?? '')}</div>`
      : `<div class="sub">${esc(heading.name ?? '')} <span class="co">· continued</span></div>`,
  });
  items.forEach((item, index) => {
    if (item.kind === 'category') { inCategory = item; inSub = undefined; }
    if (item.kind === 'sub') inSub = item;
    let needed = item.h;
    if (item.kind !== 'product') {
      for (let next = index + 1; next < items.length; next += 1) {
        needed += items[next]!.h;
        if (items[next]!.kind === 'product') break;
      }
    }
    const page = pages[pages.length - 1]!;
    const fresh = page.length === (pages.length === 1 ? 1 : 0);
    if (!fresh && used + needed > room) {
      pages.push([]);
      used = running.h;
      const repeat = [item.kind !== 'category' ? inCategory : undefined, item.kind === 'product' ? inSub : undefined].filter((heading): heading is Item => Boolean(heading));
      for (const heading of repeat) {
        pages[pages.length - 1]!.push(continued(heading));
        used += heading.h;
      }
    }
    pages[pages.length - 1]!.push(item);
    used += item.h;
  });

  const multi = pages.length > 1;
  const body = pages.map((page, index) => `<div class="page">${index ? running.html : ''}${page.map((item) => item.html).join('')}${multi ? `<div class="page-no">Page ${index + 1} of ${pages.length}</div>` : ''}</div>`).join('');
  const tint = `${accent}14`;

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(`${firm.name} – ${title}`)}</title><style>
  * { box-sizing: border-box; }
  @page { margin: 0; }
  html { -webkit-text-size-adjust: none; text-size-adjust: none; }
  body { margin: 0; font-family: Roboto, 'Segoe UI', Helvetica, Arial, sans-serif; font-size: 12.5px; line-height: 1.4; color: ${INK}; --a: ${accent}; }
  .page { position: relative; min-height: ${SHEET_H}px; padding: ${PAD}px ${PAD}px ${PAD + PAGE_NO}px; break-after: page; page-break-after: always; }
  .page:last-child { break-after: auto; page-break-after: auto; }
  .page-no { position: absolute; left: ${PAD}px; right: ${PAD}px; bottom: 16px; text-align: center; font-size: 9px; color: #6b7280; }
  table { border-collapse: collapse; width: 100%; table-layout: fixed; }
  td, th { vertical-align: top; padding: 0; }
  .hd { border-bottom: 3px solid var(--a); margin-bottom: 18px; } .hd td { padding-bottom: 14px; }
  .lg img { display: block; max-width: ${LOGO_W}px; max-height: 80px; }
  .fn { font-size: 22px; font-weight: 800; line-height: 1.2; color: var(--a); }
  .fa { font-size: 11.5px; line-height: 1.4; color: #5b6560; white-space: pre-wrap; margin-top: 4px; }
  .fc { font-size: 14px; font-weight: 800; line-height: 1.3; color: ${INK}; margin-top: 6px; }
  .rh b { color: ${INK}; }
  .ct { font-size: 14px; font-weight: 800; line-height: 1.3; letter-spacing: 1.6px; color: var(--a); text-align: right; }
  .cd { font-size: 11px; line-height: 1.4; color: #5b6560; text-align: right; margin-top: 4px; }
  .rh { margin-bottom: 14px; border-bottom: 1px solid #d9ddd3; } .rh td { font-size: 10px; line-height: 1.3; color: #5b6560; padding-bottom: 8px; }
  .cat { margin-top: 18px; padding: 8px 12px; background: ${tint}; border-left: 4px solid var(--a); font-size: 14px; line-height: 1.3; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: var(--a); }
  .cat span { float: right; font-size: 10.5px; font-weight: 600; letter-spacing: 0; text-transform: none; color: #5b6560; }
  .sub .co { font-weight: 600; color: #6b7280; }
  .sub { margin-top: 8px; padding: 4px 12px 4px; font-size: 12.5px; line-height: 1.3; font-weight: 700; color: #3a423e; border-bottom: 1px solid #d9ddd3; }
  .pr { padding: 14px 0; border-bottom: 1px solid #e3e6df; break-inside: avoid; page-break-inside: avoid; }
  .pi { display: block; width: ${PHOTO}px; height: ${PHOTO}px; object-fit: contain; background: #f6f7f4; border: 1px solid #e3e6df; border-radius: 10px; }
  .pp { width: ${PHOTO}px; height: ${PHOTO}px; line-height: ${PHOTO}px; text-align: center; font-size: 56px; font-weight: 800; color: #b3b9b4; background: #f1f3ee; border-radius: 10px; }
  .pn { font-size: 18px; font-weight: 800; line-height: 1.25; }
  .pm { font-size: 11.5px; line-height: 1.35; color: #5b6560; margin-top: 3px; }
  .rt { margin-top: 6px; font-size: 16px; font-weight: 800; line-height: 1.3; color: var(--a); }
  .rt span { font-size: 11px; font-weight: 600; color: #5b6560; }
  .ds { margin-top: 6px; white-space: pre-wrap; color: #3a423e; }
  .dt { margin-top: 8px; } .dt td { padding: 3px 0; font-size: 11.5px; line-height: 1.35; } .dt .k { color: #6b7280; padding-right: 8px; } .dt .v { font-weight: 600; padding-right: 18px; overflow-wrap: anywhere; }
  .vt { margin-top: 10px; border: 1px solid #d9ddd3; }
  .vt th { font-size: 10.5px; line-height: 1.3; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; color: #5b6560; background: #f3f4f0; padding: 5px 8px; text-align: left; }
  .vt td { font-size: 12.5px; line-height: 1.3; padding: 5px 8px; border-top: 1px solid #e3e6df; overflow-wrap: anywhere; }
  .vt .r { text-align: right; white-space: nowrap; font-weight: 700; } .vt .sep { border-left: 1px solid #d9ddd3; }
  .ic { font-size: 11px; color: #6b7280; }
  .tg { margin-top: 10px; } .tg span { display: inline-block; margin: 0 6px 6px 0; padding: 3px 8px; font-size: 12px; line-height: 1.3; border: 1px solid #d9ddd3; border-radius: 6px; }
  </style></head><body>${body}</body></html>`;
}
