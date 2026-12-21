import React, { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FlatList, Image, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Chip, Sheet, TextBlock } from '@/components/AppUI';
import { useColors } from '@/hooks/useColors';
import { byGroup, formatInr, groupKey, isServiceProduct, packingText, type Product, type ProductVariant } from '@/lib/domain';
import { tr, useLanguage } from '@/lib/i18n';
import { usePhoto } from '@/lib/product-photos';
import { useAppSelector } from '@/state/app-store';

/** Each category (or sub category) once, spelt as first saved, in A–Z order. */
function namesOf(values: (string | undefined)[]) {
  const seen = new Map<string, string>();
  for (const value of values) {
    const key = groupKey(value);
    if (key && !seen.has(key)) seen.set(key, (value ?? '').trim());
  }
  return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, name]) => ({ key, name }));
}

const rateText = (paise: number | undefined, product: Product) => (paise ? `${formatInr(paise)}${product.rateIncludesTax ? ' incl. GST' : ''}` : '');

/** A product's rate, or the lowest to the highest of its variants' rates. */
function priceOf(product: Product) {
  const rates = (product.variants?.length ? product.variants.map((item) => item.unitPricePaise ?? product.unitPricePaise) : [product.unitPricePaise]).filter((paise) => paise > 0);
  if (!rates.length) return '';
  const low = Math.min(...rates);
  const high = Math.max(...rates);
  return low === high ? rateText(low, product) : `${formatInr(low)}–${formatInr(high)}${product.rateIncludesTax ? ' incl. GST' : ''}`;
}

type Row =
  | { type: 'head'; key: string; title: string; count: number; sub: boolean }
  | { type: 'product'; key: string; product: Product; variants: ProductVariant[]; open: boolean }
  | { type: 'variant'; key: string; product: Product; variant: ProductVariant };

/**
 * Picks a saved product for an invoice: search by name, size, item code, HSN or category, or narrow by
 * category and sub category. A product with variants opens to its variants, and one of them is picked.
 */
