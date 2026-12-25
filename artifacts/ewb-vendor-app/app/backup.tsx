import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Divider, KeyValue, ListRow, ScreenHeader, StatusPill, TextBlock, type Tone } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { useColors } from '@/hooks/useColors';
import { formatDate, isPurchase } from '@/lib/domain';
import { BackupError, backupFileName, summarizeBackup } from '@/lib/backup';
import { pickBackupFile, shareBackupFile } from '@/lib/backup-file';
import { tr } from '@/lib/i18n';
import { useAppStore } from '@/state/app-store';
import { useAuth } from '@/state/auth';

/**
 * Backup & security (Account → Help & data): the records are saved to the user's account and sync by
 * themselves, so a new phone or the web app has them after signing in with the same login. Shows when they
 * last synced, what is saved, a sync now, a backup file to keep (Google Drive) and restore from, and the
 * account signed in.
 */
export default function BackupScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const store = useAppStore();
  const auth = useAuth();
  const dialog = useDialog();
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const saved = store.invoices.filter((invoice) => !invoice.unsaved);
  const purchases = saved.filter(isPurchase).length;
  const status: { tone: Tone; label: string } = store.storageError
    ? { tone: 'red', label: 'Storage problem on this phone' }
    : auth.previewMode
      ? { tone: 'amber', label: 'Preview: kept on this phone only' }
      : store.online === false
        ? { tone: 'amber', label: 'Offline: saved on this phone, backs up when online' }
        : store.lastSyncAt
          ? store.syncState === 'error'
            ? { tone: 'amber', label: 'The last backup did not finish. Tap Back up now.' }
            : { tone: 'green', label: 'Backed up to your account' }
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

  const saveFile = async () => {
    setSaving(true);
    try {
      await shareBackupFile(store.exportData(), backupFileName(store.business), 'Save backup to Google Drive');
    } catch {
      dialog.toast('Could not make the backup file. Try again.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const restore = async () => {
    setRestoring(true);
    try {
      const file = await pickBackupFile();
      if (!file) return;
      const summary = summarizeBackup(file);
      if (!summary.total) {
        await dialog.alert({ title: 'This backup is empty', message: 'It has no records to restore.' });
        return;
      }
      const own = new Set([store.business?.gstin, ...(store.business?.gstRegistrations ?? []).map((item) => item.gstin)].filter(Boolean));
      const otherFirm = Boolean(store.business && summary.gstin && !own.has(summary.gstin));
      // Each line translated on its own: the dialog cannot match the joined message.
      const firm = `${summary.firmName || 'E-Way Easy'}${summary.gstin ? ` · ${summary.gstin}` : ''}`;
      const lines = [
        summary.exportedAt ? tr(`${firm}, saved ${formatDate(summary.exportedAt, true)}`) : firm,
        tr(`${summary.invoices} invoices and challans, ${summary.purchases} purchase bills, ${summary.products} products, ${summary.parties} parties, ${summary.orders} orders.`),
        tr('Records missing from your account, or deleted since, come back. Records you already have stay as they are. Nothing is deleted.'),
      ];
      if (otherFirm) lines.push(tr('This backup is from another firm than the one in this account. Its records will be added to this account.'));
      const ok = await dialog.confirm({ title: 'Restore this backup?', message: lines.join('\n\n'), confirmLabel: 'Restore', icon: 'rotate-ccw', tone: otherFirm ? 'warning' : 'default' });
      if (!ok) return;
      const { restored, uploaded } = await store.restoreBackup(file);
      if (!uploaded) {
        await dialog.alert({ title: `Restored ${restored} records from the backup`, message: 'They are saved on this phone, but not on your account yet. Check the internet and tap Back up now. Do not sign out before that.', tone: 'warning' });
        return;
      }
      dialog.toast(restored ? `Restored ${restored} records from the backup` : 'Everything in this backup is already in your account', 'success');
    } catch (error) {
      const message = error instanceof BackupError || error instanceof Error ? error.message : '';
      await dialog.alert({ title: 'Could not restore', message: message || 'Try again.', tone: 'danger' });
    } finally {
      setRestoring(false);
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
          <Button title="Back up now" icon="refresh-cw" onPress={() => void backUp()} loading={syncing} disabled={auth.previewMode} testID="backup-now" />
        </Card>

        <Card>
          <TextBlock size={12} weight="bold" color={colors.mutedForeground}>BACKUP FILE · GOOGLE DRIVE</TextBlock>
          <TextBlock size={13} color={colors.mutedForeground}>Keep your own copy as a file. Tap Save backup file and choose Drive to keep it in your Google Drive (or WhatsApp, email or Files).</TextBlock>
          <TextBlock size={13} color={colors.mutedForeground}>Restore from file brings back the records in a backup file: missing or deleted records come back, and nothing in your account is deleted.</TextBlock>
          <Button title="Save backup file" icon="upload-cloud" onPress={() => void saveFile()} loading={saving} testID="backup-save-file" />
          <Button title="Restore from file" icon="rotate-ccw" variant="outline" onPress={() => void restore()} loading={restoring} disabled={auth.previewMode} testID="backup-restore-file" />
          <TextBlock size={12} color={colors.mutedForeground}>Product photos are not in the file; they stay in your account. Keep the file private: it has your business and bank details.</TextBlock>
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
});
