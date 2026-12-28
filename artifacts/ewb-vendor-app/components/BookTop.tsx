import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, usePathname, type Href } from 'expo-router';
import { Chip, IconButton, Segmented, SelectSheet } from '@/components/AppUI';
import { EMBEDDED } from '@/lib/embed';
import { formatDate } from '@/lib/domain';
import { useFinancialYear } from '@/state/financial-year';

type Tab = { label: string; path: string };
export const SALES_PURCHASE: Tab[] = [{ label: 'Sales', path: '/sales' }, { label: 'Purchase', path: '/purchases' }];
export const CASH_BANK: Tab[] = [{ label: 'Cash entry', path: '/cash-entry' }, { label: 'Bank entry', path: '/bank-entry' }];

/**
 * Top of a "My business" screen: the back arrow. Inside the website its menu leads here, so there is none; two screens
 * that share one entry of that menu (`tabs`) have the switch between them instead.
 */
export function BookTop({ tabs }: { tabs?: Tab[] }) {
  const pathname = usePathname();
  if (!EMBEDDED) {
    return <View style={styles.row}><IconButton icon="arrow-left" accessibilityLabel="Go back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/account'))} /></View>;
  }
  if (!tabs) return null;
  return (
    <View style={styles.tabs}>
      <Segmented options={tabs.map((tab) => ({ label: tab.label, value: tab.path }))} value={pathname} onChange={(path) => { if (path !== pathname) router.replace(path as Href); }} />
    </View>
  );
}

/** The financial year the books show. In the app it is chosen on the dashboard; the website has a dashboard of its own, so it is chosen here. */
export function YearChip() {
  const year = useFinancialYear();
  const [open, setOpen] = useState(false);
  if (!EMBEDDED) return null;
  return (
    <>
      <Chip label={year.range.label} icon="calendar" selected={!year.isCurrent} onPress={() => setOpen(true)} />
      <SelectSheet
        visible={open}
        onClose={() => setOpen(false)}
        title="Financial year"
        searchable={false}
        value={String(year.start)}
        options={year.options.map((option) => ({ value: String(option.start), label: option.label, detail: `${formatDate(option.from)} – ${formatDate(option.to)}${option.start === year.current ? ' · current year' : ''}` }))}
        onSelect={(start) => year.setStart(Number(start))}
      />
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  tabs: { width: '100%', maxWidth: 380 },
});
