import React, { useState } from 'react';
import { ScrollView, Share, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, KeyValue, ListRow, ScreenHeader, StatusPill, TextBlock, type Tone } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { formatDate, isPurchase } from '@/lib/domain';
import { useAppStore } from '@/state/app-store';
import { useAuth } from '@/state/auth';

/**
 * Backup & security (Account → Help & data): the records are saved to the user's account and sync by
 * themselves, so a new phone or the web app has them after signing in with the same login. Shows when they
 * last synced, what is saved, a sync now, a copy to keep (Export my data), and the account signed in.
 */
export default function BackupScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const auth = useAuth();
  const dialog = useDialog();
  const [syncing, setSyncing] = useState(false);
  const saved = store.invoices.filter((invoice) => !invoice.unsaved);
  const purchases = saved.filter(isPurchase).length;
  const status: { tone: Tone; label: string } = store.storageError
    ? { tone: 'red', label: 'Storage problem on this phone' }
    : auth.previewMode
      ? { tone: 'amber', label: 'Preview: kept on this phone only' }
      : store.online === false
        ? { tone: 'amber', label: 'Offline: saved on this phone, backs up when online' }
        : store.lastSyncAt
          ? { tone: 'green', label: 'Backed up to your account' }
          : { tone: 'amber', label: 'Not backed up yet' };

  const backUp = async () => {
    setSyncing(true);
    try {
      const done = await store.syncNow();
      dialog.toast(done ? 'Backed up to your account' : 'Could not back up now. Check the internet and try again.', done ? 'success' : 'danger');
    } finally {
      setSyncing(false);
    }
  };

  const exportData = async () => {
    try {
      await Share.share({ title: 'E-Way Easy data export', message: store.exportData() });
    } catch {
      dialog.toast('Could not open the share sheet', 'danger');
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader title="Backup & security" subtitle="Your data and your login" />
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]}>
        <Card>
          <TextBlock size={12} weight="bold" color={colors.mutedForeground}>BACKUP</TextBlock>
          <View style={{ flexDirection: 'row' }}><StatusPill tone={status.tone} icon={status.tone === 'green' ? 'check' : 'alert-triangle'} label={status.label} /></View>
          <TextBlock size={13} color={colors.mutedForeground}>Everything you save is kept in your account and backs up by itself: invoices, purchases, products, parties and orders. On a new phone, or on ewayeasy.in/app, sign in with the same login and it is all there.</TextBlock>
          {store.storageError ? <TextBlock size={13} color={colors.dangerForeground}>{store.storageError}</TextBlock> : null}
          <KeyValue label="Last backup" value={store.lastSyncAt ? formatDate(store.lastSyncAt, true) : 'Not yet'} />
          <Divider />
          <KeyValue label="Invoices and challans" value={String(saved.length - purchases)} />
          <KeyValue label="Purchase bills" value={String(purchases)} />
          <KeyValue label="Products and services" value={String(store.products.length)} />
          <KeyValue label="Parties" value={String(store.parties.length)} />
          <KeyValue label="Customer orders" value={String(store.orders.length)} />
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Button title="Back up now" icon="refresh-cw" onPress={() => void backUp()} loading={syncing} disabled={auth.previewMode} testID="backup-now" /></View>
            <View style={{ flex: 1 }}><Button title="Export my data" icon="download" variant="outline" onPress={() => void exportData()} testID="backup-export" /></View>
          </View>
          <TextBlock size={12} color={colors.mutedForeground}>Export my data shares a copy of your records (JSON) to keep, for example on Google Drive or by email.</TextBlock>
        </Card>

        <Card>
          <TextBlock size={12} weight="bold" color={colors.mutedForeground}>SECURITY</TextBlock>
          <KeyValue label="Signed in as" value={auth.previewMode ? 'Preview' : auth.user?.email || '—'} />
          <TextBlock size={13} color={colors.mutedForeground}>The same login opens your account on this phone and on ewayeasy.in/app. Sign out from Account on a phone you no longer use.</TextBlock>
          <TextBlock size={13} color={colors.mutedForeground}>Your e-way bill and e-invoice API passwords are stored encrypted and used only to call those systems.</TextBlock>
        </Card>

        <Card style={{ padding: 0, gap: 0 }}>
          <ListRow icon="lock" title="Privacy & terms" detail="How your data is handled" onPress={() => router.push({ pathname: '/help', params: { section: 'privacy' } })} />
        </Card>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14, maxWidth: 720, width: '100%', alignSelf: 'center' },
  row: { flexDirection: 'row', gap: 10, marginTop: 4 },
});
