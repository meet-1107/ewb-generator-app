import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Checkbox, Chip, ChipRow, EmptyState, Notice, ScreenHeader, Sheet, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { HtmlPreview } from '@/components/HtmlPreview';
import { useColors } from '@/hooks/useColors';
import { businessAccent, businessForGstin, byGroup, formatDate, groupKey, isServiceProduct, today, type Product } from '@/lib/domain';
import { catalogueHtml, previewHtml, shareHtmlAsPdf } from '@/lib/documents';
import { readPhoto } from '@/lib/product-photos';
import { useAppStore } from '@/state/app-store';

const PAPER_GREY = '#dfe3dc';

/**
 * The catalogue, opened from Products: a PDF of the saved products (or services, `kind=service`) with the
 * business logo, to share on WhatsApp. Everything in it comes from the products as saved; one category or
 * all, with or without rates. "Choose products" ticks which ones go in: that choice is saved with each
 * product (`hideInCatalogue`), so it stays for next time; nothing else is saved here.
 */
export default function CatalogueScreen() {
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  const services = kind === 'service';
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const dialog = useDialog();
  const business = store.business;
  const [category, setCategory] = useState('');
  const [rates, setRates] = useState(true);
  const [choosing, setChoosing] = useState(false);
  const [photos, setPhotos] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);

  const all = useMemo(() => store.products.filter((product) => isServiceProduct(product) === services).sort(byGroup), [store.products, services]);
  const included = useMemo(() => all.filter((product) => !product.hideInCatalogue), [all]);

  // Categories in catalogue order, each with how many of its products are in the catalogue.
  const categories = useMemo(() => {
    const found = new Map<string, { name: string; count: number }>();
    for (const product of included) {
      const key = groupKey(product.category);
      if (!key) continue;
      const entry = found.get(key) ?? { name: product.category!.trim(), count: 0 };
      found.set(key, { ...entry, count: entry.count + 1 });
    }
    return [...found.entries()].map(([key, entry]) => ({ key, ...entry }));
  }, [included]);

  // A category whose products were all ticked off: back to all.
  useEffect(() => {
    if (category && !categories.some((item) => item.key === category)) setCategory('');
  }, [category, categories]);

  const chosen = useMemo(() => included.filter((product) => !category || groupKey(product.category) === category), [included, category]);

  // Photos are stored apart from the products (lib/product-photos): read the ones these products have.
  const scope = store.photoScope;
  const photoKey = all.map((product) => `${product.id}:${product.photoAt ?? ''}`).join('|');
  useEffect(() => {
    let live = true;
    void (async () => {
      const found: Record<string, string> = {};
      if (scope) {
        await Promise.all(all.filter((product) => product.photoAt).map(async (product) => {
          const photo = await readPhoto(scope, product.id);
          if (photo) found[product.id] = photo.uri;
        }));
      }
      if (live) setPhotos(found);
    })();
    return () => { live = false; };
    // Read again only when a product or its photo changes, not when it is ticked on or off.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoKey, scope]);

  const firm = business ? businessForGstin(business, store.activeGstin) : null;
  const html = useMemo(() => {
    if (!firm || !photos || !chosen.length) return '';
    return catalogueHtml(chosen, {
      firm: { name: firm.name, address: firm.address, state: firm.state, pincode: firm.pincode ?? '', gstin: firm.gstin, phone: firm.phone },
      logo: business?.logo?.dataUri,
      accent: businessAccent(business),
      rates,
      photos,
      date: formatDate(today()),
      services,
    });
  }, [firm?.name, firm?.address, firm?.state, firm?.pincode, firm?.gstin, firm?.phone, business, photos, chosen, rates, services]);

  const share = async () => {
    if (!html || !firm) return;
    setBusy(true);
    try {
      const picked = categories.find((item) => item.key === category)?.name;
      await shareHtmlAsPdf(html, [firm.name, picked, services ? 'Services' : 'Catalogue'].filter(Boolean).join(' - '));
    } catch (error) {
      dialog.toast(error instanceof Error ? error.message : 'Could not make the PDF. Try again.', 'danger');
    } finally {
      setBusy(false);
    }
  };

  // Ticking a product on or off saves it at once, so the choice stays for the next catalogue.
  const toggle = (product: Product) => void store.saveProduct({ ...product, hideInCatalogue: product.hideInCatalogue ? undefined : true });
  const tickAll = () => all.filter((product) => product.hideInCatalogue).forEach((product) => void store.saveProduct({ ...product, hideInCatalogue: undefined }));

  const noun = services ? 'service' : 'product';
  const subtitle = `${chosen.length} ${noun}${chosen.length === 1 ? '' : 's'} · PDF to share on WhatsApp`;
  const chooseTitle = services ? 'Choose services' : 'Choose products';

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title={services ? 'Services catalogue' : 'Catalogue'} subtitle={subtitle} />
      {!all.length ? (
        <View style={{ padding: 18 }}>
          <EmptyState icon="book-open" title={services ? 'No services yet' : 'No products yet'} body={`Add your ${noun}s first; the catalogue is made from them.`} action={<Button title="Go back" icon="arrow-left" variant="outline" onPress={() => router.back()} />} />
        </View>
      ) : (
        <>
          <View style={{ paddingHorizontal: 18, paddingTop: 10, paddingBottom: 10, gap: 10, borderBottomWidth: 1, borderColor: colors.border }}>
            {categories.length ? (
              <ChipRow>
                <Chip label="All" count={included.length} selected={!category} onPress={() => setCategory('')} />
                {categories.map((item) => <Chip key={item.key} label={item.name} icon="folder" count={item.count} selected={category === item.key} onPress={() => setCategory(item.key)} />)}
              </ChipRow>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ flex: 1 }}><Checkbox checked={rates} onToggle={() => setRates((value) => !value)} label="Show rates" testID="catalogue-rates" /></View>
              <Button title={`${chooseTitle} · ${included.length} of ${all.length}`} icon="check-square" variant="outline" size="sm" onPress={() => setChoosing(true)} testID="catalogue-choose" />
            </View>
            {!business?.logo ? <Notice title="No business logo yet" body="Add it once and it prints on your catalogue and invoices." action="Add logo" onAction={() => router.push('/logo')} /> : null}
          </View>
          <View style={{ flex: 1, backgroundColor: PAPER_GREY }}>
            {html ? <HtmlPreview html={previewHtml(html)} background={PAPER_GREY} /> : photos && !chosen.length ? (
              <View style={{ flex: 1, justifyContent: 'center', padding: 18 }}>
                <EmptyState icon="check-square" title="Nothing ticked" body={`Tick the ${noun}s to put in the catalogue.`} action={<Button title={chooseTitle} icon="check-square" onPress={() => setChoosing(true)} />} />
              </View>
            ) : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.primary} /></View>}
          </View>
          <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: insets.bottom + 12, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}>
            <Button title="Share PDF" icon="share-2" onPress={() => void share()} disabled={!html || busy} loading={busy} testID="catalogue-share" />
          </View>
        </>
      )}

      <Sheet
        visible={choosing}
        onClose={() => setChoosing(false)}
        title={chooseTitle}
        subtitle="Ticked ones go in the catalogue. Your choice is saved."
        tall={all.length > 6}
        footer={<Button title="Done" icon="check" onPress={() => setChoosing(false)} testID="catalogue-choose-done" />}
      >
        <View style={{ paddingHorizontal: 18, gap: 2 }}>
        {included.length < all.length ? <Button title="Tick all" icon="check-square" variant="outline" size="sm" onPress={tickAll} /> : null}
        {all.map((product, index) => {
          const group = groupKey(product.category) ? product.category!.trim() : 'No category';
          const previous = index ? all[index - 1]! : null;
          const heading = !previous || groupKey(previous.category) !== groupKey(product.category);
          return (
            <React.Fragment key={product.id}>
              {heading ? <TextBlock size={12} weight="bold" color={colors.mutedForeground} style={{ marginTop: index ? 10 : 0 }}>{group}</TextBlock> : null}
              <Checkbox checked={!product.hideInCatalogue} onToggle={() => toggle(product)} label={product.subCategory?.trim() ? `${product.name} · ${product.subCategory.trim()}` : product.name} testID={`catalogue-pick-${index}`} />
            </React.Fragment>
          );
        })}
        </View>
      </Sheet>
    </View>
  );
}
