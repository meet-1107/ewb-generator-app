import React, { useCallback, useMemo, useState } from 'react';
import { Linking, Pressable, Share, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import { useColors } from '@/hooks/useColors';
import { useAppStore, useScopedRecords } from '@/state/app-store';
import { useAuth } from '@/state/auth';
import { useFinancialYear } from '@/state/financial-year';
import { defaultBank, formatRupees, INVOICE_COLORS, invoiceAccent, templates } from '@/lib/domain';
import { accountBook, accountLabel, CASH, inPeriod, partySummaries, periodRange, scopedEntries } from '@/lib/ledger';
import { Button, Card, ColorField, Divider, Heading, ListRow, Notice, Page, SectionTitle, Sheet, StatusPill, TextBlock } from '@/components/AppUI';
import { useDialog } from '@/components/Dialog';
import { LANGUAGES, setLanguage, tr, useLanguage } from '@/lib/i18n';
import { BrandBar } from '@/components/Brand';
import { api, SUPPORT_EMAIL, type EinvoiceLogins, type EwbCredential } from '@/lib/api';
import { einvoiceOn } from '@/lib/einvoice';
import { openPlayStore } from '@/lib/play-store';
import { pushClient } from '@/lib/push';

type LoginSummary = { line: string; pill: { label: string; tone: 'green' | 'amber' | 'red' | 'neutral' } } | null;

/** The API username saved for each GSTIN and whether the portal accepted it, in one line. */
function loginSummary(credentials: EwbCredential[] | undefined, gstins: string[], testMode: boolean): LoginSummary {
  if (!credentials) return null;
  const of = (gstin: string) => credentials.find((item) => item.gstin.toUpperCase() === gstin);
  if (gstins.length <= 1) {
    const login = gstins[0] ? of(gstins[0]) : credentials[0];
    if (!login) return { line: 'Not added yet · tap for the steps', pill: { label: 'Add login', tone: 'amber' } };
    // E-invoices using the e-way bill API login.
    if (login.source === 'ewb') {
      if (login.status === 'refused') return { line: 'E-way bill API login not accepted for e-invoices · tap for the steps', pill: { label: 'Add login', tone: 'amber' } };
      return { line: `Uses your e-way bill API login ${login.username}`, pill: { label: login.status === 'verified' ? 'Verified' : 'Ready', tone: 'green' } };
    }
    if (login.status === 'verified') return { line: `API username ${login.username}`, pill: { label: 'Verified', tone: 'green' } };
    if (login.status === 'refused') return { line: `API username ${login.username} · refused by the portal`, pill: { label: 'Fix login', tone: 'red' } };
    return { line: `API username ${login.username}`, pill: { label: testMode ? 'Saved · test mode' : 'Not verified', tone: 'amber' } };
  }
  const verified = gstins.filter((gstin) => of(gstin)?.status === 'verified').length;
  // E-invoices using the e-way bill API login are ready until the e-invoice portal refuses it.
  const ready = gstins.filter((gstin) => { const login = of(gstin); return login?.status === 'verified' || (login?.source === 'ewb' && login.status !== 'refused'); }).length;
  const refused = gstins.some((gstin) => { const login = of(gstin); return login?.status === 'refused' && login.source !== 'ewb'; });
  return {
    line: ready > verified ? `${ready} of ${gstins.length} GSTINs ready` : `${verified} of ${gstins.length} GSTINs verified`,
    pill: ready === gstins.length ? { label: verified === gstins.length ? 'Verified' : 'Ready', tone: 'green' } : refused ? { label: 'Fix login', tone: 'red' } : { label: 'Add login', tone: 'amber' },
  };
}

/** The e-invoice box: only GSTINs with e-invoices turned on need a login, so with all of them off it asks for nothing. */
function einvoiceLoginSummary(credentials: EwbCredential[] | undefined, gstins: string[], onGstins: string[], testMode: boolean): LoginSummary {
  if (!credentials) return null;
  if (!onGstins.length) {
    const shared = gstins.some((gstin) => credentials.some((item) => item.gstin.toUpperCase() === gstin && item.source === 'ewb' && item.status !== 'refused'));
    return {
      line: shared ? 'Turned off · your e-way bill API login is used when you turn it on' : 'Turned off · needed only after you turn on e-invoices',
      pill: { label: 'Off', tone: 'neutral' },
    };
  }
  return loginSummary(credentials, onGstins, testMode);
}

function ApiLoginBox({ title, icon, summary, onPress }: { title: string; icon: keyof typeof Feather.glyphMap; summary: LoginSummary; onPress: () => void; testID?: string }) {
  const colors = useColors();
  return (
    <Card onPress={onPress} accessibilityLabel={title} style={{ gap: 10 }}>
      <View style={styles.planTop}>
        <View style={[styles.loginIcon, { backgroundColor: colors.accent }]}><Feather name={icon} size={18} color={colors.primary} /></View>
        <View style={{ flex: 1, gap: 2 }}>
          <TextBlock size={15} weight="bold">{title}</TextBlock>
          <TextBlock size={12} color={colors.mutedForeground} numberOfLines={2}>{summary ? summary.line : 'Checking…'}</TextBlock>
        </View>
        {summary ? <StatusPill label={summary.pill.label} tone={summary.pill.tone} /> : null}
        <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
      </View>
      <TextBlock size={12} color={colors.mutedForeground}>Full guide with pictures, then your API username and API password.</TextBlock>
    </Card>
  );
}

export default function AccountScreen() {
  const colors = useColors();
  const auth = useAuth();
  const store = useAppStore();
  const records = useScopedRecords();
  const fy = useFinancialYear();
  const dialog = useDialog();
  const language = useLanguage();

  // API logins for the two boxes under My business: read again each time the screen is opened.
  const [ewbLogins, setEwbLogins] = useState<{ credentials: EwbCredential[] } | null>(null);
  const [einvoiceLogins, setEinvoiceLogins] = useState<EinvoiceLogins | null>(null);
  const workspaceId = store.workspaceId;
  useFocusEffect(useCallback(() => {
    if (!workspaceId) return;
    let active = true;
    api.ewbCredentials().then((result) => { if (active) setEwbLogins({ credentials: result.credentials }); }, () => undefined);
    api.einvoiceCredentials().then((result) => { if (active) setEinvoiceLogins(result); }, () => undefined);
    return () => { active = false; };
  }, [workspaceId]));

  const business = store.business;
  // The API login boxes speak for the company switched to on the Dashboard only, like the login screens they open.
  const loginGstins = useMemo(() => {
    const list = new Set<string>();
    if (business?.gstin) list.add(business.gstin.toUpperCase());
    for (const registration of business?.gstRegistrations ?? []) list.add(registration.gstin.toUpperCase());
    const all = [...list];
    const active = (store.activeGstin || business?.defaultGstin || business?.gstin || '').toUpperCase();
    return all.includes(active) ? [active] : all.slice(0, 1);
  }, [business, store.activeGstin]);
  // One-line summaries for the Bank entry, Cash entry, Expenses and Party ledger rows.
  const books = useMemo(() => {
    // Balances as at the end of the financial year selected on the dashboard (its closing = next year's opening).
    const entries = scopedEntries(store.entries, store.activeGstin).filter((entry) => entry.date <= fy.range.to);
    const banks = business?.bankAccounts ?? [];
    const bank = banks.find((item) => item.id === business?.defaultBankId) ?? banks[0];
    // This month's expenses; for a past year, that year's.
    const month = fy.isCurrent ? periodRange('month') : fy.range;
    const parties = partySummaries([...records.invoices, ...records.purchases], entries, fy.range.to);
    return {
      bankDetail: bank ? `${accountLabel(bank.id, banks)} · ${(() => { const b = accountBook(entries, bank.id).balance; return `${b < 0 ? '−' : ''}${formatRupees(Math.abs(b))}`; })()}` : 'Add a bank account to start',
      cash: accountBook(entries, CASH).balance,
      expenses: entries.filter((entry) => entry.kind === 'expense' && inPeriod(entry.date, month)).reduce((sum, entry) => sum + entry.amountPaise, 0),
      receive: parties.reduce((sum, party) => sum + Math.max(0, party.balance), 0),
      pay: parties.reduce((sum, party) => sum + Math.max(0, -party.balance), 0),
    };
  }, [store.entries, store.activeGstin, business, records.invoices, records.purchases, fy.range, fy.isCurrent]);

  // Invoice layout and its colour are chosen together in one sheet; both apply to every sales invoice.
  const [styleSheet, setStyleSheet] = useState(false);
  const layoutId = business?.defaultTemplateId ?? 'classic';
  const layoutName = templates.find((item) => item.id === layoutId)?.name ?? 'Classic';
  const colourName = INVOICE_COLORS.find((item) => item.hex === business?.defaultAccentColor)?.name ?? 'Layout colour';
  const chooseLayout = async (templateId: string) => {
    if (!business || templateId === layoutId) return;
    await store.saveBusiness({ ...business, defaultTemplateId: templateId });
  };
  const chooseColor = async (hex: string) => {
    if (!business || hex === (business.defaultAccentColor ?? '')) return;
    await store.saveBusiness({ ...business, defaultAccentColor: hex });
  };

  const chooseLanguage = async () => {
    const result = await dialog.prompt({ title: 'Language', message: 'Choose the language for the app screens. Invoices, e-way bills and PDFs stay in English.', choices: LANGUAGES.map((item) => item.name) });
    const next = LANGUAGES.find((item) => item.name === result?.choice);
    if (next) await setLanguage(next.id);
  };

  /** The tutorial link comes from the server, so it can change without an app update. */
  const openTutorial = async () => {
    const url = store.config?.tutorialVideoUrl;
    if (!url) return dialog.toast(store.online === false ? 'Connect to the internet to watch the tutorial.' : 'The video tutorial is coming soon.', 'default');
    await Linking.openURL(url).catch(() => dialog.toast('Could not open the video.', 'danger'));
  };

  const exportData = async () => {
    const json = store.exportData();
    try {
      await Share.share({ title: 'EWB Vendor data export', message: json });
    } catch {
      dialog.toast('Could not open the share sheet', 'danger');
    }
  };

  const requestDeletion = async () => {
    const ok = await dialog.confirm({
      title: 'Request account deletion?',
      message: 'We will delete your workspace, invoices and saved details after verifying the request. E-way bill records may be retained where the law requires it.',
      confirmLabel: 'Email request',
      tone: 'danger',
      icon: 'user-x',
    });
    if (!ok) return;
    if (!SUPPORT_EMAIL) {
      await dialog.alert({ title: 'Support not configured', message: 'Set EXPO_PUBLIC_SUPPORT_EMAIL so deletion requests reach your support team.', tone: 'warning' });
      return;
    }
    void Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Account deletion request')}&body=${encodeURIComponent(`Workspace: ${store.workspaceId ?? ''}`)}`).catch(() => dialog.toast('No email app found', 'danger'));
  };

  const signOut = async () => {
    const ok = await dialog.confirm({
      title: auth.previewMode ? 'Leave preview?' : 'Sign out?',
      message: auth.previewMode
        ? 'Your preview data stays on this device until you clear it.'
        : 'Your synced data stays safe in your account. Data on this device is cleared for privacy.',
      confirmLabel: auth.previewMode ? 'Leave preview' : 'Sign out',
      icon: 'log-out',
    });
    if (!ok) return;
    if (!auth.previewMode) {
      // Clearing the device is only safe once everything on it is in the account.
      if (!(await store.syncNow())) {
        const discard = await dialog.confirm({
          title: 'Changes not saved to your account',
          message: 'Some invoices or details on this phone could not be synced. Signing out now deletes them. Connect to the internet and try again to keep them.',
          confirmLabel: 'Sign out and lose them',
          cancelLabel: 'Stay signed in',
          tone: 'danger',
          icon: 'cloud-off',
        });
        if (!discard) return;
      }
      // While still signed in; never holds sign-out up for long when offline.
      if (pushClient) await Promise.race([pushClient.unregister(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => undefined);
      await store.clearLocalData();
    }
    await auth.signOut();
    router.replace('/sign-in');
  };

  const clearPreview = async () => {
    const ok = await dialog.confirm({ title: 'Clear preview data?', message: 'This removes the business profile and every draft from this device. It cannot be undone.', confirmLabel: 'Clear data', tone: 'danger', icon: 'trash-2' });
    if (!ok) return;
    await store.clearLocalData();
    router.replace('/setup');
  };

  return (
    <Page contentStyle={styles.page} tab={false}>
      <Pressable
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
        accessibilityRole="button"
        accessibilityLabel="Back"
        testID="account-back"
        style={({ pressed }) => [styles.back, { backgroundColor: colors.accent, opacity: pressed ? 0.8 : 1 }]}
      >
        <Feather name="arrow-left" size={18} color={colors.primary} />
        <TextBlock size={14} weight="bold" color={colors.primary}>Back</TextBlock>
      </Pressable>
      <BrandBar />
      <Heading title="Account" />

      <SectionTitle title="My business" />
      <Card style={{ padding: 0, gap: 0 }}>
        <ListRow icon="trending-up" title="Sales" detail={`${records.invoices.length} sales invoice${records.invoices.length === 1 ? '' : 's'}`} onPress={() => router.push('/sales')} testID="my-business-sales" />
        <Divider inset={64} />
        <ListRow icon="shopping-cart" title="Purchase" detail={`${records.purchases.length} purchase bill${records.purchases.length === 1 ? '' : 's'}`} onPress={() => router.push('/purchases')} testID="my-business-purchases" />
        <Divider inset={64} />
        <ListRow icon="credit-card" title="Bank entry" detail={books.bankDetail} onPress={() => router.push('/bank-entry')} testID="my-business-bank" />
        <Divider inset={64} />
        <ListRow icon="dollar-sign" title="Cash entry" detail={`${fy.isCurrent ? '' : `${fy.range.label} closing · `}Cash in hand ${books.cash < 0 ? '−' : ''}${formatRupees(Math.abs(books.cash))}`} onPress={() => router.push('/cash-entry')} testID="my-business-cash" />
        <Divider inset={64} />
        <ListRow icon="file-minus" title="Expenses" detail={`${formatRupees(books.expenses)} ${fy.isCurrent ? 'this month' : fy.range.label}`} onPress={() => router.push('/expenses')} testID="my-business-expenses" />
        <Divider inset={64} />
        <ListRow icon="book-open" title="Party ledger" detail={`To receive ${formatRupees(books.receive)} · To pay ${formatRupees(books.pay)}`} onPress={() => router.push('/ledger')} testID="my-business-ledger" />
      </Card>

      <SectionTitle title="Saved details" />
      <Card style={{ padding: 0, gap: 0 }}>
        <ListRow icon="users" title="Parties" detail={`${store.parties.length} saved`} onPress={() => router.push('/saved/parties')} testID="saved-parties" />
        <Divider inset={64} />
        <ListRow icon="package" title="Products" detail={`${store.products.length} saved`} onPress={() => router.push('/saved/products')} testID="saved-products" />
        <Divider inset={64} />
        <ListRow icon="credit-card" title="Bank details" detail={business?.bankAccounts?.length ? `${business.bankAccounts.length} saved · ${defaultBank(business)?.bankName ?? ''} on new invoices` : 'Not added'} onPress={() => router.push('/bank-details')} testID="saved-banks" />
        <Divider inset={64} />
        <ListRow icon="truck" title="Transporters" detail={`${store.transporters.length} saved`} onPress={() => router.push('/saved/transporters')} />
        <Divider inset={64} />
        <ListRow icon="edit-3" title="Signature" detail={business?.signature ? 'Saved · printed on every invoice' : 'Not added · add it once'} onPress={() => router.push('/signature')} testID="saved-signature" />
        <Divider inset={64} />
        <ListRow icon="bar-chart-2" title="Reports" detail="Sales & e-way bill reports as PDF for your CA" onPress={() => router.push('/reports')} testID="saved-reports" />
        <Divider inset={64} />
        <ListRow icon="layout" title="Invoice layout" detail={`${tr(layoutName, language)} · ${tr(colourName, language)}`} onPress={() => setStyleSheet(true)} testID="invoice-layout" />
      </Card>

      <Sheet visible={styleSheet} onClose={() => setStyleSheet(false)} title="Invoice layout" subtitle="Applies to all your invoices, including ones you already made." tall footer={<Button title="Done" icon="check" onPress={() => setStyleSheet(false)} testID="invoice-layout-done" />}>
        <View style={{ gap: 16 }}>
          <ColorField label="Invoice colour" value={business?.defaultAccentColor ?? ''} layoutColor={invoiceAccent({ templateId: layoutId })} options={INVOICE_COLORS} onSelect={(hex) => void chooseColor(hex)} testID="invoice-colour" />
          <Card>
            {templates.map((item, index) => (
              <React.Fragment key={item.id}>
                {index ? <Divider inset={64} /> : null}
                <ListRow
                  icon={item.icon}
                  title={item.name}
                  detail={item.note}
                  onPress={() => void chooseLayout(item.id)}
                  right={<Feather name={item.id === layoutId ? 'check-circle' : 'circle'} size={20} color={item.id === layoutId ? colors.primary : colors.mutedForeground} />}
                  testID={`layout-${item.id}`}
                />
              </React.Fragment>
            ))}
          </Card>
        </View>
      </Sheet>

      <SectionTitle title="API logins" />
      <ApiLoginBox
        title="API E-way bill login"
        icon="truck"
        summary={loginSummary(ewbLogins?.credentials, loginGstins, false)}
        onPress={() => router.push({ pathname: '/ewb-login', params: { from: 'account' } })}
        testID="account-ewb-login"
      />
      <ApiLoginBox
        title="API E-invoice login"
        icon="check-square"
        summary={einvoiceLoginSummary(einvoiceLogins?.credentials, loginGstins, loginGstins.filter((gstin) => einvoiceOn(business, gstin)), Boolean(einvoiceLogins?.testMode))}
        onPress={() => router.push('/einvoice-guide')}
        testID="account-einvoice-login"
      />

      <SectionTitle title="Help & data" />
      <Card style={{ padding: 0, gap: 0 }}>
        <ListRow icon="globe" title="Language · भाषा" detail={LANGUAGES.find((item) => item.id === language)?.name} onPress={() => void chooseLanguage()} testID="language" />
        <Divider inset={64} />
        <ListRow icon="monitor" title="Use E-Way Easy on your computer" detail="Open ewayeasy.in/app in any browser. Same login, everything synced." onPress={() => void Linking.openURL('https://ewayeasy.in/app').catch(() => dialog.toast('Could not open the web app', 'danger'))} testID="web-app" />
        <Divider inset={64} />
        <ListRow icon="play-circle" title="Video tutorial" detail="How to create your e-way bill API username and password on the e-way bill portal" onPress={() => void openTutorial()} testID="video-tutorial" />
        <Divider inset={64} />
        <ListRow icon="help-circle" title="Help & support" detail="Guides, FAQs and contact" onPress={() => router.push('/help')} />
        <Divider inset={64} />
        <ListRow icon="star" title="Rate us" detail="Rate and review E-Way Easy on the Play Store" onPress={() => void openPlayStore(store.config?.androidUpdate?.storeUrl).catch(() => dialog.toast('Could not open the Play Store', 'danger'))} testID="rate-us" />
        <Divider inset={64} />
        <ListRow icon="lock" title="Privacy & terms" detail="How your data is handled" onPress={() => router.push({ pathname: '/help', params: { section: 'privacy' } })} />
        <Divider inset={64} />
        <ListRow icon="download" title="Export my data" detail="Invoices, saved details and bills as JSON" onPress={() => void exportData()} />
        <Divider inset={64} />
        <ListRow icon="user-x" title="Request account deletion" tone="danger" onPress={() => void requestDeletion()} />
      </Card>

      {store.storageError ? <Notice tone="danger" title="Storage problem" body={store.storageError} /> : null}
      {auth.previewMode ? <Button title="Clear preview data" icon="trash-2" variant="danger" onPress={() => void clearPreview()} /> : null}
      <Button title={auth.previewMode ? 'Leave preview' : 'Sign out'} icon="log-out" variant="outline" onPress={() => void signOut()} testID="sign-out" />
      <TextBlock size={11} color={colors.mutedForeground} style={{ textAlign: 'center' }}>Version {Constants.expoConfig?.version ?? '1.0.0'}</TextBlock>

    </Page>
  );
}

const styles = StyleSheet.create({
  back: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 99, paddingHorizontal: 14, paddingVertical: 8, marginBottom: -4 },
  page: { gap: 14 },
  planTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  loginIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
