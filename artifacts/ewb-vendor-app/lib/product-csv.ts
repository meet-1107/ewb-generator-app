/**
 * Many products at once from a CSV file: the ready format to fill in, reading a file (from Excel, Google Sheets or
 * another billing app), and what it would add or change, checked by the product form's own rules.
 * Pure. The web app has the same file (src/webapp/product-csv.ts there): change both.
 */
import { GST_RATES, matchUqc, uid, type Product as SavedProduct } from './domain';

export type CsvVariant = { id: string; name: string; itemCode?: string; unitPricePaise?: number; packs?: { name: string; quantity: number }[]; stock?: number; minStock?: number; purchasePricePaise?: number };
export type CsvProduct = SavedProduct & {
  itemCode?: string; category?: string; subCategory?: string; description?: string; purchasePricePaise?: number;
  stock?: number; minStock?: number; variants?: CsvVariant[]; firms?: string[]; photoAt?: string;
};

/** Said to the user as it is. */
export class CsvError extends Error {}

export const MAX_CSV_ROWS = 2000;
export const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_VARIANTS = 50;

type Field = 'name' | 'variant' | 'sku' | 'hsn' | 'unit' | 'tax' | 'rate' | 'includes' | 'purchase' | 'stock' | 'minimum' | 'category' | 'subCategory' | 'description' | 'kind';

/** The ready format's columns, in order. `needed`: a product cannot be added without it. */
export const CSV_COLUMNS: { field: Field; header: string; needed?: boolean; help: string }[] = [
  { field: 'name', header: 'Product name', needed: true, help: 'Same name in every row of its varieties' },
  { field: 'variant', header: 'Variant', help: 'Size, colour or variety, e.g. Red L' },
  { field: 'sku', header: 'SKU', help: 'Your item code' },
  { field: 'hsn', header: 'HSN code', needed: true, help: '4, 6 or 8 digits. SAC code for a service' },
  { field: 'unit', header: 'Unit', help: 'PCS, KGS, MTR, BOX… Empty: NOS' },
  { field: 'tax', header: 'GST %', help: '0, 3, 5, 12, 18, 28 or 40' },
  { field: 'rate', header: 'Rate', help: 'Your sale rate' },
  { field: 'includes', header: 'Rate includes GST', help: 'Yes or No. Empty: No' },
  { field: 'purchase', header: 'Purchase price', help: 'What you buy it at, without GST' },
  { field: 'stock', header: 'Stock', help: 'How many you have now' },
  { field: 'minimum', header: 'Minimum stock', help: 'Low stock is shown at this number' },
  { field: 'category', header: 'Category', help: 'e.g. Clothing' },
  { field: 'subCategory', header: 'Sub category', help: 'e.g. T-Shirts' },
  { field: 'description', header: 'Description', help: 'Shown in your catalogue' },
];

/** Rows whose name starts like this are the format's own examples: never added. */
const SAMPLE = /^\s*sample\s*[-–:]/i;
const SAMPLES = [
  ['Sample - Cotton T-Shirt', 'Red L', 'TS-RED-L', '610910', 'PCS', '5', '299', 'No', '180', '40', '10', 'Clothing', 'T-Shirts', 'Round neck'],
  ['Sample - Cotton T-Shirt', 'Blue L', 'TS-BLUE-L', '610910', 'PCS', '5', '319', 'No', '190', '25', '10', 'Clothing', 'T-Shirts', ''],
  ['Sample - LED Bulb 9 W', '', 'LED-9W', '8539', 'NOS', '18', '120', 'Yes', '70', '200', '50', 'Lights', '', ''],
  ['Sample - Installation Service', '', '', '9987', 'OTH', '18', '500', 'No', '', '', '', 'Services', '', ''],
];

