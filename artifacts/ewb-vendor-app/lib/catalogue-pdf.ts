import { byGroup, formatInr, formatQuantity, groupKey, isServiceProduct, packingText, packQuantity, PLAIN_INVOICE, type Product, type ProductVariant } from '@/lib/domain';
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

/**
 * Variants made with "Make variants from options", split back into those options ("1/2, 3 mtr" →
 * Size 1/2, Length 3 mtr), so each option prints in its own column. Undefined when an option has no
 * name or any variant was typed or renamed by hand: then names print as typed. `complete`: every
 * pairing of the choices is a variant.
 */
function optionColumns(product: Product, variants: ProductVariant[]) {
  const options = (product.variantOptions ?? []).filter((option) => option.values.length);
  if (!variants.length || !options.length || options.some((option) => !option.name.trim())) return undefined;
  const rows: string[][] = [];
  for (const variant of variants) {
    const parts = variant.name.split(',').map((part) => part.replace(/\s+/g, ' ').trim());
    if (parts.length !== options.length) return undefined;
    if (!parts.every((part, at) => options[at]!.values.some((value) => value.trim().toLowerCase() === part.toLowerCase()))) return undefined;
    rows.push(parts);
  }
  const distinct = options.map((_, at) => new Set(rows.map((row) => row[at]!.toLowerCase())).size);
  const unique = new Set(rows.map((row) => row.join('\u0000').toLowerCase())).size;
  return { names: options.map((option) => option.name.trim()), rows, complete: unique === rows.length && unique === distinct.reduce((total, count) => total * count, 1) };
}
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

    // A one-rate product: what it comes in (Pack of 100 NOS · Box Pack of 500 NOS).
    const ownPacks = variants.length ? '' : packingText(product.packs, product.unit);
    if (ownPacks) {
      parts.push(`<div class="pk"><b>Packing</b> ${esc(ownPacks)}</div>`);
      h += 6 + m.h(`Packing ${ownPacks}`, textW, 12, 1.35);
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

    // Variants in a table: the options in their own columns (Size, Length…) or the name as typed, then
    // how many come in each pack (Pack, Box Pack…) and the rate. With no rates and no packs: tags.
    const columns = optionColumns(product, variants);
    const packNames = (product.packNames ?? []).filter((name) => variants.some((variant) => packQuantity(variant.packs, name) > 0));
    if (variants.length && (options.rates || packNames.length)) {
      const codes = variants.some((variant) => variant.itemCode?.trim());
      const rateCell = (variant: ProductVariant) => {
        const paise = rateOf(product, variant);
        return paise > 0 ? formatInr(paise) : '—';
      };
      const packCell = (variant: ProductVariant, name: string) => {
        const quantity = packQuantity(variant.packs, name);
        return quantity > 0 ? formatQuantity(quantity) : '—';
      };
      const rowH = (text: string, width: number) => Math.max(1, m.lines(text, width - 16, 12.5)) * m.line(12.5, 1.3) + 11;
      const noteH = (text: string | undefined, width: number) => (text ? Math.max(1, m.lines(text, width - 16, 11)) * m.line(11, 1.3) : 0);
      h += 10 + m.line(10.5, 1.3) + 11;
      // With packs a list stays in one table longer: its pack columns need the width.
      if (variants.length <= (packNames.length ? 24 : ONE_COLUMN_VARIANTS)) {
        const rateW = options.rates ? (packNames.length ? 104 : 120) : 0;
        const packW = 80;
        // Next to pack columns there is no room for an item code column: the code goes under the name.
        const codeBelow = codes && packNames.length > 0;
        const codeW = codes && !codeBelow ? 130 : 0;
        const heads = columns ? columns.names : ['Variant'];
        const cells = (variant: ProductVariant, index: number) => (columns ? columns.rows[index]! : [variant.name]);
        const cellW = (textW - rateW - codeW - packW * packNames.length) / heads.length;
        const last = heads.length - 1;
        const colgroup = `${heads.map(() => '<col>').join('')}${codeW ? `<col style="width:${codeW}px">` : ''}${packNames.map(() => `<col style="width:${packW}px">`).join('')}${rateW ? `<col style="width:${rateW}px">` : ''}`;
        const head = `${heads.map((name) => `<th>${esc(name)}</th>`).join('')}${codeW ? '<th>Item code</th>' : ''}${packNames.map((name) => `<th class="n">${esc(name)}</th>`).join('')}${rateW ? `<th class="r">Rate / ${esc(product.unit)}</th>` : ''}`;
        const row = (variant: ProductVariant, index: number) => {
          const code = codeBelow ? variant.itemCode?.trim() : '';
          return `<tr>${cells(variant, index).map((cell, at) => `<td>${esc(cell)}${at === last && code ? `<div class="ic">${esc(code)}</div>` : ''}</td>`).join('')}`
            + `${codeW ? `<td class="ic">${esc(variant.itemCode ?? '')}</td>` : ''}${packNames.map((name) => `<td class="n">${esc(packCell(variant, name))}</td>`).join('')}${rateW ? `<td class="r">${esc(rateCell(variant))}</td>` : ''}</tr>`;
        };
        parts.push(`<table class="vt"><colgroup>${colgroup}</colgroup><tr>${head}</tr>${variants.map(row).join('')}</table>`);
        h += variants.reduce((sum, variant, index) => sum + Math.max(...cells(variant, index).map((cell, at) => rowH(cell, cellW) + (at === last && codeBelow ? noteH(variant.itemCode?.trim(), cellW) : 0))), 0);
      } else {
        // Many variants: two halves side by side; options made from one or two in their own columns.
        // The item code and packs go on a line under the name.
        const split = Boolean(columns && columns.names.length <= 2);
        const heads = split ? columns!.names : ['Variant'];
        const cells = (variant: ProductVariant, index: number) => (split ? columns!.rows[index]! : [variant.name]);
        const half = Math.ceil(variants.length / 2);
        const rateW = options.rates ? 96 : 0;
        const cellW = (textW / 2 - rateW) / heads.length;
        const last = heads.length - 1;
        const note = (variant: ProductVariant) => [variant.itemCode?.trim(), packingText(variant.packs)].filter(Boolean).join(' · ');
        const halfCells = (index: number, first: boolean) => {
          const variant = variants[index];
          const sep = (at: number) => (first && !at ? ' class="sep"' : '');
          if (!variant) return heads.map((_, at) => `<td${sep(at)}></td>`).join('') + (rateW ? '<td class="r"></td>' : '');
          const below = note(variant);
          return cells(variant, index).map((cell, at) => `<td${sep(at)}>${esc(cell)}${at === last && below ? `<div class="ic">${esc(below)}</div>` : ''}</td>`).join('') + (rateW ? `<td class="r">${esc(rateCell(variant))}</td>` : '');
        };
        const height = (index: number) => {
          const variant = variants[index];
          if (!variant) return 0;
          return Math.max(...cells(variant, index).map((cell, at) => rowH(cell, cellW) + (at === last ? noteH(note(variant), cellW) : 0)));
        };
        const rows: string[] = [];
        for (let i = 0; i < half; i += 1) {
          rows.push(`<tr>${halfCells(i, false)}${halfCells(i + half, true)}</tr>`);
          h += Math.max(height(i), height(i + half));
        }
        const headCells = (first: boolean) => heads.map((name, at) => `<th${first && !at ? ' class="sep"' : ''}>${esc(name)}</th>`).join('') + (rateW ? '<th class="r">Rate</th>' : '');
        const cols = `${heads.map(() => '<col>').join('')}${rateW ? `<col style="width:${rateW}px">` : ''}`;
        parts.push(`<table class="vt"><colgroup>${cols}${cols}</colgroup><tr>${headCells(false)}${headCells(true)}</tr>${rows.join('')}</table>`);
      }
    } else if (columns && columns.complete) {
      // No rates, and every pairing is there: each option once with its choices (Size 1/2 3/4 1 · Length 3 mtr 6 mtr).
      columns.names.forEach((name, at) => {
        const values = [...new Set(columns.rows.map((row) => row[at]!))];
        parts.push(`<div class="tg"><span class="tl">${esc(name)}</span>${values.map((value) => `<span>${esc(value)}</span>`).join('')}</div>`);
        h += 10 + m.tagRows([name, ...values], textW, 12) * (m.line(12, 1.3) + 8 + 6);
      });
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
  .vt .n { text-align: right; white-space: nowrap; }
  .pk { margin-top: 6px; font-size: 12px; line-height: 1.35; color: #3a423e; } .pk b { color: #5b6560; margin-right: 6px; }
  .vt .r { text-align: right; white-space: nowrap; font-weight: 700; } .vt .sep { border-left: 1px solid #d9ddd3; }
  .ic { font-size: 11px; color: #6b7280; }
  .tg .tl { border: 0; padding-left: 0; font-weight: 700; color: #5b6560; }
  .tg { margin-top: 10px; } .tg span { display: inline-block; margin: 0 6px 6px 0; padding: 3px 8px; font-size: 12px; line-height: 1.3; border: 1px solid #d9ddd3; border-radius: 6px; }
  </style></head><body>${body}</body></html>`;
}