export function ProductPicker({ visible, onClose, products, onPick, footer }: {
  visible: boolean;
  onClose: () => void;
  products: Product[];
  onPick: (product: Product, variant?: ProductVariant) => void;
  footer?: ReactNode;
}) {
  const colors = useColors();
  const language = useLanguage();
  const scope = useAppSelector((store) => store.photoScope);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [sub, setSub] = useState('');
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    if (visible) return;
    setQuery('');
    setCategory('');
    setSub('');
    setOpened(null);
  }, [visible]);

  const categories = useMemo(() => namesOf(products.map((item) => item.category)), [products]);
  const subs = useMemo(() => (category ? namesOf(products.filter((item) => groupKey(item.category) === category).map((item) => item.subCategory)) : []), [products, category]);
  const inCategory = (key: string) => products.filter((item) => groupKey(item.category) === key).length;
  const inSub = (key: string) => products.filter((item) => groupKey(item.category) === category && groupKey(item.subCategory) === key).length;

  // Every word typed must appear, in any order, in the product or in one of its variants: "elbow 3/4 6" finds that variant.
  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return products
      .filter((item) => (!category || groupKey(item.category) === category) && (!sub || groupKey(item.subCategory) === sub))
      .sort(byGroup)
      .flatMap((product) => {
        const base = [product.name, product.itemCode, `${isServiceProduct(product) ? 'SAC' : 'HSN'} ${product.hsn}`, product.category, product.subCategory].filter(Boolean).join(' ').toLowerCase();
        const variants = product.variants ?? [];
        if (!variants.length) return words.every((word) => base.includes(word)) ? [{ product, variants, narrowed: false }] : [];
        const found = variants.filter((variant) => {
          const text = `${base} ${variant.name} ${variant.itemCode ?? ''}`.toLowerCase();
          return words.every((word) => text.includes(word));
        });
        return found.length ? [{ product, variants: found, narrowed: found.length < variants.length }] : [];
      });
  }, [products, category, sub, query]);

  // Headings for each category and sub category, then each product with its variants when open.
  const rows = useMemo(() => {
    const out: Row[] = [];
    const heads = categories.length > 0 && !sub;
    const count = (cat: string, subKey?: string) => matches.filter(({ product }) => groupKey(product.category) === cat && (subKey === undefined || groupKey(product.subCategory) === subKey)).length;
    let lastCategory: string | null = null;
    let lastSub: string | null = null;
    for (const { product, variants, narrowed } of matches) {
      const cat = groupKey(product.category);
      const subKey = groupKey(product.subCategory);
      if (heads && !category && cat !== lastCategory) {
        out.push({ type: 'head', key: `c:${cat}`, title: product.category?.trim() || 'No category', count: count(cat), sub: false });
        lastSub = null;
      }
      // A sub category heading, and "No sub category" for the rest of a category that has sub categories.
      if (heads && (subKey ? cat !== lastCategory || subKey !== lastSub : cat === lastCategory && lastSub)) {
        out.push({ type: 'head', key: `s:${cat}:${subKey}`, title: product.subCategory?.trim() || 'No sub category', count: count(cat, subKey), sub: true });
      }
      lastCategory = cat;
      lastSub = subKey;
      const open = variants.length > 0 && (opened === product.id || narrowed || matches.length === 1);
      out.push({ type: 'product', key: product.id, product, variants, open });
      if (open) for (const variant of variants) out.push({ type: 'variant', key: `${product.id}|${variant.id}`, product, variant });
    }
    return out;
  }, [matches, categories.length, category, sub, opened]);

  const pick = (product: Product, variant?: ProductVariant) => {
    onPick(product, variant);
    onClose();
  };
  const chooseCategory = (key: string) => {
    setCategory(key);
    setSub('');
    setOpened(null);
  };

  return (
    <Sheet visible={visible} onClose={onClose} title="Choose a product" footer={footer} scroll={false} tall={products.length > 3}>
      <View style={[styles.search, { borderColor: colors.input, backgroundColor: colors.card }]}>
        <Feather name="search" size={16} color={colors.mutedForeground} />
        <TextInput
          value={query}
          onChangeText={(value) => { setQuery(value); setOpened(null); }}
          placeholder={tr('Name, size, item code or category', language)}
          placeholderTextColor={colors.placeholder}
          style={[styles.searchInput, { color: colors.foreground }]}
          autoCorrect={false}
          accessibilityLabel="Search products"
          testID="product-picker-search"
        />
        {query ? <Pressable onPress={() => setQuery('')} accessibilityLabel="Clear search" hitSlop={10}><Feather name="x-circle" size={16} color={colors.mutedForeground} /></Pressable> : null}
      </View>
      {categories.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
          <Chip label="All" selected={!category} onPress={() => chooseCategory('')} count={products.length} />
          {categories.map((item) => <Chip key={item.key} label={item.name} icon="folder" selected={category === item.key} onPress={() => chooseCategory(category === item.key ? '' : item.key)} count={inCategory(item.key)} />)}
        </ScrollView>
      ) : null}
      {subs.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
          <Chip label="All" selected={!sub} onPress={() => { setSub(''); setOpened(null); }} count={inCategory(category)} />
          {subs.map((item) => <Chip key={item.key} label={item.name} selected={sub === item.key} onPress={() => { setSub(sub === item.key ? '' : item.key); setOpened(null); }} count={inSub(item.key)} />)}
        </ScrollView>
      ) : null}
      <FlatList
        data={rows}
        keyExtractor={(item) => item.key}
        keyboardShouldPersistTaps="handled"
        style={products.length > 3 ? { flex: 1 } : { maxHeight: 420 }}
        contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 6 }}
        ListEmptyComponent={<TextBlock size={13} color={colors.mutedForeground} style={{ textAlign: 'center', padding: 24 }}>{products.length ? 'No matches.' : 'No products saved yet.'}</TextBlock>}
        renderItem={({ item }) => {
          if (item.type === 'head') {
            return (
              <View style={[styles.head, item.sub && styles.subHead]}>
                {item.sub ? null : <Feather name="folder" size={13} color={colors.mutedForeground} />}
                <TextBlock size={12} weight="bold" color={colors.mutedForeground} numberOfLines={1} style={item.sub ? { flex: 1 } : { flex: 1, textTransform: 'uppercase', letterSpacing: 0.5 }}>{item.title}</TextBlock>
                <TextBlock size={12} color={colors.mutedForeground}>{String(item.count)}</TextBlock>
              </View>
            );
          }
          if (item.type === 'variant') {
            const rate = rateText(item.variant.unitPricePaise ?? item.product.unitPricePaise, item.product);
            return (
              <Pressable
                onPress={() => pick(item.product, item.variant)}
                accessibilityRole="button"
                accessibilityLabel={`${item.product.name} ${item.variant.name}`}
                style={({ pressed }) => [styles.variant, { backgroundColor: pressed ? colors.accent : colors.muted, borderLeftColor: colors.primary }]}
              >
                <View style={{ flex: 1, gap: 1 }}>
                  <TextBlock size={14} weight="semibold">{item.variant.name}</TextBlock>
                  {item.variant.itemCode ? <TextBlock size={12} color={colors.mutedForeground}>{item.variant.itemCode}</TextBlock> : null}
                  {item.variant.packs?.length ? <TextBlock size={12} color={colors.mutedForeground}>{packingText(item.variant.packs, item.product.unit)}</TextBlock> : null}
                </View>
                <TextBlock size={14} weight="semibold" color={rate ? undefined : colors.mutedForeground}>{rate || 'No rate'}</TextBlock>
                <Feather name="plus-circle" size={18} color={colors.primary} />
              </Pressable>
            );
          }
          const { product, variants, open } = item;
          const all = product.variants?.length ?? 0;
          const detail = [product.itemCode, `${isServiceProduct(product) ? 'SAC' : 'HSN'} ${product.hsn}`, `${product.taxRate}%`, priceOf(product), all ? `${all} ${all === 1 ? 'variant' : 'variants'}` : packingText(product.packs, product.unit)].filter(Boolean).join(' · ');
          return (
            <Pressable
              onPress={() => (variants.length ? setOpened(open && opened === product.id ? null : product.id) : pick(product))}
              accessibilityRole="button"
              accessibilityState={variants.length ? { expanded: open } : undefined}
              accessibilityLabel={product.name}
              style={({ pressed }) => [styles.product, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
            >
              <Thumb scope={scope} product={product} large={open} />
              <View style={{ flex: 1, gap: 2 }}>
                <TextBlock size={14} weight="semibold">{product.name}</TextBlock>
                <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1}>{detail}</TextBlock>
              </View>
              <Feather name={variants.length ? (open ? 'chevron-up' : 'chevron-down') : 'plus-circle'} size={18} color={variants.length ? colors.mutedForeground : colors.primary} />
            </Pressable>
          );
        }}
      />
    </Sheet>
  );
}

