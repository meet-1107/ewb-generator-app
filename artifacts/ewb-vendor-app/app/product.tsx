import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Switch, View } from 'react-native';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { Button, Card, Chip, Columns, EmptyState, Field, IconButton, MoneyField, Notice, ScreenHeader, Segmented, SelectField, Sheet, StatusPill, TextBlock, WIDE_BODY } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { useWide } from '@/hooks/useWide';
import { baseStock, liveStock, stockKey, firmFor, firmOrMain, formatInr, formatQuantity, GST_RATES, productFirms, withoutFirm, packQuantity, rateWithoutTax, rateWithTax, stockLevel, stockOf, toUqc, uid, UNIT_OPTIONS, type Product, type ProductFormPart, type ProductPack, type VariantOption } from '@/lib/domain';
import { tr, useLanguage } from '@/lib/i18n';
import { pickProductPhoto } from '@/lib/pick-photo';
import { usePhoto } from '@/lib/product-photos';
import { useAppStore } from '@/state/app-store';
import { usePlan } from '@/hooks/usePlan';
import { planWithMore } from '@/lib/plan';
import { PlanWall } from '@/components/PlanWall';
import { useStockInPlan, useStockMoves } from '@/state/stock';

type DiscountMode = 'none' | 'percent' | 'unit';
/** One rate for the product, or a rate for each variant (size, colour, pack). */
type Pricing = 'single' | 'variants';
/** `packs`: pack key → how many come in it, as typed. */
type VariantDraft = { id: string; name: string; itemCode: string; ratePaise: number; packs: Record<string, string>; stock: string; minStock: string; purchasePaise: number };
/** A pack the product comes in (Pack, Box Pack…); `quantity`: a one-rate product's, as typed. */
type PackDraft = { key: string; name: string; quantity: string };
type AttributeDraft = { key: string; name: string; value: string };
type Draft = {
  kind: 'goods' | 'service';
  name: string;
  itemCode: string;
  category: string;
  subCategory: string;
  hsn: string;
  unit: string;
  taxRate: number;
  pricing: Pricing;
  ratePaise: number;
  rateIncludesTax: boolean;
  discountMode: DiscountMode;
  discountPercent: string;
  discountUnitPaise: number;
  description: string;
  attributes: AttributeDraft[];
  variants: VariantDraft[];
  /** What "Make variants from options" made them from, shown again when more choices are added. */
  options: VariantOption[];
  packs: PackDraft[];
  /** Stock in hand of a one-rate product, as typed (starts at 0), and its minimum stock (blank: none). */
  stock: string;
  minStock: string;
  /** Purchase rate of a one-rate product; with variants each has its own. */
  purchasePaise: number;
  purchaseIncludesTax: boolean;
};
/** `other`: the name is typed, not one of the usual ones (Size, Length, Brand…). */
type OptionRow = { key: string; name: string; values: string; other: boolean };
/** A made variant's rate and item code, typed in the maker before it is added. */
type VariantEntry = { ratePaise: number; itemCode: string };

const MAX_VARIANTS = 50;
const MAX_ATTRIBUTES = 12;
const MAX_OPTIONS = 3;
const MAX_PACKS = 3;
const PACK_NAMES = ['Pack', 'Box Pack', 'Bag', 'Carton', 'Bundle', 'Roll'];

/** How many come in a pack, as the form shows it: blank when none. */
const quantityText = (packs: ProductPack[] | undefined, name: string) => {
  const quantity = packQuantity(packs, name);
  return quantity > 0 ? formatQuantity(quantity) : '';
};
/** Digits and one decimal point. */
const quantityInput = (value: string) => value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 9);
/** Stock as typed → a number: blank is 0, and it is never below 0 (the box takes no minus sign). */
const stockNumber = (text: string) => Math.max(0, Math.round((Number(text) || 0) * 1000) / 1000);
const badStock = (text: string) => text.trim() !== '' && !(Number(text) >= 0);
/** The stock typed, highlighted: green "In stock", red "Low stock" (at or below the minimum) or "Out of stock". */
function LevelPill({ stock, minimum }: { stock: string; minimum: string }) {
  const level = stockLevel(stockNumber(stock), stockNumber(minimum));
  return <StatusPill tone={level === 'ok' ? 'green' : 'red'} icon={level === 'ok' ? 'check' : 'alert-triangle'} label={level === 'ok' ? 'In stock' : level === 'low' ? 'Low stock' : 'Out of stock'} />;
}

function toDraft(product: Product | undefined, service: boolean): Draft {
  const kind = product?.kind ?? (product ? (/^99/.test(product.hsn) ? 'service' : 'goods') : service ? 'service' : 'goods');
  const packs = (product?.packNames ?? []).map((name) => ({ key: uid('k'), name, quantity: quantityText(product?.packs, name) }));
  return {
    kind,
    name: product?.name ?? '',
    itemCode: product?.itemCode ?? '',
    category: product?.category ?? '',
    subCategory: product?.subCategory ?? '',
    hsn: product?.hsn ?? '',
    unit: product?.unit ?? (kind === 'service' ? 'OTH' : 'NOS'),
    taxRate: product?.taxRate ?? 18,
    pricing: product?.variants?.length ? 'variants' : 'single',
    ratePaise: product?.unitPricePaise ?? 0,
    rateIncludesTax: Boolean(product?.rateIncludesTax),
    discountMode: product?.discount ? (product.discount.mode === 'percent' ? 'percent' : 'unit') : 'none',
    discountPercent: product?.discount?.mode === 'percent' ? String(product.discount.value) : '',
    discountUnitPaise: product?.discount?.mode === 'unit' ? product.discount.value : 0,
    description: product?.description ?? '',
    attributes: (product?.attributes ?? []).map((item) => ({ key: uid('a'), name: item.name, value: item.value })),
    variants: (product?.variants ?? []).map((item) => ({
      id: item.id, name: item.name, itemCode: item.itemCode ?? '', ratePaise: item.unitPricePaise ?? product?.unitPricePaise ?? 0,
      packs: Object.fromEntries(packs.map((pack) => [pack.key, quantityText(item.packs, pack.name)])),
      stock: formatQuantity(stockOf(item)),
      minStock: item.minStock ? formatQuantity(item.minStock) : '',
      purchasePaise: item.purchasePricePaise ?? 0,
    })),
    options: product?.variantOptions ?? [],
    packs,
    stock: formatQuantity(stockOf(product)),
    minStock: product?.minStock ? formatQuantity(product.minStock) : '',
    purchasePaise: product?.purchasePricePaise ?? 0,
    purchaseIncludesTax: Boolean(product?.purchaseIncludesTax),
  };
}

const blankVariant = (): VariantDraft => ({ id: uid('v'), name: '', itemCode: '', ratePaise: 0, packs: {}, stock: '0', minStock: '', purchasePaise: 0 });
const isFilled = (item: VariantDraft) => Boolean(item.name.trim() || item.itemCode.trim() || item.ratePaise);