export const TEMPLATE_FILE = 'products-format.csv';
const cell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
/** The ready format: the headers and a few example rows. The mark in front makes Excel read ₹ and Hindi right. */
export const csvTemplate = () => `\ufeff${[CSV_COLUMNS.map((column) => column.header), ...SAMPLES].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;

/** Other names of each column, as headerKey() makes them. */
const HEADERS: Record<Field, string[]> = {
  name: ['productname', 'name', 'product', 'itemname', 'item', 'items', 'products', 'particulars', 'particular', 'productservicename', 'productservice', 'nameofproduct', 'nameofitem', 'servicename', 'goodsname', 'descriptionofgoods', 'stockitem'],
  variant: ['variant', 'variants', 'variantname', 'variety', 'varieties', 'varietyname', 'variation', 'variations', 'option', 'size', 'sizes', 'colour', 'color', 'shade'],
  sku: ['sku', 'skucode', 'skuno', 'skunumber', 'skuid', 'itemcode', 'productcode', 'code', 'itemno', 'itemnumber', 'itemsku', 'productsku', 'variantsku', 'articleno', 'articlenumber', 'articlecode', 'partno', 'partnumber', 'itemcodesku'],
  hsn: ['hsncode', 'hsn', 'hsnsac', 'hsnsaccode', 'saccode', 'sac', 'hsnno', 'hsnnumber', 'hsncodeno', 'hsnorsac', 'hsnorsaccode', 'hsnsacno'],
  unit: ['unit', 'units', 'uom', 'uqc', 'unitofmeasure', 'unitofmeasurement', 'measuringunit', 'baseunit', 'primaryunit', 'per'],
  tax: ['gstpercent', 'gst', 'gstrate', 'gstratepercent', 'tax', 'taxrate', 'taxpercent', 'taxratepercent', 'gstpercentage', 'taxpercentage', 'igst', 'igstpercent', 'igstrate', 'gstper', 'gsttax', 'gstslab'],
  rate: ['rate', 'price', 'saleprice', 'salesprice', 'sellingprice', 'sellingrate', 'salerate', 'salesrate', 'unitprice', 'productprice', 'itemprice', 'unitrate', 'productrate', 'itemrate', 'variantprice', 'raters', 'pricers', 'rateinrs', 'priceinrs'],
  includes: ['rateincludesgst', 'priceincludesgst', 'priceincludestax', 'rateincludestax', 'includesgst', 'includestax', 'gstincluded', 'taxincluded', 'inclusivegst', 'inclusiveofgst', 'inclusiveoftax', 'inclusive', 'taxtype', 'gsttype', 'ratetype', 'pricetype', 'salepricetype'],
  purchase: ['purchaseprice', 'purchaserate', 'costprice', 'cost', 'costrate', 'buyingprice', 'buyingrate', 'buyprice', 'buyrate', 'costperitem', 'purchasecost'],
  stock: ['stock', 'stockinhand', 'openingstock', 'currentstock', 'stockquantity', 'stockqty', 'instock', 'qty', 'quantity', 'openingqty', 'openingquantity', 'openingstockquantity', 'availablestock', 'availableqty', 'availablequantity', 'closingstock', 'inventory', 'inventoryqty', 'qtyinhand'],
  minimum: ['minimumstock', 'minstock', 'minimumstockquantity', 'minstockquantity', 'minqty', 'minimumqty', 'minimumquantity', 'reorderlevel', 'reorderpoint', 'reorderqty', 'lowstock', 'lowstockalert', 'alertqty', 'lowstocklevel'],
  category: ['category', 'productcategory', 'itemcategory', 'maincategory', 'group', 'itemgroup', 'productgroup', 'stockgroup', 'categoryname'],
  subCategory: ['subcategory', 'subgroup', 'productsubcategory', 'itemsubcategory', 'subcategoryname'],
  description: ['description', 'details', 'productdescription', 'itemdescription', 'productdetails'],
  kind: ['type', 'kind', 'producttype', 'itemtype', 'goodsorservice', 'goodsservice', 'productorservice'],
};
const FIELD_OF = new Map((Object.entries(HEADERS) as [Field, string[]][]).flatMap(([field, names]) => names.map((name) => [name, field] as const)));
const headerKey = (text: string) => text.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/%/g, 'percent').replace(/[^a-z0-9]/g, '');

// ---- the file's text --------------------------------------------------------------------------------------------

/** Bytes 0x80–0x9f of Windows-1252, in which Excel saves a plain "CSV (Comma delimited)". */
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/** UTF-8 to text; null when the bytes are not UTF-8. */
function utf8(bytes: Uint8Array): string | null {
  const parts: string[] = [];
  let codes: number[] = [];
  for (let at = 0; at < bytes.length;) {
    const first = bytes[at]!;
    const more = first < 0x80 ? 0 : first >= 0xc2 && first < 0xe0 ? 1 : first >= 0xe0 && first < 0xf0 ? 2 : first >= 0xf0 && first < 0xf5 ? 3 : -1;
    if (more < 0 || at + more >= bytes.length) return null;
    let code = more === 0 ? first : first & (0x3f >> more);
    for (let next = 1; next <= more; next += 1) {
      const byte = bytes[at + next]!;
      if ((byte & 0xc0) !== 0x80) return null;
      code = (code << 6) | (byte & 0x3f);
    }
    codes.push(code);
    at += more + 1;
    if (codes.length >= 4096) {
      parts.push(String.fromCodePoint(...codes));
      codes = [];
    }
  }
  return parts.join('') + String.fromCodePoint(...codes);
}

/** A chosen file's text, whatever Excel or Google Sheets saved it as. Throws CsvError for a file that is not a CSV. */
export function csvText(bytes: Uint8Array): string {
  if (!bytes.length) throw new CsvError('This file is empty.');
  if (bytes.length > MAX_CSV_BYTES) throw new CsvError('This file is too large. Choose a CSV file under 5 MB.');
  const starts = (...mark: number[]) => mark.every((byte, index) => bytes[index] === byte);
  // .xlsx is a zip, .xls an old Office file.
  if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0xd0, 0xcf, 0x11, 0xe0)) throw new CsvError('This is an Excel file. In Excel, choose File, then Save as, then CSV, and choose that file here.');
  if (starts(0x25, 0x50, 0x44, 0x46) || starts(0xff, 0xd8, 0xff) || starts(0x89, 0x50, 0x4e, 0x47)) throw new CsvError('This is not a CSV file. Choose the file you filled in and saved as CSV.');
  if (starts(0xff, 0xfe) || starts(0xfe, 0xff)) {
    const low = bytes[0] === 0xff ? 0 : 1;
    let text = '';
    for (let at = 2; at + 1 < bytes.length; at += 2) text += String.fromCharCode(bytes[at + low]! | (bytes[at + 1 - low]! << 8));
    return text;
  }
  const body = starts(0xef, 0xbb, 0xbf) ? bytes.subarray(3) : bytes;
  const text = utf8(body);
  if (text !== null) return text;
  let plain = '';
  for (const byte of body) plain += byte >= 0x80 && byte < 0xa0 ? CP1252[byte - 0x80] : String.fromCharCode(byte);
  return plain;
}

/** What separates the cells: whichever of these the header line has most of, outside quotes. */
function separatorOf(line: string) {
  const bare = line.replace(/"[^"]*"/g, '');
  return [',', ';', '\t', '|'].map((mark) => ({ mark, count: bare.split(mark).length })).sort((a, b) => b.count - a.count)[0]!.mark;
}

/** The file's rows of cells, blank ones too, so that a row's place is its row number in Excel. */
export function csvCells(text: string): string[][] {
  let body = text.replace(/^\ufeff/, '');
  // Excel's own first line naming the separator.
  const named = /^sep=(.)\r?\n/i.exec(body);
  if (named) body = body.slice(named[0].length);
  const separator = named?.[1] ?? separatorOf(body.split(/\r?\n|\r/).find((line) => line.trim()) ?? '');
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let at = 0; at < body.length; at += 1) {
    const char = body[at]!;
    if (quoted) {
      if (char !== '"') value += char;
      else if (body[at + 1] === '"') { value += '"'; at += 1; } else quoted = false;
    } else if (char === '"' && !value.trim()) { quoted = true; value = ''; } else if (char === separator) { row.push(value); value = ''; } else if (char === '\n' || char === '\r') {
      if (char === '\r' && body[at + 1] === '\n') at += 1;
      rows.push([...row, value]);
      row = [];
      value = '';
    } else value += char;
  }
  if (value || row.length) rows.push([...row, value]);
  // The line naming the separator is row 1 in Excel.
  return named ? [[], ...rows] : rows;
}

// ---- the rows ---------------------------------------------------------------------------------------------------

export type CsvRow = { row: number } & Partial<Record<Field, string>>;
export type CsvFile = {
  rows: CsvRow[];
  /** The columns found, as the format names them, and those of the file that are not used. */
  found: string[];
  unused: string[];
  /** Example rows of the format, left out. */
  samples: number;
};

const clean = (value: string | undefined) => (value ?? '').replace(/\s+/g, ' ').trim().replace(/^'(?=\S)/, '');

/** The product rows of a CSV's text. Throws CsvError when it has no header row, or no or too many products. */
export function readCsv(text: string): CsvFile {
  const cells = csvCells(text);
  const headerAt = cells.slice(0, 15).findIndex((row) => {
    const fields = new Set(row.map((name) => FIELD_OF.get(headerKey(name))).filter(Boolean));
    return fields.has('name') && fields.size >= 2;
  });
  if (headerAt < 0) throw new CsvError('The column names were not found. The first row must have names such as Product name, HSN code and Rate. Use the ready format.');
  const header = cells[headerAt]!;
  const columns = header.map((name) => FIELD_OF.get(headerKey(name)));
  // Only the variant may be in several columns (Size and Colour): elsewhere the first counts.
  const used = columns.map((field, index) => Boolean(field) && (field === 'variant' || columns.indexOf(field) === index));
  // "Rate (incl. GST)" says it for every row.
  const rateHeader = header[columns.indexOf('rate')] ?? '';
  const inclusive = /incl|with\s+(gst|tax)/i.test(rateHeader) && !/excl|without/i.test(rateHeader) && !columns.includes('includes');
  const rows: CsvRow[] = [];
  let samples = 0;
  let above = '';
  for (let index = headerAt + 1; index < cells.length; index += 1) {
    const row: CsvRow = { row: index + 1 };
    cells[index]!.forEach((raw, column) => {
      const field = columns[column];
      const value = clean(raw);
      if (!field || !used[column] || !value) return;
      row[field] = field === 'variant' && row.variant ? `${row.variant}, ${value}` : value;
    });
    if (Object.keys(row).length === 1) continue;
    // Only a variant's row may leave the name out: it is the product of the row above.
    if (!row.name && row.variant && above) row.name = above;
    above = row.name ?? '';
    if (SAMPLE.test(row.name ?? '')) {
      samples += 1;
      continue;
    }
    if (inclusive && row.rate) row.includes = 'yes';
    rows.push(row);
  }
  if (!rows.length) throw new CsvError(samples ? 'This file has only the example rows. Write your products under the column names, save it and choose it again.' : 'This file has no products under the column names.');
  if (rows.length > MAX_CSV_ROWS) throw new CsvError(`This file has ${rows.length} rows. Up to ${MAX_CSV_ROWS} go in one file: make two files of it.`);
  return {
    rows,
    found: CSV_COLUMNS.filter((column) => columns.includes(column.field)).map((column) => column.header),
    unused: header.map(clean).filter((name, index) => name && !used[index]),
    samples,
  };
}

// ---- what it would do -------------------------------------------------------------------------------------------

const key = (value?: string) => (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const BAD = Number.NaN;
/** A number as written ("1,250.50", "₹ 299/-"): undefined when empty, NaN when it is not one. */
function numberIn(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const bare = text.replace(/₹|\brs\b\.?|\binr\b|\/-?$/gi, '').replace(/\s/g, '');
  // "12,50" is not a thousands comma: better asked than read as 1250.
  if (/,\d{1,2}$/.test(bare)) return BAD;
  const plain = bare.replace(/,/g, '');
  return /^(\d+\.?\d*|\.\d+)$/.test(plain) && Number(plain) <= 999_999_999 ? Number(plain) : BAD;
}
const paiseIn = (text: string | undefined) => {
  const value = numberIn(text);
  return value === undefined ? undefined : Math.round(value * 100);
};
const quantityIn = (text: string | undefined) => {
  const value = numberIn(text);
  return value === undefined ? undefined : Math.round(value * 1000) / 1000;
};
/** "18", "18%", "GST 18%"; 0.18 is how Excel may save 18%. */
function taxIn(text: string | undefined): number | undefined {
  if (!text) return undefined;
  if (/^(exempt(ed)?|nil|nil rated|none|no gst)$/i.test(text)) return 0;
  const numbers = text.replace(/,/g, '').match(/\d*\.?\d+/g) ?? [];
  if (numbers.length !== 1) return BAD;
  const value = Number(numbers[0]);
  return Math.round((value > 0 && value < 1 ? value * 100 : value) * 100) / 100;
}
const yesNo = (text: string | undefined) => (!text ? undefined : /^(y|yes|true|1|incl|with(?!out)|haan|ha$)/i.test(text) ? true : /^(n|no|false|0|excl|without|nahi)/i.test(text) ? false : null);
const kindIn = (text: string | undefined) => (/^serv/i.test(text ?? '') ? 'service' : /^(goods?|product|item|stock|inventory)/i.test(text ?? '') ? 'goods' : undefined);

const UNIT_WORDS: Record<string, string> = {
  NO: 'NOS', NUMBER: 'NOS', NUMBERS: 'NOS', PIECE: 'PCS', PIECES: 'PCS', KILO: 'KGS', KILOS: 'KGS', KILOGRAM: 'KGS', KILOGRAMS: 'KGS', GM: 'GMS', GRAM: 'GMS', GRAMS: 'GMS', GRM: 'GMS', G: 'GMS',
  LITRE: 'LTR', LITRES: 'LTR', LITER: 'LTR', LITERS: 'LTR', LT: 'LTR', LTS: 'LTR', L: 'LTR', ML: 'MLT', METER: 'MTR', METERS: 'MTR', METRE: 'MTR', METRES: 'MTR', M: 'MTR', CM: 'CMS', TONNE: 'TON', TONNES: 'TON', TONS: 'TON', MT: 'MTS',
  DOZEN: 'DOZ', DOZENS: 'DOZ', PAIR: 'PRS', PAIRS: 'PRS', PR: 'PRS', BOXES: 'BOX', PACK: 'PAC', PACKS: 'PAC', PACKET: 'PAC', PACKETS: 'PAC', PKT: 'PAC', BAGS: 'BAG', BOTTLE: 'BTL', BOTTLES: 'BTL', ROLL: 'ROL', ROLLS: 'ROL', SETS: 'SET',
  SQFT: 'SQF', SQUAREFEET: 'SQF', SFT: 'SQF', SQMTR: 'SQM', SQMT: 'SQM', SQUAREMETER: 'SQM', SQYD: 'SQY', BUNDLE: 'BDL', BUNDLES: 'BDL', CARTON: 'CTN', CARTONS: 'CTN', TUBE: 'TUB', TUBES: 'TUB', TABLET: 'TBS', TABLETS: 'TBS', DRUMS: 'DRM', DRUM: 'DRM', CANS: 'CAN',
  UNITS: 'UNT', QUINTAL: 'QTL', YARD: 'YDS', YARDS: 'YDS', OTHER: 'OTH', OTHERS: 'OTH', SERVICE: 'OTH', JOB: 'OTH',
};
function unitIn(text: string): string | undefined {
  const word = text.toUpperCase().replace(/[^A-Z]/g, '');
  // "PCS – Pieces", as the app's own list shows it.
  const first = text.toUpperCase().split(/[^A-Z]+/).find(Boolean) ?? '';
  return matchUqc(word) ?? UNIT_WORDS[word] ?? (first !== word && first.length === 3 ? matchUqc(first) : undefined);
}
/** Excel turns a size such as 1/2 or 3/4 into a date. */
const isDate = (text: string | undefined) => /^(\d{1,2}[-/ ][a-z]{3}([-/ ]\d{2,4})?|[a-z]{3}[-/ ]\d{2,4})$/i.test(text ?? '') && /jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/i.test(text ?? '');

export type CsvOptions = {
  /** The products of the firm they go into. */
  existing: CsvProduct[];
  /** The firm (GSTIN) new products go into. */
  firm: string;
  /** Whether stock is read: false when the plan has none. */
  stock: boolean;
  /** What saved bills did to the stock of each product and variant (stockMoves): taken back out of the stock written. */
  moves?: Map<string, number>;
  /** GST rate of new products the file gives none. */
  taxRate: number;
  /** A product saved with the same name: left as it is, or given what the file says. */
  update: boolean;
};
export type CsvProblem = { row: number; name: string; text: string };
export type CsvPlan = {
  fresh: CsvProduct[];
  updated: CsvProduct[];
  /** Saved already, and left as they are. */
  same: string[];
  /** What keeps a product out. */
  problems: CsvProblem[];
  /** Read, but worth a look: the same remark once, with its rows. */
  notes: { text: string; rows: number[] }[];
  /** New products the file gives no GST rate. */
  untaxed: number;
  /** Products of the file, and how many of them are saved already. */
  products: number;
  known: number;
};

/** What the file adds and changes. Nothing is saved here. */
export function planCsv(rows: CsvRow[], options: CsvOptions): CsvPlan {
  const { existing, firm, stock: withStock, moves, taxRate, update } = options;
  const problems: CsvProblem[] = [];
  const notes = new Map<string, number[]>();
  const saved = new Map(existing.map((product) => [key(product.name), product]));
  const plan: CsvPlan = { fresh: [], updated: [], same: [], problems, notes: [], untaxed: 0, products: 0, known: 0 };

  const groups = new Map<string, CsvRow[]>();
  for (const row of rows) {
    if (!row.name) {
      problems.push({ row: row.row, name: '', text: 'The product name is empty.' });
      continue;
    }
    groups.set(key(row.name), [...(groups.get(key(row.name)) ?? []), row]);
  }
  plan.products = groups.size;

  const skus = new Map<string, string>();
  for (const product of existing) for (const item of [product, ...(product.variants ?? [])]) if (item.itemCode) skus.set(key(item.itemCode), key(product.name));

  for (const [name, items] of groups) {
    const first = items[0]!;
    const before = problems.length;
    const fail = (row: CsvRow, text: string) => problems.push({ row: row.row, name: first.name!, text });
    // Said only when the product goes in: one that is left out has its problems told.
    const remarks: [number, string][] = [];
    const note = (row: number, text: string) => remarks.push([row, text]);
    const old = saved.get(name);
    if (old) plan.known += 1;
    if (old && !update) {
      plan.same.push(old.name);
      continue;
    }

    /** A value of the whole product: the first row that has it. */
    const one = (field: Field) => items.find((item) => item[field]);
    const differs = (field: Field, label: string) => {
      const main = one(field)?.[field];
      const other = items.find((item) => item[field] && key(item[field]) !== key(main));
      if (other) note(other.row, `${label} is not the same in all rows of a product: the first one is used.`);
    };
    if (first.name!.length > 120) fail(first, 'The name is longer than 120 letters.');
    if (isDate(first.name)) fail(first, 'Excel changed this into a date. Make the column Text in Excel and type it again.');

    // HSN / SAC
    const hsnRow = one('hsn');
    let hsn = (hsnRow?.hsn ?? '').replace(/\.0+$/, '').replace(/[\s.\-]/g, '');
    if (!hsnRow) {
      if (!old) fail(first, 'The HSN code is empty.');
    } else if (/^\d{3}$|^\d{5}$|^\d{7}$/.test(hsn)) {
      hsn = `0${hsn}`;
      note(hsnRow.row, 'A 0 was put in front of the HSN code: Excel removes it.');
    } else if (!/^\d{4}(\d{2})?(\d{2})?$/.test(hsn)) fail(hsnRow, 'HSN/SAC must be 4, 6 or 8 digits.');
    differs('hsn', 'HSN code');

    // GST rate
    const taxRow = one('tax');
    const tax = taxIn(taxRow?.tax);
    if (taxRow && !GST_RATES.includes(tax!)) fail(taxRow, `The GST rate must be one of ${GST_RATES.join(', ')}.`);
    differs('tax', 'GST %');

    const includesRow = one('includes');
    const includes = yesNo(includesRow?.includes);
    if (includes === null) fail(includesRow!, 'Write Yes or No in Rate includes GST.');
    differs('includes', 'Rate includes GST');

    const kind = kindIn(one('kind')?.kind) ?? old?.kind ?? (/^99/.test(hsn) ? 'service' : 'goods');
    const service = kind === 'service';
    const unitRow = one('unit');
    const unit = unitRow ? unitIn(unitRow.unit!) : undefined;
    if (unitRow && !unit) note(unitRow.row, 'The unit is not on the GST list: OTH (Others) is used.');
    differs('unit', 'Unit');

    // Each row: the rate, stock and SKU of the product, or of one variant.
    const variety = items.length > 1 || Boolean(first.variant);
    if (variety) {
      const seen = new Map<string, number>();
      for (const item of items) {
        const other = seen.get(key(item.variant));
        if (!item.variant) fail(item, items.length > 1 && items.every((row) => !row.variant) ? `Rows ${first.row} and ${item === first ? items[1]!.row : item.row} have the same name. Write the variant (size or colour) in each.` : 'The variant is empty. Write the size or colour.');
        else if (isDate(item.variant)) fail(item, 'Excel changed a size such as 1/2 into a date. Make the column Text in Excel and type it again.');
        else if (item.variant.length > 80) fail(item, 'The variant is longer than 80 letters.');
        else if (other) fail(item, `The same variant is in row ${other}.`);
        if (!item.variant && items.every((row) => !row.variant)) break;
        seen.set(key(item.variant), item.row);
      }
      if (items.length > MAX_VARIANTS) fail(first, `A product can have up to ${MAX_VARIANTS} variants. This one has ${items.length}.`);
      if (old && !old.variants?.length) fail(first, 'It is saved with one rate, without variants. Add the variants in the product itself.');
    } else if (old?.variants?.length) fail(first, 'It is saved with variants. Write the variant in this row.');

    const parts = items.map((item) => {
      const rate = paiseIn(item.rate);
      const purchase = paiseIn(item.purchase);
      const stock = service || !withStock ? undefined : quantityIn(item.stock);
      const minimum = service || !withStock ? undefined : quantityIn(item.minimum);
      if (Number.isNaN(rate)) fail(item, 'The rate is not a number.');
      if (Number.isNaN(purchase)) fail(item, 'The purchase price is not a number.');
      if (Number.isNaN(stock)) fail(item, 'The stock is not a number. It cannot be below 0.');
      if (Number.isNaN(minimum)) fail(item, 'The minimum stock is not a number.');
      if (!rate && !old) note(item.row, 'No rate. You can type it when you make the invoice.');
      let sku = item.sku?.toUpperCase();
      if (sku && /^\d(\.\d+)?E\+\d+$/.test(sku)) {
        note(item.row, 'Excel shortened the SKU, so it is left out. Make the column Text in Excel.');
        sku = undefined;
      } else if (sku && sku.length > 40) fail(item, 'The SKU is longer than 40 letters.');
      else if (sku) {
        const owner = skus.get(key(sku));
        const twice = owner === name && variety && items.some((other) => other !== item && key(other.sku) === key(sku));
        if ((owner && owner !== name) || twice) note(item.row, 'Another product or variant has the same SKU.');
        else skus.set(key(sku), name);
      }
      return { item, rate, purchase, stock, minimum, sku };
    });

    if (problems.length > before) continue;

    const inHand = (value: number, at: string) => Math.round((value - (moves?.get(at) ?? 0)) * 1000) / 1000;
    const category = one('category')?.category?.slice(0, 60) ?? old?.category;
    const subCategory = one('subCategory')?.subCategory?.slice(0, 60) ?? old?.subCategory;
    const id = old?.id ?? uid('pr_');
    const next: CsvProduct = {
      ...(old ?? { ...(firm ? { firms: [firm] } : {}) }),
      id,
      updatedAt: old?.updatedAt ?? '',
      name: old?.name ?? first.name!,
      kind: old && !one('kind') ? old.kind : kind,
      hsn: hsn || old!.hsn,
      unit: unitRow ? unit ?? 'OTH' : old?.unit ?? (service ? 'OTH' : 'NOS'),
      taxRate: tax ?? old?.taxRate ?? taxRate,
      unitPricePaise: old?.unitPricePaise ?? 0,
      rateIncludesTax: (includes ?? old?.rateIncludesTax) || undefined,
      category,
      subCategory: category ? subCategory : undefined,
      description: one('description')?.description?.slice(0, 500) ?? old?.description,
    };
    if (variety) {
      const variants = [...(old?.variants ?? [])];
      for (const part of parts) {
        const at = variants.findIndex((variant) => key(variant.name) === key(part.item.variant));
        const was = at < 0 ? undefined : variants[at]!;
        const variantId = was?.id ?? uid('v');
        const made: CsvVariant = {
          ...was,
          id: variantId,
          name: was?.name ?? part.item.variant!,
          ...(part.sku ? { itemCode: part.sku } : {}),
          ...(part.rate ? { unitPricePaise: part.rate } : {}),
          ...(part.purchase ? { purchasePricePaise: part.purchase } : {}),
          ...(part.stock !== undefined ? { stock: inHand(part.stock, `${id}:${variantId}`) } : !was && withStock && !service ? { stock: 0 } : {}),
          ...(part.minimum ? { minStock: part.minimum } : {}),
        };
        if (at < 0) variants.push(made);
        else variants[at] = made;
      }
      if (variants.length > MAX_VARIANTS) {
        fail(first, `A product can have up to ${MAX_VARIANTS} variants. With the saved ones it would have ${variants.length}.`);
        continue;
      }
      next.variants = variants;
    } else {
      const part = parts[0]!;
      if (part.sku) next.itemCode = part.sku;
      if (part.rate !== undefined) next.unitPricePaise = part.rate;
      if (part.purchase) next.purchasePricePaise = part.purchase;
      if (part.stock !== undefined) next.stock = inHand(part.stock, id);
      else if (!old && withStock && !service) next.stock = 0;
      if (part.minimum) next.minStock = part.minimum;
    }
    for (const [row, text] of remarks) notes.set(text, [...(notes.get(text) ?? []), row]);
    if (!taxRow && !old) plan.untaxed += 1;
    // Without the parts that have no value, as they are saved.
    const tidy = JSON.parse(JSON.stringify(next)) as CsvProduct;
    if (!old) plan.fresh.push(tidy);
    else if (stable(tidy) === stable(old)) plan.same.push(old.name);
    else plan.updated.push(tidy);
  }
  problems.sort((a, b) => a.row - b.row);
  plan.notes = [...notes].map(([text, at]) => ({ text, rows: [...new Set(at)].sort((a, b) => a - b) }));
  return plan;
}

/** A record as text with its parts in one order, to tell whether anything changed. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) => (part && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).filter(([, inner]) => inner !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))) : part));
}

/** In how many goes `count` products are saved and sent: few enough to be quick, enough for the bar to move. */
export function csvSteps<T>(items: T[]): T[][] {
  const size = Math.max(25, Math.ceil(items.length / 8));
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}
