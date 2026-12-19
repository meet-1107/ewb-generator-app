import React from 'react';
import { StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Card, Heading, ListRow, Page } from '@/components/AppUI';
import { AccountButton } from '@/components/Brand';

/**
 * "More" as a page. Android opens a sheet above the tab bar instead (see _layout.tsx) and never
 * shows this; iOS's native tab bar can't open one, so it lands here.
 */
export default function MoreScreen() {
  return (
    <Page contentStyle={styles.page}>
      <Heading title="More" right={<AccountButton />} />
      <Card style={styles.card}>
        <ListRow icon="users" title="Parties" detail="Customers and suppliers" onPress={() => router.push('/saved/parties')} testID="more-parties" />
        <ListRow icon="package" title="Products" detail="Products and services" onPress={() => router.push('/saved/products')} testID="more-products" />
      </Card>
    </Page>
  );
}

const styles = StyleSheet.create({
  page: { gap: 16 },
  card: { padding: 0, overflow: 'hidden' },
});
