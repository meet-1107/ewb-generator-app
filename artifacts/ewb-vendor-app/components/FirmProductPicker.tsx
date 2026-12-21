import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Button, Chip, Sheet, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { Thumb } from '@/components/ProductPicker';
import { useColors } from '@/hooks/useColors';
import { byGroup, firmFor, firmOrMain, inFirm, isServiceProduct, productFirms, withFirm, type Product } from '@/lib/domain';
import { tr, useLanguage } from '@/lib/i18n';
import { useAppStore } from '@/state/app-store';

/** The products (or services) of the business's other firms that are not in \`gstin\` yet. */
export function fromOtherFirms(products: Product[], business: Parameters<typeof inFirm>[1], gstin: string, service: boolean) {
  return products.filter((product) => isServiceProduct(product) === service && !inFirm(product, business, gstin));
}

/**
 * Adds products the business already saved for its other firms to the firm \`gstin\`, ticked from a list, so
 * nothing is typed again. A product is saved once: adding it here only lists this firm on it too.
 */
export function FirmProductPicker({ visible, onClose, gstin, service }: { visible: boolean; onClose: () => void; gstin: string; service: boolean }) {
  const colors = useColors();
  const language = useLanguage();
  const store = useAppStore();
  const dialog = useDialog();
  const business = store.business;
  const target = firmOrMain(gstin, business);
  const firmName = (key: string) => (business ? firmFor(business, key).name : '') || key;
  const candidates = useMemo(() => fromOtherFirms(store.products, business, target, service).sort(byGroup), [store.products, business, target, service]);
  // The firms they come from, to show one firm's products at a time.
  const sources = useMemo(() => [...new Set(candidates.flatMap((product) => productFirms(product, business)))].filter((key) => key !== target), [candidates, business, target]);
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setSource('');
    setQuery('');
    setPicked(new Set());
  }, [visible]);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return candidates.filter((product) => {
      if (source && !productFirms(product, business).includes(source)) return false;
      const text = JSON.stringify(product).toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [candidates, source, query, business]);
  const allShownPicked = shown.length > 0 && shown.every((product) => picked.has(product.id));
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const toggleAll = () => setPicked((current) => {
    const next = new Set(current);
    for (const product of shown) {
      if (allShownPicked) next.delete(product.id);
      else next.add(product.id);
    }
    return next;
  });

  const add = async () => {
    const chosen = candidates.filter((product) => picked.has(product.id));
    if (!chosen.length) return;
    setBusy(true);
    try {
      for (const product of chosen) await store.saveProduct(withFirm(product, business, target));
      const word = service ? (chosen.length === 1 ? 'service' : 'services') : (chosen.length === 1 ? 'product' : 'products');
      dialog.toast(`${chosen.length} ${word} added to ${firmName(target)}`, 'success');
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const count = picked.size;
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={service ? 'Services from your other firms' : 'Products from your other firms'}
      subtitle={`Tick the ones ${firmName(target)} also sells. Nothing to type: they are added with their rates, packs and photos.`}
      scroll={false}
      tall={candidates.length > 3}
      footer={<Button title={count ? `Add ${count} to ${firmName(target)}` : 'Tick products to add'} icon="plus" onPress={() => void add()} disabled={!count || busy} loading={busy} testID="firm-products-add" />}
    >
      {candidates.length > 8 ? (
        <View style={[styles.search, { borderColor: colors.input, backgroundColor: colors.card }]}>
          <Feather name="search" size={16} color={colors.mutedForeground} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={tr('Name, size, item code or category', language)}
            placeholderTextColor={colors.placeholder}
            style={[styles.searchInput, { color: colors.foreground }]}
            autoCorrect={false}
            accessibilityLabel="Search products"
            testID="firm-products-search"
          />
          {query ? <Pressable onPress={() => setQuery('')} accessibilityLabel="Clear search" hitSlop={10}><Feather name="x-circle" size={16} color={colors.mutedForeground} /></Pressable> : null}
        </View>
      ) : null}
      {sources.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
          <Chip label="All firms" selected={!source} onPress={() => setSource('')} count={candidates.length} />
          {sources.map((key) => <Chip key={key} label={firmName(key)} selected={source === key} onPress={() => setSource(source === key ? '' : key)} count={candidates.filter((product) => productFirms(product, business).includes(key)).length} />)}
        </ScrollView>
      ) : null}
      {shown.length ? (
        <Pressable onPress={toggleAll} accessibilityRole="checkbox" accessibilityState={{ checked: allShownPicked }} style={styles.allRow} testID="firm-products-all">
          <View style={[styles.box, { borderColor: allShownPicked ? colors.primary : colors.input, backgroundColor: allShownPicked ? colors.primary : colors.card }]}>{allShownPicked ? <Feather name="check" size={14} color={colors.primaryForeground} /> : null}</View>
          <TextBlock size={14} weight="semibold" style={{ flex: 1 }}>{`Select all · ${shown.length}`}</TextBlock>
        </Pressable>
      ) : null}
      <FlatList
        data={shown}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        style={candidates.length > 3 ? { flex: 1 } : { maxHeight: 420 }}
        contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 6 }}
        ListEmptyComponent={<TextBlock size={13} color={colors.mutedForeground} style={{ textAlign: 'center', padding: 24 }}>{candidates.length ? 'No matches.' : `Everything your other firms have is already in ${firmName(target)}.`}</TextBlock>}
        renderItem={({ item }) => {
          const checked = picked.has(item.id);
          const variants = item.variants?.length ?? 0;
          const detail = [item.category, variants ? `${variants} variant${variants === 1 ? '' : 's'}` : '', productFirms(item, business).map(firmName).join(', ')].filter(Boolean).join(' · ');
          return (
            <Pressable onPress={() => toggle(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={item.name} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.muted : 'transparent' }]} testID={`firm-product-${item.id}`}>
              <View style={[styles.box, { borderColor: checked ? colors.primary : colors.input, backgroundColor: checked ? colors.primary : colors.card }]}>{checked ? <Feather name="check" size={14} color={colors.primaryForeground} /> : null}</View>
              <Thumb scope={store.photoScope} product={item} />
              <View style={{ flex: 1, gap: 2 }}>
                <TextBlock size={14} weight="semibold" numberOfLines={2}>{item.name}</TextBlock>
                {detail ? <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1}>{detail}</TextBlock> : null}
              </View>
            </Pressable>
          );
        }}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: { marginHorizontal: 18, marginBottom: 8, height: 46, borderWidth: 1, borderRadius: 13, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInput: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular', paddingVertical: 8 },
  chips: { paddingHorizontal: 18, paddingBottom: 8, gap: 8 },
  allRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 10 },
  row: { minHeight: 56, borderRadius: 13, paddingHorizontal: 8, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
