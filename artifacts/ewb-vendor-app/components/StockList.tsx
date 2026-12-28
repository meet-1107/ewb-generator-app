import React, { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Button, Card, Chip, ChipRow, EmptyState, Heading, LoadMore, Notice, Page, Rows, SearchBar, SideBySide, TextBlock, WIDE_BODY } from '@/components/AppUI';
import { BookTop } from '@/components/BookTop';
import { PlanWall } from '@/components/PlanWall';
import { ProductRow, StockSheet } from '@/components/SavedDetails';
import { useColors } from '@/hooks/useColors';
import { useLoadMore } from '@/hooks/useLoadMore';
import { usePlan } from '@/hooks/usePlan';
import { useWide } from '@/hooks/useWide';
import { byGroup, isServiceProduct, liveStock, productLowStock, productsOfFirm, stockLevel, stockOf, type Product } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useStockInPlan, useStockMoves, useStockOn } from '@/state/stock';

const PAGE = 40;
type Show = 'all' | 'low' | 'out';
/** Nothing in hand: of the product, or of any of its variants. */
const isOut = (product: Product) => (product.variants?.length ? product.variants : [product]).some((item) => stockLevel(stockOf(item)) === 'out');

/** The products of the firm chosen now with their stock in hand, low and finished ones to filter by; a tap adjusts one's stock. */
export default function StockList() {
  const colors = useColors();
  const store = useAppStore();
  const plan = usePlan();
  const wide = useWide();
  const inPlan = useStockInPlan();
  const stockOn = useStockOn();
  const moves = useStockMoves();
  const [show, setShow] = useState<Show>('all');
  const [query, setQuery] = useState('');
  const [stocking, setStocking] = useState<string | null>(null);
  const list = useLoadMore(PAGE);

  const products = useMemo(
    () => productsOfFirm(store.products, store.business, store.activeGstin).filter((product) => !isServiceProduct(product)).map((product) => liveStock(product, moves)).sort(byGroup),
    [store.products, store.business, store.activeGstin, moves],
  );
  const low = useMemo(() => products.filter(productLowStock), [products]);
  const out = useMemo(() => products.filter(isOut), [products]);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (show === 'low' ? low : show === 'out' ? out : products).filter((product) => {
    if (!words.length) return true;
    const text = [product.name, product.itemCode, product.hsn, product.category, product.subCategory, ...(product.variants ?? []).flatMap((variant) => [variant.name, variant.itemCode])].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });

  const block = inPlan ? null : plan.blockOf('stock');
  if (block) return <PlanWall title="Stock" block={block} />;

  const business = store.business;
  const turnOn = () => {
    if (business) void store.saveBusiness({ ...business, productFormHidden: business.productFormHidden?.filter((part) => part !== 'stock') });
  };
  const pick = (next: Show) => () => { setShow(next); list.reset(); };

  return (
    <Page contentStyle={wide ? { gap: 14, ...WIDE_BODY } : { gap: 14 }} tab={false} onRefresh={() => void store.syncNow()} refreshing={store.syncState === 'syncing'} onEndReached={() => list.more(shown.length)}>
      <BookTop />
      <Heading eyebrow="Products" title="Stock" subtitle={`${products.length} product${products.length === 1 ? '' : 's'}`} right={<Button title="Add product" icon="plus" size="sm" variant="outline" onPress={() => router.push('/product')} testID="stock-add-product" />} />
      {!stockOn ? (
        <Notice title="Stock is turned off" body="It was turned off in the settings of the product form, so no screen shows it. The stock saved before is still there." action="Turn on stock" onAction={turnOn} />
      ) : !products.length ? (
        <Card><EmptyState icon="package" title="No products yet" body="Add your products with the stock you have now. A saved sale then takes its goods out, and a purchase bill brings them in." action={<Button title="Add product" icon="plus" onPress={() => router.push('/product')} />} /></Card>
      ) : (
        <SideBySide side={<>
          <SearchBar value={query} onChangeText={(value) => { setQuery(value); list.reset(); }} placeholder="Search product, code or HSN" />
          <ChipRow>
            <Chip label="All" count={products.length} selected={show === 'all'} onPress={pick('all')} />
            <Chip label="Low stock" icon="alert-triangle" count={low.length} selected={show === 'low'} onPress={pick('low')} />
            <Chip label="Out of stock" icon="slash" count={out.length} selected={show === 'out'} onPress={pick('out')} />
          </ChipRow>
          <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 18 }}>
            Tap a product to add, reduce or set its stock. A saved sale or delivery challan takes its goods out, and a purchase bill or credit note brings them in. Low stock shows once a product has a minimum stock.
          </TextBlock>
        </>}>
          {shown.length ? (
            <>
              <Card style={{ padding: 0, overflow: 'hidden' }}>
                <Rows>{shown.slice(0, list.limit).map((product) => <ProductRow key={product.id} product={product} icon="package" scope={store.photoScope} onPress={() => setStocking(product.id)} onStock={() => setStocking(product.id)} />)}</Rows>
              </Card>
              <LoadMore remaining={shown.length - list.limit} loading={list.loading} onPress={() => list.more(shown.length)} noun="more products" />
            </>
          ) : (
            <Card><EmptyState icon="search" title={words.length ? 'No matching products' : show === 'low' ? 'No low stock' : 'Nothing is out of stock'} body={words.length ? 'Try another name, code or HSN.' : show === 'low' ? 'Every product with a minimum stock is above it.' : 'Every product has stock in hand.'} /></Card>
          )}
        </SideBySide>
      )}
      <StockSheet product={stocking ? products.find((product) => product.id === stocking) : undefined} moves={moves} onClose={() => setStocking(null)} />
    </Page>
  );
}
