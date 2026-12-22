import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useWelcomeCredits } from '@/hooks/useWelcomeCredits';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useColors } from '@/hooks/useColors';
import { useAppStore, useScopedRecords } from '@/state/app-store';
import { useNotices } from '@/state/notices';
import { useDialog } from '@/components/Dialog';
import { fetchFirmDetails, withFirm } from '@/lib/gstin-firm';
import { useFinancialYear } from '@/state/financial-year';
import { ledgerSign } from '@/lib/ledger';
import { currentEinvoice, einvoiceApplies, einvoiceOn, hasEinvoice } from '@/lib/einvoice';
import {
  ewbStatusMeta,
  formatDate,
  formatRupees,
  invoiceTotals,
  istDate,
  liveEwbStatus,
  relativeTime,
  today,
  firmFor,
} from '@/lib/domain';
import { Card, IconButton, Notice, Page, SectionTitle, StatusPill, TextBlock, SelectSheet } from '@/components/AppUI';
import InvoiceCard from '@/components/InvoiceCard';
import { AccountButton, BrandBar } from '@/components/Brand';
import { SideMenu } from '@/components/SideMenu';
import { creditsConfirmed } from '@/lib/credit-notice';

export default function DashboardScreen() {
  const colors = useColors();
  const store = useAppStore();
  const notices = useNotices();
  const dialog = useDialog();
  const [menuOpen, setMenuOpen] = useState(false);
  // credited=N: just back from a successful credit purchase.
  const { credited } = useLocalSearchParams<{ credited?: string }>();
  const { invoices, purchases, ewbs } = useScopedRecords();
  const [refreshing, setRefreshing] = useState(false);
  const [gstinPicker, setGstinPicker] = useState(false);
  const [fyPicker, setFyPicker] = useState(false);
  // The financial year chosen here is the one every book and list opens in.
  const year = useFinancialYear();
  const fy = year.range;
  const fyEnd = year.isCurrent ? today() : fy.to;
  const registrations = store.business?.gstRegistrations ?? [];
  // The firm of the selected GSTIN (another GSTIN can be another firm).
  const firmName = store.business ? firmFor(store.business, store.activeGstin).name : '';
  // A second GSTIN added before firms were recorded still borrows the main business name.
  const activeRegistration = registrations.find((item) => item.gstin.toUpperCase() === store.activeGstin.toUpperCase());
  // Fetches the firm behind the selected GSTIN, shows it for confirmation, then saves it.
  const fetchFirm = async () => {
    const business = store.business;
    const gstin = store.activeGstin;
    if (!business || !gstin) return;
    const found = await fetchFirmDetails(gstin);
    if (!found) {
      const edit = await dialog.confirm({ title: 'Could not fetch the GST record', message: 'Try again in a moment, or enter the firm name and address yourself in Account → GST registrations.', confirmLabel: 'Open Account', cancelLabel: 'Close' });
      if (edit) router.push('/account');
      return;
    }
    const ok = await dialog.confirm({ title: 'Is this the firm for this GSTIN?', message: `${gstin}

${found.name}
${found.address}${found.pincode ? ` - ${found.pincode}` : ''}

From the GST record. It is printed on sales and purchases made with this GSTIN.`, confirmLabel: 'Yes, save', cancelLabel: 'Edit', icon: 'check-circle' });
    if (!ok) return router.push('/account');
    await store.saveBusiness(withFirm(business, gstin, found));
    dialog.toast(`Now showing ${found.name}`, 'success');
  };
  const needsFirm = Boolean(store.business && activeRegistration && !activeRegistration.name && store.activeGstin.toUpperCase() !== store.business.gstin.toUpperCase());

  // Selected financial year (1 April – 31 March). Drafts are not sales yet.
  const stats = useMemo(() => {
    const inYear = (date: string) => date >= fy.from && date <= fy.to;
    const fyInvoices = invoices.filter((invoice) => inYear(invoice.invoiceDate));
    const issued = fyInvoices.filter((invoice) => invoice.status !== 'draft');
    const fyEwbs = ewbs.filter((ewb) => inYear(istDate(ewb.generatedAt)));
    const live = ewbs.map((ewb) => ({ ewb, status: liveEwbStatus(ewb) }));
    // Saved purchase bills of the same year; drafts are not counted, as with sales.
    const bills = purchases.filter((purchase) => inYear(purchase.invoiceDate) && purchase.status !== 'draft');
    // E-invoices of this year's saved invoices (as on the E-invoice tab): live and test IRNs, cancelled ones apart.
    const saved = issued.filter((invoice) => !invoice.unsaved);
    const irns = saved.map((invoice) => currentEinvoice(invoice)).filter((einvoice) => einvoice !== undefined);
    return {
      // Delivery challans are rough challans (not sales or purchases); credit notes reduce the total.
      sales: issued.reduce((sum, invoice) => sum + ledgerSign(invoice) * invoiceTotals(invoice).total, 0),
      purchases: bills.reduce((sum, purchase) => sum + ledgerSign(purchase) * invoiceTotals(purchase).total, 0),
      purchaseCount: bills.length,
      invoiceCount: fyInvoices.length,
      issuedCount: issued.length,
      drafts: fyInvoices.length - issued.length,
      ewbCount: fyEwbs.filter((ewb) => liveEwbStatus(ewb) !== 'cancelled').length,
      cancelled: fyEwbs.filter((ewb) => liveEwbStatus(ewb) === 'cancelled').length,
      einvoiceCount: irns.filter((einvoice) => !einvoice.cancelledAt).length,
      einvoiceTest: irns.filter((einvoice) => !einvoice.cancelledAt && einvoice.testMode).length,
      einvoiceCancelled: irns.filter((einvoice) => einvoice.cancelledAt).length,
      einvoiceWaiting: saved.filter((invoice) => einvoiceApplies(invoice, store.business) && !hasEinvoice(invoice)).length,
      expiringSoon: live.filter(({ status, ewb }) => status === 'active' && Date.parse(ewb.validUntil) - Date.now() < 8 * 3_600_000),
    };
  }, [invoices, purchases, ewbs, fy.from, fy.to, store.business]);
  // Only for a GSTIN with e-invoicing on (E-invoice tab), or one that already has e-invoices this year.
  const showEinvoices = einvoiceOn(store.business, store.activeGstin) || stats.einvoiceCount + stats.einvoiceCancelled > 0;
  const difference = stats.sales - stats.purchases;

  useEffect(() => {
    void store.refreshWallet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.workspaceId]);
  const wallet = store.wallet;
  const lowCredits = Boolean(wallet && wallet.balance < wallet.costs.generate);
  const welcomeCredits = useWelcomeCredits();

  const refresh = async () => {
    setRefreshing(true);
    await Promise.allSettled([store.refreshEwbs({ full: true }), store.syncNow(), store.refreshServices(), store.refreshWallet()]);
    setRefreshing(false);
  };

  const activity = useMemo(() => {
    const items = [
      ...[...invoices, ...purchases].map((invoice) => ({ kind: 'invoice' as const, at: invoice.updatedAt, invoice })),
      ...ewbs.map((ewb) => ({ kind: 'ewb' as const, at: ewb.history[ewb.history.length - 1]?.at ?? ewb.generatedAt, ewb })),
    ];
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  }, [invoices, purchases, ewbs]);

  const sandbox = store.config?.ewbProvider?.sandbox;
  const lastSync = store.lastSyncAt ?? store.ewbsFetchedAt;

  return (
    <Page contentStyle={styles.page} onRefresh={refresh} refreshing={refreshing}>
      <BrandBar left={<IconButton icon="menu" accessibilityLabel="Open menu" onPress={() => setMenuOpen(true)} filled color={colors.primary} />} right={<>
        <Pressable
          onPress={() => router.push('/notifications')}
          accessibilityRole="button"
          accessibilityLabel={notices.unread ? `Notifications, ${notices.unread} new` : 'Notifications'}
          testID="dashboard-notifications"
          hitSlop={6}
          style={({ pressed }) => [styles.bell, { backgroundColor: colors.card, borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
        >
          <Feather name="bell" size={18} color={colors.primary} />
          {notices.unread ? (
            <View style={[styles.bellBadge, { backgroundColor: colors.destructive, borderColor: colors.background }]}>
              <TextBlock size={10} weight="bold" color={colors.destructiveForeground}>{notices.unread > 9 ? '9+' : String(notices.unread)}</TextBlock>
            </View>
          ) : null}
        </Pressable>
        <AccountButton />
      </>} />
      <View style={styles.topline}>
        <Pressable
          onPress={() => registrations.length > 1 && setGstinPicker(true)}
          style={{ flex: 1, gap: 3 }}
          accessibilityRole={registrations.length > 1 ? 'button' : undefined}
          accessibilityLabel={`Business ${firmName}, GSTIN ${store.activeGstin}${registrations.length > 1 ? '. Tap to switch registration' : ''}`}
        >
          <TextBlock size={16} weight="bold" numberOfLines={1}>{firmName || 'Your business'}</TextBlock>
          <View style={styles.gstinRow}>
            <TextBlock size={12} color={colors.mutedForeground} style={{ letterSpacing: 0.4 }}>{store.activeGstin || 'GSTIN not added'}</TextBlock>
            {registrations.length > 1 ? <Feather name="chevron-down" size={14} color={colors.mutedForeground} /> : null}
          </View>
        </Pressable>
        <Pressable
          onPress={() => setFyPicker(true)}
          accessibilityRole="button"
          accessibilityLabel={`Financial year ${fy.label}. Tap to switch year`}
          testID="dashboard-fy"
          hitSlop={6}
          style={({ pressed }) => [styles.fyChip, { backgroundColor: year.isCurrent ? colors.card : colors.warmAccentSoft, borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
        >
          <TextBlock size={12} weight="semibold">{fy.label}</TextBlock>
          <Feather name="chevron-down" size={14} color={colors.mutedForeground} />
        </Pressable>
      </View>
      {year.isCurrent ? null : (
        <Pressable onPress={() => year.setStart(year.current)} accessibilityRole="button" testID="dashboard-fy-back">
          <TextBlock size={12} color={colors.mutedForeground}>Viewing {fy.label} · <TextBlock size={12} weight="semibold" color={colors.primary}>tap to go back to the current year</TextBlock></TextBlock>
        </Pressable>
      )}
      {needsFirm ? <Notice tone="warning" title="Set the firm for this GSTIN" body={`${store.activeGstin} still shows ${firmName}. Fetch this GSTIN's firm name and address from the GST record so sales and purchases print the right firm.`} action="Fetch from GST record" onAction={() => void fetchFirm()} /> : null}

      <View style={{ gap: 3 }}>
        <View style={styles.syncRow}>
          <View style={[styles.syncDot, { backgroundColor: store.online === false ? colors.warmAccent : store.syncState === 'error' ? colors.destructive : colors.primary }]} />
          <TextBlock size={12} color={colors.mutedForeground}>
            {store.online === false ? `Offline · showing data from ${lastSync ? relativeTime(lastSync) : 'this device'}` : store.syncState === 'syncing' ? 'Syncing…' : lastSync ? `Synced ${relativeTime(lastSync)}` : 'Not synced yet'}
          </TextBlock>
        </View>
      </View>

      {credited && Number(credited) > 0 && creditsConfirmed(Number(credited)) ? (
        <Notice
          tone="success"
          title={`Payment successful · ${Number(credited).toLocaleString('en-IN')} credits added`}
          body={wallet ? `Your wallet now has ${wallet.balance.toLocaleString('en-IN')} credits. The invoice is in Wallet → Billing invoices.` : 'The invoice is in Wallet → Billing invoices.'}
          action="Done"
          onAction={() => router.setParams({ credited: undefined })}
        />
      ) : null}
      <Pressable onPress={() => router.push('/wallet')} accessibilityRole="button" accessibilityLabel={`Wallet: ${wallet ? `${wallet.balance} credits` : 'balance loading'}. Open wallet`} testID="dashboard-wallet">
        {({ pressed }) => (
          <LinearGradient colors={[colors.heroEnd, colors.heroStart]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[styles.wallet, pressed && { opacity: 0.92 }]}>
            <View style={[styles.walletIcon, { backgroundColor: 'rgba(255, 253, 246, 0.12)' }]}><Feather name="credit-card" size={19} color={colors.warmAccent} /></View>
            <View style={{ flex: 1, gap: 1 }}>
              <TextBlock size={11} weight="bold" color={colors.heroMuted} style={{ letterSpacing: 1 }}>WALLET</TextBlock>
              <TextBlock size={20} weight="bold" color={colors.heroText} numberOfLines={1}>
                {wallet ? wallet.balance : '—'}<TextBlock size={13} weight="semibold" color={lowCredits ? colors.warmAccent : colors.heroMuted}> credits{lowCredits ? ' · low' : ''}</TextBlock>
              </TextBlock>
            </View>
            <Pressable onPress={() => router.push('/wallet')} style={({ pressed: on }) => [styles.walletButton, { backgroundColor: colors.warmAccent, opacity: on ? 0.85 : 1 }]} accessibilityRole="button" testID="dashboard-add-credits">
              <Feather name="plus" size={15} color="#1b1206" />
              <TextBlock size={13} weight="bold" color="#1b1206">Add credits</TextBlock>
            </Pressable>
          </LinearGradient>
        )}
      </Pressable>

      <LinearGradient colors={[colors.heroStart, colors.heroEnd]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
        <View style={styles.heroDecor} />
        <TextBlock size={11} weight="bold" color={colors.heroMuted} style={{ letterSpacing: 1 }}>TOTAL SALES · {fy.label}</TextBlock>
        <TextBlock size={32} weight="bold" color={colors.heroText} style={{ letterSpacing: -1 }} fit>{formatRupees(stats.sales)}</TextBlock>
        <TextBlock size={12} color={colors.heroMuted}>{formatDate(fy.from)} – {formatDate(fyEnd)} · {stats.issuedCount} invoice{stats.issuedCount === 1 ? '' : 's'}{stats.drafts ? ` · ${stats.drafts} draft${stats.drafts === 1 ? '' : 's'} not counted` : ''}</TextBlock>
        <View style={styles.heroActions}>
          <Pressable onPress={() => router.push('/invoice/new')} style={({ pressed }) => [styles.heroButton, { backgroundColor: colors.warmAccent, opacity: pressed ? 0.85 : 1 }]} accessibilityRole="button" testID="dashboard-new-invoice">
            <Feather name="plus" size={17} color="#1b1206" />
            <TextBlock size={14} weight="bold" color="#1b1206">Sales entry</TextBlock>
          </Pressable>
          <Pressable onPress={() => router.push('/purchase/new')} style={({ pressed }) => [styles.heroButton, styles.heroGhost, { opacity: pressed ? 0.8 : 1 }]} accessibilityRole="button" testID="dashboard-new-purchase">
            <Feather name="shopping-cart" size={16} color={colors.heroText} />
            <TextBlock size={14} weight="semibold" color={colors.heroText}>Purchase entry</TextBlock>
          </Pressable>
        </View>
      </LinearGradient>

      <View style={styles.stats}>
        <MoneyCard label="Total purchase" value={formatRupees(stats.purchases)} hint={`${stats.purchaseCount} bill${stats.purchaseCount === 1 ? '' : 's'} · ${fy.label}`} onPress={() => router.push('/purchases')} testID="stat-purchases" />
        <MoneyCard
          label="Difference"
          value={`${difference > 0 ? '+ ' : difference < 0 ? '− ' : ''}${formatRupees(Math.abs(difference))}`}
          hint="Sales − Purchase"
          color={difference > 0 ? colors.successForeground : difference < 0 ? colors.dangerForeground : undefined}
          testID="stat-difference"
        />
      </View>

      <View style={styles.stats}>
        <MoneyCard label="Total invoices" value={String(stats.invoiceCount)} hint={fy.label} onPress={() => router.push({ pathname: '/(tabs)/invoices', params: { from: fy.from, to: fy.to } })} testID="stat-invoices" />
        <MoneyCard label="Total e-way bills" value={String(stats.ewbCount)} hint={stats.cancelled ? `${fy.label} · ${stats.cancelled} cancelled` : fy.label} onPress={() => router.push({ pathname: '/(tabs)/ewbs', params: { status: 'all', period: '', from: fy.from, to: fy.to } })} testID="stat-ewbs" />
      </View>

      {showEinvoices ? (
        <View style={styles.stats}>
          <MoneyCard
            label="Total e-invoices"
            value={String(stats.einvoiceCount)}
            hint={stats.einvoiceCancelled ? `${fy.label} · ${stats.einvoiceCancelled} cancelled` : stats.einvoiceTest ? `${fy.label} · ${stats.einvoiceTest} test` : fy.label}
            onPress={() => router.push('/(tabs)/einvoice')}
            testID="stat-einvoices"
          />
          <MoneyCard
            label="Waiting for e-invoice"
            value={String(stats.einvoiceWaiting)}
            hint={stats.einvoiceWaiting ? 'Tap to generate' : 'All done'}
            color={stats.einvoiceWaiting ? colors.warningForeground : undefined}
            onPress={() => router.push('/(tabs)/einvoice')}
            testID="stat-einvoice-waiting"
          />
        </View>
      ) : null}

      {sandbox ? <Notice title="Sandbox mode" body="E-way bills come from a test provider. Nothing is sent to the government portal — use test data only." tone="warning" /> : null}
      {store.online === false ? <Notice title="You're offline" body="Drafts keep saving on this device. E-way bill generation needs a connection and is never queued." tone="info" /> : null}
      {store.storageError ? <Notice title="Storage problem" body={store.storageError} tone="danger" /> : null}
      {welcomeCredits ? (
        <Notice
          tone="success"
          title={`Get ${welcomeCredits} free credits`}
          body="Save your e-way bill portal API login for your GSTIN. Once the portal accepts it, the free credits are added to your wallet. Once per GSTIN."
          action="Start step-by-step setup"
          onAction={() => router.push('/ewb-setup')}
        />
      ) : null}
      {stats.expiringSoon.length ? (
        <Notice
          tone="danger"
          title={`${stats.expiringSoon.length} e-way bill${stats.expiringSoon.length === 1 ? '' : 's'} expiring soon`}
          body={`${stats.expiringSoon[0]!.ewb.ewbNumber} expires ${relativeTime(stats.expiringSoon[0]!.ewb.validUntil)}. Extend it if the goods are still in transit.`}
          action="Review bill"
          onAction={() => router.push(`/ewb/${stats.expiringSoon[0]!.ewb.id}`)}
        />
      ) : null}

      <SectionTitle title="Recent activity" action={activity.length ? 'All invoices' : undefined} onPress={() => router.push('/(tabs)/invoices')} />
      {activity.length ? (
        <View style={{ gap: 10 }}>
          {activity.map((item) => item.kind === 'invoice'
            ? <InvoiceCard key={`i-${item.invoice.id}`} invoice={item.invoice} onPress={() => router.push({ pathname: '/invoice/[id]', params: { id: item.invoice.id, view: '1' } })} />
            : <EwbActivity key={`e-${item.ewb.id}`} ewb={item.ewb} />)}
        </View>
      ) : (
        <Card style={styles.emptyCard}>
          <View style={[styles.emptyMark, { backgroundColor: colors.accent }]}><Feather name="zap" size={21} color={colors.primary} /></View>
          <View style={{ flex: 1, gap: 4 }}>
            <TextBlock size={15} weight="semibold">Create your first invoice</TextBlock>
            <TextBlock size={12} color={colors.mutedForeground} style={{ lineHeight: 17 }}>Fill it once, review it, and generate the e-way bill from the same details.</TextBlock>
          </View>
        </Card>
      )}

      <SelectSheet
        visible={gstinPicker}
        onClose={() => setGstinPicker(false)}
        title="Switch GST registration"
        searchable={false}
        value={store.activeGstin}
        options={registrations.map((registration) => ({ value: registration.gstin, label: registration.displayName || registration.gstin, detail: `${registration.gstin} · ${registration.state || 'State not set'}` }))}
        onSelect={(gstin) => void store.setActiveGstin(gstin)}
      />
      <SelectSheet
        visible={fyPicker}
        onClose={() => setFyPicker(false)}
        title="Financial year"
        searchable={false}
        value={String(year.start)}
        options={year.options.map((option) => ({ value: String(option.start), label: option.label, detail: `${formatDate(option.from)} – ${formatDate(option.to)}${option.start === year.current ? " · current year" : ""}` }))}
        onSelect={(start) => year.setStart(Number(start))}
      />
      <SideMenu visible={menuOpen} onClose={() => setMenuOpen(false)} />
    </Page>
  );
}

function EwbActivity({ ewb }: { ewb: Parameters<typeof liveEwbStatus>[0] }) {
  const colors = useColors();
  const status = liveEwbStatus(ewb);
  const meta = ewbStatusMeta(status);
  const last = ewb.history[ewb.history.length - 1];
  return (
    <Card onPress={() => router.push(`/ewb/${ewb.id}`)} style={styles.ewbCard} accessibilityLabel={`E-way bill ${ewb.ewbNumber}, ${meta.label}`}>
      <View style={[styles.ewbIcon, { backgroundColor: colors.warmAccentSoft }]}><Feather name="truck" size={17} color={colors.warningForeground} /></View>
      <View style={{ flex: 1, gap: 3 }}>
        <TextBlock size={14} weight="semibold">EWB {ewb.ewbNumber}</TextBlock>
        <TextBlock size={12} color={colors.mutedForeground} numberOfLines={1}>{last?.action ?? 'Generated'} · {ewb.buyerName} · {relativeTime(last?.at ?? ewb.generatedAt)}</TextBlock>
      </View>
      <StatusPill label={meta.label} tone={meta.tone} />
    </Card>
  );
}

/** A compact total in half the row: label, amount or count, and a short note. */
function MoneyCard({ label, value, hint, color, onPress, testID }: { label: string; value: string; hint: string; color?: string; onPress?: () => void; testID?: string }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} disabled={!onPress} testID={testID} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={`${label}: ${value}`}
      style={({ pressed }) => [styles.money, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.85 }]}>
      <TextBlock size={12} weight="medium" color={colors.mutedForeground}>{label}</TextBlock>
      <TextBlock size={17} weight="bold" color={color} fit>{value}</TextBlock>
      <TextBlock size={11} color={colors.mutedForeground} numberOfLines={1}>{hint}</TextBlock>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // flexBasis 0: both cards stay half the row however long the amount is.
  money: { flex: 1, flexBasis: 0, minWidth: 140, borderWidth: 1, borderRadius: 18, padding: 14, gap: 3 },
  bell: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  bellBadge: { position: 'absolute', top: -4, right: -4, minWidth: 18, height: 18, borderRadius: 9, borderWidth: 2, paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center' },
  page: { gap: 16 },
  topline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fyChip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 6 },
  gstinRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  syncRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  syncDot: { width: 7, height: 7, borderRadius: 4 },
  hero: { borderRadius: 24, padding: 18, gap: 6, overflow: 'hidden' },
  heroDecor: { position: 'absolute', right: -50, top: -60, width: 180, height: 180, borderRadius: 90, borderWidth: 26, borderColor: 'rgba(247, 236, 216, 0.06)' },
  wallet: { borderRadius: 20, paddingVertical: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  walletIcon: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  walletButton: { minHeight: 38, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 5 },
  heroActions: { flexDirection: 'row', gap: 9, marginTop: 12 },
  heroButton: { flex: 1, minHeight: 48, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 10 },
  heroGhost: { borderWidth: 1, borderColor: 'rgba(255, 253, 246, 0.28)', backgroundColor: 'rgba(255, 253, 246, 0.06)' },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  emptyCard: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  emptyMark: { width: 44, height: 44, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  ewbCard: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 14 },
  ewbIcon: { width: 39, height: 39, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
