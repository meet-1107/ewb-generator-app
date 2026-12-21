import React from 'react';
import { StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Card, Heading, ListRow, Page, StatusPill } from '@/components/AppUI';
import { AccountButton } from '@/components/Brand';
import { useAppSelector } from '@/state/app-store';

/**
 * "More" as a page. Android opens a sheet above the tab bar instead (see _layout.tsx) and never
 * shows this; iOS's native tab bar can't open one, so it lands here.
 */
export default function MoreScreen() {
  const newOrders = useAppSelector((store) => store.orders.filter((order) => order.status === 'new').length);
  return (
    <Page contentStyle={styles.page}>
      <Heading title="More" right={<AccountButton />} />
      <Card style={styles.card}>
        <ListRow icon="users" title="Parties" detail="Customers and suppliers" onPress={() => router.push('/saved/parties')} testID="more-parties" />
        <ListRow icon="package" title="Products" detail="Products and services" onPress={() => router.push('/saved/products')} testID="more-products" />
        <ListRow icon="shopping-bag" title="Customer orders" detail="Orders from your catalogue link" onPress={() => router.push('/my-orders')} testID="more-orders"
          right={newOrders ? <StatusPill label={`New · ${newOrders}`} tone="blue" /> : undefined} />
      </Card>
    </Page>
  );
}

const styles = StyleSheet.create({
  page: { gap: 16 },
  card: { padding: 0, overflow: 'hidden' },
});