/** The product's photo beside its name (larger while its variants are open), else a package (or briefcase) icon. */
export function Thumb({ scope, product, large }: { scope: string | null; product: Product; large?: boolean }) {
  const colors = useColors();
  const photo = usePhoto(scope, product.id, product.photoAt);
  if (photo) return <Image source={{ uri: photo }} style={[styles.icon, large && styles.iconLarge, { backgroundColor: colors.muted }]} resizeMode="cover" accessibilityLabel={`Photo of ${product.name}`} />;
  return (
    <View style={[styles.icon, { backgroundColor: colors.accent }]}>
      <Feather name={isServiceProduct(product) ? 'briefcase' : 'package'} size={16} color={colors.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  search: { marginHorizontal: 18, marginBottom: 8, height: 46, borderWidth: 1, borderRadius: 13, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInput: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular', paddingVertical: 8 },
  chips: { paddingHorizontal: 18, paddingBottom: 8, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingTop: 12, paddingBottom: 4 },
  subHead: { paddingTop: 6, paddingLeft: 26 },
  product: { minHeight: 56, borderRadius: 13, paddingHorizontal: 8, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  iconLarge: { width: 64, height: 64, borderRadius: 12 },
  variant: { marginLeft: 52, marginBottom: 6, minHeight: 48, borderRadius: 10, borderLeftWidth: 3, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
});