/** "1/2 inch, 3/4 inch" → ["1/2 inch", "3/4 inch"], without blanks or repeats. */
function splitChoices(text: string) {
  const seen = new Set<string>();
  return text.split(/[,\n]/).map((value) => value.replace(/\s+/g, ' ').trim()).filter((value) => {
    const key = value.toLowerCase();
    if (!value || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Every pairing, in order: [1/2 inch, 3/4 inch] × [3 mtr, 6 mtr] → "1/2 inch, 3 mtr", "1/2 inch, 6 mtr", "3/4 inch, 3 mtr"… */
const pairings = (lists: string[][]) => lists.reduce<string[]>((names, values) => names.flatMap((name) => values.map((value) => (name ? `${name}, ${value}` : value))), ['']);

const unique = (values: (string | undefined)[]) => [...new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b));

/**
 * One product or service with everything an invoice and the catalogue need: photo, item code, category,
 * rate with or without GST, a usual discount, description, details (Brand: …) and variants (sizes,
 * colours, packs). `id`: edit that product; else a new one (`kind=service` for a service).
 */
export default function ProductScreen() {
  const { id, kind } = useLocalSearchParams<{ id?: string; kind?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const store = useAppStore();
  const dialog = useDialog();
  const language = useLanguage();
  const existing = id ? store.products.find((item) => item.id === id) : undefined;
  const [productId] = useState(() => existing?.id ?? uid('pr_'));
  // The stock shown is the stock in hand now: what was entered plus what saved bills moved.
  const moves = useStockMoves();
  const [draft, setDraft] = useState<Draft>(() => toDraft(existing && liveStock(existing, moves), kind === 'service'));
  /** The stock in hand each part opened with, by stockKey: left as it was, the stock entered is kept as saved. */
  const openedStock = useRef<Record<string, string>>(Object.fromEntries([[productId, draft.stock], ...draft.variants.map((item) => [stockKey(productId, item.id), item.stock])]));
  const stockToSave = (key: string, typed: string, saved: number | undefined) => (openedStock.current[key] === typed ? saved : baseStock(stockNumber(typed), moves.get(key) ?? 0));
  const initial = useRef(JSON.stringify(draft));
  /** Set once the screen may close without asking: after Save or Delete, or once the user chose Leave. */
  const leaving = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [formSettings, setFormSettings] = useState(false);
  // Parts turned off in the form settings are hidden for every product; what a product already has in them is kept.
  const hiddenParts = new Set(store.business?.productFormHidden ?? []);
  const stockInPlan = useStockInPlan();
  const shows = (part: ProductFormPart) => !hiddenParts.has(part) && (part !== 'stock' || stockInPlan);
  const plan = usePlan();
  // Asked once, as the screen opens: the product saved here may be the last one the plan has room for.
  const [wall] = useState(() => (existing ? null : plan.blockOf('product')));
  /** A new photo (data URI), null when removed, undefined when unchanged. */
  const [photo, setPhoto] = useState<string | null | undefined>(undefined);
  const savedPhoto = usePhoto(store.photoScope, existing?.id, existing?.photoAt);
  const shownPhoto = photo === undefined ? savedPhoto : photo;
  const service = draft.kind === 'service';
  const Word = service ? 'Service' : 'Product';
  // The firm chosen now: a new product goes in it. A product in several firms is saved once, for all of them.
  const business = store.business;
  const activeFirm = firmOrMain(store.activeGstin, business);
  const firmName = (gstin: string) => (business ? firmFor(business, gstin).name : '') || gstin;
  const sharedFirms = existing ? productFirms(existing, business) : [];

  const categories = useMemo(() => unique(store.products.map((item) => item.category)), [store.products]);
  const subCategories = useMemo(() => {
    const category = draft.category.trim().toLowerCase();
    return unique(store.products.filter((item) => (item.category ?? '').trim().toLowerCase() === category).map((item) => item.subCategory));
  }, [store.products, draft.category]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K], errorKey: string = key) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => (current[errorKey] ? { ...current, [errorKey]: '' } : current));
  };
  const setVariantStock = (variantId: string, change: Pick<Partial<VariantDraft>, 'stock' | 'minStock'>) => {
    setDraft((current) => ({ ...current, variants: current.variants.map((item) => (item.id === variantId ? { ...item, ...change } : item)) }));
    setErrors((current) => ({ ...current, [`stock-${variantId}`]: '', [`min-${variantId}`]: '' }));
  };
  const setVariant = (variantId: string, change: Partial<VariantDraft>) => {
    setDraft((current) => ({ ...current, variants: current.variants.map((item) => (item.id === variantId ? { ...item, ...change } : item)) }));
    setErrors((current) => ({ ...current, [`variant-${variantId}`]: '' }));
  };
  const setAttribute = (key: string, change: Partial<AttributeDraft>) => {
    setDraft((current) => ({ ...current, attributes: current.attributes.map((item) => (item.key === key ? { ...item, ...change } : item)) }));
    setErrors((current) => ({ ...current, [`attr-${key}`]: '' }));
  };
  const setPack = (key: string, change: Partial<PackDraft>) => {
    setDraft((current) => ({ ...current, packs: current.packs.map((item) => (item.key === key ? { ...item, ...change } : item)) }));
    setErrors((current) => ({ ...current, [`pack-${key}`]: '' }));
  };
  const setVariantPack = (variantId: string, key: string, quantity: string) => {
    setDraft((current) => ({ ...current, variants: current.variants.map((item) => (item.id === variantId ? { ...item, packs: { ...item.packs, [key]: quantity } } : item)) }));
    setErrors((current) => ({ ...current, [`packqty-${variantId}`]: '' }));
  };
  const removePack = (key: string) => setDraft((current) => ({
    ...current,
    packs: current.packs.filter((item) => item.key !== key),
    variants: current.variants.map((item) => ({ ...item, packs: Object.fromEntries(Object.entries(item.packs).filter(([other]) => other !== key)) })),
  }));
  // One row at a time: a new detail, variant or pack opens only once every one above it is filled in.
  const addDetail = () => {
    const open = draft.attributes.filter((item) => !item.name.trim() || !item.value.trim());
    if (open.length) {
      setErrors((current) => ({ ...current, ...Object.fromEntries(open.map((item) => [`attr-${item.key}`, 'Fill in this detail first, e.g. Brand and its name.'])) }));
      dialog.toast('Fill in this detail first.', 'danger');
      return;
    }
    setDraft((current) => ({ ...current, attributes: [...current.attributes, { key: uid('a'), name: '', value: '' }] }));
  };

  const addPack = () => {
    const open = draft.packs.filter((item) => !item.name.trim());
    if (open.length) {
      setErrors((current) => ({ ...current, ...Object.fromEntries(open.map((item) => [`pack-${item.key}`, 'Name this pack first, e.g. Pack or Box Pack.'])) }));
      dialog.toast('Fill in the pack above first.', 'danger');
      return;
    }
    setDraft((current) => ({ ...current, packs: [...current.packs, { key: uid('k'), name: '', quantity: '' }] }));
  };

  const choosePhoto = async (source: 'camera' | 'library') => {
    const picked = await pickProductPhoto(source);
    if (!picked) return;
    if ('error' in picked) {
      dialog.toast(picked.error === 'denied' ? 'Allow camera access for EwayEasy in your phone settings to take a photo.' : 'Could not open that photo. Try another one.', 'danger');
      return;
    }
    setPhoto(picked.uri);
  };

  const gstHint = (paise: number) => (draft.rateIncludesTax
    ? `${formatInr(rateWithoutTax(paise, draft.taxRate, true))} + GST ${draft.taxRate}%`
    : `${formatInr(rateWithTax(paise, draft.taxRate))} incl. GST ${draft.taxRate}%`);
  const rateHint = draft.ratePaise ? gstHint(draft.ratePaise) : 'Optional — fills the rate when you add it to an invoice';
  const purchaseHint = (paise: number) => (draft.purchaseIncludesTax
    ? `${formatInr(rateWithoutTax(paise, draft.taxRate, true))} + GST ${draft.taxRate}%`
    : `${formatInr(rateWithTax(paise, draft.taxRate))} incl. GST ${draft.taxRate}%`);
  const variantsMode = draft.pricing === 'variants';

  // Variants start with two empty rows; going back to one rate asks before dropping filled ones.
  const choosePricing = async (value: Pricing) => {
    if (value === draft.pricing) return;
    if (value === 'variants') {
      // No empty rows to fill: the variants are made from options (Size: 1/2, 3/4, 1), each with its rate.
      setDraft((current) => ({ ...current, pricing: 'variants' }));
      setErrors((current) => ({ ...current, variants: '', discount: '' }));
      if (!draft.variants.some(isFilled)) setMaking(true);
      return;
    }
    const filled = draft.variants.filter(isFilled).length;
    if (filled && !(await dialog.confirm({
      title: 'Use one rate?',
      message: filled === 1 ? 'The variant you added will be removed.' : `The ${filled} variants you added will be removed.`,
      confirmLabel: 'Use one rate',
      cancelLabel: 'Keep variants',
    }))) return;
    setDraft((current) => ({ ...current, pricing: 'single', variants: [], options: [] }));
    setErrors((current) => ({ ...current, variants: '', discount: '' }));
  };

  const filledVariants = draft.variants.filter(isFilled);
  const namedPacks = draft.packs.filter((item) => item.name.trim());
  const packSuggestions = PACK_NAMES.map((name) => tr(name, language));
  const unit = draft.unit || 'NOS';
  const withoutRate = filledVariants.filter((item) => !item.ratePaise).length;
  // Blank rows are replaced; pairings already in the list are left as they are.
  const makeVariants = (options: VariantOption[], names: string[], entries: Record<string, VariantEntry>) => {
    const made = names.map((name) => {
      const entry = entries[name.toLowerCase()];
      return { ...blankVariant(), name, ratePaise: entry?.ratePaise ?? 0, itemCode: entry?.itemCode.trim() ?? '' };
    });
    setDraft((current) => ({ ...current, options, variants: [...current.variants.filter(isFilled), ...made] }));
    setErrors((current) => ({ ...current, variants: '' }));
    setMaking(false);
    const unrated = made.filter((item) => !item.ratePaise).length;
    dialog.toast(
      !unrated ? (made.length === 1 ? 'Added 1 variant.' : `Added ${made.length} variants.`)
        : unrated === made.length ? (made.length === 1 ? 'Added 1 variant. Type its rate.' : `Added ${made.length} variants. Type each one's rate.`)
          : `Added ${made.length} variants · ${unrated} without a rate.`,
      'success',
    );
  };

  const save = async () => {
    const next: Record<string, string> = {};
    const name = draft.name.trim();
    if (!name) next.name = `${Word} name is required.`;
    if (!/^\d{4}(\d{2})?(\d{2})?$/.test(draft.hsn.trim())) next.hsn = 'HSN/SAC must be 4, 6 or 8 digits.';
    const variants = variantsMode ? draft.variants.filter(isFilled) : [];
    if (variantsMode && !variants.length) next.variants = 'Add at least one variant, or choose One rate.';
    const names = new Set<string>();
    for (const item of variants) {
      const key = item.name.trim().toLowerCase();
      if (!key) next[`variant-${item.id}`] = 'Name the variant, e.g. Red or 1 kg.';
      else if (names.has(key)) next[`variant-${item.id}`] = 'Another variant has this name.';
      names.add(key);
    }
    const rates = (variantsMode ? variants.map((item) => item.ratePaise) : [draft.ratePaise]).filter((paise) => paise > 0);
    const percent = Number(draft.discountPercent);
    if (draft.discountMode === 'percent' && !(percent > 0 && percent < 100)) next.discount = 'Enter a discount between 0 and 100%.';
    if (draft.discountMode === 'unit' && !(draft.discountUnitPaise > 0)) next.discount = 'Enter the discount on each unit.';
    else if (draft.discountMode === 'unit' && rates.some((paise) => draft.discountUnitPaise >= paise)) next.discount = variantsMode ? 'The discount must be less than every variant\'s rate.' : 'The discount must be less than the rate.';
    const attributes = draft.attributes.filter((item) => item.name.trim() || item.value.trim());
    for (const item of attributes) if (!item.name.trim() || !item.value.trim()) next[`attr-${item.key}`] = 'Fill in both, e.g. Brand and its name.';
    // Packs: each named once; quantities are numbers above 0, or left blank.
    const packs = service ? [] : draft.packs.filter((pack) => pack.name.trim() || pack.quantity.trim() || variants.some((item) => item.packs[pack.key]?.trim()));
    const packNames = new Set<string>();
    const badQuantity = (text?: string) => Boolean(text?.trim()) && !(Number(text) > 0);
    for (const pack of packs) {
      const key = pack.name.trim().toLowerCase();
      if (!key) next[`pack-${pack.key}`] = 'Name this pack, e.g. Pack or Box Pack.';
      else if (packNames.has(key)) next[`pack-${pack.key}`] = 'Another pack has this name.';
      else if (!variantsMode && badQuantity(pack.quantity)) next[`pack-${pack.key}`] = 'Enter how many come in it, e.g. 100.';
      packNames.add(key);
      if (variantsMode) for (const item of variants) if (badQuantity(item.packs[pack.key])) next[`packqty-${item.id}`] = 'Enter how many come in each pack, e.g. 100.';
    }
    if (!service) {
      if (!variantsMode && badStock(draft.stock)) next.stock = 'Enter the stock, e.g. 25.';
      for (const item of variants) if (badStock(item.stock)) next[`stock-${item.id}`] = 'Enter the stock, e.g. 25.';
      if (!variantsMode && badStock(draft.minStock)) next.minStock = 'Enter the minimum stock, e.g. 10.';
      for (const item of variants) if (badStock(item.minStock)) next[`min-${item.id}`] = 'Enter the minimum stock, e.g. 10.';
    }
    setErrors(next);
    if (Object.keys(next).length) {
      dialog.toast('Check the fields marked in red', 'danger');
      return;
    }
    if (!existing && !(await plan.allow('product'))) return;
    setBusy(true);
    try {
      let photoAt = existing?.photoAt;
      if (photo !== undefined) {
        try {
          photoAt = await store.saveProductPhoto(productId, photo);
        } catch {
          dialog.toast('Could not save the photo on this device. Free some storage and try again.', 'danger');
          return;
        }
      }
      const itemCode = draft.itemCode.trim();
      const category = draft.category.trim();
      const subCategory = category ? draft.subCategory.trim() : '';
      const description = draft.description.trim();
      const named = packs.map((pack) => ({ key: pack.key, name: pack.name.replace(/\s+/g, ' ').trim() }));
      const packsOf = (quantity: (key: string) => string | undefined) => named.map((pack) => ({ name: pack.name, quantity: Number(quantity(pack.key) || 0) })).filter((pack) => pack.quantity > 0);
      const ownPacks = variantsMode ? [] : packsOf((key) => packs.find((pack) => pack.key === key)?.quantity);
      await store.saveProduct({
        ...existing,
        ...(existing ? {} : activeFirm ? { firms: [activeFirm] } : {}),
        id: productId,
        name,
        kind: draft.kind,
        hsn: draft.hsn.trim(),
        unit: draft.unit,
        taxRate: draft.taxRate,
        unitPricePaise: variantsMode ? 0 : draft.ratePaise,
        rateIncludesTax: draft.rateIncludesTax || undefined,
        itemCode: itemCode || undefined,
        category: category || undefined,
        subCategory: subCategory || undefined,
        discount: draft.discountMode === 'percent' ? { mode: 'percent', value: Math.round(percent * 100) / 100 } : draft.discountMode === 'unit' ? { mode: 'unit', value: draft.discountUnitPaise } : undefined,
        description: description || undefined,
        attributes: attributes.length ? attributes.map((item) => ({ name: item.name.trim(), value: item.value.trim() })) : undefined,
        variantOptions: variants.length && draft.options.length ? draft.options : undefined,
        variants: variants.length ? variants.map((item) => {
          const itemPacks = packsOf((key) => item.packs[key]);
          return { id: item.id, name: item.name.trim(), ...(item.itemCode.trim() ? { itemCode: item.itemCode.trim() } : {}), ...(item.ratePaise ? { unitPricePaise: item.ratePaise } : {}), ...(itemPacks.length ? { packs: itemPacks } : {}), ...(item.purchasePaise ? { purchasePricePaise: item.purchasePaise } : {}), ...(service ? {} : { stock: stockToSave(stockKey(productId, item.id), item.stock, existing?.variants?.find((variant) => variant.id === item.id)?.stock), ...(stockNumber(item.minStock) ? { minStock: stockNumber(item.minStock) } : {}) }) };
        }) : undefined,
        packNames: named.length ? named.map((pack) => pack.name) : undefined,
        packs: ownPacks.length ? ownPacks : undefined,
        stock: service || variantsMode ? undefined : stockToSave(productId, draft.stock, existing?.stock),
        minStock: service || variantsMode || !stockNumber(draft.minStock) ? undefined : stockNumber(draft.minStock),
        purchasePricePaise: variantsMode || !draft.purchasePaise ? undefined : draft.purchasePaise,
        purchaseIncludesTax: draft.purchaseIncludesTax && (variantsMode ? variants.some((item) => item.purchasePaise > 0) : draft.purchasePaise > 0) ? true : undefined,
        photoAt: photoAt || undefined,
      });
      dialog.toast(`${Word} saved`, 'success');
      leaving.current = true;
      if (router.canGoBack()) router.back();
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!existing) return;
    // In other firms too: it leaves only this one, and stays saved for the others.
    const kept = sharedFirms.length > 1 ? withoutFirm(existing, business, activeFirm) : null;
    if (kept) {
      const others = sharedFirms.filter((gstin) => gstin !== activeFirm).map(firmName).join(', ');
      const out = await dialog.confirm({ title: `Remove from ${firmName(activeFirm)}?`, message: `It stays in ${others}.`, confirmLabel: 'Remove', tone: 'danger', icon: 'trash-2' });
      if (!out) return;
      leaving.current = true;
      if (router.canGoBack()) router.back();
      await store.saveProduct(kept);
      dialog.toast(`Removed from ${firmName(activeFirm)}`);
      return;
    }
    const ok = await dialog.confirm({ title: `Delete ${existing.name}?`, message: 'Existing invoices keep their copy of these details.', confirmLabel: 'Delete', tone: 'danger', icon: 'trash-2' });
    if (!ok) return;
    // Close first: removed while still open, the screen would flash "Product not found".
    leaving.current = true;
    if (router.canGoBack()) router.back();
    await store.removeProduct(existing.id);
    dialog.toast('Deleted');
  };

  // Ask before unsaved changes are lost, however the screen is left:
  // the back arrow, the phone's back button or a swipe.
  const navigation = useNavigation();
  const changed = useRef(false);
  changed.current = photo !== undefined || JSON.stringify(draft) !== initial.current;
  useEffect(() => navigation.addListener('beforeRemove', (event) => {
    if (leaving.current || !changed.current) return;
    event.preventDefault();
    void dialog.confirm({ title: 'Leave without saving?', message: 'Your changes to this product will be lost.', confirmLabel: 'Leave', cancelLabel: 'Keep editing', tone: 'danger' }).then((ok) => {
      if (!ok) return;
      leaving.current = true;
      navigation.dispatch(event.data.action);
    });
  }), [navigation, dialog]);

  const leave = () => {
    if (router.canGoBack()) router.back();
  };

  if (id && !existing) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeader title="Product" />
        <View style={styles.body}><Card><EmptyState icon="package" title="Product not found" body="It may have been deleted on another device." /></Card></View>
      </View>
    );
  }

  if (wall) return <PlanWall title={`New ${Word.toLowerCase()}`} block={wall} />;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={existing ? `Edit ${Word.toLowerCase()}` : `New ${Word.toLowerCase()}`} subtitle="Synced to your account" onBack={() => void leave()} right={store.business ? <IconButton icon="settings" accessibilityLabel="Form settings" onPress={() => setFormSettings(true)} /> : undefined} />
      <KeyboardAwareScrollViewCompat contentContainerStyle={[styles.body, wide && WIDE_BODY, { paddingBottom: 24 }]} keyboardShouldPersistTaps="handled">
        {sharedFirms.length > 1 ? <Notice title={`In ${sharedFirms.length} firms`} body={`${sharedFirms.map(firmName).join(', ')}. It is saved once, so a change here shows in all of them.`} /> : null}
        <Columns left={<>
        <Card>
          <Segmented options={[{ value: 'goods', label: 'Product' }, { value: 'service', label: 'Service' }]} value={draft.kind} onChange={(value) => setDraft((current) => ({ ...current, kind: value, ...(value === 'service' && current.unit === 'NOS' ? { unit: 'OTH' } : value === 'goods' && current.unit === 'OTH' ? { unit: 'NOS' } : {}) }))} />
          <View style={styles.photoRow}>
            <View style={[styles.photo, { backgroundColor: colors.muted, borderColor: colors.border }]}>
              {shownPhoto ? <Image source={{ uri: shownPhoto }} style={styles.photoImage} resizeMode="cover" accessibilityLabel={`Photo of ${draft.name || 'the product'}`} /> : <Feather name="image" size={26} color={colors.mutedForeground} />}
            </View>
            <View style={{ flex: 1, gap: 8 }}>
              <TextBlock size={13} weight="semibold">{`${Word} photo`}</TextBlock>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                <Button title="Camera" icon="camera" size="sm" variant="outline" onPress={() => void choosePhoto('camera')} testID="product-camera" />
                <Button title="Gallery" icon="image" size="sm" variant="outline" onPress={() => void choosePhoto('library')} testID="product-gallery" />
                {shownPhoto ? <Button title="Remove" icon="trash-2" size="sm" variant="ghost" onPress={() => setPhoto(null)} /> : null}
              </View>
            </View>
          </View>
          <Field label={`${Word} name`} required value={draft.name} onChangeText={(value) => set('name', value)} error={errors.name} autoCapitalize="words" maxLength={120} testID="product-name" />
          <Field label="Item code / SKU" value={draft.itemCode} onChangeText={(value) => set('itemCode', value.replace(/\s+/g, ' ').toUpperCase())} autoCapitalize="characters" maxLength={40} placeholder="Optional, e.g. TS-RED-L" hint="Search your products by it when you make an invoice." testID="product-code" />
        </Card>

        <Card>
          <TextBlock size={15} weight="bold">Price and GST</TextBlock>
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Field label={service ? 'SAC code' : 'HSN code'} required value={draft.hsn} onChangeText={(value) => set('hsn', value.replace(/\D/g, '').slice(0, 8))} error={errors.hsn} keyboardType="number-pad" maxLength={8} testID="product-hsn" /></View>
            <View style={{ flex: 1 }}><SelectField label="Unit" value={draft.unit ? toUqc(draft.unit) : ''} placeholder="NOS – Numbers" options={UNIT_OPTIONS} onSelect={(value) => set('unit', value)} /></View>
          </View>
          <SelectField label="GST rate" value={String(draft.taxRate)} placeholder="18%" options={GST_RATES.map((rate) => ({ value: String(rate), label: `${rate}%` }))} onSelect={(value) => set('taxRate', Number(value))} />
          {shows('variants') || variantsMode ? <View style={{ gap: 7 }}>
            <TextBlock size={13} weight="semibold">Pricing</TextBlock>
            <Segmented options={[{ value: 'single', label: 'One rate' }, { value: 'variants', label: 'Variants' }]} value={draft.pricing} onChange={(value) => void choosePricing(value)} />
            <TextBlock size={12} color={colors.mutedForeground}>
              {variantsMode
                ? (service ? 'Add each plan or package with its own rate. Each one is picked on its own when you make an invoice.' : 'Add each size, brand, weight or pack with its own rate. Each one is picked on its own when you make an invoice.')
                : (service ? 'Has plans or packages at different rates? Choose Variants.' : 'Rate changes with size, length, brand or weight? Choose Variants.')}
            </TextBlock>
          </View> : null}
          {variantsMode ? null : <MoneyField label="Sale rate per unit" paise={draft.ratePaise} onChange={(value) => set('ratePaise', value)} hint={rateHint} />}
          <Segmented options={[{ value: 'without', label: 'Exclusive GST' }, { value: 'with', label: 'Inclusive GST' }]} value={draft.rateIncludesTax ? 'with' : 'without'} onChange={(value) => set('rateIncludesTax', value === 'with')} />
          {shows('purchase') ? <View style={{ gap: 7 }}>
            {variantsMode
              ? <TextBlock size={13} weight="semibold">Purchase rate</TextBlock>
              : <MoneyField label="Purchase rate per unit" paise={draft.purchasePaise} onChange={(value) => set('purchasePaise', value)} hint={draft.purchasePaise ? purchaseHint(draft.purchasePaise) : 'Optional — what you buy it at. Fills the rate on a purchase bill.'} />}
            <Segmented options={[{ value: 'without', label: 'Exclusive GST' }, { value: 'with', label: 'Inclusive GST' }]} value={draft.purchaseIncludesTax ? 'with' : 'without'} onChange={(value) => set('purchaseIncludesTax', value === 'with')} />
            <TextBlock size={12} color={colors.mutedForeground}>{variantsMode ? 'Type each variant\'s purchase rate below. It is never shown in your catalogue.' : 'The purchase rate is never shown in your catalogue.'}</TextBlock>
          </View> : null}
          {variantsMode ? <>
            {filledVariants.length ? <TextBlock size={12} weight="semibold" color={withoutRate ? colors.warningForeground : colors.mutedForeground}>
              {withoutRate ? `${filledVariants.length} ${filledVariants.length === 1 ? 'variant' : 'variants'} · ${withoutRate} without a rate` : filledVariants.length === 1 ? '1 variant' : `${filledVariants.length} variants`}
            </TextBlock> : null}
            {draft.variants.map((item, index) => (
              <View key={item.id} style={[styles.variant, { borderColor: errors[`variant-${item.id}`] ? colors.destructive : colors.border }]}>
                <View style={styles.row}>
                  <View style={{ flex: 1 }}><Field label={`Variant ${index + 1}`} required value={item.name} onChangeText={(value) => setVariant(item.id, { name: value })} maxLength={80} placeholder={service ? 'e.g. Basic, Yearly' : 'e.g. Red, 1 kg, Large'} /></View>
                  <View style={styles.rowAction}><IconButton icon="x" accessibilityLabel={`Remove variant ${index + 1}`} onPress={() => setDraft((current) => ({ ...current, variants: current.variants.filter((other) => other.id !== item.id) }))} /></View>
                </View>
                {errors[`variant-${item.id}`] ? <TextBlock size={12} color={colors.dangerForeground}>{errors[`variant-${item.id}`]}</TextBlock> : null}
                <View style={styles.row}>
                  <View style={{ flex: 1 }}><MoneyField label={draft.rateIncludesTax ? 'Rate (incl. GST)' : 'Rate'} paise={item.ratePaise} onChange={(value) => setVariant(item.id, { ratePaise: value })} /></View>
                  <View style={{ flex: 1 }}><Field label="Item code" value={item.itemCode} onChangeText={(value) => setVariant(item.id, { itemCode: value.replace(/\s+/g, ' ').toUpperCase() })} autoCapitalize="characters" maxLength={40} placeholder="Optional" /></View>
                </View>
                {item.ratePaise ? <TextBlock size={12} color={colors.mutedForeground}>{gstHint(item.ratePaise)}</TextBlock> : null}
                {shows('purchase') ? <MoneyField label={draft.purchaseIncludesTax ? 'Purchase rate (incl. GST)' : 'Purchase rate'} paise={item.purchasePaise} onChange={(value) => setVariant(item.id, { purchasePaise: value })} hint={item.purchasePaise ? purchaseHint(item.purchasePaise) : undefined} /> : null}
              </View>
            ))}
            {errors.variants ? <TextBlock size={12} color={colors.dangerForeground}>{errors.variants}</TextBlock> : null}
            <Button title="Make variants from options" icon="layers" variant={draft.variants.length ? 'outline' : undefined} size="sm" onPress={() => setMaking(true)} testID="product-make-variants" />
            <TextBlock size={12} color={colors.mutedForeground}>{service ? 'Type the plans and durations once: every pairing is added, each with its own rate.' : 'Type the sizes, lengths, brands or classes once: every pairing is added, each with its own rate.'}</TextBlock>
          </> : null}
          <View style={{ gap: 7 }}>
            <TextBlock size={13} weight="semibold">Usual discount</TextBlock>
            <Segmented options={[{ value: 'none', label: 'None' }, { value: 'percent', label: '% off' }, { value: 'unit', label: '₹ off each' }]} value={draft.discountMode} onChange={(value) => set('discountMode', value, 'discount')} />
            {draft.discountMode === 'percent' ? <Field label="Discount %" value={draft.discountPercent} onChangeText={(value) => set('discountPercent', value.replace(/[^0-9.]/g, '').slice(0, 5), 'discount')} error={errors.discount} keyboardType="decimal-pad" placeholder="e.g. 10" testID="product-discount" /> : null}
            {draft.discountMode === 'unit' ? <MoneyField label="Discount on each unit" paise={draft.discountUnitPaise} onChange={(value) => set('discountUnitPaise', value, 'discount')} error={errors.discount} /> : null}
            {draft.discountMode !== 'none' ? <TextBlock size={12} color={colors.mutedForeground}>Filled in when you add this to an invoice. You can change it there.</TextBlock> : null}
          </View>
        </Card>

        </>} right={<>
        {service || !shows('stock') ? null : (
          <Card>
            <TextBlock size={15} weight="bold">Stock</TextBlock>
            <TextBlock size={12} color={colors.mutedForeground}>{`How many ${unit} you have now. Sales invoices and delivery challans take it out, purchase bills bring it in. It never goes below 0, and at or below the minimum stock it shows as Low stock.`}</TextBlock>
            {!variantsMode ? <>
              <View style={styles.row}>
                <View style={{ flex: 1 }}><Field label={`Stock in hand (${unit})`} value={draft.stock} onChangeText={(value) => set('stock', quantityInput(value))} error={errors.stock} keyboardType="decimal-pad" maxLength={9} placeholder="0" selectTextOnFocus testID="product-stock" /></View>
                <View style={{ flex: 1 }}><Field label="Minimum stock" value={draft.minStock} onChangeText={(value) => set('minStock', quantityInput(value))} error={errors.minStock} keyboardType="decimal-pad" maxLength={9} placeholder="Optional" selectTextOnFocus testID="product-min-stock" /></View>
              </View>
              <LevelPill stock={draft.stock} minimum={draft.minStock} />
            </> : filledVariants.length ? <>
              {filledVariants.map((item, index) => (
                <View key={item.id} style={{ gap: 4 }}>
                  <View style={styles.levelRow}>
                    <TextBlock size={14} weight="semibold" style={{ flex: 1 }}>{item.name.trim() || `Variant ${index + 1}`}</TextBlock>
                    <LevelPill stock={item.stock} minimum={item.minStock} />
                  </View>
                  <View style={styles.row}>
                    <View style={{ flex: 1 }}><Field label="Stock" value={item.stock} onChangeText={(value) => setVariantStock(item.id, { stock: quantityInput(value) })} error={errors[`stock-${item.id}`]} keyboardType="decimal-pad" maxLength={9} placeholder="0" selectTextOnFocus testID={`product-variant-stock-${index}`} /></View>
                    <View style={{ flex: 1 }}><Field label="Minimum stock" value={item.minStock} onChangeText={(value) => setVariantStock(item.id, { minStock: quantityInput(value) })} error={errors[`min-${item.id}`]} keyboardType="decimal-pad" maxLength={9} placeholder="Optional" selectTextOnFocus testID={`product-variant-min-${index}`} /></View>
                  </View>
                </View>
              ))}
              <TextBlock size={13} weight="semibold">{`Total stock: ${formatQuantity(filledVariants.reduce((sum, item) => sum + stockNumber(item.stock), 0))} ${unit}`}</TextBlock>
            </> : <TextBlock size={12} color={colors.mutedForeground}>Make your variants above, then type the stock of each one.</TextBlock>}
          </Card>
        )}

        {service || !shows('packing') ? null : (
          <Card>
            <TextBlock size={15} weight="bold">Packing</TextBlock>
            <TextBlock size={12} color={colors.mutedForeground}>{`How many ${unit} come in a pack, box pack or bag. Shown in your catalogue.`}</TextBlock>
            {draft.packs.map((pack, index) => (
              <View key={pack.key} style={{ gap: 4 }}>
                <View style={styles.row}>
                  <View style={{ flex: 1 }}><Field label="Pack name" value={pack.name} onChangeText={(value) => setPack(pack.key, { name: value })} autoCapitalize="words" maxLength={30} placeholder="e.g. Pack, Box Pack" testID={`product-pack-${index}`} /></View>
                  {variantsMode ? null : <View style={{ flex: 1 }}><Field label={`Quantity (${unit})`} value={pack.quantity} onChangeText={(value) => setPack(pack.key, { quantity: quantityInput(value) })} keyboardType="decimal-pad" maxLength={9} placeholder="e.g. 100" testID={`product-pack-qty-${index}`} /></View>}
                  <View style={styles.rowAction}><IconButton icon="x" accessibilityLabel={`Remove pack ${index + 1}`} onPress={() => removePack(pack.key)} /></View>
                </View>
                {errors[`pack-${pack.key}`] ? <TextBlock size={12} color={colors.dangerForeground}>{errors[`pack-${pack.key}`]}</TextBlock> : null}
                <Suggestions options={packSuggestions.filter((name) => !draft.packs.some((other) => other.key !== pack.key && other.name.trim().toLowerCase() === name.toLowerCase()))} value={pack.name} onPick={(value) => setPack(pack.key, { name: value })} />
              </View>
            ))}
            {variantsMode && namedPacks.length ? (filledVariants.length ? (
              <View style={{ gap: 10 }}>
                <TextBlock size={13} weight="semibold">{`${unit} in each pack, for each variant`}</TextBlock>
                {filledVariants.map((item, index) => (
                  <View key={item.id} style={[styles.variant, { borderColor: errors[`packqty-${item.id}`] ? colors.destructive : colors.border }]}>
                    <TextBlock size={14} weight="semibold">{item.name.trim() || `Variant ${index + 1}`}</TextBlock>
                    <View style={styles.row}>
                      {namedPacks.map((pack) => <View key={pack.key} style={{ flex: 1 }}><Field label={pack.name.trim()} value={item.packs[pack.key] ?? ''} onChangeText={(value) => setVariantPack(item.id, pack.key, quantityInput(value))} keyboardType="decimal-pad" maxLength={9} placeholder="e.g. 100" /></View>)}
                    </View>
                    {errors[`packqty-${item.id}`] ? <TextBlock size={12} color={colors.dangerForeground}>{errors[`packqty-${item.id}`]}</TextBlock> : null}
                  </View>
                ))}
              </View>
            ) : <TextBlock size={12} color={colors.mutedForeground}>Add your variants above, then type how many come in each pack for each one.</TextBlock>) : null}
            {draft.packs.length < MAX_PACKS ? <Button title="Add a pack (pack, box pack, bag…)" icon="plus" variant="outline" size="sm" onPress={addPack} testID="product-add-pack" /> : null}
          </Card>
        )}

        {shows('category') ? <Card>
          <TextBlock size={15} weight="bold">Category</TextBlock>
          <Field label="Category" value={draft.category} onChangeText={(value) => set('category', value)} autoCapitalize="words" maxLength={60} placeholder="Optional, e.g. Paints" testID="product-category" />
          <Suggestions options={categories} value={draft.category} onPick={(value) => set('category', value)} />
          {draft.category.trim() && shows('subCategory') ? <>
            <Field label="Sub category" value={draft.subCategory} onChangeText={(value) => set('subCategory', value)} autoCapitalize="words" maxLength={60} placeholder="Optional, e.g. Interior" testID="product-subcategory" />
            <Suggestions options={subCategories} value={draft.subCategory} onPick={(value) => set('subCategory', value)} />
          </> : null}
        </Card> : null}

        {shows('details') ? <Card>
          <TextBlock size={15} weight="bold">Description and details</TextBlock>
          <Field label="Description" value={draft.description} onChangeText={(value) => set('description', value)} multiline maxLength={500} placeholder="Optional — shown in your catalogue" testID="product-description" />
          {draft.attributes.map((item) => (
            <View key={item.key} style={{ gap: 4 }}>
              <View style={styles.row}>
                <View style={{ flex: 1 }}><Field label="Detail" value={item.name} onChangeText={(value) => setAttribute(item.key, { name: value })} autoCapitalize="words" maxLength={40} placeholder="e.g. Brand" /></View>
                <View style={{ flex: 1.3 }}><Field label="Value" value={item.value} onChangeText={(value) => setAttribute(item.key, { value })} maxLength={80} placeholder="e.g. Asian Paints" /></View>
                <View style={styles.rowAction}><IconButton icon="x" accessibilityLabel="Remove this detail" onPress={() => setDraft((current) => ({ ...current, attributes: current.attributes.filter((other) => other.key !== item.key) }))} /></View>
              </View>
              {errors[`attr-${item.key}`] ? <TextBlock size={12} color={colors.dangerForeground}>{errors[`attr-${item.key}`]}</TextBlock> : null}
            </View>
          ))}
          {draft.attributes.length < MAX_ATTRIBUTES ? <Button title="Add a detail (brand, size, material…)" icon="plus" variant="outline" size="sm" onPress={addDetail} testID="product-add-detail" /> : null}
        </Card> : null}
        </>} />

        <TextBlock size={11} color={colors.mutedForeground}>Editing saved details never changes invoices or bills you already created.</TextBlock>
      </KeyboardAwareScrollViewCompat>
      <FormSettings visible={formSettings} onClose={() => setFormSettings(false)} service={service} />
      <VariantMaker
        visible={making}
        onClose={() => setMaking(false)}
        service={service}
        saved={draft.options}
        withTax={draft.rateIncludesTax}
        taken={new Set(filledVariants.map((item) => item.name.trim().toLowerCase()))}
        room={MAX_VARIANTS - filledVariants.length}
        onMake={makeVariants}
      />
      <View style={[styles.footer, wide && { justifyContent: 'flex-end' }, { paddingBottom: insets.bottom + 12, borderColor: colors.border, backgroundColor: colors.elevated }]}>
        {existing ? <Button title="Delete" variant="danger" onPress={() => void remove()} style={wide ? styles.footerButton : { flex: 1 }} disabled={busy} /> : null}
        <Button title="Save" icon="check" onPress={() => void save()} style={wide ? styles.footerButton : { flex: 2 }} loading={busy} disabled={busy} testID="product-save" />
      </View>
    </View>
  );
}

