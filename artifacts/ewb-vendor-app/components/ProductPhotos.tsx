import React, { useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Card, Divider, LoadMore, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { useLoadMore } from '@/hooks/useLoadMore';
import { isServiceProduct, type Product } from '@/lib/domain';
import { pickProductPhoto } from '@/lib/pick-photo';
import { usePhoto } from '@/lib/product-photos';
import { useAppStore } from '@/state/app-store';

/** Products one under the other, each with its photo to take or choose: a photo is saved at once. */
export function ProductPhotos({ ids }: { ids: string[] }) {
  const colors = useColors();
  const dialog = useDialog();
  const store = useAppStore();
  // The camera or gallery is open for a while: the product is saved as it is then, not as it was before.
  const latest = useRef(store);
  latest.current = store;
  const list = useLoadMore(20);
  const [busy, setBusy] = useState('');
  const byId = new Map(store.products.map((product) => [product.id, product]));
  const products = ids.map((id) => byId.get(id)).filter((product): product is Product => Boolean(product));
  const ready = products.filter((product) => product.photoAt).length;

  const add = async (id: string, source: 'camera' | 'library') => {
    if (busy) return;
    setBusy(id);
    try {
      const picked = await pickProductPhoto(source);
      if (!picked) return;
      if ('error' in picked) {
        dialog.toast(picked.error === 'denied' ? 'Allow camera access for EwayEasy in your phone settings to take a photo.' : 'Could not open that photo. Try another one.', 'danger');
        return;
      }
      const photoAt = await latest.current.saveProductPhoto(id, picked.uri);
      const product = latest.current.products.find((item) => item.id === id);
      if (product) await latest.current.saveProduct({ ...product, photoAt });
    } catch {
      dialog.toast('Could not save the photo on this device. Free some storage and try again.', 'danger');
    } finally {
      setBusy('');
    }
  };

  if (!products.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 7 }}>
        <TextBlock size={13} weight="semibold" color={colors.mutedForeground}>{`${ready} of ${products.length} photos added`}</TextBlock>
        <View style={[styles.track, { backgroundColor: colors.border }]}><View style={{ height: 6, borderRadius: 3, backgroundColor: colors.goldLine, width: `${(ready / products.length) * 100}%` }} /></View>
      </View>
      <Card style={{ padding: 0, gap: 0 }}>
        {products.slice(0, list.limit).map((product, index) => (
          <React.Fragment key={product.id}>
            {index ? <Divider inset={76} /> : null}
            <PhotoRow product={product} scope={store.photoScope} busy={busy === product.id} disabled={Boolean(busy)} onAdd={(source) => void add(product.id, source)} />
          </React.Fragment>
        ))}
      </Card>
      <LoadMore remaining={products.length - list.limit} loading={list.loading} onPress={() => list.more(products.length)} noun="more products" />
    </View>
  );
}

function PhotoRow({ product, scope, busy, disabled, onAdd }: { product: Product; scope: string | null; busy: boolean; disabled: boolean; onAdd: (source: 'camera' | 'library') => void }) {
  const colors = useColors();
  const photo = usePhoto(scope, product.id, product.photoAt);
  const variants = product.variants?.length ?? 0;
  return (
    <View style={styles.row}>
      <View style={[styles.photo, { backgroundColor: colors.muted, borderColor: photo ? colors.goldLine : colors.border }]}>
        {photo ? <Image source={{ uri: photo }} style={{ width: '100%', height: '100%' }} resizeMode="cover" accessibilityLabel={`Photo of ${product.name}`} /> : busy ? <ActivityIndicator size="small" color={colors.primary} /> : <Feather name="image" size={18} color={colors.mutedForeground} />}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <TextBlock size={14} weight="semibold" numberOfLines={2}>{product.name}</TextBlock>
        <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1}>{variants ? `${variants} variant${variants === 1 ? '' : 's'}` : product.itemCode || `${isServiceProduct(product) ? 'SAC' : 'HSN'} ${product.hsn}`}</TextBlock>
      </View>
      {(['camera', 'library'] as const).map((source) => (
        <Pressable key={source} onPress={() => onAdd(source)} disabled={disabled} hitSlop={4} accessibilityRole="button" accessibilityLabel={source === 'camera' ? `Take a photo of ${product.name}` : `Choose a photo of ${product.name}`} testID={`photo-${source}-${product.id}`}
          style={({ pressed }) => [styles.button, { backgroundColor: photo ? colors.muted : colors.accent, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }]}>
          <Feather name={source === 'camera' ? 'camera' : 'image'} size={18} color={photo ? colors.mutedForeground : colors.primary} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 14 },
  photo: { width: 50, height: 50, borderRadius: 12, borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  button: { width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
