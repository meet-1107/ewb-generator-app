import React, { useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Chip, ChipRow, Divider, EmptyState, ListRow, ScreenHeader, SearchBar, StatusPill, TextBlock, type Tone } from '@/components/AppUI';
import { AccountButton } from '@/components/Brand';
import { useColors } from '@/hooks/useColors';
import { formatInr, relativeTime } from '@/lib/domain';
import { orderBuyer, orderState, orderTotals, orderUnitsText, type CatalogueOrder, type OrderState } from '@/lib/orders';
import { useAppStore } from '@/state/app-store';

type Filter = 'open' | 'converted' | 'rejected' | 'all';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'converted', label: 'Done' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'all', label: 'All' },
];
const inFilter = (state: OrderState, filter: Filter) => filter === 'all'
  || (filter === 'open' && (state === 'new' || state === 'open'))
  || (filter === 'converted' && (state === 'converted' || state === 'done'))
  || (filter === 'rejected' && state === 'rejected');

export const ORDER_PILL: Record<OrderState, { label: string; tone: Tone }> = {
  new: { label: 'New', tone: 'blue' },
  open: { label: 'Open', tone: 'amber' },
  converted: { label: 'Converted', tone: 'green' },
  done: { label: 'Done', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
};

/**
 * Customer orders: what customers sent from the catalogue link, newest first. `tab`: opened from the More sheet
 * (Android, the tab bar stays); otherwise a page of its own with a back button (iOS's More page).
 */
export default function OrderList({ tab = false }: { tab?: boolean }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const [filter, setFilter] = useState<Filter>('open');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  // New orders come with the account's sync: fetch them when the list opens.
  const { syncNow } = store;
  useEffect(() => { void syncNow(); }, [syncNow]);

  const refresh = async () => {
    setRefreshing(true);
    await syncNow();
    setRefreshing(false);
  };

  const all = useMemo(() => [...store.orders]
    .map((order) => ({ order, state: orderState(order, store.invoices) }))
    .sort((a, b) => b.order.createdAt.localeCompare(a.order.createdAt)), [store.orders, store.invoices]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((item) => [item.value, all.filter((entry) => inFilter(entry.state, item.value)).length])) as Record<Filter, number>, [all]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter(({ order, state }) => {
      if (!inFilter(state, query ? 'all' : filter)) return false;
      if (!words.length) return true;
      const text = [String(order.number), order.customer.name, order.customer.firmName, order.customer.mobile, order.customer.gstin, ...order.lines.map((line) => line.name)].join(' ').toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [all, filter, query]);
  const fresh = counts.open ? all.filter((entry) => entry.state === 'new').length : 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader back={!tab} title="Customer orders" subtitle={fresh ? `${fresh} new · from your catalogue link` : 'From your catalogue link'} right={tab ? <AccountButton /> : undefined} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + (tab ? 120 : 40) }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={colors.primary} colors={[colors.primary]} />}
      >
        <Card style={styles.flush}>
          <ListRow icon="link" title="Share order link" detail="Customers choose products by pack or quantity and send the order here" onPress={() => router.push({ pathname: '/catalogue', params: { link: '1' } })} testID="orders-share-link" />
        </Card>
        {all.length ? (
          <>
            {all.length > 5 ? <SearchBar value={query} onChangeText={setQuery} placeholder="Search orders, customers, products" /> : null}
            {!query ? (
              <ChipRow>
                {FILTERS.map((item) => <Chip key={item.value} label={item.label} count={counts[item.value]} selected={filter === item.value} onPress={() => setFilter(item.value)} />)}
              </ChipRow>
            ) : null}
            {shown.length ? (
              <Card style={styles.flush}>
                {shown.map(({ order, state }, index) => (
                  <React.Fragment key={order.id}>
                    {index ? <Divider inset={64} /> : null}
                    <OrderRow order={order} state={state} />
                  </React.Fragment>
                ))}
              </Card>
            ) : (
              <Card><EmptyState icon="shopping-bag" title={query ? 'No matches' : filter === 'open' ? 'No open orders' : 'Nothing here'} body={query ? 'Try another search.' : filter === 'open' ? 'Orders you have not converted or rejected show here.' : 'Orders show here as you work on them.'} /></Card>
            )}
          </>
        ) : (
          <Card>
            <EmptyState
              icon="shopping-bag"
              title="No orders yet"
              body="Share your catalogue link on WhatsApp. When a customer sends an order, it comes here with their details, and you get a notification."
              action={<Button title="Share order link" icon="share-2" onPress={() => router.push({ pathname: '/catalogue', params: { link: '1' } })} />}
            />
          </Card>
        )}
      </ScrollView>
    </View>
  );
}

function OrderRow({ order, state }: { order: CatalogueOrder; state: OrderState }) {
  const colors = useColors();
  const total = order.rates ? orderTotals(order).total : 0;
  const contact = order.customer.firmName?.trim() ? `${order.customer.name} · ${order.customer.mobile}` : order.customer.mobile;
  const items = `${order.lines.length} item${order.lines.length === 1 ? '' : 's'} · ${orderUnitsText(order)}${total ? ` · ${formatInr(total)}` : ''}`;
  const pill = ORDER_PILL[state];
  return (
    <ListRow
      icon="shopping-bag"
      title={`#${order.number} · ${orderBuyer(order)}`}
      lines={[contact, items]}
      onPress={() => router.push({ pathname: '/order/[id]', params: { id: order.id } })}
      testID={`order-${order.number}`}
      right={(
        <View style={styles.right}>
          <StatusPill label={pill.label} tone={pill.tone} />
          <TextBlock size={11} color={colors.mutedForeground}>{relativeTime(order.createdAt)}</TextBlock>
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  body: { padding: 18, gap: 14 },
  flush: { padding: 0, gap: 0, overflow: 'hidden' },
  right: { alignItems: 'flex-end', gap: 4 },
});