const OPTION_NAMES = ['Size', 'Length', 'Brand', 'Class', 'Weight', 'Colour', 'Pack'];
const SERVICE_OPTION_NAMES = ['Plan', 'Duration'];
/** Example choices for an option, by its name. */
const EXAMPLES: Record<string, string> = {
  size: 'e.g. 1/2, 3/4, 1',
  length: 'e.g. 3 mtr, 6 mtr',
  brand: 'e.g. Brand A, Brand B',
  class: 'e.g. Class B, Class C',
  weight: 'e.g. 500 g, 1 kg, 5 kg',
  colour: 'e.g. Red, Blue, White',
  pack: 'e.g. Box of 10, Box of 50',
  plan: 'e.g. Basic, Premium',
  duration: 'e.g. Monthly, Yearly',
};
/** Choices one tap fills in, for an option by its name. */
const QUICK_CHOICES: Record<string, string> = { size: '1/2, 3/4, 1' };

/**
 * Makes a variant for every pairing of the choices typed for up to 3 options (Size × Length,
 * Brand × Class, Weight…). The option's name is picked (Size first), or typed under Other.
 * Once there are choices, each new variant's rate and item code are typed here: no rate is worked
 * out from another. Pairings already in the list are skipped, so more choices can be added later.
 */
const FORM_PARTS: { part: ProductFormPart; title: string; detail: string; serviceDetail?: string; goodsOnly?: boolean }[] = [
  { part: 'stock', title: 'Stock', detail: 'Stock in hand and minimum stock', goodsOnly: true },
  { part: 'purchase', title: 'Purchase rate', detail: 'What you buy it at, inclusive or exclusive of GST' },
  { part: 'category', title: 'Category', detail: 'Groups your list and catalogue' },
  { part: 'subCategory', title: 'Sub category', detail: 'A group inside the category' },
  { part: 'packing', title: 'Packing', detail: 'Pack, box pack or bag', goodsOnly: true },
  { part: 'details', title: 'Description and details', detail: 'Description, brand, size, material…' },
  { part: 'variants', title: 'Variants', detail: 'Size, length, brand or weight, each with its own rate', serviceDetail: 'Plans or packages, each with its own rate' },
];

/** The gear on the product form: turns parts of the form on or off for every product, synced to the account.
 * A service has no stock or packing, so those two switches are not offered for it. */
function FormSettings({ visible, onClose, service }: { visible: boolean; onClose: () => void; service: boolean }) {
  const store = useAppStore();
  const colors = useColors();
  const business = store.business;
  const stockInPlan = useStockInPlan();
  const stockPlan = planWithMore(store.plan, 'stock')?.name;
  const hidden = business?.productFormHidden ?? [];
  const toggle = (part: ProductFormPart, on: boolean) => {
    if (!business) return;
    const next = on ? hidden.filter((other) => other !== part) : [...new Set([...hidden, part])];
    void store.saveBusiness({ ...business, productFormHidden: next });
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="Form settings" subtitle="Choose what this form shows. A part you turn off is hidden for every product; what is already saved in it is kept.">
      <View style={{ paddingHorizontal: 18 }}>
        {FORM_PARTS.filter((item) => !(service && item.goodsOnly)).map((item) => {
          const needsCategory = item.part === 'subCategory' && hidden.includes('category');
          const notInPlan = item.part === 'stock' && !stockInPlan;
          const off = needsCategory || notInPlan;
          const on = !hidden.includes(item.part) && !off;
          return (
            <View key={item.part} style={[styles.settingRow, { borderColor: colors.border }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <TextBlock size={14} weight="semibold" color={off ? colors.mutedForeground : undefined}>{item.title}</TextBlock>
                <TextBlock size={12} color={colors.mutedForeground}>{notInPlan ? (stockPlan ? `Not in your plan. You get it from the ${stockPlan} plan.` : 'This is not in your plan') : needsCategory ? 'Turn on Category to use it.' : (service && item.serviceDetail) || item.detail}</TextBlock>
              </View>
              <Switch value={on} disabled={off} onValueChange={(value) => toggle(item.part, value)} trackColor={{ false: colors.border, true: colors.primary }} thumbColor="#ffffff" accessibilityLabel={item.title} testID={`form-part-${item.part}`} />
            </View>
          );
        })}
      </View>
    </Sheet>
  );
}

function VariantMaker({ visible, onClose, service, saved, withTax, taken, room, onMake }: {
  visible: boolean;
  onClose: () => void;
  service: boolean;
  saved: VariantOption[];
  /** Rates are typed with GST. */
  withTax: boolean;
  /** Names already in the list, in lower case. */
  taken: Set<string>;
  /** How many more variants fit. */
  room: number;
  onMake: (options: VariantOption[], names: string[], entries: Record<string, VariantEntry>) => void;
}) {
  const colors = useColors();
  const language = useLanguage();
  const known = service ? SERVICE_OPTION_NAMES : OPTION_NAMES;
  const label = (name: string) => tr(name, language);
  /** `typed` is this usual name, in English or as the app shows it. */
  const matches = (typed: string, name: string) => {
    const text = typed.trim().toLowerCase();
    return Boolean(text) && (text === name.toLowerCase() || text === label(name).toLowerCase());
  };
  /** A new option row, named with the first usual name no other row has: Size, then Length… */
  const freeRow = (names: string[]): OptionRow => {
    const name = known.find((item) => !names.some((other) => matches(other, item)));
    return { key: uid('o'), name: name ? label(name) : '', values: '', other: !name };
  };
  const [rows, setRows] = useState<OptionRow[]>([]);
  const [entries, setEntries] = useState<Record<string, VariantEntry>>({});
  useEffect(() => {
    if (!visible) return;
    const start = saved.map((item) => ({ key: uid('o'), name: item.name, values: item.values.join(', '), other: !known.some((name) => matches(item.name, name)) }));
    if (!start.length) start.push(freeRow([]));
    setRows(start);
    setEntries({});
    // Filled in each time the sheet opens, from what the variants were last made from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const setRow = (key: string, change: Partial<OptionRow>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const setEntry = (name: string, change: Partial<VariantEntry>) => setEntries((current) => {
    const key = name.toLowerCase();
    const before = current[key] ?? { ratePaise: 0, itemCode: '' };
    return { ...current, [key]: { ...before, ...change } };
  });

  const choices = rows.map((row) => splitChoices(row.values));
  const used = rows.map((row, index) => ({ name: row.name.trim(), values: choices[index] })).filter((item) => item.values.length);
  const names = used.length ? pairings(used.map((item) => item.values)) : [];
  const fresh = names.filter((name) => !taken.has(name.toLowerCase()));
  const tooMany = fresh.length > room;
  /** An Other option with choices but no name yet. */
  const unnamed = rows.some((row, index) => row.other && !row.name.trim() && choices[index].length);
  const keyOf = (name: string) => {
    const typed = name.trim().toLowerCase();
    return Object.keys(EXAMPLES).find((key) => key === typed || tr(key.charAt(0).toUpperCase() + key.slice(1), language).toLowerCase() === typed);
  };
  const example = (name: string) => {
    const key = keyOf(name);
    return key ? EXAMPLES[key] : service ? 'e.g. Basic, Premium' : 'e.g. Small, Medium, Large';
  };
  const quick = (row: OptionRow) => {
    const key = row.other ? undefined : keyOf(row.name);
    return key ? QUICK_CHOICES[key] : undefined;
  };
  const showRates = fresh.length > 0 && !tooMany;
  const unrated = showRates ? fresh.filter((name) => !(entries[name.toLowerCase()]?.ratePaise > 0)).length : 0;
  const summary = !names.length ? ''
    : tooMany ? `That makes ${fresh.length} new variants, but only ${room} more fit. A product can have up to ${MAX_VARIANTS}.`
      : !fresh.length ? 'All of these are already in the list.'
        : fresh.length < names.length ? `${fresh.length} new · ${names.length - fresh.length} already in the list`
          : fresh.length === 1 ? 'Makes 1 variant' : `Makes ${fresh.length} variants`;

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Make variants from options"
      subtitle="Every pairing of the choices becomes a variant. You type each rate yourself."
      tall
      footer={<Button title={!fresh.length || tooMany ? 'Make variants' : fresh.length === 1 ? 'Make 1 variant' : `Make ${fresh.length} variants`} icon="check" disabled={!fresh.length || tooMany || unnamed} onPress={() => onMake(used, fresh, entries)} testID="variant-maker-make" />}
    >
      <View style={{ paddingHorizontal: 18, gap: 12 }}>
        {rows.map((row, index) => (
          <View key={row.key} style={[styles.variant, { borderColor: colors.border }]}>
            <View style={[styles.row, { alignItems: 'center' }]}>
              <TextBlock size={13} weight="bold" style={{ flex: 1 }}>{`Option ${index + 1}`}</TextBlock>
              {rows.length > 1 ? <IconButton icon="x" accessibilityLabel={`Remove option ${index + 1}`} onPress={() => setRows((current) => current.filter((other) => other.key !== row.key))} /> : null}
            </View>
            <View style={{ gap: 8 }}>
              <TextBlock size={13} weight="semibold">Option name</TextBlock>
              <View style={styles.optionChips}>
                {known.filter((name) => (!row.other && matches(row.name, name)) || !rows.some((other) => other.key !== row.key && !other.other && matches(other.name, name))).map((name) => (
                  <Chip key={name} label={label(name)} selected={!row.other && matches(row.name, name)} onPress={() => setRow(row.key, { name: label(name), other: false })} />
                ))}
                <Chip label={label('Other')} selected={row.other} onPress={() => { if (!row.other) setRow(row.key, { name: '', other: true }); }} />
              </View>
              {row.other ? <Field label="Name of this option" value={row.name} onChangeText={(value) => setRow(row.key, { name: value })} autoCapitalize="words" maxLength={30} placeholder="e.g. Grade, Thickness" autoFocus={!row.name} error={row.other && !row.name.trim() && choices[index].length ? 'Type the name of this option.' : undefined} testID={`variant-option-name-${index}`} /> : null}
            </View>
            <Field label="Choices" value={row.values} onChangeText={(value) => setRow(row.key, { values: value })} maxLength={400} placeholder={example(row.other ? '' : row.name)} hint={choices[index].length === 1 ? '1 choice' : choices[index].length ? `${choices[index].length} choices` : 'Separate them with commas.'} testID={`variant-option-choices-${index}`} />
            {!row.values.trim() && quick(row) ? (
              <View style={styles.chips}>
                <Chip label={quick(row) as string} selected={false} onPress={() => setRow(row.key, { values: quick(row) as string })} />
              </View>
            ) : null}
          </View>
        ))}
        {rows.length < MAX_OPTIONS ? <Button title="Add another option" icon="plus" variant="outline" size="sm" onPress={() => setRows((current) => [...current, freeRow(current.filter((row) => !row.other).map((row) => row.name))])} /> : null}
        {names.length ? (
          <View style={[styles.preview, { backgroundColor: colors.muted }]}>
            <TextBlock size={13} weight="semibold" color={tooMany ? colors.dangerForeground : undefined}>{summary}</TextBlock>
          </View>
        ) : null}
        {showRates ? (
          <View style={{ gap: 10 }}>
            <View style={{ gap: 3 }}>
              <TextBlock size={15} weight="bold">Rate and item code of each variant</TextBlock>
              <TextBlock size={12} color={colors.mutedForeground}>{withTax ? 'Type each rate inclusive of GST. The item code is optional.' : 'Type each rate exclusive of GST. The item code is optional.'}</TextBlock>
            </View>
            {fresh.map((name, index) => {
              const entry = entries[name.toLowerCase()];
              return (
                <View key={name.toLowerCase()} style={[styles.variant, { borderColor: colors.border }]}>
                  <TextBlock size={14} weight="semibold">{name}</TextBlock>
                  <View style={styles.row}>
                    <View style={{ flex: 1 }}><MoneyField label={withTax ? 'Rate (incl. GST)' : 'Rate'} paise={entry?.ratePaise ?? 0} onChange={(value) => setEntry(name, { ratePaise: value })} /></View>
                    <View style={{ flex: 1 }}><Field label="Item code" value={entry?.itemCode ?? ''} onChangeText={(value) => setEntry(name, { itemCode: value.replace(/\s+/g, ' ').toUpperCase() })} autoCapitalize="characters" maxLength={40} placeholder="Optional" testID={`variant-maker-code-${index}`} /></View>
                  </View>
                </View>
              );
            })}
            {unrated ? <TextBlock size={12} color={colors.warningForeground}>{unrated === 1 ? '1 variant without a rate. You can type it later too.' : `${unrated} variants without a rate. You can type them later too.`}</TextBlock> : null}
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}

/** Earlier categories that match what is typed: one tap fills it in, so the same category is spelt the same way. */
function Suggestions({ options, value, onPick }: { options: string[]; value: string; onPick: (value: string) => void }) {
  const typed = value.trim().toLowerCase();
  const shown = options.filter((option) => option.toLowerCase() !== typed && option.toLowerCase().includes(typed)).slice(0, 8);
  if (!shown.length) return null;
  return (
    <View style={styles.chips}>
      {shown.map((option) => <Chip key={option} label={option} selected={false} onPress={() => onPick(option)} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  footerButton: { width: 220 },
  row: { flexDirection: 'row', gap: 10 },
  rowAction: { justifyContent: 'flex-end', paddingBottom: 6 },
  photoRow: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  photo: { width: 88, height: 88, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  photoImage: { width: '100%', height: '100%' },
  variant: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: -4 },
  optionChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  levelRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  settingRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  preview: { borderRadius: 12, padding: 12, gap: 6 },
  footer: { flexDirection: 'row', gap: 10, paddingHorizontal: 18, paddingTop: 12, borderTopWidth: 1 },
});
